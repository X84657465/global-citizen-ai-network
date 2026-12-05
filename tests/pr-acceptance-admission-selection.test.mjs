import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { isNoopSkippedWorkflowRun } = require("../scripts/pr-acceptance-policy.cjs");

test("metadata-only all-skipped admission run is ignored", () => {
  const run = { status: "completed", conclusion: "skipped" };
  const jobs = [
    { status: "completed", conclusion: "skipped" },
    { status: "completed", conclusion: "skipped" },
  ];
  assert.equal(isNoopSkippedWorkflowRun(run, jobs), true);
});

test("real admission failures remain authoritative and block selection", () => {
  assert.equal(isNoopSkippedWorkflowRun(
    { status: "completed", conclusion: "failure" },
    [{ status: "completed", conclusion: "failure" }, { status: "completed", conclusion: "skipped" }]
  ), false);
});

test("successful or partially executed runs are never discarded as metadata-only", () => {
  assert.equal(isNoopSkippedWorkflowRun(
    { status: "completed", conclusion: "success" },
    [{ status: "completed", conclusion: "skipped" }, { status: "completed", conclusion: "success" }]
  ), false);
  assert.equal(isNoopSkippedWorkflowRun(
    { status: "completed", conclusion: "skipped" },
    [{ status: "completed", conclusion: "success" }, { status: "completed", conclusion: "skipped" }]
  ), false);
});

test("missing, empty, or incomplete job evidence fails closed", () => {
  const skipped = { status: "completed", conclusion: "skipped" };
  assert.equal(isNoopSkippedWorkflowRun(skipped, []), false);
  assert.equal(isNoopSkippedWorkflowRun(skipped, null), false);
  assert.equal(isNoopSkippedWorkflowRun(skipped, [{ status: "queued", conclusion: null }]), false);
});

test("trusted acceptance workflow delegates exact-identity admission selection and keeps unreadable evidence on HOLD", async () => {
  const { readFile } = await import("node:fs/promises");
  const workflow = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(workflow, /const selectSuccessfulAdmissionAttempt = async runs =>/);
  assert.match(workflow, /policy\.selectStructuredCandidateAdmissionRun\(matchingAdmissionRuns, admissionIdentity, selectSuccessfulAdmissionAttempt\)/);
  assert.match(workflow, /policy\.isNoopSkippedWorkflowRun\(run, skippedJobs\)/);
  assert.match(workflow, /return \{ run, jobs: \[\], identityComplete: true \}/);
  assert.match(workflow, /selectedAdmissionJobs = selectedAdmissionEvidence\?\.jobs \|\| \[\]/);
  assert.match(workflow, /run\.status !== 'completed' \|\| run\.conclusion !== 'success'/);
});

test("startup-failure run with zero jobs is not treated as a no-op skip", () => {
  assert.equal(isNoopSkippedWorkflowRun(
    { status: "completed", conclusion: "startup_failure" },
    []
  ), false);
});


test("newest structured admission attempt with conflicting top-level identity remains selected as HOLD evidence", async () => {
  const {
    matchesTrustedCandidateAdmissionAssociationRun,
    hasTrustedCandidateAdmissionTopLevelIdentity,
    selectStructuredCandidateAdmissionRun,
  } = require("../scripts/pr-acceptance-policy.cjs");
  const identity = {
    prNumber: 1130,
    headSha: "1ff40b45355665f29d6edfa40b3fdb071ace502f",
    baseSha: "b9aa32e5e3063bf94c42336dae96691a15718f9e",
    headRef: "fix/acceptance-admission-success-selection-current-main-20261205",
    baseRef: "main",
    headRepoId: 1460944830,
    baseRepoId: 1460944830,
  };
  const conflictingAttempt = {
    event: "pull_request_target",
    head_sha: identity.headSha,
    path: ".github/workflows/factory-candidate-admission.yml",
    run_attempt: 1,
    head_branch: "unexpected-branch",
    repository: { id: 999999999 },
    pull_requests: [{
      number: identity.prNumber,
      head: { ref: identity.headRef, repo: { id: identity.headRepoId } },
      base: { ref: identity.baseRef, sha: identity.baseSha, repo: { id: identity.baseRepoId } },
    }],
  };

  assert.equal(matchesTrustedCandidateAdmissionAssociationRun(conflictingAttempt, identity), true);
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity(conflictingAttempt, identity), false);
  const selected = await selectStructuredCandidateAdmissionRun(
    [conflictingAttempt],
    identity,
    async runs => runs[0]
  );
  assert.equal(selected, conflictingAttempt);
});
