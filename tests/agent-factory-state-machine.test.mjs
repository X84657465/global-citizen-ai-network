import test from "node:test";
import assert from "node:assert/strict";
import {
  createInitialFactoryState, reserveTask, transitionTask, recordTaskFailure,
  recordSystemFailure, recordTaskSuccess, recordSystemSuccess,
  recoverExpiredLease, requeueTask, recordCandidateFailure, recordCandidateStarted, isSystemCooldownActive, validateFactoryState, getTaskRetryAt,
  normalizeLegacyRetryTimestamps, recoverQuarantinedTask,
} from "../lib/agent-factory-state-machine.mjs";

const metadata = (overrides = {}) => ({
  issue_number: 42, lease_id: "lease-00000042", lease_owner: "DESKTOP-S2S4BM9",
  workflow_run_id: "run-123456", run_attempt: 1, base_sha: "a".repeat(40), ...overrides,
});
const event = (suffix) => "workflow-run-123456-" + suffix;

const move = (state, issueNumber, nextStatus, details = {}, now = Date.now()) =>
  transitionTask(state, issueNumber, state.active_task?.lease_id, nextStatus, details, now);

const failTask = (state, issueNumber, eventKey, errorCode, summary, now = Date.now()) =>
  recordTaskFailure(state, issueNumber, state.active_task?.lease_id, eventKey, errorCode, summary, now);

const startCandidate = (state, issueNumber, evidence, now = Date.now()) =>
  recordCandidateStarted(state, issueNumber,
    "ci-start-" + evidence.ci_run_id + "-attempt-" + evidence.ci_run_attempt +
      "-issue-" + issueNumber + "-sha-" + evidence.head_sha.slice(0, 12),
    { ...evidence, head_ref: evidence.head_ref ?? ("ai-task/issue-" + issueNumber + "-abcdef123456") },
    now,
  ).state;

test("creates a valid versioned empty state", () => {
  const state = createInitialFactoryState(1000);
  assert.equal(state.schema_version, 3);
  assert.equal(state.state_version, 0);
  assert.equal(validateFactoryState(state), true);
});

test("validates workflow identity and base revision across the active lease and task record", () => {
  const reserved = reserveTask(createInitialFactoryState(1000), metadata(), 2000);
  const corruptions = [
    ["missing workflow run ID", state => { state.active_task.workflow_run_id = ""; }],
    ["invalid workflow attempt", state => { state.active_task.run_attempt = 0; }],
    ["invalid base SHA", state => { state.active_task.base_sha = "not-a-sha"; }],
    ["missing idempotency key", state => { state.active_task.idempotency_key = ""; }],
    ["mismatched task workflow ID", state => { state.tasks["42"].workflow_run_id = "different-run"; }],
    ["mismatched task attempt", state => { state.tasks["42"].run_attempt = 2; }],
    ["mismatched task base SHA", state => { state.tasks["42"].base_sha = "b".repeat(40); }],
  ];

  for (const [label, corrupt] of corruptions) {
    const invalid = JSON.parse(JSON.stringify(reserved));
    corrupt(invalid);
    assert.throws(() => validateFactoryState(invalid), /Active task lease is invalid/, label);
  }
});

test("rejects invalid system breaker counters and timestamps", () => {
  const invalidCounter = createInitialFactoryState(1000);
  invalidCounter.system.consecutive_failures = -1;
  assert.throws(() => validateFactoryState(invalidCounter), /system breaker state/);

  const invalidCooldown = createInitialFactoryState(1000);
  invalidCooldown.system.cooldown_until = "not-a-date";
  assert.throws(() => validateFactoryState(invalidCooldown), /system breaker state/);

  const invalidUpdatedAt = createInitialFactoryState(1000);
  invalidUpdatedAt.updated_at = "not-a-date";
  assert.throws(() => validateFactoryState(invalidUpdatedAt), /update timestamp/);
});

test("persists a bounded provider rate-limit deadline without weakening the default breaker cooldown", () => {
  const initial = createInitialFactoryState(1_000);
  const first = recordSystemFailure(initial, "rate-limit-1", "API_RATE_LIMIT", "provider asked us to wait", 1_000, new Date(3_600_000).toISOString());
  assert.equal(first.state.system.cooldown_until, new Date(3_600_000).toISOString());

  const capped = recordSystemFailure(first.state, "rate-limit-2", "API_RATE_LIMIT", "provider deadline exceeds policy", 2_000, new Date(90_000_000).toISOString());
  assert.equal(Date.parse(capped.state.system.cooldown_until), 2_000 + 24 * 60 * 60 * 1000);

  assert.throws(
    () => recordSystemFailure(capped.state, "rate-limit-3", "API_RATE_LIMIT", "malformed deadline", 3_000, "not-a-date"),
    /valid future timestamp/,
  );
  assert.throws(
    () => recordSystemFailure(capped.state, "rate-limit-4", "API_RATE_LIMIT", "expired deadline", 3_000, new Date(2_000).toISOString()),
    /valid future timestamp/,
  );
});

test("keeps the default breaker floor when the provider deadline is shorter on the threshold failure", () => {
  let state = createInitialFactoryState(1_000);
  state = recordSystemFailure(
    state, "short-provider-1", "API_RATE_LIMIT", "short provider wait", 1_000,
    new Date(1_000 + 5 * 60 * 1000).toISOString(),
  ).state;
  state = recordSystemFailure(
    state, "short-provider-2", "API_RATE_LIMIT", "short provider wait", 2_000,
    new Date(2_000 + 5 * 60 * 1000).toISOString(),
  ).state;
  const result = recordSystemFailure(
    state, "short-provider-3", "API_RATE_LIMIT", "short provider wait", 3_000,
    new Date(3_000 + 5 * 60 * 1000).toISOString(),
  );

  assert.equal(result.state.system.consecutive_failures, 3);
  assert.equal(result.state.system.cooldown_until, new Date(3_000 + 15 * 60 * 1000).toISOString());
  assert.equal(result.cooldown_active, true);
});

test("never shortens an existing provider cooldown when a later deadline or generic breaker is shorter", () => {
  const initial = createInitialFactoryState(1_000);
  const existingUntil = new Date(1_000 + 3 * 60 * 60 * 1000).toISOString();
  const first = recordSystemFailure(
    initial, "provider-long-1", "API_RATE_LIMIT", "long provider cooldown", 1_000, existingUntil,
  );
  assert.equal(first.state.system.cooldown_until, existingUntil);

  const shorterProvider = recordSystemFailure(
    first.state, "provider-short-2", "API_RATE_LIMIT", "shorter provider deadline", 2_000,
    new Date(2_000 + 60 * 60 * 1000).toISOString(),
  );
  assert.equal(shorterProvider.state.system.cooldown_until, existingUntil);

  const genericOne = recordSystemFailure(
    shorterProvider.state, "generic-short-3", "SYSTEM_FAILURE", "ordinary failure", 3_000,
  );
  const genericTwo = recordSystemFailure(
    genericOne.state, "generic-short-4", "SYSTEM_FAILURE", "ordinary failure", 4_000,
  );
  assert.equal(genericTwo.state.system.cooldown_until, existingUntil);
});

test("reports an expired historical cooldown as inactive after a new system failure", () => {
  const initial = createInitialFactoryState(1_000);
  initial.system.cooldown_until = new Date(2_000).toISOString();

  const result = recordSystemFailure(
    initial,
    "expired-cooldown-followup",
    "SYSTEM_FAILURE",
    "ordinary failure after cooldown expiry",
    3_000,
  );

  assert.equal(result.state.system.cooldown_until, new Date(2_000).toISOString());
  assert.equal(result.cooldown_active, false);
  assert.equal(isSystemCooldownActive(result.state, 3_000), false);
});

test("keeps task-scoped failures isolated from provider system cooldown", () => {
  const state = createInitialFactoryState(1_000);
  const reserved = reserveTask(state, metadata(), 1_000);
  const failed = recordTaskFailure(reserved, 42, reserved.active_task.lease_id, "task-failure-rate-limit", "TASK_FAILURE", "candidate failed", 2_000);
  assert.equal(failed.state.system.cooldown_until, null);
  assert.equal(failed.state.system.consecutive_failures, 0);
});

