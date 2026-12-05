import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const policy = require("../scripts/pr-acceptance-policy.cjs");
const { candidateAdmissionBindingArtifactName: name, verifyCandidateAdmissionBindingArtifact: verify, ...legacyPolicy } = policy;
const workflow = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
const start = workflow.indexOf("let candidateAdmission = { applicable: candidateAdmissionApplicable");
const end = workflow.indexOf("const reviews = await github.paginate", start);
assert.ok(start >= 0 && end > start, "locate the live workflow selection code");
const select = new vm.Script("(async () => { " + workflow.slice(start, end) + "return candidateAdmission; })()");

const owner = "factory-fixture";
const repo = "project";
const path = ".github/workflows/factory-candidate-admission.yml";
const prNumber = 1076;
const headSha = "a".repeat(40);
const baseSha = "b".repeat(40);
const run = {
  id: 9, run_attempt: 1, event: "pull_request_target", path,
  head_sha: headSha, head_branch: "candidate", repository: { id: 1 },
  created_at: "2026-12-05T10:00:00Z", status: "completed", conclusion: "success",
  pull_requests: [{ number: prNumber, head: { ref: "candidate", sha: headSha, repo: { id: 1 } },
    base: { ref: "main", sha: baseSha, repo: { id: 1 } } }],
};
const pr = { head: run.pull_requests[0].head, base: run.pull_requests[0].base };
const identity = { runId: run.id, runAttempt: run.run_attempt, prNumber, headSha, baseSha };
const manifest = {
  schema: "gcan.trusted-candidate-admission-binding.v1", repository: owner + "/" + repo,
  workflow_path: path, event: run.event, run_id: run.id, run_attempt: run.run_attempt,
  pr_number: prNumber, head_sha: headSha, base_sha: baseSha,
};
const artifact = { id: 10, name: name(identity), expired: false, size_in_bytes: 128 };
const readPolicy = {
  ...policy,
  // Keep the actual manifest verifier; substitute only decoding ZIP bytes.
  verifyCandidateAdmissionBindingArtifact: (github, owner, repo, artifact, identity) =>
    verify(github, owner, repo, artifact, identity, async data => data),
};

async function evaluate(trustedPolicy, artifacts, contents = manifest) {
  const calls = [];
  const github = {
    request: async () => ({ data: { id: 7, path } }),
    paginate: async (fn, args) => fn(args),
    rest: { actions: {
      listWorkflowRuns: async () => [run],
      listWorkflowRunArtifacts: async () => { calls.push("artifacts"); return artifacts; },
      downloadArtifact: async () => { calls.push("download"); return { data: JSON.stringify(contents) }; },
      listJobsForWorkflowRunAttempt: async () => { calls.push("jobs"); return { data: { jobs: [] } }; },
    } },
  };
  const evidence = await select.runInNewContext({
    github, owner, repo, pr, prNumber, headSha, policy: trustedPolicy, candidateAdmissionApplicable: true,
  });
  return { evidence, calls };
}

test("a matching green run stays missing when the trusted base lacks binding helpers", async () => {
  const { evidence, calls } = await evaluate(legacyPolicy, [artifact]);
  assert.equal(evidence.status, "missing");
  assert.equal(evidence.runId, null);
  assert.deepEqual(calls, []);
});

test("a matching green run stays missing when it has only legacy TAP evidence", async () => {
  const { evidence, calls } = await evaluate(readPolicy, [{ ...artifact, name: "factory-admission-tap-9-1" }]);
  assert.equal(evidence.status, "missing");
  assert.deepEqual(calls, ["artifacts"]);
});

test("a binding with the wrong attempt is rejected even when its artifact name is exact", async () => {
  const { evidence, calls } = await evaluate(readPolicy, [artifact], { ...manifest, run_attempt: 2 });
  assert.equal(evidence.status, "missing");
  assert.deepEqual(calls, ["artifacts", "download"]);
});

test("the exact binding permits loading exact-attempt jobs, not blanket approval", async () => {
  const { evidence, calls } = await evaluate(readPolicy, [artifact]);
  assert.equal(evidence.runId, run.id);
  assert.equal(evidence.runAttempt, run.run_attempt);
  assert.equal(evidence.trustedWorkflowSha, baseSha);
  assert.deepEqual(calls, ["artifacts", "download", "jobs"]);
});
