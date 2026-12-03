import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { matchesPullRequestRun, getPullRequestHeadFilter, isUnambiguousPullRequestFallback, selectLatestPreMergeAttempt, splitCreatedAtRange, collectCompleteWorkflowRuns } = require("../scripts/pr-acceptance-policy.cjs");

const currentSha = "a".repeat(40);
const staleAssociatedSha = "b".repeat(40);
const pull = {
  number: 706,
  head: { sha: currentSha, ref: "codex/factory-p0-local-loop-682", repo: { id: 11, full_name: "fork-owner/project", owner: { login: "fork-owner" } } },
  base: { ref: "main", repo: { id: 22 } },
  created_at: "2026-11-30T08:00:00Z",
  merged_at: "2026-11-30T08:30:00Z",
};
const runCreatedAt = "2026-11-30T08:10:00Z";
const fallbackRun = {
  event: "pull_request",
  head_sha: currentSha,
  head_branch: pull.head.ref,
  head_repository: { id: 11, full_name: pull.head.repo.full_name },
  repository: { id: 22 },
  created_at: runCreatedAt,
  pull_requests: [],
};
const issueEvent = (id, event, created_at) => ({
  id, event, created_at, url: "https://api.github.com/repos/example/project/issues/events/" + id,
});
const fallbackEvidence = {
  candidates: [pull],
  issueEvents: [issueEvent(2, "merged", pull.merged_at)],
};

test("accepts exact workflow SHA when GitHub's nested PR association retains an older head SHA", () => {
  const run = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    head_repository: { id: 11 },
    repository: { id: 22 },
    pull_requests: [{
      number: pull.number,
      head: { ref: pull.head.ref, sha: staleAssociatedSha, repo: { id: 11 } },
      base: { ref: pull.base.ref, repo: { id: 22 } },
    }],
  };
  assert.equal(matchesPullRequestRun(run, pull), true);
});

test("rejects a workflow run whose authoritative top-level SHA is not the current PR head", () => {
  const run = {
    event: "pull_request",
    head_sha: staleAssociatedSha,
    head_branch: pull.head.ref,
    head_repository: { id: 11 },
    repository: { id: 22 },
    pull_requests: [{
      number: pull.number,
      head: { ref: pull.head.ref, sha: currentSha, repo: { id: 11 } },
      base: { ref: pull.base.ref, repo: { id: 22 } },
    }],
  };
  assert.equal(matchesPullRequestRun(run, pull), false);
});

