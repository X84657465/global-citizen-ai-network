import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

// Keep this regression executable by the trusted Node 22.13 Admission runner,
// which does not enable the CLI TypeScript loader. The functions are still
// compiled from the exact production authorization.ts source, not a duplicate.
const authorizationSource = readFileSync(
  new URL("../supabase/functions/factory-coordinator/authorization.ts", import.meta.url),
  "utf8",
);
const executableAuthorization = stripTypeScriptTypes(authorizationSource, { mode: "strip" });
const authorizationModuleUrl = "data:text/javascript;base64," +
  Buffer.from(executableAuthorization, "utf8").toString("base64");
const {
  EXPECTED_REPOSITORY,
  factoryWorkflowRole,
  factoryActionAuthorized,
} = await import(authorizationModuleUrl);

const repo = EXPECTED_REPOSITORY;
const workerScope = "repo/" + repo + "/factory-worker";
const smokeScope = "repo/" + repo + "/factory-smoke/123/2";
function claims(workflow, ref, event_name, extra = {}) {
  return { repository: repo, workflow_ref: repo + "/.github/workflows/" + workflow + "@" + ref, ref, event_name, run_id: "123", run_attempt: "2", ...extra };
}
const smoke = claims("factory-local-loop-windows-validation.yml", "refs/pull/706/merge", "pull_request");
const worker = claims("agent-task-preflight.yml", "refs/heads/main", "schedule");

test("validation can exercise all existing smoke RPCs only in its own run/attempt", () => {
  assert.equal(factoryWorkflowRole(smoke), "smoke");
  for (const action of ["acquire", "renew", "release", "assert", "persist_state", "reserve_publication", "record_publication"]) {
    assert.equal(factoryActionAuthorized(smoke, action, smokeScope), true);
    assert.equal(factoryActionAuthorized(smoke, action, workerScope), false);
  }
});
test("smoke cannot reserve real issues or write another attempt's scope", () => {
  assert.equal(factoryActionAuthorized(smoke, "issue_intake_intent", smokeScope), false);
  assert.equal(factoryActionAuthorized(smoke, "reserve_v2_issue_intent", smokeScope), false);
  assert.equal(factoryActionAuthorized(smoke, "acquire", smokeScope.replace(/2$/, "1")), false);
  assert.equal(factoryActionAuthorized(smoke, "acquire", "repo/" + repo + "/factory-smoke/124/2"), false);
});
test("trusted main preflight can access the worker scope but not smoke or arbitrary RPCs", () => {
  assert.equal(factoryWorkflowRole(worker), "worker");
  assert.equal(factoryActionAuthorized(worker, "issue_intake_intent", workerScope), true);
  assert.equal(factoryActionAuthorized(worker, "reserve_v2_issue_intent", workerScope), true);
  assert.equal(factoryActionAuthorized(worker, "reserve_v2_issue_intent", smokeScope), false);
  assert.equal(factoryActionAuthorized(worker, "persist_state", smokeScope), false);
  assert.equal(factoryActionAuthorized(worker, "constructor", workerScope), false);
});
test("PR preflight cannot obtain production scope", () => {
  const pr = claims("agent-task-preflight.yml", "refs/pull/706/merge", "pull_request");
  assert.equal(factoryWorkflowRole(pr), null);
  assert.equal(factoryActionAuthorized(pr, "acquire", workerScope), false);
});
test("workflow reference must match exact repository, path, ref and event", () => {
  for (const c of [{ ...smoke, repository: "other/repo" }, { ...smoke, workflow_ref: "other/repo/.github/workflows/factory-local-loop-windows-validation.yml@refs/pull/706/merge" }, { ...smoke, ref: "refs/pull/707/merge" }, { ...smoke, event_name: "workflow_dispatch" }, { ...worker, ref: "refs/heads/other" }]) assert.equal(factoryWorkflowRole(c), null);
});
test("legacy push and explicit branch dispatch remain smoke-only", () => {
  for (const c of [claims("factory-local-loop-windows-validation.yml", "refs/heads/feat/factory-local-loop-v1", "push"), claims("factory-local-loop-windows-validation.yml", "refs/heads/codex/factory-p0-local-loop-682", "workflow_dispatch")]) {
    assert.equal(factoryWorkflowRole(c), "smoke");
    assert.equal(factoryActionAuthorized(c, "acquire", smokeScope), true);
    assert.equal(factoryActionAuthorized(c, "acquire", workerScope), false);
  }
});