test("rejects duplicate, malformed, or oversized processed-event histories", () => {
  const duplicate = createInitialFactoryState(1000);
  duplicate.processed_events = ["workflow-event-1", "workflow-event-1"];
  assert.throws(() => validateFactoryState(duplicate), /Processed event history/);

  const malformed = createInitialFactoryState(1000);
  malformed.processed_events = ["short"];
  assert.throws(() => validateFactoryState(malformed), /Processed event history/);

  const oversized = createInitialFactoryState(1000);
  oversized.processed_events = Array.from({ length: 501 }, (_, index) => "workflow-event-" + index);
  assert.throws(() => validateFactoryState(oversized), /Processed event history/);
});

test("preserves old idempotency keys and fails closed at the processed-event ledger capacity", () => {
  const state = createInitialFactoryState(1000);
  state.processed_events = Array.from(
    { length: 500 },
    (_, index) => "workflow-event-" + String(index).padStart(4, "0"),
  );
  state.system.consecutive_failures = 1;
  assert.equal(validateFactoryState(state), true);

  const replay = recordSystemFailure(
    state,
    "workflow-event-0000",
    "REPLAYED_OLD_EVENT",
    "must remain a duplicate after the ledger reaches capacity",
    2000,
  );
  assert.equal(replay.duplicate, true);
  assert.equal(replay.state, state);
  assert.equal(replay.state.system.consecutive_failures, 1);
  assert.equal(replay.state.state_version, 0);

  assert.throws(
    () => recordSystemFailure(
      state,
      "workflow-event-new-0001",
      "NEW_EVENT",
      "must fail closed instead of evicting an old idempotency key",
      3000,
    ),
    /ledger capacity reached; refusing to evict idempotency keys/,
  );
  assert.equal(state.processed_events.length, 500);
  assert.equal(state.system.consecutive_failures, 1);
  assert.equal(state.state_version, 0);
});

test("rejects inconsistent quarantine flags and orphaned active leases", () => {
  const quarantined = createInitialFactoryState(1000);
  quarantined.tasks["42"] = {
    status: "quarantined", attempts: 3, failures: 3, candidate_failures: 0,
    quarantined: false, next_attempt_at: null, last_error: null, last_success_at: null,
  };
  assert.throws(() => validateFactoryState(quarantined), /Task state record/);

  const orphaned = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  orphaned.tasks["42"].lease_id = "different-lease";
  assert.throws(() => validateFactoryState(orphaned), /Active task lease/);
});

test("rejects orphaned and duplicate lease-bound task states", () => {
  const reserved = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  const orphaned = structuredClone(reserved);
  orphaned.active_task = null;
  assert.throws(
    () => validateFactoryState(orphaned),
    /lease-bound task exists without the single active worker lease/,
  );

  const duplicate = structuredClone(reserved);
  duplicate.tasks["43"] = {
    ...structuredClone(duplicate.tasks["42"]),
    lease_id: "lease-00000043",
    workflow_run_id: "run-654321",
    status: "preparing",
  };
  assert.throws(
    () => validateFactoryState(duplicate),
    /Active task lease is invalid or inconsistent/,
  );
});

test("reserves only one task and records an expiring lease", () => {
  const first = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  assert.equal(first.active_task.issue_number, 42);
  assert.equal(first.active_task.state, "reserved");
  assert.equal(Date.parse(first.active_task.lease_expires_at), 1000 + 90 * 60 * 1000);
  assert.throws(() => reserveTask(first, metadata({ issue_number: 43 })), /already owns/);
});

test("reservation replay must match the complete immutable lease identity", () => {
  const initial = createInitialFactoryState(1000);
  const input = metadata({ idempotency_key: "factory-event-42" });
  const reserved = reserveTask(initial, input, 2000);

  assert.equal(reserveTask(reserved, input, 3000), reserved);
  assert.throws(
    () => reserveTask(reserved, metadata({
      idempotency_key: "factory-event-42", lease_owner: "OTHER-RUNNER",
    }), 3000),
    /already owns the factory lease/,
  );
  assert.throws(
    () => reserveTask(reserved, metadata({
      idempotency_key: "different-event-key",
    }), 3000),
    /already owns the factory lease/,
  );
});

test("rejects oversized or blank lease identity fields", () => {
  const initial = createInitialFactoryState(1000);
  const valid = metadata();

  for (const patch of [
    { lease_id: "x".repeat(201) },
    { lease_owner: "x".repeat(201) },
    { workflow_run_id: "x".repeat(101) },
    { idempotency_key: "x".repeat(201) },
    { lease_owner: "   " },
    { idempotency_key: "   " },
  ]) {
    assert.throws(
      () => reserveTask(initial, { ...valid, ...patch }, 2000),
      /invalid|incomplete/i,
    );
  }
});

test("rejects incomplete reservation metadata", () => {
  assert.throws(() => reserveTask(createInitialFactoryState(), { issue_number: 42 }), /metadata is incomplete/);
});

test("enforces legal state transitions and releases terminal leases", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  assert.throws(() => move(state, 42, "publishing"), /Illegal task state transition/);
  state = move(state, 42, "preparing", {}, 2000);
  state = move(state, 42, "planning", {}, 3000);
  state = move(state, 42, "patching", {}, 4000);
  state = move(state, 42, "sandbox_testing", {}, 5000);
  state = move(state, 42, "publishing", {}, 6000);
  state = move(state, 42, "draft_pr_created", { head_sha: "b".repeat(40), pull_request_number: 99 }, 7000);
  state = move(state, 42, "awaiting_ci", {}, 8000);
  assert.equal(state.active_task, null);
  assert.equal(state.tasks["42"].status, "awaiting_ci");
  assert.equal(state.tasks["42"].head_sha, "b".repeat(40));
});

test("awaiting_ci transition atomically records the exact draft recovery dispatch reservation", () => {
  const leaseId = "lease-draft-recovery";
  let state = reserveTask(createInitialFactoryState(1000), metadata({lease_id:leaseId}), 1000);
  for (const [next, at] of [
    ["preparing", 1100], ["planning", 1200], ["patching", 1300],
    ["sandbox_testing", 1400], ["publishing", 1500],
    ["draft_pr_created", 1600],
  ]) {
    state = move(state, 42, next,
      next === "draft_pr_created" ? {head_sha:"b".repeat(40),pull_request_number:88} : {}, at);
  }
  const version = state.state_version;
  const reservation = {run_id:"900001",run_attempt:2,base_sha:"c".repeat(40)};
  state = move(state, 42, "awaiting_ci", {dispatch_reservation:reservation}, 1700);
  assert.equal(state.state_version, version + 1,
    "the state transition and exact dispatch reservation must be one durable mutation");
  assert.equal(state.tasks["42"].candidate_dispatch_retry_at, new Date(1700).toISOString());
  assert.deepEqual(state.tasks["42"].candidate_dispatch_retry_run, reservation);
  assert.equal(state.tasks["42"].status, "awaiting_ci");
  assert.equal(state.active_task, null);

  let invalid = reserveTask(createInitialFactoryState(1000), metadata({lease_id:leaseId}), 1000);
  for (const [next, at] of [
    ["preparing", 1100], ["planning", 1200], ["patching", 1300],
    ["sandbox_testing", 1400], ["publishing", 1500],
    ["draft_pr_created", 1600],
  ]) {
    invalid = move(invalid, 42, next,
      next === "draft_pr_created" ? {head_sha:"b".repeat(40),pull_request_number:88} : {}, at);
  }
  assert.throws(() => move(invalid, 42, "awaiting_ci", {
    dispatch_reservation:{run_id:"invalid",run_attempt:2,base_sha:"c".repeat(40)},
  }, 1700), /Candidate publication metadata/);
});

test("counts each task failure event once and quarantines after three distinct attempts", () => {
  let state = createInitialFactoryState(1000);
  state = reserveTask(state, metadata(), 1500);
  let result = failTask(state, 42, event("1"), "PATCH_INVALID", "bad json", 2000);
  state = result.state;
  assert.equal(result.duplicate, false);
  result = failTask(state, 42, event("1"), "PATCH_INVALID", "duplicate event", 3000);
  assert.equal(result.duplicate, true);
  assert.equal(result.state.tasks["42"].failures, 1);
  state = requeueTask(state, 42, 62_000);
  state = reserveTask(state, metadata({ lease_id: "lease-attempt-2", workflow_run_id: "run-123457" }), 62_000);
  state = failTask(state, 42, event("2"), "PATCH_INVALID", "bad json", 63_000).state;
  state = requeueTask(state, 42, 183_000);
  state = reserveTask(state, metadata({ lease_id: "lease-attempt-3", workflow_run_id: "run-123458" }), 183_000);
  result = failTask(state, 42, event("3"), "PATCH_INVALID", "bad json", 184_000);
  assert.equal(result.quarantined, true);
  assert.equal(result.state.tasks["42"].quarantined, true);
});