test("rejects associations to a different PR, head ref, or base ref", () => {
  const baseRun = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    head_repository: { id: 11 },
    repository: { id: 22 },
    pull_requests: [{
      number: pull.number,
      head: { ref: pull.head.ref, sha: staleAssociatedSha, repo: { id: 11 } },
      base: { ref: pull.base.ref, repo: { id: 22 } },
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
  assert.equal(matchesPullRequestRun(fallbackRun, pull), false);
  assert.equal(matchesPullRequestRun(fallbackRun, pull, fallbackEvidence), true);
  assert.equal(matchesPullRequestRun(fallbackRun, pull, { ...fallbackEvidence, candidates: [] }), false);
  assert.equal(matchesPullRequestRun({ ...fallbackRun, head_repository: { full_name: "other-fork/project" } }, pull, fallbackEvidence), false);
  assert.equal(matchesPullRequestRun({ ...fallbackRun, head_repository: null }, pull, fallbackEvidence), false);
  assert.equal(matchesPullRequestRun({ ...fallbackRun, head_sha: staleAssociatedSha }, pull, fallbackEvidence), false);
  assert.equal(matchesPullRequestRun({ ...fallbackRun, head_branch: "other-branch" }, pull, fallbackEvidence), false);
  assert.equal(matchesPullRequestRun({ ...fallbackRun, event: "push" }, pull, fallbackEvidence), false);
});

test("treats absent or null nested PR associations as unavailable, not as an identity match", () => {
  for (const pull_requests of [undefined, null]) {
    const run = { ...fallbackRun, pull_requests };
    assert.equal(matchesPullRequestRun(run, pull), false);
    assert.equal(matchesPullRequestRun(run, pull, fallbackEvidence), true);
  }
});

test("rejects a successful pre-merge run created before the PR was retargeted to main", () => {
  const run = { ...fallbackRun, status: "completed", conclusion: "success", updated_at: "2026-11-30T08:15:00Z" };
  const evidence = {
    ...fallbackEvidence,
    issueEvents: [
      issueEvent(1, "base_ref_changed", "2026-11-30T08:20:00Z"),
      ...fallbackEvidence.issueEvents,
    ],
  };
  assert.equal(matchesPullRequestRun(run, pull, evidence), false);
  // Completing after the retarget cannot make an earlier run eligible.
  const completedAfterRetarget = { ...run, updated_at: "2026-11-30T08:21:00Z" };
  assert.equal(matchesPullRequestRun(completedAfterRetarget, pull, evidence), false);
  assert.equal(matchesPullRequestRun({ ...fallbackRun, created_at: "2026-11-30T08:25:00Z" }, pull, evidence), true);
});

test("rejects fallback when the historical base or event ordering cannot be verified", () => {
  for (const issueEvents of [undefined, [], [issueEvent(2, "merged", runCreatedAt)],
    ...[runCreatedAt, undefined].map(created_at => [
      issueEvent(1, "base_ref_changed", created_at), ...fallbackEvidence.issueEvents,
    ])]) {
    assert.equal(matchesPullRequestRun(fallbackRun, pull, { ...fallbackEvidence, issueEvents }), false);
  }
  for (const created_at of [undefined, "2026-11-30T07:59:00Z", pull.merged_at]) {
    assert.equal(matchesPullRequestRun({ ...fallbackRun, created_at }, pull, fallbackEvidence), false);
  }
});

test("uses the fork owner for head filtering and refuses fallback when the fork repository was deleted", () => {
  assert.equal(getPullRequestHeadFilter(pull), "fork-owner:codex/factory-p0-local-loop-682");
  assert.equal(getPullRequestHeadFilter({ ...pull, head: { ...pull.head, repo: null } }), null);
});

test("fallback uniqueness spans every base branch but remains scoped to the exact head repository", () => {
  const competitor = { ...pull, number: pull.number + 1, base: { ref: "release" } };
  assert.equal(isUnambiguousPullRequestFallback(fallbackRun, pull, [pull]), true);
  assert.equal(isUnambiguousPullRequestFallback(fallbackRun, pull, [pull, competitor]), false);
  const otherFork = { ...competitor, head: { ...pull.head, repo: { id: 33, full_name: "other-fork/project" } } };
  assert.equal(isUnambiguousPullRequestFallback(fallbackRun, pull, [pull, otherFork]), true);
});

test("does not rule out a same-branch PR based on its current SHA", () => {
  const competitor = {
    ...pull,
    number: pull.number + 1,
    head: { ...pull.head, sha: staleAssociatedSha },
    base: { ref: "release" },
  };
  const matchesWithCompetitor = (candidate) =>
    matchesPullRequestRun(fallbackRun, pull, { ...fallbackEvidence, candidates: [pull, candidate] });

  assert.equal(matchesWithCompetitor(competitor), false);
  assert.equal(matchesWithCompetitor({ ...competitor, created_at: runCreatedAt }), false);
  assert.equal(matchesWithCompetitor({ ...competitor, created_at: undefined }), false);
  assert.equal(matchesWithCompetitor({ ...competitor, head: { ...competitor.head, repo: null } }), false);
  assert.equal(matchesWithCompetitor({ ...competitor, created_at: "2026-11-30T08:11:00Z" }), true);
});

test("marks workflow events without a unique PR as NOT_APPLICABLE, not accepted", () => {
  const workflow = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const noPrBranch = workflow.split("if (!prNumber) {")[1]?.split("const prResponse")[0] ?? "";
  assert.match(noPrBranch, /acceptance_result', 'NOT_APPLICABLE'/);
  assert.match(noPrBranch, /PR Acceptance Gate — NOT APPLICABLE/);
  assert.match(noPrBranch, /no acceptance decision was made/);
});

test("Factory target workflow_run re-fetches the PR when GitHub omits pull_requests", () => {
  const workflow = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const targetBranch = workflow.split("} else if (workflowRun.event === 'pull_request_target' && factoryTarget) {")[1]
    ?.split("} else {")[0] ?? "";
  assert.match(targetBranch, /github\.rest\.pulls\.get\(\{ owner, repo, pull_number: prNumber \}\)/);
  assert.match(targetBranch, /normalizeWorkflowPath\(workflowRun\.path\)/);
  assert.match(targetBranch, /payloadPrs == null/);
  assert.match(targetBranch, /targetPr\.head\?\.sha !== factoryTarget\.candidateHeadSha/);
  assert.match(workflow, /eventSha !== headSha/);
});

test("merge audit reads PR issue events for historical base evidence", () => {
  const workflow = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(workflow, /github\.paginate\(github\.rest\.issues\.listEvents, \{\s*owner, repo, issue_number: prNumber,/);
  assert.doesNotMatch(workflow, /github\.rest\.issues\.listEventsForTimeline/);
});

test("explicit evidence rejects duplicate, ambiguous, and cross-repository identities", () => {
  const association = {
    number: pull.number,
    head: { ref: pull.head.ref, sha: staleAssociatedSha, repo: { id: 11 } },
    base: { ref: pull.base.ref, repo: { id: 22 } },
  };
  const run = { ...fallbackRun, head_repository: { id: 11 }, repository: { id: 22 }, pull_requests: [association] };
  assert.equal(matchesPullRequestRun(run, pull), true);
  for (const pull_requests of [
    [association, association],
    [association, { ...association, number: 999 }],
    [{ ...association, base: { ...association.base, repo: { id: 999 } } }],
    [{ ...association, head: { ...association.head, repo: { id: 999 } } }],
    [{ ...association, base: { ref: pull.base.ref } }],
    [null],
  ]) {
    assert.equal(matchesPullRequestRun({ ...run, pull_requests }, pull, fallbackEvidence), false);
  }
  for (const overrides of [
    { head_repository: { id: 999 } },
    { repository: { id: 999 } },
    { head_repository: null },
    { repository: null },
  ]) {
    assert.equal(matchesPullRequestRun({ ...run, ...overrides }, pull, fallbackEvidence), false);
  }
});

test("empty association rejects wrong or missing immutable repository IDs", () => {
  for (const overrides of [
    { head_repository: { id: 99, full_name: pull.head.repo.full_name } },
    { repository: { id: 99 } },
    { head_repository: { full_name: pull.head.repo.full_name } },
    { repository: undefined },
  ]) assert.equal(matchesPullRequestRun({ ...fallbackRun, ...overrides }, pull, fallbackEvidence), false);
  for (const candidate of [
    { ...pull, head: { ...pull.head, repo: { full_name: pull.head.repo.full_name } } },
    { ...pull, base: { ...pull.base, repo: { id: 99 } } },
  ]) assert.equal(matchesPullRequestRun(fallbackRun, pull, { ...fallbackEvidence, candidates: [candidate] }), false);
});


test("trusted target run can bind the exact PR by immutable run-name when GitHub omits nested association", () => {
  const trustedBaseSha = "d".repeat(40);
  const targetPull = { ...pull, base: { ...pull.base, sha: trustedBaseSha } };
  const targetRun = {
    ...fallbackRun,
    event: "pull_request_target",
    head_sha: currentSha,
    head_branch: targetPull.head.ref,
    head_repository: { id: targetPull.head.repo.id },
    repository: { id: targetPull.base.repo.id },
    display_title: "Factory candidate validation PR-" + targetPull.number + " @ " +
      currentSha + " base " + trustedBaseSha,
    pull_requests: [],
  };
  assert.equal(matchesPullRequestRun(targetRun, targetPull, undefined, "pull_request_target"), true);
  assert.equal(matchesPullRequestRun({ ...targetRun, pull_requests: undefined },
    targetPull, undefined, "pull_request_target"), true);
  assert.equal(matchesPullRequestRun({ ...targetRun, display_title: "invalid" },
    targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, head_sha: staleAssociatedSha },
    targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, pull_requests: [null] },
    targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, pull_requests: [{ number: 999 }] },
    targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, pull_requests: [targetRun.pull_requests[0], targetRun.pull_requests[0]] },
    targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun(fallbackRun, targetPull, fallbackEvidence, "pull_request_target"), false,
    "historical pull_request fallback evidence must never authorize a target event without its trusted title");
});

test("trusted target run uses immutable run-name identity despite refreshed nested PR SHA fields", () => {
  const trustedBaseSha = "d".repeat(40);
  const targetPull = { ...pull, base: { ...pull.base, sha: trustedBaseSha } };
  const targetRun = {
    ...fallbackRun,
    event: "pull_request_target",
    head_sha: currentSha,
    head_branch: targetPull.head.ref,
    head_repository: { id: 11 },
    repository: { id: 22 },
    display_title: "Factory candidate validation PR-" + targetPull.number + " @ " + currentSha + " base " + trustedBaseSha,
    pull_requests: [{
      number: targetPull.number,
      head: { ref: targetPull.head.ref, sha: staleAssociatedSha, repo: { id: 11 } },
      base: { ref: targetPull.base.ref, sha: staleAssociatedSha, repo: { id: 22 } },
    }],
  };
  assert.equal(matchesPullRequestRun(targetRun, targetPull, undefined, "pull_request_target"), true);
  assert.equal(matchesPullRequestRun({ ...targetRun, head_sha: trustedBaseSha }, targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, head_branch: targetPull.base.ref }, targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, head_repository: { id: 22 } }, targetPull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, pull_requests: [{ ...targetRun.pull_requests[0], number: 999 }] },
    targetPull, undefined, "pull_request_target"), false);
  const earlierTrustedBase = "e".repeat(40);
  const earlierBaseRun = { ...targetRun,
    display_title: "Factory candidate validation PR-" + targetPull.number + " @ " + currentSha + " base " + earlierTrustedBase };
  assert.equal(matchesPullRequestRun(earlierBaseRun, targetPull, undefined, "pull_request_target"), true,
    "the caller separately proves that an earlier trusted base SHA is an ancestor of current main or the merge commit");
  assert.equal(matchesPullRequestRun({ ...targetRun, display_title: "invalid" },
    targetPull, undefined, "pull_request_target"), false);
});

