import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";
import { flushFactoryCoordinatorOutbox } from "../lib/agent-factory-cross-executor-coordinator.mjs";
import { stageReservedIssueTask } from "../lib/agent-factory-issue-intake-reservation.mjs";
import { createLocalFactoryPublicationTarget } from "../lib/agent-factory-local-publication-contract.mjs";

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

function executor(owner, scopeKey = scope) {
  const identity = [quote(scopeKey), quote(owner), quote(randomUUID())].join(",");
  const fenced = (lease) => [identity, quote(lease.lease_token), lease.fencing_token].join(",");
  return {
    acquire: () => ({ ...sql("select row_to_json(r) from public.factory_acquire_lease(" + identity + ",120000) r"), scope_key: scopeKey }),
    assertLease: (lease) => sql("select to_json(public.factory_assert_lease(" + fenced(lease) + "))"),
    getIssueIntakeIntent: (lease, number) => sql("select row_to_json(r) from public.factory_issue_intake_intent(" + fenced(lease) + "," + number + ",null) r"),
    reserveIssueIntakeIntent: (lease, number, payload) => sql("select row_to_json(r) from public.factory_issue_intake_intent(" + fenced(lease) + "," + number + "," + quote(JSON.stringify(payload)) + "::jsonb) r"),
    release: (lease) => sql("select to_json(public.factory_release_lease(" + fenced(lease) + "))"),
    persistTaskState: (lease, id, state) => sql("select row_to_json(r) from public.factory_persist_task_state(" +
      fenced(lease) + "," + quote(id) + "," + quote(JSON.stringify(state)) + "::jsonb) r"),
  };
}

const first = executor("executor-first");
const second = executor("executor-successor");
const root = mkdtempSync(join(tmpdir(), "gcan-coordinator-replay-"));
const databasePath = join(root, "queue.sqlite");
const time = Date.now();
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
  // Crash before delivering the next running event. A newer coordinator fence must
  // recover it without waiting for the local lease TTL or rewinding the projection.
  assert.equal(second.release(takeover), true);
  queue.close();
  queue = openQueue();
  assert.ok(queue.get(next.id).lease_expires_at > time);
  const fresh = first.acquire();
  assert.equal(fresh.acquired, true);
  assert.equal(fresh.fencing_token, takeover.fencing_token + 1);
  const newerEventId = randomUUID();
  assert.equal(first.persistTaskState(fresh, newerEventId, {
    task_id: randomUUID(), status: "running", attempts: 1, worker_id: "newer-worker",
    started_fencing_token: fresh.fencing_token,
  }).persisted, true);
  assert.equal(queue.recoverExpiredLeases(), 0);
  assert.equal(queue.claim("first-local-worker", { coordinatorFencingToken: fresh.fencing_token }), null);
  const late = queue.listPendingCoordinatorStates();
  assert.deepEqual(late.map(({ state }) => state.status), ["running", "failed"]);
  assert.equal(late[1].state.predecessor_event_id, late[0].event_id);
  assert.equal(late[1].state.failure_scope, "system");
  assert.match(late[1].state.error, /coordinator fence was superseded/i);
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

const digest = (s) => createHash("sha256").update(s).digest("hex");
function contracts(taskId, repository, baseSha = "c".repeat(40)) {
  const files = [{ path: "tests/oracle.test.mjs", git_blob_sha: "d".repeat(40), sha256: "e".repeat(64) }];
  const contract = { schema_version: 2, kind: "trusted-acceptance-oracle", task_id: taskId, base_sha: baseSha,
    files, worker_allowed_paths: ["docs/result.md"],
    oracle_sha256: digest(files.map(file => file.path + "\\0" + file.git_blob_sha + "\\0" + file.sha256).join("\\n")) };
  contract.contract_sha256 = digest(JSON.stringify(contract));
  return { trusted_oracle_contract: contract, publication_target: createLocalFactoryPublicationTarget({
    taskId, repository, baseBranch: "main", baseSha, contractSha256: contract.contract_sha256,
  }) };
}


