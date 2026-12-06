import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitHubActionsFactoryCoordinator, FACTORY_COORDINATOR_AUDIENCE, FACTORY_WORKER_SCOPE, flushFactoryCoordinatorOutbox, persistFactoryPublicationCheckpoint, publishV2CandidateWithSharedCoordinator } from "../lib/agent-factory-cross-executor-coordinator.mjs";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";
import { reserveV2IssueWithSharedCoordinator } from "../lib/agent-factory-cross-executor-coordinator.mjs";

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
    assert.equal(failed.state.next_status, "retry_wait");
  } finally {
    queue.close();
  }
});

test("coordinator failure receipts distinguish quarantine from recoverable expiry", () => {
  let now = Date.now();
  const queue = createLocalFactoryQueue({ databasePath: ":memory:", now: () => now, leaseMs: 1000 });
  try {
    const task = queue.add({ title: "terminal fixture", payload: { kind: "local-queue-tests" }, maxFailures: 1 });
    const claimed = queue.claim("worker", { coordinatorFencingToken: 1 });
    assert.equal(queue.fail(task.id, "worker", claimed.lease_token, "fixture failure").status, "quarantined");
    assert.equal(queue.listPendingCoordinatorStates().at(-1).state.next_status, "quarantined");
  } finally { queue.close(); }
  const expiryQueue = createLocalFactoryQueue({ databasePath: ":memory:", now: () => now, leaseMs: 1000 });
  try {
    expiryQueue.add({ title: "expiry fixture", payload: { kind: "local-queue-tests" }, maxFailures: 2 });
    expiryQueue.claim("worker", { coordinatorFencingToken: 1 });
    now += 1001;
    assert.equal(expiryQueue.recoverExpiredLeases(), 1);
    assert.equal(expiryQueue.listPendingCoordinatorStates().at(-1).state.next_status, "queued");
  } finally { expiryQueue.close(); }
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
        : request.action === "record_publication"
          ? true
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

test("publication branch and PR checkpoints include exact commit identity in coordinator RPCs", async () => {
  const { calls, env, fetchImpl } = fixture();
  const coordinator = createGitHubActionsFactoryCoordinator({ env, fetchImpl });
  const lease = await coordinator.acquireLease(FACTORY_WORKER_SCOPE);
  const key = "a".repeat(64);
  const commit = "b".repeat(40);
  assert.equal(await coordinator.recordPublication(
    lease, key, "branch_created", "factory/local-task/github-issue-42", null, commit, null,
  ), true);
  assert.equal(await coordinator.recordPublication(
    lease, key, "published", "factory/local-task/github-issue-42", 777, commit,
    "https://github.com/X84657465/global-citizen-ai-network/pull/777",
  ), true);
  const requests = calls.slice(2).map(call => JSON.parse(call.options.body));
  assert.equal(requests[0].action, "record_publication");
  assert.equal(requests[0].args.p_status, "branch_created");
  assert.equal(requests[0].args.p_commit_sha, commit);
  assert.equal(requests[0].args.p_pull_request_number, null);
  assert.equal(requests[1].args.p_status, "published");
  assert.equal(requests[1].args.p_commit_sha, commit);
  assert.equal(requests[1].args.p_pull_request_number, 777);
  assert.equal(requests[1].args.p_pull_request_url,
    "https://github.com/X84657465/global-citizen-ai-network/pull/777");
});

test("publication RPC rejects malformed and mismatched checkpoint identities before network writes", async () => {
  const { calls, env, fetchImpl } = fixture();
  const coordinator = createGitHubActionsFactoryCoordinator({ env, fetchImpl });
  const lease = await coordinator.acquireLease(FACTORY_WORKER_SCOPE);
  const key = "a".repeat(64);
  const commit = "b".repeat(40);
  const branch = "factory/local-task/github-issue-42";
  const url = "https://github.com/" + env.GITHUB_REPOSITORY + "/pull/777";
  const before = calls.length;
  for (const args of [
    [[key], "published", branch, 777, commit, url],
    [key, "published", branch, 777, [commit], url],
    [key, "branch_created", branch, null, [commit], null],
    [key, "published", branch, 778, commit, url],
    [key, "published", branch, 777, commit, "https://github.com/other/repo/pull/777"],
    [key, "reconciled", branch, 778, commit, url],
    [key, "published", branch, 777, commit, "not-a-url"],
  ]) {
    await assert.rejects(coordinator.recordPublication(lease, ...args), TypeError);
    assert.equal(calls.length, before, "invalid checkpoint must not reach network");
  }
  assert.equal(await coordinator.recordPublication(lease, key, "branch_created", branch, null, commit), true);
  assert.equal(await coordinator.recordPublication(lease, key, "published", branch, 777, commit, url), true);
  assert.equal(await coordinator.recordPublication(lease, key, "reconciled", branch, 777, commit, url), true);
  assert.equal(await coordinator.recordPublication(lease, key, "failed"), true);
  assert.equal(calls.length, before + 4);
});

test("failed publication checkpoint omits optional v2 RPC fields for the deployed nine-argument schema", async () => {
  const { calls, env, fetchImpl } = fixture();
  const coordinator = createGitHubActionsFactoryCoordinator({ env, fetchImpl });
  const lease = await coordinator.acquireLease(FACTORY_WORKER_SCOPE);
  assert.equal(await coordinator.recordPublication(lease, "a".repeat(64), "failed", null, null), true);

  const request = JSON.parse(calls.at(-1).options.body);
  assert.equal(request.action, "record_publication");
  assert.equal(request.args.p_status, "failed");
  assert.equal(request.args.p_branch_name, null);
  assert.equal(request.args.p_pull_request_number, null);
  assert.equal(Object.hasOwn(request.args, "p_commit_sha"), false);
  assert.equal(Object.hasOwn(request.args, "p_pull_request_url"), false);
  assert.equal(request.args.p_failure_class, "legacy_unclassified");
  assert.equal(request.args.p_failure_reason, "Legacy failure has no typed terminal reason; replay is blocked.");
  assert.equal(Object.keys(request.args).length, 11);
});

test("failed publication checkpoints reject malformed typed failure classifications before network writes", async () => {
  const { calls, env, fetchImpl } = fixture();
  const coordinator = createGitHubActionsFactoryCoordinator({ env, fetchImpl });
  const lease = await coordinator.acquireLease(FACTORY_WORKER_SCOPE);
  const before = calls.length;
  await assert.rejects(coordinator.recordPublication(
    lease, "a".repeat(64), "failed", null, null, null, null, "unknown", "invalid class",
  ), TypeError);
  await assert.rejects(coordinator.recordPublication(
    lease, "a".repeat(64), "failed", null, null, null, null, "recoverable", "",
  ), TypeError);
  assert.equal(calls.length, before, "malformed failure classifications must not reach the coordinator");
  assert.equal(await coordinator.recordPublication(
    lease, "a".repeat(64), "failed", null, null, null, null, "superseded",
    "A different open task PR owns this Issue.",
  ), true);
  const request = JSON.parse(calls.at(-1).options.body);
  assert.equal(request.args.p_failure_class, "superseded");
  assert.equal(request.args.p_failure_reason, "A different open task PR owns this Issue.");
});

test("publication checkpoint replay repairs SQLite failure after the durable coordinator write", async () => {
  const order = [];
  let failFinalSQLiteWrite = true;
  let coordinatorStatus = "reserved";
  let reservationCount = 0;
  const queue = {
    async recordPublication(taskId, value) {
      order.push("sqlite:" + value.state);
      assert.equal(taskId, "github-issue-42");
      if (value.state === "draft_pr_created" && failFinalSQLiteWrite) {
        failFinalSQLiteWrite = false;
        throw new Error("simulated SQLite crash after coordinator commit");
      }
      return value;
    },
  };
  const base = {
    idempotency_key: "a".repeat(64),
    repository: "X84657465/global-citizen-ai-network",
    base_branch: "main",
    base_sha: "c".repeat(40),
    contract_sha256: "d".repeat(64),
    target_sha256: "e".repeat(64),
    branch: "factory/local-task/github-issue-42",
    patch_sha256: "f".repeat(64),
  };
  const reservationPayload = { ...base, state: "prepared" };
  const coordinator = {
    async reservePublication(_lease, key, hash, payload) {
      order.push("coordinator:reserve:" + coordinatorStatus);
      assert.equal(key, payload.idempotency_key);
      assert.deepEqual(payload, reservationPayload);
      assert.match(hash, /^[a-f0-9]{64}$/);
      const replayed = reservationCount++ > 0;
      return { reserved: true, status: coordinatorStatus, replayed };
    },
    async recordPublication(_lease, key, status, branch, number, commit, url) {
      order.push("coordinator:" + status);
      assert.equal(key, "a".repeat(64));
      assert.equal(branch, "factory/local-task/github-issue-42");
      assert.equal(commit, "b".repeat(40));
      if (status === "branch_created") {
        assert.equal(number, null);
        assert.equal(url, null);
      } else {
        assert.equal(status, "published");
        assert.equal(number, 777);
        assert.equal(url, "https://github.com/X84657465/global-citizen-ai-network/pull/777");
      }
      coordinatorStatus = status;
      return true;
    },
  };
  const lease = { fencing_token: 7 };
  await persistFactoryPublicationCheckpoint({
    queue, coordinator, lease, taskId: "github-issue-42", value: { ...base, state: "prepared" },
  });
  await persistFactoryPublicationCheckpoint({
    queue, coordinator, lease, taskId: "github-issue-42",
    value: { ...base, state: "branch_created", commit_sha: "b".repeat(40) },
  });
  const published = {
    ...base, state: "draft_pr_created", commit_sha: "b".repeat(40),
    pull_request_number: 777,
    pull_request_url: "https://github.com/X84657465/global-citizen-ai-network/pull/777",
  };
  await assert.rejects(persistFactoryPublicationCheckpoint({
    queue, coordinator, lease, taskId: "github-issue-42", value: published, remotePullPresent: true,
  }), /simulated SQLite crash/);
  await persistFactoryPublicationCheckpoint({
    queue, coordinator, lease, taskId: "github-issue-42", value: published, remotePullPresent: true,
  });
  assert.deepEqual(order, [
    "coordinator:reserve:reserved", "sqlite:prepared",
    "coordinator:reserve:reserved", "coordinator:branch_created", "sqlite:branch_created",
    "coordinator:reserve:branch_created", "coordinator:published", "sqlite:draft_pr_created",
    "coordinator:reserve:published", "coordinator:published", "sqlite:draft_pr_created",
  ]);
});
test("database rejection reports bounded upstream HTTP status without exposing response details", async () => {
  for (const status of [404, 400, 500, "404", 200, 600, 404.5, null]) {
    const { env, fetchImpl } = fixture();
    const coordinator = createGitHubActionsFactoryCoordinator({
      env,
      fetchImpl: async (url, options) => {
        if (String(url).startsWith("https://token.actions.githubusercontent.com/")) {
          return fetchImpl(url, options);
        }
        const request = JSON.parse(options.body);
        if (request.action !== "record_publication") return fetchImpl(url, options);
        return {
          ok: false, status: 409,
          json: async () => ({
            error: "factory_database_operation_rejected", status,
            details: "private database details must not be logged",
          }),
        };
      },
    });
    const lease = await coordinator.acquireLease(FACTORY_WORKER_SCOPE);
    const suffix = Number.isInteger(status) && status >= 400 && status <= 599
      ? " (database HTTP " + status + ")" : "";
    await assert.rejects(
      coordinator.recordPublication(lease, "a".repeat(64), "failed"),
      { message: "Factory coordinator record_publication failed: factory_database_operation_rejected" + suffix },
    );
  }
});

test("branch checkpoints cannot regress terminal shared publication states", async () => {
  const base = {
    idempotency_key: "a".repeat(64),
    repository: "X84657465/global-citizen-ai-network",
    base_branch: "main",
    base_sha: "c".repeat(40),
    contract_sha256: "d".repeat(64),
    target_sha256: "e".repeat(64),
    branch: "factory/local-task/github-issue-42",
    patch_sha256: "f".repeat(64),
  };
  for (const status of ["published", "reconciled"]) {
    let sqliteWrites = 0;
    let coordinatorWrites = 0;
    const value = { ...base, state: "branch_created", commit_sha: "b".repeat(40) };
    await assert.rejects(persistFactoryPublicationCheckpoint({
      queue: { recordPublication: () => { sqliteWrites += 1; return value; } },
      coordinator: {
        reservePublication: async () => ({ reserved: true, status, replayed: true }),
        recordPublication: async () => { coordinatorWrites += 1; return true; },
      },
      lease: { fencing_token: 7 }, taskId: "github-issue-42", value, remotePullPresent: true,
    }), /already advanced beyond the branch checkpoint/);
    assert.equal(sqliteWrites, 0);
    assert.equal(coordinatorWrites, 0);
  }
});

test("prepared checkpoint requires valid reservations and remote evidence for terminal publication states", async () => {
  const value = { state: "prepared", idempotency_key: "a".repeat(64) };
  for (const [reservation, accepted, remotePullPresent = false] of [
    [{ reserved: true, status: "reserved", replayed: false }, true],
    [{ reserved: true, status: "reserved", replayed: true }, true],
    [{ reserved: true, status: "branch_created", replayed: true }, true],
    [{ reserved: true, status: "published", replayed: true }, true, true],
    [{ reserved: true, status: "published", replayed: true }, false],
    [{ reserved: true, status: "failed", replayed: true, failure_class: "permanent",
      failure_reason: "The immutable candidate was rejected." }, false],
    [{ reserved: true, status: "reconciled", replayed: true }, true, true],
    [{ reserved: true, status: "reconciled", replayed: true }, false],
    [{ reserved: true, status: "unknown", replayed: true }, false],
    [{ reserved: true, replayed: true }, false],
    [{ reserved: true, status: "reserved" }, false],
    [{ reserved: true, status: "published", replayed: false }, false],
    [{ reserved: false, status: "reserved", replayed: false }, false],
  ]) {
    let writes = 0;
    const run = () => persistFactoryPublicationCheckpoint({
      queue: { recordPublication: () => { writes += 1; return value; } },
      coordinator: { reservePublication: async () => reservation },
      lease: { fencing_token: 7 }, taskId: "task", value, remotePullPresent,
    });
    if (accepted) {
      const actual = await run();
      if (reservation.status === "branch_created" && !remotePullPresent) {
        assert.deepEqual(actual, { ...value, shared_branch_checkpoint: true });
      } else {
        assert.equal(actual, value);
      }
      assert.equal(writes, 1);
    } else {
      await assert.rejects(run());
      assert.equal(writes, 0);
    }
  }
});


test("malformed publication stages are rejected before any shared or local write", async () => {
  const base = {
    state: "prepared", idempotency_key: "a".repeat(64),
    repository: "X84657465/global-citizen-ai-network", base_branch: "main",
    base_sha: "c".repeat(40), contract_sha256: "d".repeat(64),
    target_sha256: "e".repeat(64), branch: "factory/local-task/github-issue-42",
    patch_sha256: "f".repeat(64),
  };
  const commit = "b".repeat(40);
  const draft = { ...base, state: "draft_pr_created", commit_sha: commit,
    pull_request_number: 777, pull_request_url: "https://github.com/X84657465/global-citizen-ai-network/pull/777" };
  for (const value of [
    { ...base, commit_sha: commit },
    { ...base, pull_request_number: 777 },
    { ...base, state: "branch_created", commit_sha: [commit] },
    { ...base, state: "branch_created", commit_sha: commit, pull_request_number: 777 },
    { ...draft, pull_request_url: "https://github.com/other/repo/pull/777" },
    { ...draft, pull_request_url: "https://github.com/X84657465/global-citizen-ai-network/pull/778" },
  ]) {
    const calls = [];
    await assert.rejects(persistFactoryPublicationCheckpoint({
      queue: { recordPublication: () => { calls.push("sqlite"); } },
      coordinator: {
        reservePublication: async () => { calls.push("reserve"); return { reserved: true, status: "reserved", replayed: false }; },
        recordPublication: async () => { calls.push("shared"); return true; },
      },
      lease: { fencing_token: 7 }, taskId: "github-issue-42", value, remotePullPresent: true,
    }), TypeError);
    assert.deepEqual(calls, []);
  }
});


test("V2 Issue reservation shares the worker fence and checks for an existing local intake intent", async () => {
  const calls = [];
  const lease = { acquired: true, scope_key: FACTORY_WORKER_SCOPE, lease_token: "lease-token", fencing_token: 9 };
  const coordinator = {
    async acquireLease(scope, leaseMs) {
      calls.push(["acquire", scope, leaseMs]);
      return lease;
    },
    async assertLease(value) {
      calls.push(["assert", value.fencing_token]);
      return true;
    },
    async getIssueIntakeIntent(value, issueNumber) {
      calls.push(["intent", value.fencing_token, issueNumber]);
      return { reserved: false, replayed: false, payload: null };
    },
    async reserveV2IssueIntent(value, issueNumber, payload) {
      calls.push(["reserve_intent", value.fencing_token, issueNumber, payload]);
      // PostgREST may serialize JSONB keys in canonical order, not JS insertion order.
      return { reserved: true, replayed: false, payload: {
        issue_number: issueNumber, repository: "X84657465/global-citizen-ai-network",
        kind: "v2-issue-reservation", schema_version: 1,
      } };
    },
    async releaseLease(value) {
      calls.push(["release", value.fencing_token]);
      return true;
    },
  };
  const result = await reserveV2IssueWithSharedCoordinator({
    coordinator,
    issueNumber: 42,
    reserve: async () => { calls.push(["reserve"]); return { reserved: true }; },
  });
  assert.deepEqual(result, { reserved: true });
  assert.deepEqual(calls, [
    ["acquire", FACTORY_WORKER_SCOPE, 300_000],
    ["assert", 9],
    ["intent", 9, 42],
    ["reserve_intent", 9, 42, { schema_version: 1, kind: "v2-issue-reservation",
      repository: "X84657465/global-citizen-ai-network", issue_number: 42 }],
    ["assert", 9],
    ["reserve"],
    ["assert", 9],
    ["release", 9],
  ]);
});

test("V2 Issue reservation refuses a locally reserved Issue and always releases its shared lease", async () => {
  let reserveCalls = 0, releaseCalls = 0;
  const lease = { acquired: true, scope_key: FACTORY_WORKER_SCOPE, lease_token: "lease-token", fencing_token: 10 };
  const coordinator = {
    async acquireLease() { return lease; },
    async assertLease() { return true; },
    async getIssueIntakeIntent() {
      return { reserved: true, replayed: true, payload: { task_id: "github-issue-42" } };
    },
    async reserveV2IssueIntent() {
      throw new Error("a local intake reservation must block before a V2 claim is written");
    },
    async releaseLease() { releaseCalls += 1; return true; },
  };
  await assert.rejects(
    reserveV2IssueWithSharedCoordinator({
      coordinator,
      issueNumber: 42,
      reserve: async () => { reserveCalls += 1; },
    }),
    /already has a durable local Factory intake reservation/,
  );
  assert.equal(reserveCalls, 0);
  assert.equal(releaseCalls, 1);
});

test("V2 Issue reservation fails closed on missing coordinator receipts or stale leases", async () => {
  const lease = { acquired: true, scope_key: FACTORY_WORKER_SCOPE, lease_token: "lease-token", fencing_token: 11 };
  for (const scenario of [
    { receipt: null, current: true },
    { receipt: { reserved: false, replayed: true, payload: null }, current: true },
    { receipt: { reserved: false, replayed: false, payload: null }, current: false },
  ]) {
    let reserveCalls = 0, releaseCalls = 0, assertions = 0;
    const coordinator = {
      async acquireLease() { return lease; },
      async assertLease() { assertions += 1; return scenario.current || assertions === 1; },
      async getIssueIntakeIntent() { return scenario.receipt; },
      async reserveV2IssueIntent(_lease, issueNumber, payload) {
        return { reserved: true, replayed: false, payload: {
          schema_version: 1, kind: "v2-issue-reservation",
          repository: "X84657465/global-citizen-ai-network", issue_number: issueNumber,
        } };
      },
      async releaseLease() { releaseCalls += 1; },
    };
    await assert.rejects(reserveV2IssueWithSharedCoordinator({
      coordinator,
      issueNumber: 42,
      reserve: async () => { reserveCalls += 1; },
    }));
    assert.equal(reserveCalls, 0);
    assert.equal(releaseCalls, 1);
  }
});


test("V2 publication reserves before remote writes, checkpoints the branch, then records the Draft PR", async () => {
  const order = [];
  let status = "reserved";
  const identity = { idempotency_key: "a".repeat(64), repository: "X84657465/global-citizen-ai-network",
    base_branch: "main", base_sha: "b".repeat(40), contract_sha256: "c".repeat(64),
    target_sha256: "d".repeat(64), branch: "ai-task/issue-42-abcdef123456", patch_sha256: "e".repeat(64) };
  let lease = null;
  const coordinator = {
    async acquireLease(scope, leaseMs) { order.push("acquire"); assert.equal(scope, FACTORY_WORKER_SCOPE); assert.equal(leaseMs, 600_000);
      lease = { acquired: true, scope_key: scope, lease_token: "token", fencing_token: 11, expires_at: new Date(Date.now()+600_000).toISOString() }; return lease; },
    async renewLease() { return { renewed: true, expires_at: new Date(Date.now()+600_000).toISOString() }; },
    async assertLease(value) { assert.equal(value.fencing_token, 11); return true; },
    async reservePublication(value,key,hash,payload) { order.push("reserve"); assert.equal(value,lease); assert.equal(key,identity.idempotency_key);
      assert.match(hash,/^[a-f0-9]{64}$/); assert.deepEqual(payload,{...identity,state:"prepared"}); return { reserved:true,replayed:status !== "reserved",status,...(status === "reserved" ? {} : {branch_name:identity.branch,commit_sha:"f".repeat(40)}) }; },
    async recordPublication(value,key,next,branch,number,commit,url) { order.push("record:"+next); assert.equal(value,lease); assert.equal(key,identity.idempotency_key);
      if(next==="branch_created"){assert.equal(branch,identity.branch);assert.equal(number,null);assert.equal(commit,"f".repeat(40));assert.equal(url,null);}
      else {assert.equal(next,"published");assert.equal(branch,identity.branch);assert.equal(number,777);assert.equal(commit,"f".repeat(40));assert.equal(url,"https://github.com/X84657465/global-citizen-ai-network/pull/777");}
      status=next;return true; },
    async releaseLease(value){order.push("release");assert.equal(value,lease);return true;},
  };
  const result=await publishV2CandidateWithSharedCoordinator({coordinator,identity,async publish(ctx){
    assert.equal(ctx.reservationStatus,"reserved");assert.equal(ctx.canCreatePullRequest,true);
    order.push("github:branch");await ctx.checkpointBranch({branch:identity.branch,commit_sha:"f".repeat(40)});
    order.push("github:draft-pr");return {state:"draft_pr_created",branch:identity.branch,commit_sha:"f".repeat(40),
      pull_request_number:777,pull_request_url:"https://github.com/X84657465/global-citizen-ai-network/pull/777"};
  }});
  assert.equal(result.state,"draft_pr_created");
  assert.deepEqual(order.filter(x=>["reserve","github:branch","record:branch_created","github:draft-pr","record:published","release"].includes(x)),
    ["reserve","github:branch","record:branch_created","github:draft-pr","record:published","release"]);
});

test("V2 publication replay reconciles a durable published intent without creating a duplicate PR", async () => {
  const calls=[];
  const identity={idempotency_key:"1".repeat(64),repository:"X84657465/global-citizen-ai-network",base_branch:"main",
    base_sha:"2".repeat(40),contract_sha256:"3".repeat(64),target_sha256:"4".repeat(64),
    branch:"ai-task/issue-42-abcdef123456",patch_sha256:"5".repeat(64)};
  const lease={acquired:true,scope_key:FACTORY_WORKER_SCOPE,lease_token:"token",fencing_token:12,expires_at:new Date(Date.now()+600_000).toISOString()};
  const coordinator={
    async acquireLease(){return lease;},async renewLease(){return {renewed:true,expires_at:new Date(Date.now()+600_000).toISOString()};},
    async assertLease(){return true;},async reservePublication(){return {reserved:true,replayed:true,status:"published",branch_name:identity.branch,commit_sha:"6".repeat(40)};},
    async recordPublication(_l,_k,status,branch,number,commit,url){calls.push(status);assert.equal(status,"reconciled");assert.equal(branch,identity.branch);
      assert.equal(number,777);assert.equal(commit,"6".repeat(40));assert.equal(url,"https://github.com/X84657465/global-citizen-ai-network/pull/777");return true;},
    async releaseLease(){calls.push("release");return true;},
  };
  const result=await publishV2CandidateWithSharedCoordinator({coordinator,identity,async publish(ctx){
    assert.equal(ctx.reservationStatus,"published");assert.equal(ctx.canCreatePullRequest,false);
    return {state:"existing_open_pr",branch:identity.branch,commit_sha:"6".repeat(40),pull_request_number:777,
      pull_request_url:"https://github.com/X84657465/global-citizen-ai-network/pull/777"};
  }});
  assert.equal(result.state,"existing_open_pr");assert.deepEqual(calls,["reconciled","release"]);
});

test("V2 publication interruption after branch checkpoint releases the lease but leaves intent resumable", async () => {
  const calls=[];
  const identity={idempotency_key:"7".repeat(64),repository:"X84657465/global-citizen-ai-network",base_branch:"main",
    base_sha:"8".repeat(40),contract_sha256:"9".repeat(64),target_sha256:"a".repeat(64),
    branch:"ai-task/issue-42-abcdef123456",patch_sha256:"b".repeat(64)};
  const lease={acquired:true,scope_key:FACTORY_WORKER_SCOPE,lease_token:"token",fencing_token:13,expires_at:new Date(Date.now()+600_000).toISOString()};
  let status="reserved";
  const coordinator={async acquireLease(){return lease;},async renewLease(){return {renewed:true,expires_at:new Date(Date.now()+600_000).toISOString()};},
    async assertLease(){return true;},async reservePublication(){return {reserved:true,replayed:false,status};},
    async recordPublication(_l,_k,next){status=next;calls.push(next);return true;},async releaseLease(){calls.push("release");return true;}};
  await assert.rejects(publishV2CandidateWithSharedCoordinator({coordinator,identity,async publish({checkpointBranch}) {
    await checkpointBranch({branch:identity.branch,commit_sha:"c".repeat(40)});throw new Error("simulated interruption after branch creation");
  }}),/simulated interruption/);
  assert.equal(status,"branch_created");assert.deepEqual(calls,["branch_created","release"]);
});

test("V2 superseded publication replay reconciles only an existing different-branch PR without writes", async () => {
  const identity = { idempotency_key: "c".repeat(64), repository: "X84657465/global-citizen-ai-network",
    base_branch: "main", base_sha: "d".repeat(40), contract_sha256: "e".repeat(64),
    target_sha256: "f".repeat(64), branch: "ai-task/issue-42-abcdef123456", patch_sha256: "0".repeat(64) };
  const lease = { acquired: true, scope_key: FACTORY_WORKER_SCOPE, lease_token: "token",
    fencing_token: 31, expires_at: new Date(Date.now() + 600_000).toISOString() };
  const calls = [];
  const coordinator = {
    async acquireLease() { calls.push("acquire"); return lease; },
    async renewLease() { throw new Error("must not renew"); },
    async assertLease() { calls.push("assert"); return true; },
    async reservePublication() { calls.push("reserve"); return { reserved: true, replayed: true, status: "failed",
      failure_class: "superseded", failure_reason: "A different open task PR owns this Issue." }; },
    async recordPublication() { calls.push("record"); throw new Error("must not write"); },
    async releaseLease() { calls.push("release"); return true; },
  };
  const expected = { schema_version: 1, state: "existing_open_pr", repository: identity.repository,
    issue_number: 42, pull_request_number: 777, pull_request_url: "https://github.com/" + identity.repository + "/pull/777",
    existing_branch: "ai-task/issue-42-123456abcdef", expected_branch: identity.branch,
    different_candidate_branch: true, no_duplicate_created: true, ci_dispatch_skipped: true };
  const result = await publishV2CandidateWithSharedCoordinator({ coordinator, identity,
    async publish(context) {
      assert.equal(context.reservationStatus, "failed");
      assert.equal(context.readOnlyReplay, true);
      assert.equal(context.canCreatePullRequest, false);
      assert.equal(context.reservation.failure_class, "superseded");
      return expected;
    },
  });
  assert.deepEqual(result, expected);
  assert.equal(calls.includes("record"), false);
  assert.equal(calls.at(-1), "release");
});

test("V2 superseded replay fails closed when no exact different-branch PR is reconciled", async () => {
  const identity = { idempotency_key: "1".repeat(64), repository: "X84657465/global-citizen-ai-network",
    base_branch: "main", base_sha: "2".repeat(40), contract_sha256: "3".repeat(64),
    target_sha256: "4".repeat(64), branch: "ai-task/issue-42-abcdef123456", patch_sha256: "5".repeat(64) };
  const calls = [];
  const coordinator = {
    async acquireLease() { return { acquired: true, scope_key: FACTORY_WORKER_SCOPE, lease_token: "token",
      fencing_token: 32, expires_at: new Date(Date.now() + 600_000).toISOString() }; },
    async renewLease() { throw new Error("must not renew"); },
    async assertLease() { return true; },
    async reservePublication() { return { reserved: true, replayed: true, status: "failed",
      failure_class: "superseded", failure_reason: "A different open task PR owns this Issue." }; },
    async recordPublication() { calls.push("record"); throw new Error("must not write"); },
    async releaseLease() { calls.push("release"); return true; },
  };
  await assert.rejects(publishV2CandidateWithSharedCoordinator({ coordinator, identity,
    async publish(context) {
      assert.equal(context.readOnlyReplay, true);
      return { state: "no_pr", different_candidate_branch: false };
    },
  }), /could not verify the exact existing different-branch PR/);
  assert.deepEqual(calls, ["release"]);
});

test("V2 publication rejects terminal failed reservations and releases the shared lease", async () => {
  const calls=[];
  const identity={idempotency_key:"d".repeat(64),repository:"X84657465/global-citizen-ai-network",base_branch:"main",
    base_sha:"e".repeat(40),contract_sha256:"f".repeat(64),target_sha256:"0".repeat(64),
    branch:"ai-task/issue-42-abcdef123456",patch_sha256:"1".repeat(64)};
  const coordinator={async acquireLease(){return {acquired:true,scope_key:FACTORY_WORKER_SCOPE,lease_token:"token",fencing_token:14,expires_at:new Date(Date.now()+600_000).toISOString()};},
    async renewLease(){throw new Error("must not renew");},async assertLease(){return true;},
    async reservePublication(){return {reserved:true,replayed:true,status:"failed",
      failure_class:"permanent",failure_reason:"The immutable candidate was rejected."};},async recordPublication(){throw new Error("must not record");},
    async releaseLease(){calls.push("release");return true;}};
  await assert.rejects(publishV2CandidateWithSharedCoordinator({coordinator,identity,async publish(){throw new Error("must not publish");}}),/durably failed \(permanent\)/);
  assert.deepEqual(calls,["release"]);
});


test("V2 publication replay requires and forwards the immutable branch checkpoint identity", async () => {
  const identity = { idempotency_key: "2".repeat(64), repository: "X84657465/global-citizen-ai-network",
    base_branch: "main", base_sha: "3".repeat(40), contract_sha256: "4".repeat(64),
    target_sha256: "5".repeat(64), branch: "ai-task/issue-42-abcdef123456", patch_sha256: "6".repeat(64) };
  const recordedSha = "7".repeat(40);
  const lease = { acquired: true, scope_key: FACTORY_WORKER_SCOPE, lease_token: "token",
    fencing_token: 21, expires_at: new Date(Date.now() + 600_000).toISOString() };
  const makeCoordinator = (reservation) => ({
    async acquireLease() { return lease; },
    async renewLease() { return { renewed: true, expires_at: new Date(Date.now() + 600_000).toISOString() }; },
    async assertLease() { return true; },
    async reservePublication() { return reservation; },
    async recordPublication() { return true; },
    async releaseLease() { return true; },
  });
  let received;
  await publishV2CandidateWithSharedCoordinator({
    coordinator: makeCoordinator({ reserved: true, replayed: true, status: "branch_created",
      branch_name: identity.branch, commit_sha: recordedSha }),
    identity,
    async publish(context) {
      received = context.reservation;
      return { state: "existing_open_pr", branch: identity.branch, commit_sha: recordedSha,
        pull_request_number: 777, pull_request_url: "https://github.com/X84657465/global-citizen-ai-network/pull/777" };
    },
  });
  assert.equal(received.commit_sha, recordedSha);
  assert.equal(received.branch_name, identity.branch);

  await assert.rejects(publishV2CandidateWithSharedCoordinator({
    coordinator: makeCoordinator({ reserved: true, replayed: true, status: "branch_created" }),
    identity,
    async publish() { throw new Error("must not publish without the checkpoint identity"); },
  }), /immutable publication branch identity/);
});


test("V2 Issue reservation does not repeat GitHub writes when the durable claim is replayed", async () => {
  const lease = { acquired: true, scope_key: FACTORY_WORKER_SCOPE, lease_token: "lease-token", fencing_token: 41 };
  let reserveCalls = 0;
  let releaseCalls = 0;
  const coordinator = {
    async acquireLease() { return lease; },
    async assertLease() { return true; },
    async getIssueIntakeIntent() { return { reserved: false, replayed: false, payload: null }; },
    async reserveV2IssueIntent(_lease, issueNumber) {
      return { reserved: true, replayed: true, payload: {
        schema_version: 1, kind: "v2-issue-reservation",
        repository: "X84657465/global-citizen-ai-network", issue_number: issueNumber,
      } };
    },
    async releaseLease() { releaseCalls += 1; return true; },
  };

  await assert.rejects(reserveV2IssueWithSharedCoordinator({
    coordinator,
    issueNumber: 42,
    reserve: async () => { reserveCalls += 1; },
  }), /already exists; refusing to repeat GitHub state mutation without read-only reconciliation/);

  assert.equal(reserveCalls, 0);
  assert.equal(releaseCalls, 1);
});