test("Preflight emits exact-HEAD evidence when a PR is retargeted to main", () => {
  const workflow = readFileSync(new URL("../.github/workflows/agent-task-preflight.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes("types: [opened, reopened, synchronize, edited]"));
  assert.ok(workflow.includes("(github.event.action != 'edited' || github.event.changes.base != null)"));
});

test("merge audit paginates historical runs, and excludes post-merge evidence", () => {
  const workflow = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes("const listCompleteWorkflowRuns = async (query, startAt, endAt) => collectCompleteWorkflowRuns"));
  assert.ok(workflow.includes("fetchRuns: (params) => github.paginate(github.rest.actions.listWorkflowRuns, params)"));
  assert.ok(workflow.includes("listCompleteWorkflowRuns(runQuery, pullCreatedAt, evidenceCutoff)"));
  assert.ok(workflow.includes("Date.parse(run.created_at) >= pullCreatedAt"));
  assert.ok(workflow.includes("listCompleteWorkflowRuns({"));
  assert.ok(workflow.includes("Date.parse(run.created_at) <= evidenceCutoff"));
  assert.ok(workflow.includes("selectLatestPreMergeAttempt(attempts, evidenceCutoff)"));
  assert.ok(!workflow.includes("eligible.sort"), "the audit must not select any earlier successful attempt");
});


test("workflow-run history collector splits a capped query into contiguous non-overlapping time windows", async () => {
  const calls = [];
  const runs = await collectCompleteWorkflowRuns({
    query: { event: "pull_request", workflow_id: 123 },
    startAt: "2026-12-01T00:00:00Z",
    endAt: "2026-12-01T00:00:10Z",
    maxResults: 3,
    fetchRuns: async (query) => {
      calls.push(query.created);
      if (query.created === "2026-12-01T00:00:00Z..2026-12-01T00:00:10Z") {
        return [{ id: 1 }, { id: 2 }, { id: 3 }];
      }
      if (query.created === "2026-12-01T00:00:00Z..2026-12-01T00:00:05Z") {
        return [{ id: 1 }, { id: 2 }];
      }
      if (query.created === "2026-12-01T00:00:06Z..2026-12-01T00:00:10Z") {
        return [{ id: 3 }];
      }
      throw new Error("unexpected time window: " + query.created);
    },
  });
  assert.deepEqual(calls, [
    "2026-12-01T00:00:00Z..2026-12-01T00:00:10Z",
    "2026-12-01T00:00:00Z..2026-12-01T00:00:05Z",
    "2026-12-01T00:00:06Z..2026-12-01T00:00:10Z",
  ]);
  assert.deepEqual(runs.map((run) => run.id), [1, 2, 3]);
});

test("workflow-run history collector fails closed when a one-second window reaches the API cap", async () => {
  await assert.rejects(collectCompleteWorkflowRuns({
    query: { event: "pull_request_target" },
    startAt: "2026-12-01T00:00:00Z",
    endAt: "2026-12-01T00:00:00.999Z",
    maxResults: 2,
    fetchRuns: async () => [{ id: 1 }, { id: 2 }],
  }), /2-result API cap within one second/);
});

test("merge audit selects the latest pre-merge attempt before evaluating success", () => {
  const cutoff = Date.parse("2026-12-01T12:00:00Z");
  const earlierSuccess = {
    runId: 100, runAttempt: 1, startedAt: "2026-12-01T10:00:00Z", conclusion: "success",
  };
  const laterFailure = {
    runId: 100, runAttempt: 2, startedAt: "2026-12-01T11:00:00Z", conclusion: "failure",
  };
  const selected = selectLatestPreMergeAttempt([earlierSuccess, laterFailure], cutoff);
  assert.equal(selected.status, "selected");
  assert.equal(selected.attempt, laterFailure);
});

test("merge audit ignores a rerun that started after merge and retains the last pre-merge attempt", () => {
  const cutoff = Date.parse("2026-12-01T12:00:00Z");
  const earlierSuccess = {
    runId: 100, runAttempt: 1, startedAt: "2026-12-01T10:00:00Z", conclusion: "success",
  };
  const postMergeFailure = {
    runId: 100, runAttempt: 2, startedAt: "2026-12-01T12:01:00Z", conclusion: "failure",
  };
  const selected = selectLatestPreMergeAttempt([earlierSuccess, postMergeFailure], cutoff);
  assert.equal(selected.status, "selected");
  assert.equal(selected.attempt, earlierSuccess);
});

test("merge audit fails closed when no attempt started by the merge cutoff", () => {
  const cutoff = Date.parse("2026-12-01T12:00:00Z");
  const postMergeAttempt = {
    runId: 100, runAttempt: 1, startedAt: "2026-12-01T12:01:00Z", conclusion: "success",
  };
  assert.deepEqual(selectLatestPreMergeAttempt([postMergeAttempt], cutoff), {
    status: "no_pre_merge_attempt", attempt: null,
  });
});

test("merge audit does not let a queued attempt without a start time displace a pre-merge success", () => {
  const cutoff = Date.parse("2026-12-01T12:00:00Z");
  const earlierSuccess = {
    runId: 100, runAttempt: 1, startedAt: "2026-12-01T10:00:00Z", conclusion: "success",
  };
  const queuedAttempt = { runId: 100, runAttempt: 2, startedAt: null, status: "queued" };
  const selected = selectLatestPreMergeAttempt([earlierSuccess, queuedAttempt], cutoff);
  assert.equal(selected.status, "selected");
  assert.equal(selected.attempt, earlierSuccess);
});

test("merge audit fails closed when any attempt start time is unavailable", () => {
  const cutoff = Date.parse("2026-12-01T12:00:00Z");
  const earlierSuccess = {
    runId: 100, runAttempt: 1, startedAt: "2026-12-01T10:00:00Z", conclusion: "success",
  };
  const unknownAttempt = { runId: 101, runAttempt: 1, startedAt: null };
  const selected = selectLatestPreMergeAttempt([earlierSuccess, unknownAttempt], cutoff);
  assert.equal(selected.status, "unknown_attempt_start_time");
  assert.equal(selected.attempt, unknownAttempt);
});

test("merge audit rejects ambiguous latest attempts with equal start times", () => {
  const cutoff = Date.parse("2026-12-01T12:00:00Z");
  const earlierRun = { runId: 100, runAttempt: 1, startedAt: "2026-12-01T10:00:00Z" };
  const laterRun = { runId: 101, runAttempt: 1, startedAt: "2026-12-01T10:00:00Z" };
  assert.deepEqual(selectLatestPreMergeAttempt([laterRun, earlierRun], cutoff),
    { status: "ambiguous_attempt_start_time", attempt: null });
});

test("acceptance gate rechecks main and persists HOLD on early provenance failures", () => {
  const workflow = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes("const persistEarlyHold = async (reason, expectedHeadSha) =>"));
  assert.ok(workflow.includes("await persistEarlyHold(message, headSha);"));
  const mainRecheck = workflow.indexOf("const latestMainResponse = await github.rest.repos.getBranch");
  const writes = workflow.indexOf("if (!evaluation.accepted)");
  assert.ok(mainRecheck >= 0 && mainRecheck < writes, "main must be re-read before acceptance state is written");
  assert.ok(workflow.includes("latestMainResponse.data.commit.sha !== currentBaseSha"));
});
test("rejects incomplete PR identity even when malformed fields compare equal", () => {
  const runFor = candidate => ({
    ...fallbackRun,
    head_sha: candidate.head.sha,
    head_branch: candidate.head.ref,
    pull_requests: [candidate],
  });
  assert.equal(matchesPullRequestRun(runFor(pull), pull), true);
  const invalid = [
    ...["", undefined, "bad", "a".repeat(39)].map(sha => ({ ...pull, head: { ...pull.head, sha } })),
    ...[undefined, 0, -1, 1.5, "786"].map(number => ({ ...pull, number })),
    ...[undefined, "", " "].flatMap(ref => [
      { ...pull, head: { ...pull.head, ref } },
      { ...pull, base: { ...pull.base, ref } },
    ]),
  ];
  for (const candidate of invalid) {
    assert.equal(matchesPullRequestRun(runFor(candidate), candidate), false);
  }
  assert.equal(matchesPullRequestRun({ event: "pull_request" }, null), false);
});

