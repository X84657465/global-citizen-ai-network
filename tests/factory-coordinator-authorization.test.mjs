import test from "node:test";
import assert from "node:assert/strict";
import { EXPECTED_REPOSITORY, factoryWorkflowRole, factoryActionAuthorized, factoryActionRequiresCurrentMain, factoryActionRequiresUncachedMain, isCurrentFactoryWorkflowRevision } from "../supabase/functions/factory-coordinator/authorization.ts";

const repo = EXPECTED_REPOSITORY;
const workerScope = "repo/" + repo + "/factory-worker";
const smokeScope = "repo/" + repo + "/factory-smoke/123/2";
function claims(workflow, ref, event_name, extra = {}) {
  const workflowRef = repo + "/.github/workflows/" + workflow + "@" + ref;
  return { repository: repo, repository_owner: "X84657465", repository_id: "1460944830", repository_owner_id: "95466521",
    actor: "X84657465", workflow_sha: "a".repeat(40),
    workflow_ref: workflowRef, job_workflow_ref: workflowRef,
    sub: "repo:x84657465@95466521/global-citizen-ai-network@1460944830:ref:refs/heads/main",
    ref, event_name, run_id: "123", run_attempt: "2", ...extra };
}
const smoke = claims("factory-local-loop-windows-validation.yml", "refs/heads/main", "workflow_dispatch");
const worker = claims("agent-task-preflight.yml", "refs/heads/main", "schedule");

test("only lease release and publication recording may finish after main advances", () => {
  for (const action of ["acquire", "renew", "assert", "persist_state", "issue_intake_intent", "reserve_publication"]) {
    assert.equal(factoryActionRequiresCurrentMain(action), true, action + " must require current main");
  }
  for (const action of ["release", "record_publication"]) {
    assert.equal(factoryActionRequiresCurrentMain(action), false, action + " must close out a fenced operation");
  }
  assert.equal(factoryActionRequiresCurrentMain("unknown"), true, "unknown actions fail closed");
});

test("Coordinator passes the action-specific freshness decision into OIDC verification", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../supabase/functions/factory-coordinator/index.ts", import.meta.url), "utf8");
  assert.match(source, /verifyGitHubActionsToken\(tokenMatch\[1\], factoryActionRequiresCurrentMain\(action\), factoryActionRequiresUncachedMain\(action\)\)/);
  assert.match(source, /isCurrentFactoryWorkflowRevision\(claims, fetch, bypassCache\)/);
  assert.match(source, /const rpcName = action \? RPC_ALLOWLIST\[action\] : undefined/);
});

test("validation can exercise all existing smoke RPCs only in its own run/attempt", () => {
  assert.equal(factoryWorkflowRole(smoke), "smoke");
  for (const action of ["acquire", "renew", "release", "assert", "persist_state", "reserve_publication", "record_publication"]) {
    assert.equal(factoryActionAuthorized(smoke, action, smokeScope), true);
    assert.equal(factoryActionAuthorized(smoke, action, workerScope), false);
  }
});
test("smoke cannot reserve real issues or write another attempt's scope", () => {
  assert.equal(factoryActionAuthorized(smoke, "issue_intake_intent", smokeScope), false);
  assert.equal(factoryActionAuthorized(smoke, "acquire", smokeScope.replace(/2$/, "1")), false);
  assert.equal(factoryActionAuthorized(smoke, "acquire", "repo/" + repo + "/factory-smoke/124/2"), false);
});
test("trusted main preflight can access the worker scope but not smoke or arbitrary RPCs", () => {
  assert.equal(factoryWorkflowRole(worker), "worker");
  assert.equal(factoryActionAuthorized(worker, "issue_intake_intent", workerScope), true);
  assert.equal(factoryActionAuthorized(worker, "persist_state", smokeScope), false);
  assert.equal(factoryActionAuthorized(worker, "constructor", workerScope), false);
});
test("PR preflight cannot obtain production scope", () => {
  const pr = claims("agent-task-preflight.yml", "refs/pull/706/merge", "pull_request");
  assert.equal(factoryWorkflowRole(pr), null);
  assert.equal(factoryActionAuthorized(pr, "acquire", workerScope), false);
});
test("workflow reference must match exact repository, path, ref and event", () => {
  for (const c of [{ ...smoke, repository: "other/repo" }, { ...smoke, workflow_ref: "other/repo/.github/workflows/factory-local-loop-windows-validation.yml@refs/pull/706/merge" }, { ...smoke, ref: "refs/pull/707/merge" }, { ...smoke, event_name: "push" }, { ...worker, ref: "refs/heads/other" }]) assert.equal(factoryWorkflowRole(c), null);
});
test("smoke credentials are bound to the repository owner while worker intake remains event-driven", () => {
  for (const candidate of [
    { ...smoke, actor: "untrusted-contributor" },
    { ...claims("factory-local-loop-windows-validation.yml", "refs/heads/feat/factory-local-loop-v1", "push"), actor: "untrusted-contributor" },
    { ...claims("factory-local-loop-windows-validation.yml", "refs/heads/main", "workflow_dispatch"), actor: "untrusted-contributor" },
  ]) {
    assert.equal(factoryWorkflowRole(candidate), null);
    assert.equal(factoryActionAuthorized(candidate, "acquire", smokeScope), false);
  }
  assert.equal(factoryWorkflowRole({ ...worker, actor: "issue-author" }), "worker",
    "issue intake remains available to ordinary issue authors through the trusted preflight workflow");
});

