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


import { readFileSync } from "node:fs";

test("marks workflow events without a unique PR as NOT_APPLICABLE, not accepted", () => {
  const workflow = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const noPrBranch = workflow.split("if (!prNumber) {")[1]?.split("const prResponse")[0] ?? "";
  assert.match(noPrBranch, /acceptance_result', 'NOT_APPLICABLE'/);
  assert.match(noPrBranch, /PR Acceptance Gate — NOT APPLICABLE/);
  assert.match(noPrBranch, /no acceptance decision was made/);
});
