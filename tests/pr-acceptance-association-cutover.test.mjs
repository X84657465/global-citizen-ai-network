import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
const require = createRequire(import.meta.url);
const policy = require("../scripts/pr-acceptance-policy.cjs");
const identity = {
  prNumber: 1130, headSha: "a".repeat(40), baseSha: "b".repeat(40),
  headRef: "candidate", baseRef: "main", headRepoId: 1, baseRepoId: 1,
};
const run = {
  id: 1, run_attempt: 1, event: "pull_request_target", conclusion: "success",
  path: ".github/workflows/factory-candidate-admission.yml",
  head_sha: identity.headSha, head_branch: identity.headRef, repository: { id: 1 }, head_repository: { id: 1 },
  display_title: `Factory Trusted Candidate Admission — PR #1130 — HEAD ${identity.headSha} — BASE ${identity.baseSha}`,
  pull_requests: [{ number: 1130, head: { ref: "candidate", repo: { id: 1 } },
    base: { ref: "main", sha: identity.baseSha, repo: { id: 1 } } }],
};

test("new association helper requires structured evidence without changing historical title matching", () => {
  const legacy = { ...run, pull_requests: [], head_branch: undefined, repository: undefined, head_repository: undefined };
  assert.equal(policy.matchesTrustedCandidateAdmissionRun(legacy, identity), true);
  assert.equal(policy.matchesTrustedCandidateAdmissionAssociationRun(legacy, identity), false);
  assert.equal(policy.matchesTrustedCandidateAdmissionAssociationRun(run, identity), true);
});

test("a newer structured attempt with incompatible top-level identity still reaches the selector", async () => {
  const conflicting = { ...run, id: 2, head_branch: "different", repository: { id: 2 } };
  for (const newer of [conflicting, { ...run, id: 2, head_branch: undefined, repository: undefined }]) {
    assert.equal(policy.matchesTrustedCandidateAdmissionAssociationRun(newer, identity), true);
    assert.equal(policy.hasTrustedCandidateAdmissionTopLevelIdentity(newer, identity), false);
    const result = await policy.selectStructuredCandidateAdmissionRun([run, newer], identity, attempts => {
      assert.deepEqual(attempts.map(a => a.id), [1, 2]);
      return policy.hasTrustedCandidateAdmissionTopLevelIdentity(attempts.at(-1), identity) ? "eligible" : "hold";
    });
    assert.equal(result, "hold");
  }
  assert.equal(policy.hasTrustedCandidateAdmissionTopLevelIdentity(run, identity), true);
});

test("the additive matcher rejects stale base and incorrect workflow source", () => {
  const stale = { ...run, pull_requests: [{ ...run.pull_requests[0], base: {
    ...run.pull_requests[0].base, sha: "c".repeat(40),
  } }] };
  assert.equal(policy.matchesTrustedCandidateAdmissionAssociationRun(stale, identity), false);
  assert.equal(policy.matchesTrustedCandidateAdmissionAssociationRun({ ...run, path: ".github/workflows/ci.yml" }, identity), false);
});

test("metadata-only attempts and duplicate PR associations cannot reach structured selection", async () => {
  const metadata = { ...run, id: 2, display_title: "Factory Trusted Candidate Admission metadata-only — PR #1130" };
  const duplicate = { ...run, id: 3, pull_requests: [...run.pull_requests, ...run.pull_requests] };
  const selected = await policy.selectStructuredCandidateAdmissionRun([metadata, duplicate, run], identity, attempts => attempts);
  assert.deepEqual(selected.map(item => item.id), [1]);
});