test("task failures do not increment the global system breaker", () => {
  let state = createInitialFactoryState(1000);
  state = reserveTask(state, metadata(), 1500);
  state = failTask(state, 42, event("task"), "TEST_FAILURE", "assertion failed", 2000).state;
  assert.equal(state.system.consecutive_failures, 0);
  assert.equal(isSystemCooldownActive(state, 2000), false);
});

test("system failures release the lease and open a 15-minute cooldown after three unique events", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = recordSystemFailure(state, event("sys-1"), "DOCKER_UNAVAILABLE", "daemon offline", 2000).state;
  state = recordSystemFailure(state, event("sys-2"), "DOCKER_UNAVAILABLE", "daemon offline", 3000).state;
  const result = recordSystemFailure(state, event("sys-3"), "DOCKER_UNAVAILABLE", "daemon offline", 4000);
  assert.equal(result.state.active_task, null);
  assert.equal(result.state.system.consecutive_failures, 3);
  assert.equal(Date.parse(result.state.system.cooldown_until), 4000 + 15 * 60 * 1000);
  assert.equal(isSystemCooldownActive(result.state, 4001), true);
});

test("task success clears only that task retry record", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = failTask(state, 42, event("fail"), "PATCH_INVALID", "bad", 2000).state;
  state = requeueTask(state, 42, 62_000);
  state = reserveTask(state, metadata({ lease_id: "lease-retry-000042", workflow_run_id: "run-123457" }), 62_000);
  state = move(state, 42, "preparing", {}, 62_100);
  state = move(state, 42, "planning", {}, 62_200);
  state = move(state, 42, "patching", {}, 62_300);
  state = move(state, 42, "sandbox_testing", {}, 62_400);
  state = move(state, 42, "publishing", {}, 62_500);
  state = move(state, 42, "draft_pr_created", { head_sha: "c".repeat(40), pull_request_number: 99 }, 62_600);
  state = move(state, 42, "awaiting_ci", {}, 62_700);
  const evidence = { head_sha: "c".repeat(40), pull_request_number: 99, ci_conclusion: "success", ci_run_id: "ci-123", ci_run_attempt: 1 };
  state = startCandidate(state, 42, evidence, 62_800);
  state.system.consecutive_failures = 2;
  const result = recordTaskSuccess(state, 42, event("success"), evidence, 63_000);
  assert.equal(result.state.tasks["42"].failures, 0);
  assert.equal(result.state.tasks["42"].status, "completed");
  assert.equal(result.state.tasks["42"].candidate_status, "success");
  assert.equal(result.state.system.consecutive_failures, 2);
});

test("system success clears system cooldown without erasing task failures", () => {
  let state = createInitialFactoryState(1000);
  state = reserveTask(state, metadata(), 1500);
  state = failTask(state, 42, event("task-fail"), "PATCH_INVALID", "bad", 2000).state;
  state = recordSystemFailure(state, event("sys-fail"), "OLLAMA_OFFLINE", "offline", 3000).state;
  assert.equal(state.system.last_failure_at, new Date(3000).toISOString());
  const result = recordSystemSuccess(state, event("sys-success"), 4000, 3000);
  assert.equal(result.state.system.consecutive_failures, 0);
  assert.equal(result.state.tasks["42"].failures, 1);
});

test("system success refuses evidence completed before the latest system failure", () => {
  let state = createInitialFactoryState(1000);
  state = recordSystemFailure(state, event("sys-fail-before-ci"), "RUNNER_UNAVAILABLE", "runner offline", 5000).state;
  const result = recordSystemSuccess(state, event("stale-system-success"), 7000, 4000);
  assert.equal(result.stale, true);
  assert.equal(result.state, state);
  assert.equal(result.state.system.consecutive_failures, 1);
  assert.equal(result.state.system.last_failure_at, new Date(5000).toISOString());
});

test("expired lease is recovered only after workflow is confirmed stopped", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata({ lease_ms: 60_000 }), 1000);
  let result = recoverExpiredLease(state, { workflow_still_running: true, event_key: event("recover") }, 61_200);
  assert.equal(result.recovered, false);
  assert.equal(result.reason, "workflow_may_still_be_running");
  result = recoverExpiredLease(state, { workflow_still_running: false, event_key: event("recover") }, 61_200);
  assert.equal(result.recovered, true);
  assert.equal(result.state.active_task, null);
});

test("expired lease recovery is idempotent and activates the system cooldown at the failure threshold", () => {
  let state = createInitialFactoryState(1000);
  state = recordSystemFailure(state, event("system-before-recovery-1"), "OLLAMA_OFFLINE", "offline", 2000).state;
  state = recordSystemFailure(state, event("system-before-recovery-2"), "DOCKER_UNAVAILABLE", "docker unavailable", 3000).state;
  state = reserveTask(state, metadata({ lease_ms: 60_000 }), 4000);

  const recoveredAt = 65_000;
  const eventKey = event("threshold-lease-recovery");
  const result = recoverExpiredLease(state, {
    workflow_still_running: false,
    event_key: eventKey,
  }, recoveredAt);

  assert.equal(result.recovered, true);
  assert.equal(result.state.active_task, null);
  assert.equal(result.state.tasks["42"].status, "queued");
  assert.equal(result.state.system.consecutive_failures, 3);
  assert.equal(result.state.system.last_error_code, "WORKER_LEASE_EXPIRED");
  assert.equal(result.state.system.cooldown_until, new Date(recoveredAt + 15 * 60 * 1000).toISOString());
  assert.equal(isSystemCooldownActive(result.state, recoveredAt), true);

  // Replaying the same recovery after a controller restart cannot mutate state.
  const replay = recoverExpiredLease(result.state, {
    workflow_still_running: false,
    event_key: eventKey,
  }, recoveredAt + 1000);
  assert.equal(replay.recovered, false);
  assert.equal(replay.state, result.state);
  assert.equal(replay.state.state_version, result.state.state_version);
  assert.equal(replay.state.system.consecutive_failures, 3);
});

