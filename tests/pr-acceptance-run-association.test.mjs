import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { matchesPullRequestRun } = require("../scripts/pr-acceptance-policy.cjs");

const currentSha = "a".repeat(40);
const staleAssociatedSha = "b".repeat(40);
const pull = {
  number: 706,
  head: { sha: currentSha, ref: "codex/factory-p0-local-loop-682" },
  base: { ref: "main" },
};

test("accepts exact workflow SHA when GitHub's nested PR association retains an older head SHA", () => {
  const run = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    pull_requests: [{
      number: pull.number,
      head: { ref: pull.head.ref, sha: staleAssociatedSha },
      base: { ref: pull.base.ref },
    }],
  };
  assert.equal(matchesPullRequestRun(run, pull), true);
});

test("rejects a workflow run whose authoritative top-level SHA is not the current PR head", () => {
  const run = {
    event: "pull_request",
    head_sha: staleAssociatedSha,
    head_branch: pull.head.ref,
    pull_requests: [{
      number: pull.number,
      head: { ref: pull.head.ref, sha: currentSha },
      base: { ref: pull.base.ref },
    }],
  };
  assert.equal(matchesPullRequestRun(run, pull), false);
});

test("rejects associations to a different PR, head ref, or base ref", () => {
  const baseRun = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    pull_requests: [{
      number: pull.number,
      head: { ref: pull.head.ref, sha: staleAssociatedSha },
      base: { ref: pull.base.ref },
    }],
  };
  for (const candidate of [
    { ...baseRun.pull_requests[0], number: pull.number + 1 },
    { ...baseRun.pull_requests[0], head: { ref: "other-branch", sha: currentSha } },
    { ...baseRun.pull_requests[0], base: { ref: "release" } },
  ]) {
    assert.equal(matchesPullRequestRun({ ...baseRun, pull_requests: [candidate] }, pull), false);
  }
});

test("accepts empty GitHub nested PR associations only with an independently proven unique PR identity", () => {
  const run = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    pull_requests: [],
  };
  assert.equal(matchesPullRequestRun(run, pull), false);
  assert.equal(matchesPullRequestRun(run, pull, true), true);
  assert.equal(matchesPullRequestRun({ ...run, head_sha: staleAssociatedSha }, pull, true), false);
  assert.equal(matchesPullRequestRun({ ...run, head_branch: "other-branch" }, pull, true), false);
  assert.equal(matchesPullRequestRun({ ...run, event: "push" }, pull, true), false);
});

test("treats absent or null nested PR associations as unavailable, not as an identity match", () => {
  for (const run of [
    { event: "pull_request", head_sha: currentSha, head_branch: pull.head.ref },
    { event: "pull_request", head_sha: currentSha, head_branch: pull.head.ref, pull_requests: null },
  ]) {
    assert.equal(matchesPullRequestRun(run, pull), false);
    assert.equal(matchesPullRequestRun(run, pull, true), true);
  }
});