test("live acceptance writes HOLD on unusable file inventory before checking other evidence", async () => {
  const workflow = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("            // Resolve complete changed-file evidence");
  const end = workflow.indexOf("            const preflightApplicable", start);
  assert.ok(start >= 0 && end > start);
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const classify = new AsyncFunction("github", "policy", "pr", "core", "persistEarlyHold", "headSha",
    "const owner = 'owner', repo = 'repo', prNumber = 7;\n" + workflow.slice(start, end) +
    "\nreturn { changedFiles, factoryApplicable };");
  const sha = "a".repeat(40);
  const holds = [];
  const failures = [];
  const hold = async (...args) => holds.push(args);
  const core = { setFailed: reason => failures.push(reason) };
  const invoke = (files, count) => classify({
    rest: { pulls: { listFiles() {} } },
    paginate: async () => {
      if (files instanceof Error) throw files;
      return files;
    },
  }, { isFactoryE2EApplicable }, { changed_files: count }, core, hold, sha);
  assert.equal(await invoke([{ filename: "docs/notes.md" }], 2), undefined);
  assert.match(holds[0][0], /complete changed-file metadata/);
  assert.equal(holds[0][1], sha);
  assert.equal(failures[0], holds[0][0]);
  assert.equal(await invoke(new Error("temporary listFiles failure"), 1), undefined);
  assert.equal(holds[1][1], sha);
  assert.match(holds[1][0], /temporary listFiles failure/);
  assert.equal((await invoke([{ filename: "docs/notes.md" }], 1)).factoryApplicable, false);
  assert.equal((await invoke([{ filename: "scripts/factory-local.mjs" }], 1)).factoryApplicable, true);
  assert.equal(holds.length, 2);
});

