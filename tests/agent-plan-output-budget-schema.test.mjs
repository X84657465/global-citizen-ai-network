import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateAgentPlan } from "../lib/agent-plan-validation.mjs";

const plannerSource = readFileSync(new URL("../scripts/generate-agent-plan.mjs", import.meta.url), "utf8");

function planWithPatchBudget(maxOutputBytes) {
  return {
    schema_version: 1,
    tasks: [
      {
        id: "inspect-task",
        title: "Inspect the approved task scope",
        role: "planner",
        action: "inspect",
        depends_on: [],
        allowed_paths: [],
        acceptance_criteria: ["Inspect the exact approved task scope."],
        max_output_bytes: 4096,
      },
      {
        id: "propose-patch",
        title: "Propose the bounded patch",
        role: "implementer",
        action: "propose_patch",
        depends_on: ["inspect-task"],
        allowed_paths: ["tests/example.test.mjs"],
        acceptance_criteria: ["Produce a patch proposal within the approved path."],
        max_output_bytes: maxOutputBytes,
      },
      {
        id: "validate-patch",
        title: "Validate the patch proposal",
        role: "tester",
        action: "validate_patch",
        depends_on: ["propose-patch"],
        allowed_paths: [],
        acceptance_criteria: ["Validate the proposed patch."],
        max_output_bytes: 4096,
      },
    ],
  };
}

test("Ollama structured-output schema permits only numeric 16384 for every task budget", () => {
  assert.match(
    plannerSource,
    /max_output_bytes:\s*\{\s*type:\s*"integer",\s*enum:\s*\[16384\]\s*\}/,
  );
  assert.match(plannerSource, /max_output_bytes must be the numeric integer 16384 for every task/);
  assert.doesNotMatch(plannerSource, /max_output_bytes:\s*\{[^}]*minimum:\s*1[^}]*maximum:\s*65536/s);
  assert.doesNotMatch(plannerSource, /enum:\s*\[\s*4096\s*\]/);
  assert.doesNotMatch(plannerSource, /max_output_bytes:\s*\{\s*type:\s*"integer",\s*enum:\s*\[\s*"16384"\s*\]/);
});

test("existing plan validator accepts 16384 patch budget and rejects 4096 without being weakened", () => {
  const task = { schema_version: 1, allowed_paths: ["tests/example.test.mjs"] };
  const accepted = validateAgentPlan(planWithPatchBudget(16384), task);
  const patch = accepted.tasks.find((item) => item.action === "propose_patch");
  assert.equal(patch.max_output_bytes, 16384);
  assert.throws(
    () => validateAgentPlan(planWithPatchBudget(4096), task),
    /Patch proposal task max_output_bytes must be an integer between 16384 and 65536/,
  );
});