test("rejects duplicate or missing event keys", () => {
  const state = createInitialFactoryState(1000);
  assert.throws(() => recordSystemFailure(state, "short", "ERR", "bad", 2000), /event key/);
  const first = recordSystemFailure(state, event("one"), "ERR", "bad", 2000);
  const second = recordSystemFailure(first.state, event("one"), "ERR", "bad", 3000);
  assert.equal(second.duplicate, true);
  assert.equal(second.state.state_version, first.state.state_version);
});
test("task retry cannot start candidate CI before requeue and a new worker publishing lifecycle", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = failTask(state, 42, event("retry"), "PATCH_INVALID", "invalid manifest", 2000).state;
  assert.equal(state.tasks["42"].status, "retry_wait");
  const evidence = {
    head_sha: "d".repeat(40), pull_request_number: 77,
    ci_conclusion: "success", ci_run_id: "ci-retry", ci_run_attempt: 1,
  };
  assert.throws(() => startCandidate(state, 42, evidence, 3000),
    /published task awaiting CI after a completed worker lease/);
  assert.throws(() => reserveTask(state, metadata({ lease_id: "lease-retry-000042", workflow_run_id: "run-123457" }), 3000), /not currently queued/);
  assert.throws(() => requeueTask(state, 42, 60_000), /backoff has not elapsed/);
  state = requeueTask(state, 42, 62_000);
  assert.equal(state.tasks["42"].status, "queued");
  assert.throws(() => startCandidate(state, 42, evidence, 62_500),
    /published task awaiting CI after a completed worker lease/);
  state = reserveTask(state, metadata({ lease_id: "lease-retry-000042", workflow_run_id: "run-123457" }), 63_000);
  assert.equal(state.active_task.attempt, 2);
  state = move(state, 42, "preparing", {}, 63_100);
  state = move(state, 42, "planning", {}, 63_200);
  state = move(state, 42, "patching", {}, 63_300);
  state = move(state, 42, "sandbox_testing", {}, 63_400);
  state = move(state, 42, "publishing", {}, 63_500);
  state = move(state, 42, "draft_pr_created", { head_sha: evidence.head_sha, pull_request_number: 77 }, 63_600);
  state = move(state, 42, "awaiting_ci", {}, 63_700);
  state = startCandidate(state, 42, evidence, 63_800);
  assert.equal(state.tasks["42"].ci_run_id, "ci-retry");
});
test("task success cannot clear a quarantine without owning the active lease", () => {
  let state = createInitialFactoryState(1000);
  state = reserveTask(state, metadata(), 1500);
  state = failTask(state, 42, event("q1"), "PATCH_INVALID", "bad", 2000).state;
  state = requeueTask(state, 42, 62_000);
  state = reserveTask(state, metadata({ lease_id: "lease-q2", workflow_run_id: "run-q2" }), 62_000);
  state = failTask(state, 42, event("q2"), "PATCH_INVALID", "bad", 63_000).state;
  state = requeueTask(state, 42, 183_000);
  state = reserveTask(state, metadata({ lease_id: "lease-q3", workflow_run_id: "run-q3" }), 183_000);
  state = failTask(state, 42, event("q3"), "PATCH_INVALID", "bad", 184_000).state;
  assert.throws(() => recordTaskSuccess(state, 42, event("fake-success"), {}, 5000), /exact candidate SHA, PR, CI run ID/);
  assert.equal(state.tasks["42"].quarantined, true);
});
test("candidate-start rejects blank or oversized CI run IDs and invalid branch identity metadata", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "b".repeat(40), pull_request_number: 89,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);

  const evidence = {
    head_sha: "b".repeat(40), pull_request_number: 89,
    ci_conclusion: "success", ci_run_id: "ci-889", ci_run_attempt: 1,
    head_ref: "ai-task/issue-42-abcdef123456",
  };
  for (const patch of [
    { ci_run_id: "   " },
    { ci_run_id: "x".repeat(101) },
    { head_ref: " ai-task/issue-42-abcdef123456" },
    { head_ref: "ai-task/issue-42-abcdef12345" },
    { head_ref: "ai-task/issue-42-abcdef12345g" },
    { head_ref: "ai-task/issue-42-abcdef123456" + String.fromCharCode(10) + "malicious" },
    { head_ref: "ai-task/issue-43-abcdef123456" },
    { head_ref: "ai-task/issue-42-" + "x".repeat(240) },
  ]) {
    assert.throws(
      () => startCandidate(state, 42, { ...evidence, ...patch }, 1800),
      /Candidate start requires an exact task branch/,
    );
    assert.equal(state.tasks["42"].status, "awaiting_ci");
    assert.equal(state.state_version > 0, true);
  }
});

test("candidate CI failure is recorded separately from worker task retries", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", { head_sha: "d".repeat(40), pull_request_number: 77 }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);
  const evidence = { head_sha: "d".repeat(40), pull_request_number: 77, ci_conclusion: "failure", ci_run_id: "ci-456", ci_run_attempt: 1 };
  state = startCandidate(state, 42, evidence, 1750);
  assert.throws(() => recordCandidateFailure(state, 42, event("wrong-sha"), { ...evidence, head_sha: "e".repeat(40) }, "stale run", 1800), /exact candidate SHA, PR, CI run ID/);
  const result = recordCandidateFailure(state, 42, event("candidate-fail"), evidence, "lint failed", 1900);
  assert.equal(result.state.tasks["42"].status, "candidate_rejected");
  assert.equal(result.state.tasks["42"].failures, 0);
  assert.equal(result.state.active_task, null);
});

test("candidate CI retries require backoff, a new worker lease, and the publishing lifecycle", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "f".repeat(40), pull_request_number: 78,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);
  const firstEvidence = {
    head_sha: "f".repeat(40), pull_request_number: 78,
    ci_conclusion: "failure", ci_run_id: "ci-789", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, firstEvidence, 1750);
  state = recordCandidateFailure(
    state, 42, event("same-sha-retry-backoff"), firstEvidence,
    "lint failed", 1800,
  ).state;

  const sameShaRerun = startCandidate(state, 42, {
    ...firstEvidence, ci_run_id: "ci-789-rerun", ci_run_attempt: 2,
  }, 2000);
  assert.equal(sameShaRerun, state);
  assert.throws(() => startCandidate(state, 42, {
    ...firstEvidence, head_sha: "e".repeat(40), ci_run_id: "ci-790",
  }, 2001), /published task awaiting CI after a completed worker lease/);
  assert.equal(state.tasks["42"].status, "candidate_rejected");
  assert.equal(state.tasks["42"].ci_run_id, "ci-789");
  assert.equal(state.tasks["42"].candidate_failure_history.length, 1);

  assert.throws(() => requeueTask(state, 42, 61_799), /backoff has not elapsed/);
  state = requeueTask(state, 42, 61_800);
  assert.equal(state.tasks["42"].status, "queued");
  assert.equal(state.tasks["42"].candidate_status, "retry_queued");
  assert.throws(() => startCandidate(state, 42, {
    ...firstEvidence, head_sha: "e".repeat(40), ci_run_id: "ci-790",
  }, 61_900), /published task awaiting CI after a completed worker lease/);

  state = reserveTask(state, metadata({
    lease_id: "lease-attempt-2", workflow_run_id: "run-123457", run_attempt: 2,
  }), 62_000);
  assert.equal(state.tasks["42"].candidate_status, undefined);
  assert.equal(state.tasks["42"].candidate_failures, 1);
  state = move(state, 42, "preparing", {}, 62_100);
  state = move(state, 42, "planning", {}, 62_200);
  state = move(state, 42, "patching", {}, 62_300);
  state = move(state, 42, "sandbox_testing", {}, 62_400);
  state = move(state, 42, "publishing", {}, 62_500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "e".repeat(40), pull_request_number: 78,
  }, 62_600);
  state = move(state, 42, "awaiting_ci", {}, 62_700);
  const revised = startCandidate(state, 42, {
    ...firstEvidence, head_sha: "e".repeat(40), ci_run_id: "ci-790",
  }, 62_800);
  assert.equal(revised.tasks["42"].status, "awaiting_ci");
  assert.equal(revised.tasks["42"].head_sha, "e".repeat(40));
  assert.equal(revised.tasks["42"].candidate_failure_history.length, 1);
  assert.equal(revised.tasks["42"].candidate_failure_history[0].ci_run_id, "ci-789");
});

test("explicitly requeues a candidate CI rejection for a new worker attempt", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "f".repeat(40), pull_request_number: 78,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);

  const evidence = {
    head_sha: "f".repeat(40), pull_request_number: 78,
    ci_conclusion: "failure", ci_run_id: "ci-789", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, evidence, 1750);
  state = recordCandidateFailure(state, 42, event("candidate-rejected-retry"), evidence, "lint failed", 1800).state;
  assert.equal(state.tasks["42"].status, "candidate_rejected");
  assert.equal(state.active_task, null);

  assert.equal(state.tasks["42"].next_attempt_at, new Date(61_800).toISOString());
  assert.throws(() => requeueTask(state, 42, 61_799), /backoff has not elapsed/);
  state = requeueTask(state, 42, 61_800);
  assert.equal(state.tasks["42"].status, "queued");
  assert.equal(state.tasks["42"].candidate_status, "retry_queued");

  state = reserveTask(state, metadata({
    lease_id: "lease-attempt-2", workflow_run_id: "run-123457", run_attempt: 2,
  }), 62_000);
  assert.equal(state.tasks["42"].candidate_status, undefined);
  assert.equal(state.tasks["42"].candidate_failures, 1);
  assert.equal(state.active_task.issue_number, 42);
  assert.equal(state.active_task.attempt, 2);
});


test("legacy candidate rejections without next_attempt_at retain a safe retry delay", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "d".repeat(40), pull_request_number: 79,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);
  const evidence = {
    head_sha: "d".repeat(40), pull_request_number: 79,
    ci_conclusion: "failure", ci_run_id: "ci-legacy", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, evidence, 1750);
  state = recordCandidateFailure(state, 42, event("legacy-candidate-failure"), evidence, "failed", 1800).state;
  delete state.tasks["42"].next_attempt_at;

  assert.throws(() => requeueTask(state, 42, 61_799), /backoff has not elapsed/);
  state = requeueTask(state, 42, 61_800);
  assert.equal(state.tasks["42"].status, "queued");
});

