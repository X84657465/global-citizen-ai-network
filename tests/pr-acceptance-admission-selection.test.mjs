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
  assert.match(workflow, /policy\.selectCandidateAdmissionRun\(matchingAdmissionRuns, admissionIdentity, selectSuccessfulAdmissionAttempt\)/);
  assert.match(workflow, /policy\.isNoopSkippedWorkflowRun\(run, skippedJobs\)/);
  assert.match(workflow, /return \{ run, jobs: \[\] \}/);
  assert.match(workflow, /selectedAdmissionJobs = selectedAdmissionEvidence\?\.jobs \|\| \[\]/);
  assert.match(workflow, /run\.status !== 'completed' \|\| run\.conclusion !== 'success'/);
});

test("startup-failure run with zero jobs is not treated as a no-op skip", () => {
  assert.equal(isNoopSkippedWorkflowRun(
    { status: "completed", conclusion: "startup_failure" },
    []
  ), false);
});

test("candidate admission selection keeps the newest startup failure authoritative", async () => {
  const { selectCandidateAdmissionRun } = require("../scripts/pr-acceptance-policy.cjs");
  const identity = {
    prNumber: 1123, headSha: "a".repeat(40), baseSha: "b".repeat(40),
    headRef: "fix/acceptance-admission-success-selection-20261205", baseRef: "main",
    headRepoId: 1460944830, baseRepoId: 1460944830,
  };
  const associated = {
    event: "pull_request_target", path: ".github/workflows/factory-candidate-admission.yml",
    head_sha: identity.headSha, run_attempt: 1,
    pull_requests: [{
      number: identity.prNumber, head: { ref: identity.headRef, repo: { id: identity.headRepoId } },
      base: { ref: identity.baseRef, sha: identity.baseSha, repo: { id: identity.baseRepoId } },
    }],
  };
  const olderSuccess = {
    ...associated, id: 1, created_at: "2026-12-05T07:00:00Z",
    status: "completed", conclusion: "success",
  };
  const newestStartupFailure = {
    ...associated, id: 2, created_at: "2026-12-05T08:00:00Z",
    status: "completed", conclusion: "startup_failure",
  };
  const selected = await selectCandidateAdmissionRun(
    [olderSuccess, newestStartupFailure], identity,
    async runs => {
      const ordered = [...runs].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      for (const run of ordered) {
        if (run.status !== "completed" || run.conclusion !== "success") return { run, jobs: [] };
        return { run, jobs: [{ name: "trusted validation", conclusion: "success" }] };
      }
      return null;
    }
  );
  assert.equal(selected.run.id, 2);
  assert.deepEqual(selected.jobs, []);
});
