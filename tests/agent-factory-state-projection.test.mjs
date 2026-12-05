import test from "node:test";
import assert from "node:assert/strict";
import { createInitialFactoryState, reserveTask } from "../lib/agent-factory-state-machine.mjs";
import { projectFactoryTaskRecords } from "../lib/agent-factory-state-projection.mjs";

const lease = (issue_number) => ({
  issue_number,
  lease_id: "lease-" + issue_number,
  lease_owner: "test-worker",
  workflow_run_id: "run-" + issue_number,
  run_attempt: 1,
  base_sha: "a".repeat(40),
});

test("projects every durable task in numeric order without exposing private payloads", () => {
  let state = createInitialFactoryState(1_000);
  state = reserveTask(state, lease(42), 2_000);
  state.tasks["7"] = {
    status: "retry_wait", attempts: 2, failures: 2, candidate_failures: 0,
    quarantined: false, next_attempt_at: new Date(5_000).toISOString(),
    last_error: { code: "TRANSIENT", summary: "must not leak", at: new Date(3_000).toISOString() },
  };
  const before = structuredClone(state);
  const projection = projectFactoryTaskRecords(state);

  assert.equal(projection.task_count, 2);
  assert.deepEqual(projection.tasks.map((task) => task.issue_number), [7, 42]);
  assert.equal(projection.tasks[0].last_error_code, "TRANSIENT");
  assert.equal("last_error" in projection.tasks[0], false);
  assert.equal(JSON.stringify(projection).includes("must not leak"), false);
  assert.deepEqual(state, before);
});

test("projects active lease identity but never emits lease owner or idempotency key", () => {
  const state = reserveTask(createInitialFactoryState(1_000), lease(42), 2_000);
  const projection = projectFactoryTaskRecords(state);
  assert.equal(projection.active_task.issue_number, 42);
  assert.equal(projection.active_task.workflow_run_id, "run-42");
  assert.equal("lease_owner" in projection.active_task, false);
  assert.equal("idempotency_key" in projection.active_task, false);
});

test("rejects invalid durable state rather than projecting partial records", () => {
  const state = createInitialFactoryState(1_000);
  state.tasks["not-an-issue"] = { status: "queued" };
  assert.throws(() => projectFactoryTaskRecords(state), /Task state record is invalid/);
});