test("stale workers cannot transition or fail a newer lease for the same Issue", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata({
    lease_id: "lease-old-worker", lease_ms: 60_000,
  }), 1000);
  const recovered = recoverExpiredLease(state, {
    workflow_still_running: false, event_key: event("old-lease-recovered"),
  }, 61_200);
  assert.equal(recovered.recovered, true);
  state = reserveTask(recovered.state, metadata({
    lease_id: "lease-current-worker", workflow_run_id: "run-current",
    run_attempt: 2,
  }), 62_000);

  assert.throws(
    () => transitionTask(state, 42, "lease-old-worker", "preparing"),
    /lease ID/,
  );
  assert.throws(
    () => recordTaskFailure(
      state, 42, "lease-old-worker", event("stale-worker-failure"),
      "PATCH_INVALID", "stale worker must not mutate the current task", 63_000,
    ),
    /lease ID/,
  );

  assert.equal(state.active_task.lease_id, "lease-current-worker");
  assert.equal(state.tasks["42"].status, "reserved");
  state = move(state, 42, "preparing", {}, 64_000);
  assert.equal(state.active_task.state, "preparing");
});


test("candidate success requires exact CI run ID and positive run attempt", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "a".repeat(40), pull_request_number: 88,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);

  const evidence = {
    head_sha: "a".repeat(40), pull_request_number: 88,
    ci_conclusion: "success", ci_run_id: "ci-888", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, evidence, 1750);
  assert.throws(
    () => recordTaskSuccess(state, 42, event("missing-ci-run-id"), { ...evidence, ci_run_id: "" }, 1800),
    /CI run ID/,
  );
  assert.throws(
    () => recordTaskSuccess(state, 42, event("missing-ci-attempt"), { ...evidence, ci_run_attempt: 0 }, 1800),
    /CI run ID/,
  );
  state.tasks["42"].candidate_failures = 2;
  const result = recordTaskSuccess(state, 42, event("valid-ci-evidence"), evidence, 1900);
  assert.equal(result.state.tasks["42"].status, "completed");
  assert.equal(result.state.tasks["42"].candidate_failures, 0);
});

test("candidate failure also requires exact CI run ID and positive run attempt", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "b".repeat(40), pull_request_number: 89,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);

  const evidence = {
    head_sha: "b".repeat(40), pull_request_number: 89,
    ci_conclusion: "failure", ci_run_id: "ci-889", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, evidence, 1750);
  assert.throws(
    () => recordCandidateFailure(state, 42, event("failure-missing-run-id"), { ...evidence, ci_run_id: "" }, "failed", 1800),
    /CI run ID/,
  );
  assert.throws(
    () => recordCandidateFailure(state, 42, event("failure-missing-attempt"), { ...evidence, ci_run_attempt: 0 }, "failed", 1800),
    /CI run ID/,
  );
  const result = recordCandidateFailure(state, 42, event("valid-failure-evidence"), evidence, "failed", 1900);
  assert.equal(result.state.tasks["42"].status, "candidate_rejected");
});


test("candidate failure history stays bounded while retaining the newest evidence", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "c".repeat(40), pull_request_number: 93,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);

  state.tasks["42"].candidate_failure_history = Array.from({ length: 50 }, (_, index) => ({
    head_sha: index.toString(16).padStart(40, "0"),
    pull_request_number: 1,
    ci_run_id: "historical-run-" + index,
    ci_run_attempt: 1,
    summary: "historical failure " + index,
    failed_at: new Date(1000 + index).toISOString(),
  }));
  assert.equal(validateFactoryState(state), true);

  const evidence = {
    head_sha: "c".repeat(40), pull_request_number: 93,
    ci_conclusion: "failure", ci_run_id: "latest-run-51", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, evidence, 1750);
  const result = recordCandidateFailure(
    state, 42, event("bounded-history-failure"), evidence,
    "latest candidate failure", 1800,
  );

  const history = result.state.tasks["42"].candidate_failure_history;
  assert.equal(history.length, 50);
  assert.equal(history[0].ci_run_id, "historical-run-1");
  assert.equal(history.at(-1).ci_run_id, "latest-run-51");
  assert.equal(validateFactoryState(result.state), true);
});


test("quarantines a task after three distinct candidate CI rejections", () => {
  let state = createInitialFactoryState(1000);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const start = 1000 + attempt * 100_000;
    state = reserveTask(state, metadata({
      lease_id: "lease-candidate-" + attempt,
      workflow_run_id: "run-candidate-" + attempt,
      run_attempt: attempt,
    }), start);
    state = move(state, 42, "preparing", {}, start + 100);
    state = move(state, 42, "planning", {}, start + 200);
    state = move(state, 42, "patching", {}, start + 300);
    state = move(state, 42, "sandbox_testing", {}, start + 400);
    state = move(state, 42, "publishing", {}, start + 500);
    const headSha = String(attempt).repeat(40);
    const pullRequestNumber = 90 + attempt;
    state = move(state, 42, "draft_pr_created", {
      head_sha: headSha, pull_request_number: pullRequestNumber,
    }, start + 600);
    state = move(state, 42, "awaiting_ci", {}, start + 700);

    const evidence = {
      head_sha: headSha, pull_request_number: pullRequestNumber,
      ci_conclusion: "failure", ci_run_id: String(9000 + attempt), ci_run_attempt: 1,
    };
    state = startCandidate(state, 42, evidence, start + 750);
    assert.equal(state.tasks["42"].candidate_failure_history?.length ?? 0, attempt - 1);
    if (attempt > 1) {
      const prior = state.tasks["42"].candidate_failure_history[attempt - 2];
      assert.equal(prior.ci_run_id, String(9000 + attempt - 1));
      assert.equal(prior.summary, "candidate validation failed");
    }
    state = recordCandidateFailure(
      state, 42, event("candidate-rejection-" + attempt), evidence,
      "candidate validation failed", start + 800,
    ).state;
    assert.equal(state.tasks["42"].candidate_failures, attempt);
    assert.equal(state.tasks["42"].failures, 0);
    assert.equal(state.tasks["42"].candidate_failure_history.length, attempt);
    assert.equal(state.tasks["42"].candidate_failure_history[attempt - 1].head_sha, headSha);
    assert.equal(state.tasks["42"].candidate_failure_history[attempt - 1].ci_run_id, String(9000 + attempt));

    if (attempt < 3) {
      assert.equal(state.tasks["42"].status, "candidate_rejected");
      assert.equal(state.tasks["42"].quarantined, false);
      state = requeueTask(state, 42, start + 800 + (60_000 * (2 ** (attempt - 1))));
    } else {
      assert.equal(state.tasks["42"].status, "quarantined");
      assert.equal(state.tasks["42"].quarantined, true);
      assert.throws(() => requeueTask(state, 42, start + 900), /not eligible/);
    }
  }
});


test("snapshots legacy candidate failure evidence before a retry overwrites the active CI identity", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "a".repeat(40), pull_request_number: 91,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);

  const firstEvidence = {
    head_sha: "a".repeat(40), pull_request_number: 91,
    ci_conclusion: "failure", ci_run_id: "legacy-run-1", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, firstEvidence, 1750);
  state = recordCandidateFailure(
    state, 42, event("legacy-candidate-failure"), firstEvidence,
    "legacy lint failure", 1800,
  ).state;

  // Simulate a persisted V2 state written before candidate_failure_history
  // existed. Its last failure is still represented by the legacy scalar fields.
  delete state.tasks["42"].candidate_failure_history;
  state = requeueTask(state, 42, 61_800);
  state = reserveTask(state, metadata({
    lease_id: "lease-legacy-retry", workflow_run_id: "run-legacy-retry", run_attempt: 2,
  }), 62_000);
  state = move(state, 42, "preparing", {}, 62_100);
  state = move(state, 42, "planning", {}, 62_200);
  state = move(state, 42, "patching", {}, 62_300);
  state = move(state, 42, "sandbox_testing", {}, 62_400);
  state = move(state, 42, "publishing", {}, 62_500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "b".repeat(40), pull_request_number: 91,
  }, 62_600);
  state = move(state, 42, "awaiting_ci", {}, 62_700);

  const secondEvidence = {
    head_sha: "b".repeat(40), pull_request_number: 91,
    ci_conclusion: "success", ci_run_id: "new-run-2", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, secondEvidence, 62_800);

  assert.equal(state.tasks["42"].candidate_error, null);
  assert.equal(state.tasks["42"].ci_run_id, "new-run-2");
  assert.equal(state.tasks["42"].candidate_failure_history.length, 1);
  assert.deepEqual(state.tasks["42"].candidate_failure_history[0], {
    head_sha: "a".repeat(40),
    pull_request_number: 91,
    ci_run_id: "legacy-run-1",
    ci_run_attempt: 1,
    summary: "legacy lint failure",
    failed_at: new Date(1800).toISOString(),
  });
  assert.equal(validateFactoryState(state), true);
  const invalidHistory = structuredClone(state);
  invalidHistory.tasks["42"].candidate_failure_history[0].ci_run_id = "";
  assert.throws(() => validateFactoryState(invalidHistory), /Task state record is invalid/);
});


