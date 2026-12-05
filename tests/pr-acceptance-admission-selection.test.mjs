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
