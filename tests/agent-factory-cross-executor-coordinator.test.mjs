import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitHubActionsFactoryCoordinator, FACTORY_COORDINATOR_AUDIENCE, FACTORY_WORKER_SCOPE, flushFactoryCoordinatorOutbox } from "../lib/agent-factory-cross-executor-coordinator.mjs";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";

test("a coordinator timeout cannot undo durable acceptance, and replay sends the original event after SQLite reopen", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "gcan-coordinator-outbox-"));
  const databasePath = join(root, "queue.sqlite");
  let queue = createLocalFactoryQueue({ databasePath });
  t.after(() => {
    queue.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = queue.add({ title: "Coordinator replay fixture", payload: { kind: "local-queue-tests" } }).id;
  const worker = "first-worker";
  const task = queue.claim(worker, { coordinatorFencingToken: 1 });
  const [running] = queue.listPendingCoordinatorStates();
  assert.notEqual(running.event_id, task.lease_token);
  assert.equal(running.state.started_fencing_token, 1);
  const startReceipt = {
    async persistTaskState(_lease, eventId, state) {
      assert.equal(eventId, running.event_id);
      assert.equal(state.status, "running");
      return { persisted: true, version: 1 };
    },
  };
  await flushFactoryCoordinatorOutbox({ queue, coordinator: startReceipt, lease: { fencing_token: 1 } });
  assert.throws(() => queue.complete(id, worker, "stale-local-token", { outcome: "passed" }),
    /Task lease is not owned/);
  assert.deepEqual(queue.listPendingCoordinatorStates(), []);
  queue.complete(id, worker, task.lease_token, { outcome: "passed" });
  assert.equal(queue.get(id).status, "succeeded");
  const [entry] = queue.listPendingCoordinatorStates();
  assert.deepEqual(entry.state, { task_id: id, worker_id: worker, attempts: 1,
    status: "succeeded", predecessor_event_id: running.event_id, acceptance_status: null, outcome: "passed" });
  const lostReply = { async persistTaskState() { throw new Error("lost acknowledgment"); } };
  await assert.rejects(flushFactoryCoordinatorOutbox({ queue, coordinator: lostReply, lease: { fencing_token: 1 } }),
    /lost acknowledgment/);
  queue.close();
  queue = createLocalFactoryQueue({ databasePath });
  assert.deepEqual(queue.listPendingCoordinatorStates(), [entry]);
  const successorLease = { fencing_token: 2 };
  const invalidReceipt = { async persistTaskState() { return { persisted: true }; } };
  await assert.rejects(flushFactoryCoordinatorOutbox({ queue, coordinator: invalidReceipt, lease: successorLease }),
    /still in SQLite/);
  assert.deepEqual(queue.listPendingCoordinatorStates(), [entry]);
  const successor = {
    async persistTaskState(lease, eventId, state) {
      assert.equal(lease, successorLease);
      assert.equal(eventId, entry.event_id);
      assert.deepEqual(state, entry.state);
      return { persisted: true, replayed: true, version: 2 };
    },
  };
  await flushFactoryCoordinatorOutbox({ queue, coordinator: successor, lease: successorLease });
  assert.deepEqual(queue.listPendingCoordinatorStates(), []);
  assert.equal(queue.get(id).attempts, 1);
  assert.equal(queue.get(id).status, "succeeded");
  assert.equal(queue.events(id).filter(({ event_type }) => event_type === "task_succeeded").length, 1);
  assert.equal(queue.events(id).filter(({ event_type, detail }) => event_type === "coordinator_state_delivered" &&
    detail.coordinator_event_id === entry.event_id).length, 1);
});

test("a coordinated failure is staged together with its local retry count", () => {
  const queue = createLocalFactoryQueue({ databasePath: ":memory:" });
  try {
    const id = queue.add({ title: "Coordinator failure fixture", payload: { kind: "local-queue-tests" } }).id;
    const claimed = queue.claim("worker", { coordinatorFencingToken: 1 });
    const failure = queue.fail(id, "worker", claimed.lease_token, "fixture failure");
    assert.equal(failure.status, "retry_wait");
    assert.equal(failure.failures, 1);
    const [running, failed] = queue.listPendingCoordinatorStates();
    assert.notEqual(running.event_id, claimed.lease_token);
    assert.equal(failed.state.predecessor_event_id, running.event_id);
    assert.equal(failed.state.status, "failed");
  } finally {
    queue.close();
  }
});

function jwt(claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return encode({ alg: "RS256", kid: "test-key" }) + "." + encode(claims) + ".signature";
}

function fixture() {
  const calls = [];
  const token = jwt({ exp: Math.floor(Date.now() / 1000) + 300 });
  const env = {
    GCAN_FACTORY_COORDINATOR_URL: "https://project.example/functions/v1/factory-coordinator",
    GCAN_FACTORY_COORDINATOR_ANON_KEY: "sb_publishable_test",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/?q=1",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
    GITHUB_RUN_ID: "12345",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_REPOSITORY: "X84657465/global-citizen-ai-network",
  };
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).startsWith("https://token.actions.githubusercontent.com/")) {
      return { ok: true, status: 200, json: async () => ({ value: token }) };
    }
    const request = JSON.parse(options.body);
    const data = request.action === "renew"
      ? [{ renewed: true, expires_at: "2026-11-28T10:00:00Z" }]
      : request.action === "issue_intake_intent"
        ? [{ reserved: request.args.p_payload !== null, replayed: false, payload: request.args.p_payload }]
        : [{ acquired: true, lease_token: "lease-token", fencing_token: 7, expires_at: "2026-11-28T10:00:00Z" }];
    return { ok: true, status: 200, json: async () => ({ ok: true, data }) };
  };
  return { calls, env, fetchImpl };
}