test("quarantine transitions set both the status and quarantine flag", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "quarantined", {}, 1100);
  assert.equal(state.active_task, null);
  assert.equal(state.tasks["42"].status, "quarantined");
  assert.equal(state.tasks["42"].quarantined, true);
  assert.throws(
    () => reserveTask(state, metadata({ lease_id: "lease-blocked", workflow_run_id: "run-blocked" }), 1200),
    /quarantined/,
  );
});


test("candidate-start reopens the same PR for a new head and fences stale CI outcomes", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  state = move(state, 42, "preparing", {}, 1100);
  state = move(state, 42, "planning", {}, 1200);
  state = move(state, 42, "patching", {}, 1300);
  state = move(state, 42, "sandbox_testing", {}, 1400);
  state = move(state, 42, "publishing", {}, 1500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "a".repeat(40), pull_request_number: 88,
  }, 1600);
  state = move(state, 42, "awaiting_ci", {}, 1700);

  const firstEvidence = {
    head_sha: "a".repeat(40), pull_request_number: 88,
    ci_conclusion: "success", ci_run_id: "ci-first", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, firstEvidence, 1750);
  state = recordTaskSuccess(state, 42, event("first-success"), firstEvidence, 1800).state;
  assert.equal(state.tasks["42"].status, "completed");

  const nextEvidence = {
    head_sha: "c".repeat(40), pull_request_number: 88,
    ci_conclusion: "success", ci_run_id: "ci-second", ci_run_attempt: 1,
  };
  state = startCandidate(state, 42, nextEvidence, 1900);
  assert.equal(state.tasks["42"].status, "awaiting_ci");
  assert.equal(state.tasks["42"].head_sha, "c".repeat(40));
  assert.throws(
    () => recordTaskSuccess(state, 42, event("stale-first-success"), firstEvidence, 2000),
    /exact candidate SHA, PR, CI run ID/,
  );
  state = recordTaskSuccess(state, 42, event("second-success"), nextEvidence, 2100).state;
  assert.equal(state.tasks["42"].status, "completed");
  assert.equal(state.tasks["42"].head_sha, "c".repeat(40));
});


test("rejects invalid reservation identity before creating or mutating a lease", () => {
  const initial = createInitialFactoryState(1000);
  const invalidInputs = [
    { lease_id: " ".repeat(1), lease_owner: "runner" },
    { lease_id: "x".repeat(201), lease_owner: "runner" },
    { lease_id: "lease-valid", lease_owner: "x".repeat(201) },
    { lease_id: "lease-valid", lease_owner: "runner", workflow_run_id: "x".repeat(101) },
    { lease_id: "lease-valid", lease_owner: "runner", idempotency_key: "x".repeat(201) },
  ];
  for (const overrides of invalidInputs) {
    assert.throws(
      () => reserveTask(initial, metadata(overrides), 2000),
      /reservation metadata is incomplete or outside its allowed bounds/,
    );
    assert.equal(initial.state_version, 0);
    assert.equal(initial.active_task, null);
    assert.deepEqual(initial.tasks, {});
  }
});

test("rejects unsafe integer Issue identities before reserving a worker lease", () => {
  const initial = createInitialFactoryState(1000);
  assert.throws(
    () => reserveTask(initial, metadata({ issue_number: Number.MAX_SAFE_INTEGER + 1 }), 2000),
    /positive Issue number|reservation metadata is incomplete/,
  );
  assert.equal(initial.state_version, 0);
  assert.equal(initial.active_task, null);
});

test("durable state rejects non-canonical or unsafe Issue-number object keys", () => {
  const makeTask = () => ({
    status: "queued", attempts: 0, failures: 0, candidate_failures: 0,
    quarantined: false, next_attempt_at: null, last_error: null, last_success_at: null,
  });
  for (const issueKey of ["042", "9007199254740992"]) {
    const state = createInitialFactoryState(1000);
    state.tasks[issueKey] = makeTask();
    assert.throws(() => validateFactoryState(state), /Task state record is invalid/);
  }
});

test("rejects normalized impossible dates, timezone-less values and out-of-range offsets", () => {
  const validOffset = createInitialFactoryState(1000);
  validOffset.updated_at = "2026-11-20T00:00:00+14:00";
  assert.equal(validateFactoryState(validOffset), true);

  for (const updated_at of [
    "2026-02-30T00:00:00.000Z",
    "2026-13-01T00:00:00.000Z",
    "2026-11-20T24:00:00.000Z",
    "2026-11-20T00:00:00",
    "2026-11-20T00:00:00+00:60",
    "2026-11-20T00:00:00+14:01",
    "2026-11-20T00:00:00-15:00",
  ]) {
    const invalid = createInitialFactoryState(1000);
    invalid.updated_at = updated_at;
    assert.throws(() => validateFactoryState(invalid), /update timestamp/);
  }
});


test("derives legacy retry_wait timing from task history and a state-level fallback", () => {
  const task = {
    status: "retry_wait",
    failures: 2,
    next_attempt_at: null,
    last_error: { code: "TASK_FAILURE", summary: "legacy retry", at: new Date(10_000).toISOString() },
  };
  assert.equal(getTaskRetryAt(task, 100_000), 130_000);

  task.last_error = null;
  assert.equal(getTaskRetryAt(task, 100_000), 220_000);
  assert.equal(getTaskRetryAt(task), Number.NaN);

  task.next_attempt_at = new Date(250_000).toISOString();
  assert.equal(getTaskRetryAt(task, 100_000), 250_000);
});

test("legacy retry fallback remains bounded and quarantined tasks cannot be requeued", () => {
  const state = createInitialFactoryState(100_000);
  state.tasks["81"] = {
    status: "retry_wait", attempts: 99, failures: 99, candidate_failures: 0,
    quarantined: false, next_attempt_at: null, last_error: null, last_success_at: null,
  };
  assert.equal(getTaskRetryAt(state.tasks["81"], 100_000), 1_900_000);

  state.tasks["95"] = {
    status: "quarantined", attempts: 3, failures: 3, candidate_failures: 0,
    quarantined: true, next_attempt_at: null, last_error: null, last_success_at: null,
  };
  assert.throws(() => requeueTask(state, 95, 10_000_000, 100_000), /not eligible/);
});


test("normalizes legacy retry deadlines once and keeps them stable across later state timestamps", () => {
  const state = createInitialFactoryState(100_000);
  state.tasks["81"] = {
    status: "retry_wait", attempts: 1, failures: 2, candidate_failures: 0,
    quarantined: false, next_attempt_at: null, last_error: null, last_success_at: null,
  };
  state.tasks["95"] = {
    status: "quarantined", attempts: 3, failures: 3, candidate_failures: 0,
    quarantined: true, next_attempt_at: null, last_error: null, last_success_at: null,
  };

  const normalized = normalizeLegacyRetryTimestamps(state, state.updated_at, 400_000);
  assert.notEqual(normalized, state);
  assert.equal(normalized.tasks["81"].next_attempt_at, new Date(220_000).toISOString());
  assert.equal(normalized.tasks["95"].next_attempt_at, null);
  assert.equal(state.tasks["81"].next_attempt_at, null);

  const repeated = normalizeLegacyRetryTimestamps(
    normalized,
    new Date(400_000).toISOString(),
    500_000,
  );
  assert.equal(repeated, normalized);
  assert.equal(repeated.tasks["81"].next_attempt_at, new Date(220_000).toISOString());
});


