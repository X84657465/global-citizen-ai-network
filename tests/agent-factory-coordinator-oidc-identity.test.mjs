import test from "node:test";
import assert from "node:assert/strict";
import { validateFactoryCoordinatorOidcIdentity } from "../lib/agent-factory-coordinator-oidc-identity.mjs";

const repository = "X84657465/global-citizen-ai-network";
const workflowRef = repository + "/.github/workflows/factory-local-loop-windows-validation.yml@refs/heads/main";
const workflowSha = "a".repeat(40);
const sha = "b".repeat(40);
const env = {
  GITHUB_REPOSITORY: repository,
  GITHUB_REPOSITORY_OWNER: "X84657465",
  GITHUB_ACTOR: "X84657465",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_WORKFLOW_SHA: workflowSha,
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "123456",
  GITHUB_RUN_ATTEMPT: "2",
  FACTORY_CANDIDATE_PR_NUMBER: "789",
  FACTORY_CANDIDATE_HEAD_SHA: "c".repeat(40),
};
const claims = {
  iss: "https://token.actions.githubusercontent.com",
  aud: "gcan-factory-control-plane",
  repository,
  repository_owner: "X84657465",
  repository_id: "1460944830",
  repository_owner_id: "95466521",
  actor: "X84657465",
  ref: "refs/heads/main",
  event_name: "workflow_dispatch",
  workflow_ref: workflowRef,
  job_workflow_ref: workflowRef,
  workflow_sha: workflowSha,
  sha,
  run_id: "123456",
  run_attempt: "2",
  sub: "repo:x84657465@95466521/global-citizen-ai-network@1460944830:ref:refs/heads/main",
};

test("accepts an owner-triggered exact main workflow_dispatch OIDC identity and candidate binding", () => {
  const identity = validateFactoryCoordinatorOidcIdentity(claims, env);
  assert.equal(identity.repository, repository);
  assert.equal(identity.workflow_ref, workflowRef);
  assert.equal(identity.candidate_pr_number, 789);
  assert.equal(identity.candidate_head_sha, "c".repeat(40));
  assert.equal(identity.run_id, "123456");
  assert.equal(identity.run_attempt, "2");
});

test("normalizes case-insensitive GitHub repository and account logins", () => {
  const lowerRepository = repository.toLowerCase();
  const lowerOwner = "x84657465";
  const lowerWorkflowRef = lowerRepository + "/.github/workflows/factory-local-loop-windows-validation.yml@refs/heads/main";
  assert.doesNotThrow(() => validateFactoryCoordinatorOidcIdentity({
    ...claims, repository: lowerRepository, repository_owner: lowerOwner, actor: lowerOwner,
    workflow_ref: lowerWorkflowRef, job_workflow_ref: lowerWorkflowRef,
    sub: "repo:x84657465@95466521/global-citizen-ai-network@1460944830:ref:refs/heads/main",
  }, { ...env, GITHUB_REPOSITORY: lowerRepository, GITHUB_REPOSITORY_OWNER: lowerOwner, GITHUB_ACTOR: lowerOwner }));
});

test("accepts an audience array only when it contains the Factory coordinator audience", () => {
  assert.doesNotThrow(() => validateFactoryCoordinatorOidcIdentity({ ...claims, aud: ["other", claims.aud] }, env));
  assert.throws(() => validateFactoryCoordinatorOidcIdentity({ ...claims, aud: ["other"] }, env), /audience/);
});

test("rejects a wrong or missing repository, owner, actor, branch, or event", () => {
  for (const [patch, envPatch, reason] of [
    [{ repository: "other/repo" }, {}, /OIDC repository claim/],
    [{ repository_owner: "attacker" }, {}, /OIDC repository owner claim/],
    [{ repository_id: "999" }, {}, /OIDC repository ID/],
    [{ repository_owner_id: "999" }, {}, /OIDC repository owner ID/],
    [{ actor: "attacker" }, {}, /owner actor/],
    [{ ref: "refs/heads/feature" }, {}, /main ref/],
    [{ event_name: "pull_request_target" }, {}, /workflow event/],
    [{}, { GITHUB_ACTOR: "attacker" }, /owner actor/],
    [{}, { GITHUB_REF: "refs/heads/feature" }, /main ref/],
  ]) {
    assert.throws(() => validateFactoryCoordinatorOidcIdentity({ ...claims, ...patch }, { ...env, ...envPatch }), reason);
  }
});

test("rejects wrong workflow provenance, subject, SHA, run ID, or attempt", () => {
  for (const [patch, envPatch, reason] of [
    [{ workflow_ref: repository + "/.github/workflows/other.yml@refs/heads/main" }, {}, /trusted workflow ref/],
    [{ workflow_ref: workflowRef.replace("factory-local-loop", "Factory-local-loop") }, {}, /trusted workflow ref/],
    [{ job_workflow_ref: workflowRef.replace("factory-local-loop", "Factory-local-loop") }, {}, /job workflow ref/],
    [{ workflow_ref: workflowRef.replace("@refs/heads/main", "@refs/heads/Main") }, {}, /trusted workflow ref/],
    [{ job_workflow_ref: workflowRef.replace("@refs/heads/main", "@refs/heads/Main") }, {}, /job workflow ref/],
    [{ job_workflow_ref: "attacker/workflow" }, {}, /job workflow ref/],
    [{ workflow_sha: "d".repeat(40) }, {}, /trusted workflow SHA/],
    [{ sha: "e".repeat(40) }, {}, /run SHA/],
    [{ sub: "repo:" + repository + ":ref:refs/heads/feature" }, {}, /OIDC subject/],
    [{ run_id: "999" }, {}, /run ID/],
    [{ run_attempt: "3" }, {}, /run attempt/],
    [{}, { GITHUB_WORKFLOW_SHA: "invalid" }, /trusted workflow SHA/],
  ]) {
    assert.throws(() => validateFactoryCoordinatorOidcIdentity({ ...claims, ...patch }, { ...env, ...envPatch }), reason);
  }
});

test("rejects missing or malformed candidate PR/SHA binding", () => {
  assert.throws(() => validateFactoryCoordinatorOidcIdentity(claims, { ...env, FACTORY_CANDIDATE_PR_NUMBER: "0" }), /candidate PR number/);
  assert.throws(() => validateFactoryCoordinatorOidcIdentity(claims, { ...env, FACTORY_CANDIDATE_HEAD_SHA: "not-a-sha" }), /candidate HEAD SHA/);
  assert.throws(() => validateFactoryCoordinatorOidcIdentity(null, env), /claims are required/);
});

test("rejects zero and noncanonical OIDC execution identifiers before fencing", () => {
  for (const value of ["0", "00", "01", "9007199254740992"]) {
    assert.throws(() => validateFactoryCoordinatorOidcIdentity({...claims,run_id:value}, {...env,GITHUB_RUN_ID:value}), /run ID/);
    assert.throws(() => validateFactoryCoordinatorOidcIdentity({...claims,run_attempt:value}, {...env,GITHUB_RUN_ATTEMPT:value}), /run attempt/);
  }
  for (const value of [" 789", "7.89e2", "0x315", "0789", "789.0"]) {
    assert.throws(() => validateFactoryCoordinatorOidcIdentity(claims, {...env,FACTORY_CANDIDATE_PR_NUMBER:value}), /candidate PR number/);
  }
});