test("merge audit retains CI evidence when related workflow lookups fail", async () => {
  const source = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("            let preflight = changedFilesEvidenceError");
  const end = source.indexOf("            const reviews = await", start);
  assert.ok(start >= 0 && end > start);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const lookup = new AsyncFunction("github", "core", "selectPreMergeAttempt",
    "const owner = 'owner', repo = 'repo', prNumber = 789, headSha = 'a'.repeat(40);\n" +
    "const changedFilesEvidenceError = null, preflightApplicable = true, factoryApplicable = true;\n" +
    "const REQUIRED_FACTORY_JOB = 'windows', REQUIRED_FACTORY_AGENT_JOB = 'linux';\n" +
    "const pullCreatedAt = 0, evidenceCutoff = 1;\n" +
    "const listCompleteWorkflowRuns = async () => [];\n" +
    "const selectHistoricalAttempt = async () => ({status: 'missing', attempt: null});\n" +
    source.slice(start, end) + "\nreturn { preflight, factory, trustedLiveFencing, expectedTrustedWorkflowId };");
  const warnings = [];
  const core = { warning: message => warnings.push(message) };
  const fail = async () => { throw new Error("workflow API temporarily unavailable"); };
  const unavailable = await lookup({request: fail}, core, fail);
  for (const evidence of [unavailable.preflight, unavailable.factory, unavailable.trustedLiveFencing]) {
    assert.equal(evidence.applicable, true);
    assert.equal(evidence.status, "unavailable");
    assert.match(evidence.error, /temporarily unavailable/);
  }
  assert.equal(unavailable.expectedTrustedWorkflowId, null);
  const valid = {request: async (_, {workflow_id}) => ({data: {id: 12, path: ".github/workflows/" + workflow_id}})};
  const failedHistory = await lookup(valid, core, fail);
  assert.equal(failedHistory.preflight.status, "unavailable");
  assert.equal(failedHistory.factory.status, "unavailable");
  assert.equal(failedHistory.trustedLiveFencing.status, "missing",
    "Factory candidate lookup failure must not suppress independent trusted attempt lookup");
  assert.equal(failedHistory.expectedTrustedWorkflowId, 12);
  assert.ok(warnings.length >= 4);
});

