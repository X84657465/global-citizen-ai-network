import test from "node:test";
import assert from "node:assert/strict";
import { validateAgentPlan } from "../lib/agent-plan-validation.mjs";

const task = { schema_version: 1, allowed_paths: ["lib/factory-worker.mjs"] };

function createPlan(budgets = [1, 16384, 1]) {
  return {
    schema_version: 1,
    tasks: [
      {
        id: "inspect",
        title: "Inspect Factory worker",
        role: "planner",
        action: "inspect",
        depends_on: [],
        allowed_paths: [],
        acceptance_criteria: ["Inspect the bounded Factory worker behavior."],
        max_output_bytes: budgets[0],
      },
      {
        id: "patch",
        title: "Propose Factory worker patch",
        role: "implementer",
        action: "propose_patch",
        depends_on: ["inspect"],
        allowed_paths: ["lib/factory-worker.mjs"],
        acceptance_criteria: ["Propose only the approved Factory worker change."],
        max_output_bytes: budgets[1],
      },
      {
        id: "validate",
        title: "Validate Factory worker patch",
        role: "tester",
        action: "validate_patch",
        depends_on: ["patch"],
        allowed_paths: [],
        acceptance_criteria: ["Validate the proposed Factory worker patch."],
        max_output_bytes: budgets[2],
      },
    ],
  };
}

test("accepts the valid inspect, propose_patch, validate_patch budget boundaries", () => {
  const accepted = validateAgentPlan(createPlan(), task);
  assert.deepEqual(
    accepted.tasks.map(({ action, max_output_bytes }) => [action, max_output_bytes]),
    [["inspect", 1], ["propose_patch", 16384], ["validate_patch", 1]],
  );
});

test("rejects zero-byte budgets for non-patch steps and 16383 bytes for propose_patch", () => {
  for (const budgets of [[0, 16384, 1], [1, 16384, 0]]) {
    assert.throws(() => validateAgentPlan(createPlan(budgets), task), /between 1 and 65536/);
  }
  assert.throws(
    () => validateAgentPlan(createPlan([1, 16383, 1]), task),
    /between 16384 and 65536/,
  );
});

test("accepts 65536 bytes and rejects 65537 bytes or non-integer budgets", () => {
  const maximum = validateAgentPlan(createPlan([1, 65536, 1]), task);
  assert.equal(maximum.tasks[1].max_output_bytes, 65536);

  assert.throws(
    () => validateAgentPlan(createPlan([1, 65537, 1]), task),
    /between 1 and 65536/,
  );
  assert.throws(
    () => validateAgentPlan(createPlan([1.5, 16384, 1]), task),
    /must be an integer between 1 and 65536/,
  );
});
