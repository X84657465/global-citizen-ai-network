import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";
import { flushFactoryCoordinatorOutbox } from "../lib/agent-factory-cross-executor-coordinator.mjs";

const container = process.env.SUPABASE_DB_CONTAINER;
assert.match(container ?? "", /^[a-f0-9]{12,64}$/, "A disposable local PostgreSQL container ID is required");
const scope = "factory-local-replay-test/" + randomUUID();
const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
function sql(statement) {
  const result = spawnSync(process.env.DOCKER_BIN || "docker", [
    "exec", "-i", container, "psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres",
  ], { input: statement + ";\n", encoding: "utf8", timeout: 15_000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

function executor(owner) {
  const identity = [quote(scope), quote(owner), quote(randomUUID())].join(",");
  const fenced = (lease) => [identity, quote(lease.lease_token), lease.fencing_token].join(",");
  return {
    acquire: () => sql("select row_to_json(r) from public.factory_acquire_lease(" + identity + ",120000) r"),
    release: (lease) => sql("select to_json(public.factory_release_lease(" + fenced(lease) + "))"),
    persistTaskState: (lease, id, state) => sql("select row_to_json(r) from public.factory_persist_task_state(" +
      fenced(lease) + "," + quote(id) + "," + quote(JSON.stringify(state)) + "::jsonb) r"),
  };
}

const first = executor("executor-first");
const second = executor("executor-successor");
const root = mkdtempSync(join(tmpdir(), "gcan-coordinator-replay-"));
const databasePath = join(root, "queue.sqlite");
let time = Date.now();
const openQueue = () => createLocalFactoryQueue({ databasePath, now: () => time, leaseMs: 1_000 });
let queue = openQueue();
try {
  const lease = first.acquire();
  assert.equal(lease.acquired, true);
  assert.equal(second.acquire().acquired, false);
  const task = queue.add({ title: "Coordinated replay", payload: { kind: "local-queue-tests" } });
  const claim = queue.claim("first-local-worker", { coordinatorFencingToken: lease.fencing_token });
  await flushFactoryCoordinatorOutbox({ queue, coordinator: first, lease });
  queue.complete(task.id, "first-local-worker", claim.lease_token, { outcome: "passed" });
  const [pending] = queue.listPendingCoordinatorStates();
  const original = first.persistTaskState(lease, pending.event_id, pending.state);
  assert.equal(original.persisted, true);
  const next = queue.add({ title: "Next eligible task", payload: { kind: "local-queue-tests" }, maxFailures: 1 });
  // Simulate committed delivery followed by process loss before SQLite receives the acknowledgment.
  queue.close();
  queue = openQueue();
  assert.equal(first.release(lease), true);
  const takeover = second.acquire();
  assert.equal(takeover.acquired, true);
  assert.equal(takeover.fencing_token, lease.fencing_token + 1);
  assert.throws(() => first.persistTaskState(lease, pending.event_id, pending.state), /stale_factory_lease/);
  assert.deepEqual(queue.listPendingCoordinatorStates(), [pending]);
  assert.equal(queue.claim("successor-local-worker", { coordinatorFencingToken: takeover.fencing_token }), null);
  await flushFactoryCoordinatorOutbox({ queue, lease: takeover, coordinator: {
    persistTaskState(active, id, state) {
      assert.equal(id, pending.event_id);
      assert.deepEqual(state, pending.state);
      const receipt = second.persistTaskState(active, id, state);
      assert.equal(receipt.replayed, true);
      assert.equal(receipt.version, original.version);
      return receipt;
    },
  } });
  assert.deepEqual(queue.listPendingCoordinatorStates(), []);
  assert.equal(queue.claim("successor-local-worker", { coordinatorFencingToken: takeover.fencing_token }).id, next.id);
  assert.equal(sql("select count(*) from factory_control.task_state_events where scope_key=" + quote(scope) +
    " and event_id=" + quote(pending.event_id)), 1);
  assert.equal(queue.get(task.id).status, "succeeded");
  assert.equal(queue.get(task.id).attempts, 1);
  // Crash before sending the next running event. Its delayed arrival must not replace newer state.
  assert.equal(second.release(takeover), true);
  queue.close();
  queue = openQueue();
  time += 1_001;
  const fresh = first.acquire();
  assert.equal(fresh.acquired, true);
  assert.equal(fresh.fencing_token, takeover.fencing_token + 1);
  const newerEventId = randomUUID();
  assert.equal(first.persistTaskState(fresh, newerEventId, {
    task_id: randomUUID(), status: "running", attempts: 1, worker_id: "newer-worker",
    started_fencing_token: fresh.fencing_token,
  }).persisted, true);
  assert.equal(queue.recoverExpiredLeases(), 1);
  const late = queue.listPendingCoordinatorStates();
  assert.deepEqual(late.map(({ state }) => state.status), ["running", "failed"]);
  assert.equal(late[1].state.predecessor_event_id, late[0].event_id);
  await flushFactoryCoordinatorOutbox({ queue, coordinator: first, lease: fresh });
  const projection = sql("select to_json(last_event_id) from factory_control.task_state where scope_key=" + quote(scope));
  assert.equal(projection, newerEventId);
  assert.deepEqual(queue.listPendingCoordinatorStates(), []);
  assert.equal(queue.get(next.id).status, "quarantined");
  assert.equal(queue.get(next.id).attempts, 1);
  assert.equal(queue.claim("first-local-worker", { coordinatorFencingToken: fresh.fencing_token }), null);
  assert.equal(first.release(fresh), true);
  console.log("Terminal replay and crash-before-running recovery passed under successor fences without duplicate dispatch or projection rewind.");
} finally {
  queue.close();
  rmSync(root, { force: true, recursive: true });
}