test("live trusted fencing does not prefer a newer-created run over a later-started rerun", async () => {
  const source = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("              // Select trusted fencing by immutable attempt start");
  const end = source.indexOf("              trustedLiveFencing = {", start);
  assert.ok(start >= 0 && end > start);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const select = new AsyncFunction("trustedRuns", "fetchTrustedAttempt", "policy",
    source.slice(start, end) + "\nreturn trustedSelection;");
  const run = (id, attempts) => ({id, run_attempt: attempts, head_sha: "b".repeat(40)});
  const runs = [run(2, 1), run(1, 2)];
  const fixture = {
    "1/1": ["2026-11-30T05:00:00Z", "success"],
    "2/1": ["2026-11-30T05:05:00Z", "success"],
    "1/2": ["2026-11-30T05:07:00Z", "failure"],
  };
  const fetch = async (candidate, count) => {
    const [started, conclusion] = fixture[candidate.id + "/" + count];
    return {id: candidate.id, run_attempt: count, head_sha: candidate.head_sha,
      run_started_at: started, status: "completed", conclusion};
  };
  const policy = {selectLatestPreMergeAttempt};
  const selected = await select(runs, fetch, policy);
  assert.equal(selected.status, "selected");
  assert.equal(selected.attempt.runId, 1);
  assert.equal(selected.attempt.runAttempt, 2);
  assert.equal(selected.attempt.attempt.conclusion, "failure");
  const unavailable = await select(runs, async (candidate, count) => {
    if (candidate.id === 1 && count === 2) throw new Error("attempt API failed");
    return fetch(candidate, count);
  }, policy);
  assert.equal(unavailable.status, "unknown_attempt_start_time");
  assert.equal(unavailable.attempt?.attempt ?? null, null);
  assert.equal((await select([...runs, run(3, null)], fetch, policy)).status, "unknown_attempt_start_time");
});