test("server-side OIDC roles bind the exact subject and reject unexpected reusable workflows", () => {
  for (const candidate of [smoke, worker]) {
    assert.equal(factoryWorkflowRole(candidate), candidate === smoke ? "smoke" : "worker");
    assert.equal(factoryWorkflowRole({ ...candidate, sub: undefined }), null, "missing subject must fail closed");
    assert.equal(factoryWorkflowRole({ ...candidate, sub: "repo:other-owner/other-repo:ref:refs/heads/main" }), null,
      "subject from another repository must be rejected");
    assert.equal(factoryWorkflowRole({ ...candidate, sub: "repo:" + repo.toLowerCase() + ":pull_request" }), null,
      "pull-request subject must not authorize a main-branch worker");
    assert.equal(factoryWorkflowRole({ ...candidate, job_workflow_ref: "other/repo/.github/workflows/reusable.yml@refs/heads/main" }), null,
      "unexpected reusable workflow identity must be rejected");
    const differentCasePath = candidate.workflow_ref.replace("/.github/workflows/", "/.github/Workflows/");
    assert.equal(factoryWorkflowRole({ ...candidate, workflow_ref: differentCasePath, job_workflow_ref: differentCasePath }), null,
      "case-distinct workflow files must not inherit trusted identity");
    assert.equal(factoryWorkflowRole({ ...candidate, job_workflow_ref: differentCasePath }), null,
      "reusable workflow identity must also preserve path case");
    const differentCaseRef = candidate.workflow_ref.replace("@refs/heads/main", "@refs/heads/Main");
    assert.equal(factoryWorkflowRole({ ...candidate, workflow_ref: differentCaseRef, job_workflow_ref: differentCaseRef }), null,
      "case-distinct Git refs must not inherit trusted identity");
    assert.equal(factoryWorkflowRole({ ...candidate, job_workflow_ref: differentCaseRef }), null);
    const lowerRepoRef = candidate.workflow_ref.replace(repo, repo.toLowerCase());
    assert.equal(factoryWorkflowRole({ ...candidate, workflow_ref: lowerRepoRef, job_workflow_ref: lowerRepoRef }), candidate === smoke ? "smoke" : "worker",
      "repository login casing alone remains compatible");
  }
  assert.equal(factoryWorkflowRole({ ...smoke, job_workflow_ref: undefined }), "smoke",
    "standard workflows may omit job_workflow_ref");
});

test("repository owner and trusted workflow SHA claims are mandatory", () => {
  for (const candidate of [
    { ...smoke, repository_owner: "other-owner" },
    { ...smoke, repository_id: "999" },
    { ...smoke, repository_owner_id: "999" },
    { ...smoke, workflow_sha: "invalid" },
    { ...worker, repository_owner: "other-owner" },
    { ...worker, workflow_sha: "invalid" },
  ]) {
    assert.equal(factoryWorkflowRole(candidate), null);
  }
});

test("legacy pull_request, feature push, and non-main dispatch smoke roles are rejected", () => {
  for (const candidate of [
    claims("factory-local-loop-windows-validation.yml", "refs/pull/706/merge", "pull_request"),
    claims("factory-local-loop-windows-validation.yml", "refs/heads/feat/factory-local-loop-v1", "push"),
    claims("factory-local-loop-windows-validation.yml", "refs/heads/feat/factory-local-loop-v1", "workflow_dispatch"),
    claims("factory-local-loop-windows-validation.yml", "refs/heads/codex/factory-p0-local-loop-682", "workflow_dispatch"),
  ]) {
    assert.equal(factoryWorkflowRole(candidate), null);
    assert.equal(factoryActionAuthorized(candidate, "acquire", smokeScope), false);
  }
});

test("target-event claims cannot authorize coordinator access without a verified candidate binding", () => {
  const target = claims("factory-local-loop-windows-validation.yml", "refs/heads/main", "pull_request_target", {
    base_ref: "main",
    head_ref: "codex/factory-global-system-breaker-v1",
    sha: "a".repeat(40),
    aud: "gcan-factory-control-plane",
  });
  for (const c of [
    target,
    { ...target, sha: "d7e4827d02bf39731bbb7b7f43e9724fd5811332" },
    { ...target, pull_request_number: 789, candidate_sha: "d7e4827d02bf39731bbb7b7f43e9724fd5811332" },
    { ...target, head_ref: "other-branch" },
    { ...target, repository: "other/repo" },
    { ...target, workflow_ref: worker.workflow_ref },
  ]) {
    assert.equal(factoryWorkflowRole(c), null);
    for (const action of ["acquire", "renew", "release", "assert", "persist_state", "reserve_publication", "record_publication", "issue_intake_intent"]) {
      assert.equal(factoryActionAuthorized(c, action, smokeScope), false);
      assert.equal(factoryActionAuthorized(c, action, workerScope), false);
    }
  }
});