test("validates persisted candidate provenance metadata instead of accepting malformed optional fields", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 2000);
  state = move(state, 42, "preparing", {}, 2100);
  state = move(state, 42, "planning", {}, 2200);
  state = move(state, 42, "patching", {}, 2300);
  state = move(state, 42, "sandbox_testing", {}, 2400);
  state = move(state, 42, "publishing", {}, 2500);
  state = move(state, 42, "draft_pr_created", {
    head_sha: "b".repeat(40),
    pull_request_number: 88,
  }, 2600);
  state = move(state, 42, "awaiting_ci", {}, 2700);
  state = startCandidate(state, 42, {
    head_sha: "b".repeat(40),
    pull_request_number: 88,
    ci_run_id: "ci-run-123456",
    ci_run_attempt: 1,
    head_ref: "ai-task/issue-42-abcdef123456",
  }, 2800);
  assert.equal(validateFactoryState(state), true, "valid started candidate evidence, including nullable candidate_error, remains accepted");

  const corruptions = [
    ["candidate SHA", task => { task.head_sha = "not-a-sha"; }],
    ["candidate PR number", task => { task.pull_request_number = "88"; }],
    ["CI run ID", task => { task.ci_run_id = " "; }],
    ["CI run attempt", task => { task.ci_run_attempt = 0; }],
    ["candidate status", task => { task.candidate_status = "passed-ish"; }],
    ["inconsistent candidate lifecycle status", task => { task.candidate_status = "success"; }],
    ["candidate timestamp", task => { task.candidate_started_at = "yesterday"; }],
    ["candidate error bound", task => { task.candidate_error = "x".repeat(1201); }],
  ];

  for (const [label, corrupt] of corruptions) {
    const invalid = structuredClone(state);
    corrupt(invalid.tasks["42"]);
    assert.throws(() => validateFactoryState(invalid), /Task state record is invalid/, label);
  }
});

test("rejects malformed publication evidence before changing the active task state", () => {
  const reserved = reserveTask(createInitialFactoryState(1000), metadata(), 2000);
  const invalidDetails = [
    { head_sha: "not-a-sha" },
    { head_sha: "b".repeat(40), pull_request_number: 0 },
    { head_sha: "b".repeat(40), pull_request_number: Number.MAX_SAFE_INTEGER + 1 },
    null,
    [],
  ];

  for (const details of invalidDetails) {
    assert.throws(
      () => transitionTask(reserved, 42, reserved.active_task.lease_id, "preparing", details, 2100),
      /Candidate publication metadata/,
    );
    assert.equal(reserved.active_task.state, "reserved");
    assert.equal(reserved.tasks["42"].status, "reserved");
  }
});


function quarantinedTaskState(overrides = {}) {
  const state = createInitialFactoryState(1000);
  state.tasks["42"] = {
    status: "quarantined",
    attempts: 4,
    failures: 3,
    candidate_failures: 3,
    quarantined: true,
    next_attempt_at: null,
    last_error: { code: "TASK_FAILURE", summary: "Repeated candidate failure", at: new Date(900).toISOString() },
    last_success_at: null,
    candidate_status: "failure",
    candidate_error: "Candidate checks failed",
    candidate_failed_at: new Date(900).toISOString(),
    head_sha: "b".repeat(40),
    pull_request_number: 88,
    ci_run_id: "ci-run-123456",
    ci_run_attempt: 1,
    candidate_failure_history: [{
      head_sha: "b".repeat(40),
      pull_request_number: 88,
      ci_run_id: "ci-run-123456",
      ci_run_attempt: 1,
      summary: "Candidate checks failed",
      failed_at: new Date(900).toISOString(),
    }],
    ...overrides,
  };
  return state;
}

function quarantineRecoveryInput(state, overrides = {}) {
  const issueNumber = 42;
  const expectedStateVersion = state.state_version;
  const evidenceIdentity = "c".repeat(64);
  return {
    issue_number: issueNumber,
    expected_state_version: expectedStateVersion,
    expected_status: "quarantined",
    recovery_reason: "Reviewed fix addresses the repeated candidate failure.",
    evidence_reference: "https://github.com/X84657465/global-citizen-ai-network/commit/" + "d".repeat(40),
    evidence_identity: evidenceIdentity,
    event_key: "quarantine-recovery-" + issueNumber + "-v" + expectedStateVersion + "-" + evidenceIdentity,
    ...overrides,
  };
}

test("recovers only the exact quarantined task with bounded retry and preserves history", () => {
  const initial = quarantinedTaskState();
  initial.system.consecutive_failures = 2;
  initial.system.cooldown_until = new Date(90_000).toISOString();
  initial.system.last_error_code = "RUNNER_FAILURE";
  initial.system.last_error = "Unrelated infrastructure failure";
  const beforeTask = structuredClone(initial.tasks["42"]);
  const beforeSystem = structuredClone(initial.system);
  const input = quarantineRecoveryInput(initial);

  const result = recoverQuarantinedTask(initial, input, 2_000);
  const recovered = result.state.tasks["42"];
  assert.equal(result.recovered, true);
  assert.equal(result.issue_number, 42);
  assert.equal(recovered.status, "retry_wait");
  assert.equal(recovered.quarantined, false);
  assert.equal(Date.parse(recovered.next_attempt_at), 62_000);
  assert.equal(recovered.attempts, beforeTask.attempts);
  assert.equal(recovered.failures, beforeTask.failures);
  assert.equal(recovered.candidate_failures, beforeTask.candidate_failures);
  assert.deepEqual(recovered.last_error, beforeTask.last_error);
  assert.deepEqual(recovered.candidate_failure_history, beforeTask.candidate_failure_history);
  assert.equal(recovered.candidate_error, beforeTask.candidate_error);
  assert.equal(recovered.candidate_status, undefined);
  assert.deepEqual(recovered.recovery, {
    reason: input.recovery_reason,
    evidence_reference: input.evidence_reference,
    evidence_identity: input.evidence_identity,
    recovered_at: new Date(2_000).toISOString(),
  });
  assert.deepEqual(result.state.system, beforeSystem);
  assert.equal(result.state.active_task, null);
  assert.equal(validateFactoryState(result.state), true);
});

test("quarantine recovery rejects missing authorization context, invalid evidence, and malformed event identity", () => {
  const state = quarantinedTaskState();
  const valid = quarantineRecoveryInput(state);
  const invalidInputs = [
    [{ ...valid, expected_status: "retry_wait" }, /Expected task status/],
    [{ ...valid, recovery_reason: "  " }, /Recovery reason/],
    [{ ...valid, recovery_reason: "x".repeat(501) }, /Recovery reason/],
    [{ ...valid, evidence_reference: "http://github.com/owner/repo/commit/abc" }, /HTTPS GitHub URL/],
    [{ ...valid, evidence_reference: "https://example.com/fix" }, /HTTPS GitHub URL/],
    [{ ...valid, evidence_identity: "not-a-digest" }, /SHA-256/],
    [{ ...valid, event_key: "unrelated-event-0001" }, /event key must bind/],
  ];
  for (const [input, pattern] of invalidInputs) {
    assert.throws(() => recoverQuarantinedTask(state, input, 2_000), pattern);
    assert.equal(state.state_version, 0);
    assert.equal(state.tasks["42"].status, "quarantined");
  }
});

test("quarantine recovery fails closed on stale state version and non-quarantined task", () => {
  const staleState = quarantinedTaskState();
  assert.throws(
    () => recoverQuarantinedTask(staleState, quarantineRecoveryInput(staleState, {
      expected_state_version: 1,
      event_key: "quarantine-recovery-42-v1-" + "c".repeat(64),
    }), 2_000),
    /state version changed/,
  );

  const activeState = quarantinedTaskState();
  activeState.tasks["42"].status = "retry_wait";
  activeState.tasks["42"].quarantined = false;
  delete activeState.tasks["42"].candidate_status;
  activeState.tasks["42"].next_attempt_at = new Date(1_500).toISOString();
  assert.throws(
    () => recoverQuarantinedTask(activeState, quarantineRecoveryInput(activeState), 2_000),
    /not quarantined/,
  );
});

test("quarantine recovery is idempotent and duplicate events do not advance state", () => {
  const initial = quarantinedTaskState();
  const input = quarantineRecoveryInput(initial);
  const first = recoverQuarantinedTask(initial, input, 2_000);
  const duplicate = recoverQuarantinedTask(first.state, input, 3_000);
  assert.equal(first.recovered, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.state, first.state);
  assert.equal(duplicate.state.state_version, 1);
  assert.equal(duplicate.state.processed_events.length, 1);
});