test("live Factory candidate selects the latest started attempt instead of newest run creation", async () => {
  const source = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("              const matchingFactoryRuns =");
  const end = source.indexOf("              factory = {", start);
  assert.ok(start >= 0 && end > start);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const select = new AsyncFunction("factoryRuns", "github", "policy", "pr", "matchesPullRequestRun", "normalizeWorkflowPath", "owner", "repo",
    source.slice(start, end) + "\nreturn selectedFactoryRun;");
  const run = (id, attempts, created) => ({id, run_attempt: attempts, head_sha: "b".repeat(40),
    created_at: created, event: "pull_request_target", path: ".github/workflows/factory-local-loop-windows-validation.yml",
    status: "completed", conclusion: "success"});
  const runs = [run(2, 1, "2026-11-30T05:05:00Z"), run(1, 2, "2026-11-30T05:00:00Z")];
  const fixture = {"1/1": ["2026-11-30T05:00:00Z", "success"], "2/1": ["2026-11-30T05:05:00Z", "success"], "1/2": ["2026-11-30T05:07:00Z", "failure"]};
  const invoke = (failure = false, mismatch = false) => select(runs, {request: async (_, {run_id, attempt_number}) => {
    if (failure && run_id === 1 && attempt_number === 2) throw new Error("unavailable");
    const [run_started_at, conclusion] = fixture[run_id + "/" + attempt_number];
    return {data: {...runs.find(r => r.id === run_id), run_attempt: attempt_number, run_started_at, conclusion,
      head_sha: mismatch && run_id === 1 && attempt_number === 2 ? "c".repeat(40) : "b".repeat(40)}};
  }}, {selectLatestPreMergeAttempt}, {}, () => true, x => x, "owner", "repo");
  const result = await invoke();
  assert.equal(result.id, 1);
  assert.equal(result.run_attempt, 2);
  assert.equal(result.conclusion, "failure");
  assert.equal(await invoke(true), null);
  assert.equal(await invoke(false, true), null);
});