async function verifyIssueReservationRecovery() {
  // The SQL RPCs run only in the disposable CI PostgreSQL container.
  // Use two separate SQLite files to model a successor without the old disk.
  const repository = "test/intake-" + randomUUID();
  const workerScope = "repo/" + repository + "/factory-worker";
  const taskId = "github-issue-42";
  const url = "https://github.com/" + repository + "/issues/42";
  const payload = {
    schema_version: 1, kind: "local-agent-task", task_id: taskId,
    task: { schema_version: 1, mode: "preflight_only", ai_execution_enabled: false, repository,
      issue: { number: 42, title: "fixture", url },
      goal: "Produce a bounded local fixture result.", allowed_paths: ["docs/result.md"],
      acceptance_criteria: ["The fixture result is verified."], explicit_exclusions: [], required_patch_paths: [],
      forbidden_content: [], additional_context: {}, control_plane_authorized: false, supabase_auth_path_authorized: false },
    source_envelope: { schema_version: 1, kind: "github-issue-source", issue_number: 42, repository,
      source_state_version: 7, canonical_url: url, updated_at: "2026-11-28T00:00:00Z",
      stable_dedupe_key: digest(repository.toLowerCase() + "#42"), issue_body_sha256: "b".repeat(64) },
    ...contracts(taskId, repository),
  };
  const first = executor("intake-first", workerScope);
  const successor = executor("intake-successor", workerScope);
  const root = mkdtempSync(join(tmpdir(), "gcan-intake-replay-"));
  let oldQueue, newQueue, lease, takeover;
  try {
    oldQueue = createLocalFactoryQueue({ databasePath: join(root, "first.sqlite") });
    lease = first.acquire();
    assert.equal(lease.acquired, true);
    assert.equal(successor.acquire().acquired, false);
    await assert.rejects(stageReservedIssueTask({
      queue: oldQueue, coordinator: {
        ...first,
        reserveIssueIntakeIntent(...args) {
          assert.equal(first.reserveIssueIntakeIntent(...args).reserved, true);
          throw new Error("simulated lost reservation response");
        },
      }, lease, payload,
    }), /simulated lost reservation response/);
    assert.equal(oldQueue.get(taskId), null);
    assert.deepEqual(first.getIssueIntakeIntent(lease, 42).payload, payload);
    oldQueue.close();
    oldQueue = null;
    assert.equal(first.release(lease), true);
    takeover = successor.acquire();
    assert.equal(takeover.acquired, true);
    assert.equal(takeover.fencing_token, lease.fencing_token + 1);
    assert.throws(() => first.getIssueIntakeIntent(lease, 42), /stale_factory_lease/);
    newQueue = createLocalFactoryQueue({ databasePath: join(root, "successor.sqlite") });
    assert.equal(newQueue.get(taskId), null);
    const later = { ...payload, source_envelope: { ...payload.source_envelope, source_state_version: 8 } };
    const staged = await stageReservedIssueTask({ queue: newQueue, coordinator: successor, lease: takeover, payload: later });
    assert.equal(staged.created, true);
    assert.deepEqual(staged.task.payload, payload);
    const duplicate = await stageReservedIssueTask({ queue: newQueue, coordinator: successor, lease: takeover, payload: later });
    assert.equal(duplicate.created, false);
    assert.equal(newQueue.list().length, 1);
    assert.equal(newQueue.events(taskId).filter(event => event.event_type === "task_queued_from_github_issue").length, 1);
    assert.equal(sql("select count(*) from factory_control.issue_intake_intents where scope_key=" + quote(workerScope)), 1);
    assert.equal(newQueue.claim("unfenced-worker"), null);
    const claimed = newQueue.claim("successor-worker", { coordinatorFencingToken: takeover.fencing_token });
    assert.equal(claimed.id, taskId);
    assert.equal(claimed.attempts, 1);
    const [originalStart] = newQueue.listPendingCoordinatorStates();
    await flushFactoryCoordinatorOutbox({ queue: newQueue, coordinator: successor, lease: takeover });
    assert.equal(newQueue.claim("duplicate-worker", { coordinatorFencingToken: takeover.fencing_token }), null);
    assert.equal(sql("select to_json(state->>'task_id') from factory_control.task_state where scope_key=" + quote(workerScope)), taskId);
    assert.equal(successor.release(takeover), true);
    takeover = null;
    console.log("FACTORY_ISSUE_RESERVATION_FRESH_SQLITE_REPLAY_PASSED");

    // A later executor loses the previous disk after the start was persisted.
    // It may stage the intent again, but may not execute a fresh attempt 1.
    lease = first.acquire();
    assert.equal(lease.acquired, true);
    oldQueue = createLocalFactoryQueue({ databasePath: join(root, "first.sqlite") });
    await stageReservedIssueTask({ queue: oldQueue, coordinator: first, lease, payload });
    assert.equal(oldQueue.claim("fresh-disk-worker", { coordinatorFencingToken: lease.fencing_token }).attempts, 1);
    const [duplicateStart] = oldQueue.listPendingCoordinatorStates();
    await assert.rejects(flushFactoryCoordinatorOutbox({ queue: oldQueue, coordinator: first, lease }),
      /factory_issue_dispatch_requires_reconciliation/);
    assert.deepEqual(oldQueue.listPendingCoordinatorStates(), [duplicateStart]);
    const replay = first.persistTaskState(lease, originalStart.event_id, originalStart.state);
    assert.equal(replay.replayed, true);
    assert.equal(sql("select count(*) from factory_control.task_state_events where scope_key=" + quote(workerScope)), 1);

    // Synthetic terminal receipts exercise the SQL transition gate only:
    // no AI task or real publication is claimed by this fixture.
    const terminal = (start, status) => ({
      task_id: taskId, status, attempts: start.state.attempts,
      worker_id: start.state.worker_id, predecessor_event_id: start.event_id,
    });
    assert.throws(() => first.persistTaskState(lease, randomUUID(), terminal(originalStart, "failed")),
      /invalid_factory_issue_terminal_receipt/);
    const retryReceipt = { ...terminal(originalStart, "failed"), next_status: "retry_wait" };
    const retryReceiptId = randomUUID();
    assert.equal(first.persistTaskState(lease, retryReceiptId, retryReceipt).persisted, true);
    assert.equal(first.persistTaskState(lease, retryReceiptId, retryReceipt).replayed, true);
    assert.throws(() => first.persistTaskState(lease, randomUUID(), { ...retryReceipt, next_status: "quarantined" }),
      /factory_issue_terminal_receipt_conflict/);
    assert.throws(() => first.persistTaskState(lease, duplicateStart.event_id, duplicateStart.state),
      /factory_issue_dispatch_requires_reconciliation/);
    const retry = { event_id: randomUUID(), state: { ...duplicateStart.state, attempts: 2 } };
    assert.equal(first.persistTaskState(lease, retry.event_id, retry.state).persisted, true);
    assert.equal(first.persistTaskState(lease, randomUUID(), terminal(retry, "succeeded")).persisted, true);
    assert.throws(() => first.persistTaskState(lease, randomUUID(), { ...retry.state, attempts: 3 }),
      /factory_issue_dispatch_already_succeeded/);
    assert.equal(sql("select count(*) from factory_control.task_state_events where scope_key=" + quote(workerScope)), 4);

    const otherId = "github-issue-43";
    const otherUrl = "https://github.com/" + repository + "/issues/43";
    const otherPayload = { ...payload, task_id: otherId,
      task: { ...payload.task, issue: { ...payload.task.issue, number: 43, url: otherUrl } },
      source_envelope: { ...payload.source_envelope, issue_number: 43, canonical_url: otherUrl,
        stable_dedupe_key: digest(repository.toLowerCase() + "#43") },
      ...contracts(otherId, repository),
    };
    assert.equal(first.reserveIssueIntakeIntent(lease, 43, otherPayload).reserved, true);
    const otherStart = { event_id: randomUUID(), state: { ...retry.state, task_id: otherId, source_issue_number: 43, attempts: 1 } };
    assert.equal(first.persistTaskState(lease, otherStart.event_id, otherStart.state).persisted, true);
    const quarantined = { ...terminal(otherStart, "failed"), task_id: otherId, next_status: "quarantined" };
    assert.equal(first.persistTaskState(lease, randomUUID(), quarantined).persisted, true);
    assert.throws(() => first.persistTaskState(lease, randomUUID(), { ...otherStart.state, attempts: 2 }),
      /factory_issue_dispatch_requires_reconciliation/);
    assert.equal(first.release(lease), true);
    lease = null;
    console.log("FACTORY_ISSUE_DUPLICATE_DISPATCH_FENCE_PASSED");
  } finally {
    oldQueue?.close();
    newQueue?.close();
    if (takeover?.acquired) successor.release(takeover);
    else if (lease?.acquired) first.release(lease);
    rmSync(root, { force: true, recursive: true });
  }
}

await verifyIssueReservationRecovery();