test("quarantine recovery rejects a task that still owns an active lease", () => {
  const state = quarantinedTaskState();
  state.active_task = {
    issue_number: 42, attempt: 4, state: "quarantined",
    lease_id: "lease-00000042", lease_owner: "runner",
    lease_started_at: new Date(100).toISOString(),
    lease_expires_at: new Date(10_000).toISOString(),
    workflow_run_id: "run-123456", run_attempt: 1,
    base_sha: "a".repeat(40), idempotency_key: "lease-event-42",
  };
  state.tasks["42"].lease_id = "lease-00000042";
  state.tasks["42"].workflow_run_id = "run-123456";
  state.tasks["42"].run_attempt = 1;
  state.tasks["42"].base_sha = "a".repeat(40);
  assert.throws(
    () => recoverQuarantinedTask(state, quarantineRecoveryInput(state), 2_000),
    /Active task lease is invalid/,
  );
});

test("republished same-head candidate cannot accept callbacks from the prior CI run before a new start", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  const evidence = { head_sha: "f".repeat(40), pull_request_number: 78, ci_run_id: "ci-old", ci_run_attempt: 1, ci_conclusion: "failure" };
  const publish = (s, at) => {
    for (const [status, offset] of [["preparing",100],["planning",200],["patching",300],["sandbox_testing",400],["publishing",500]]) s = move(s,42,status,{},at+offset);
    s = move(s,42,"draft_pr_created",{head_sha:evidence.head_sha,pull_request_number:78},at+600);
    return move(s,42,"awaiting_ci",{},at+700);
  };
  state = publish(state,1000);
  state = startCandidate(state,42,evidence,1750);
  state = recordCandidateFailure(state,42,event("old-ci-failed"),evidence,"old run failed",1800).state;
  state = requeueTask(state,42,61800);
  state = reserveTask(state,metadata({lease_id:"lease-republish",workflow_run_id:"run-republish",run_attempt:2}),62000);
  state = publish(state,62000);
  assert.throws(()=>recordCandidateFailure(state,42,event("late-old-ci-failure"),evidence,"late callback",62800),/exact candidate SHA/);
  assert.throws(()=>recordTaskSuccess(state,42,event("late-old-ci-success"),{...evidence,ci_conclusion:"success"},62800),/exact candidate SHA/);
  assert.equal(state.tasks["42"].ci_run_id,undefined);
  assert.equal(state.tasks["42"].ci_run_attempt,undefined);
  assert.equal(state.tasks["42"].candidate_started_at,undefined);
  assert.equal(state.tasks["42"].candidate_failure_history[0].ci_run_id,"ci-old");
  const fresh = {...evidence,ci_run_id:"ci-fresh",ci_conclusion:"success"};
  state = startCandidate(state,42,fresh,62900);
  assert.equal(recordTaskSuccess(state,42,event("fresh-ci-success"),fresh,63000).state.tasks["42"].status,"completed");
});

test("late CI start cannot overwrite a newer attempt or reopen a completed identical run", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  for (const [status, at] of [["preparing",1100],["planning",1200],["patching",1300],["sandbox_testing",1400],["publishing",1500]]) {
    state = move(state,42,status,{},at);
  }
  const evidence = {head_sha:"b".repeat(40),head_ref:"ai-task/issue-42-abcdef123456",
    pull_request_number:88,ci_run_id:"123456",ci_run_attempt:2,ci_conclusion:"success"};
  state = move(state,42,"draft_pr_created",{head_sha:evidence.head_sha,pull_request_number:88},1600);
  state = move(state,42,"awaiting_ci",{},1700);
  state = recordCandidateStarted(state,42,"ci-start-attempt-2",evidence,2000).state;
  const late = recordCandidateStarted(state,42,"ci-start-late-1",{...evidence,ci_run_attempt:1},3000);
  assert.equal(late.ignored,true);
  assert.equal(late.reason,"stale_ci_attempt");
  assert.equal(late.state,state);
  const duplicate = recordCandidateStarted(state,42,"another-event-key",evidence,3000);
  assert.equal(duplicate.duplicate,true);
  assert.equal(duplicate.state,state);
  assert.throws(()=>recordCandidateStarted(state,42,"same-attempt-different-sha",{...evidence,head_sha:"c".repeat(40)},3000),/cannot be rebound/);
  const completed = recordTaskSuccess(state,42,"ci-success-attempt-2",evidence,4000).state;
  assert.equal(recordCandidateStarted(completed,42,"late-after-success",{...evidence,ci_run_attempt:1},5000).state,completed);
  assert.equal(recordCandidateStarted(completed,42,"duplicate-after-success",evidence,5000).state,completed);
  const newer = recordCandidateStarted(completed,42,"ci-start-attempt-3",{...evidence,ci_run_attempt:3},6000).state;
  assert.equal(newer.tasks["42"].status,"awaiting_ci");
  assert.equal(newer.tasks["42"].ci_run_attempt,3);
  assert.throws(()=>recordTaskSuccess(newer,42,"late-outcome-attempt-2",evidence,7000),/exact candidate SHA/);
  const changed = recordCandidateStarted(completed,42,"ci-start-new-run",{...evidence,ci_run_id:"123457",ci_run_attempt:1,head_sha:"c".repeat(40)},6000).state;
  assert.equal(changed.tasks["42"].head_sha,"c".repeat(40));
  assert.equal(validateFactoryState(changed),true);
});


test("late CI start from an older workflow run cannot overwrite a newer run", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  for (const [status, at] of [["preparing",1100],["planning",1200],["patching",1300],["sandbox_testing",1400],["publishing",1500]]) {
    state = move(state,42,status,{},at);
  }
  const newer = {head_sha:"b".repeat(40),head_ref:"ai-task/issue-42-abcdef123456",
    pull_request_number:88,ci_run_id:"9002",ci_run_attempt:1,ci_conclusion:"success"};
  state = move(state,42,"draft_pr_created",{head_sha:newer.head_sha,pull_request_number:88},1600);
  state = move(state,42,"awaiting_ci",{},1700);
  state = recordCandidateStarted(state,42,"newer-run-start",newer,2000).state;

  const delayedOlderRun = recordCandidateStarted(state,42,"older-run-start",{
    ...newer,ci_run_id:"9001",ci_run_attempt:99,
  },3000);
  assert.equal(delayedOlderRun.ignored,true);
  assert.equal(delayedOlderRun.reason,"stale_ci_run");
  assert.equal(delayedOlderRun.state,state);
  assert.equal(state.tasks["42"].ci_run_id,"9002");
  assert.equal(state.tasks["42"].ci_run_attempt,1);

  const completed = recordTaskSuccess(state,42,"newer-run-success",newer,4000).state;
  const lateAfterSuccess = recordCandidateStarted(completed,42,"older-run-after-success",{
    ...newer,ci_run_id:"9001",ci_run_attempt:99,
  },5000);
  assert.equal(lateAfterSuccess.ignored,true);
  assert.equal(lateAfterSuccess.reason,"stale_ci_run");
  assert.equal(lateAfterSuccess.state,completed);
});

test("publication attempt is durable and an awaiting-ci replay cannot rebind it", () => {
  let state = reserveTask(createInitialFactoryState(1000), metadata(), 1000);
  for (const status of ["preparing", "planning", "patching", "sandbox_testing", "publishing", "draft_pr_created"]) {
    state = move(state, 42, status, status === "draft_pr_created" ? {head_sha:"b".repeat(40), pull_request_number:88} : {}, 1500);
  }
  const published = move(state, 42, "awaiting_ci", {publication_attempt:2}, 1700);
  assert.equal(published.tasks["42"].candidate_publication_attempt, 2);
  assert.equal(published.tasks["42"].run_attempt, 1);
  assert.equal(validateFactoryState(published), true);
  const replay = transitionTask(published, 42, metadata().lease_id, "awaiting_ci", {publication_attempt:3}, 1800);
  assert.equal(replay, published);
  assert.equal(replay.tasks["42"].candidate_publication_attempt, 2);
  for (const invalidAttempt of [0, -1, 1.5, "2"]) {
    assert.throws(() => move(state, 42, "awaiting_ci", {publication_attempt:invalidAttempt}, 1700));
  }
});