test("merge audit refreshes review-dismissal issue events after reading reviews", () => {
  const source = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /dismissalEvents = await github\.paginate\(github\.rest\.issues\.listEvents/);
  assert.doesNotMatch(source, /fallbackEvidence\?\.issueEvents\s*\|\|/);
});

test("merge audit ignores dismissed COMMENTED reviews instead of overwriting prior objections", () => {
  const source = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /else if \(original === 'COMMENTED'\)\s*\{\s*state = 'COMMENTED';\s*\}/);
});

test("merge audit excludes approvals submitted in the same second as merge", () => {
  const source = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /state === 'APPROVED' && submittedAt >= evidenceCutoff/);
});


test("main merge audit has local compatibility fallbacks for newer policy helpers", () => {
  const source = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /selectLatestPreMergeAttempt: policySelectLatestPreMergeAttempt/);
  assert.match(source, /collectCompleteWorkflowRuns: policyCollectCompleteWorkflowRuns/);
  assert.match(source, /const selectLatestPreMergeAttempt = typeof policySelectLatestPreMergeAttempt === 'function'/);
  assert.match(source, /const collectCompleteWorkflowRuns = typeof policyCollectCompleteWorkflowRuns === 'function'/);
  assert.match(source, /Workflow run history reached the /);
  assert.match(source, /-result API cap within one second/);
});