test("coordinator is unavailable outside an authenticated GitHub Actions repository run", () => {
  assert.equal(createGitHubActionsFactoryCoordinator({ env: {} }), null);
  const { env, fetchImpl } = fixture();
  assert.equal(createGitHubActionsFactoryCoordinator({ env: { ...env, GITHUB_REPOSITORY: "other/repo" }, fetchImpl }), null);
});

test("coordinator requests a scoped OIDC token and binds lease calls to the current workflow run", async () => {
  const { calls, env, fetchImpl } = fixture();
  const coordinator = createGitHubActionsFactoryCoordinator({ env, fetchImpl });
  assert.ok(coordinator);
  assert.equal(coordinator.ownerId, "github-actions:12345:2");
  const lease = await coordinator.acquireLease("repo/test/factory-worker", 120000);
  assert.equal(lease.acquired, true);
  assert.equal(lease.fencing_token, 7);
  assert.equal(calls.length, 2);
  const oidcUrl = new URL(calls[0].url);
  assert.equal(oidcUrl.searchParams.get("audience"), FACTORY_COORDINATOR_AUDIENCE);
  assert.equal(calls[0].options.headers.authorization, "Bearer request-token");
  assert.equal(calls[1].options.headers.apikey, "sb_publishable_test");
  assert.equal(calls[1].options.headers.authorization.startsWith("Bearer "), true);
  const request = JSON.parse(calls[1].options.body);
  assert.equal(request.action, "acquire");
  assert.equal(request.args.p_owner_id, "github-actions:12345:2");
  assert.equal(request.args.p_lease_ms, 120000);
});

test("coordinator reuses an unexpired OIDC token for subsequent lease operations", async () => {
  const { calls, env, fetchImpl } = fixture();
  const coordinator = createGitHubActionsFactoryCoordinator({ env, fetchImpl });
  const lease = await coordinator.acquireLease("repo/test/factory-worker");
  const renewed = await coordinator.renewLease({ ...lease, scope_key: "repo/test/factory-worker" }, 300000);
  assert.equal(renewed.renewed, true);
  assert.equal(calls.filter((call) => call.url.startsWith("https://token.actions.githubusercontent.com/")).length, 1);
  assert.equal(JSON.parse(calls[2].options.body).action, "renew");
});

test("outbox recovery drains successive batches in order without dropping an unconfirmed event", async () => {
  const pending = Array.from({ length: 30 }, (_, i) => ({ event_id: String(i), state: { sequence: i } }));
  const queue = {
    listPendingCoordinatorStates({ limit = 25 } = {}) { return pending.slice(0, limit); },
    acknowledgeCoordinatorState(id) {
      assert.equal(pending[0].event_id, id);
      pending.shift();
      return true;
    },
  };
  const seen = [];
  let fail = true;
  const coordinator = {
    async persistTaskState(_lease, id, state) {
      seen.push(id);
      assert.equal(String(state.sequence), id);
      if (id === "26" && fail) throw new Error("lost receipt");
      return { persisted: true, version: state.sequence + 1 };
    },
  };
  await assert.rejects(flushFactoryCoordinatorOutbox({ queue, coordinator, lease: {} }), /lost receipt/);
  assert.deepEqual(pending.map(e => e.event_id), ["26", "27", "28", "29"]);
  fail = false;
  await flushFactoryCoordinatorOutbox({ queue, coordinator, lease: {} });
  assert.deepEqual(pending, []);
  assert.deepEqual(seen, [...Array.from({ length: 27 }, (_, i) => String(i)), "26", "27", "28", "29"]);
});

test("Issue intake intent lookup and reservation bind the current lease and shared worker scope", async () => {
  const { calls, env, fetchImpl } = fixture();
  const coordinator = createGitHubActionsFactoryCoordinator({ env, fetchImpl });
  const lease = await coordinator.acquireLease(FACTORY_WORKER_SCOPE);
  const payload = { task_id: "github-issue-42" };
  const missing = await coordinator.getIssueIntakeIntent(lease, 42);
  assert.equal(missing.reserved, false);
  const reserved = await coordinator.reserveIssueIntakeIntent(lease, 42, payload);
  assert.deepEqual(reserved.payload, payload);
  const request = JSON.parse(calls.at(-1).options.body);
  assert.equal(request.action, "issue_intake_intent");
  assert.equal(request.args.p_scope_key, FACTORY_WORKER_SCOPE);
  assert.equal(request.args.p_issue_number, 42);
  assert.equal(request.args.p_fencing_token, 7);
  assert.equal(request.args.p_request_id, coordinator.requestId);
  await assert.rejects(coordinator.reserveIssueIntakeIntent({ ...lease, scope_key: "other" }, 42, payload), /shared Factory worker scope/);
  await assert.rejects(coordinator.reserveIssueIntakeIntent(lease, 0, payload), /Issue number/);
  await assert.rejects(coordinator.reserveIssueIntakeIntent(lease, 42, null), /task payload/);
  assert.equal(calls.length, 4);
});