test("accepts only the current main run and workflow SHA for smoke authorization", async () => {
  const currentSha = "c".repeat(40);
  const currentSmoke = { ...smoke, sha: currentSha, workflow_sha: currentSha };
  const currentMainFetch = async (input, init) => {
    assert.equal(String(input), "https://api.github.com/repos/" + repo + "/branches/main");
    assert.equal(init?.cache, "no-store");
    return new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentSmoke, currentMainFetch), true);
  assert.equal(await isCurrentFactoryWorkflowRevision({ ...currentSmoke, workflow_sha: "d".repeat(40) }, currentMainFetch), false);
  assert.equal(await isCurrentFactoryWorkflowRevision({ ...currentSmoke, sha: "e".repeat(40) }, currentMainFetch), false);
});

test("checks the current main SHA for the trusted preflight worker role too", async () => {
  const currentSha = "f".repeat(40);
  const currentWorker = { ...worker, sha: currentSha, workflow_sha: currentSha };
  const currentMainFetch = async () => new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  assert.equal(await isCurrentFactoryWorkflowRevision(currentWorker, currentMainFetch), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(currentWorker, async () =>
    new Response(JSON.stringify({ commit: { sha: "e".repeat(40) } }), { status: 200 })), false);
});

test("fails closed when GitHub cannot provide current main provenance", async () => {
  const unavailable = async () => new Response("unavailable", { status: 503 });
  assert.equal(await isCurrentFactoryWorkflowRevision(smoke, unavailable), false);
  const malformed = async () => new Response(JSON.stringify({ commit: { sha: "not-a-sha" } }), { status: 200 });
  assert.equal(await isCurrentFactoryWorkflowRevision(smoke, malformed), false);
});


test("caches freshness only within the same OIDC run attempt and rechecks a GitHub re-run", async () => {
  const currentSha = "f".repeat(40);
  const currentRun = {
    ...smoke,
    sha: currentSha,
    workflow_sha: currentSha,
    run_id: "991827",
    run_attempt: "1",
    exp: Math.floor(Date.now() / 1000) + 300,
  };
  let fetchCalls = 0;
  const currentMainFetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, currentMainFetch), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, async () => {
    throw new Error("same run attempt should use its successful freshness cache");
  }), true);
  assert.equal(fetchCalls, 1, "repeated Coordinator RPCs in one run attempt must not spend one GitHub API request each");

  const rerun = { ...currentRun, run_attempt: "2" };
  assert.equal(await isCurrentFactoryWorkflowRevision(rerun, async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ commit: { sha: "e".repeat(40) } }), { status: 200 });
  }), false, "a GitHub re-run has a new attempt and must revalidate against current main");
  assert.equal(fetchCalls, 2);
});

test("critical actions recheck main within a run attempt and invalidate a stale positive cache", async () => {
  const currentSha = "a".repeat(40);
  const movedSha = "b".repeat(40);
  const response = (sha) => async () => new Response(JSON.stringify({ commit: { sha } }), { status: 200 });
  for (const [index, action] of ["acquire", "assert", "reserve_publication", "issue_intake_intent"].entries()) {
    const currentRun = { ...worker, sha: currentSha, workflow_sha: currentSha,
      run_id: String(991900 + index), exp: Math.floor(Date.now() / 1000) + 300 };
    assert.equal(factoryActionRequiresUncachedMain(action), true, action);
    assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, response(currentSha)), true);
    assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, response(movedSha), factoryActionRequiresUncachedMain(action)), false, action);
    assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, response(movedSha)), false, "stale positive cache must be evicted");
  }
});

test("critical API failure clears the positive cache while ordinary renewal remains bounded", async () => {
  const currentSha = "a".repeat(40);
  const currentRun = { ...worker, sha: currentSha, workflow_sha: currentSha,
    run_id: "991999", exp: Math.floor(Date.now() / 1000) + 300 };
  const current = async () => new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  const unavailable = async () => { throw new Error("GitHub unavailable"); };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, current), true);
  for (const action of ["renew", "persist_state", "release", "record_publication"]) {
    assert.equal(factoryActionRequiresUncachedMain(action), false, action);
  }
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, unavailable, factoryActionRequiresUncachedMain("renew")), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, unavailable, factoryActionRequiresUncachedMain("reserve_publication")), false);
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, unavailable), false);
});
