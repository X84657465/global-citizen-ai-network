import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const { evaluateAcceptance, isPullRequestBasedOnCurrentMain, REQUIRED_CI_JOBS, REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_AGENT_JOB, REQUIRED_FACTORY_STEPS, REQUIRED_FACTORY_AGENT_STEPS, REQUIRED_TRUSTED_LIVE_FENCING_JOB, REQUIRED_TRUSTED_LIVE_FENCING_STEPS, matchesManualMergeBackfill, matchesPullRequestRun, parseFactoryTargetRunTitle } = require("../scripts/pr-acceptance-policy.cjs");
const sha = "a".repeat(40);
const trustedMainSha = "d".repeat(40);
function trustedFencingJob(runId, runAttempt) {
  return { id: 654321, name: REQUIRED_TRUSTED_LIVE_FENCING_JOB, runId, runAttempt,
    headSha: trustedMainSha, status: "completed", conclusion: "success", completedAt: "2026-11-30T07:55:00Z",
    steps: REQUIRED_TRUSTED_LIVE_FENCING_STEPS.map(name => ({ name, status: "completed", conclusion: "success" })) };
}
function validTrustedLiveFencing(overrides = {}) {
  const runId = 65432, runAttempt = 3;
  return {
    workflowId: 765,
    workflowPath: ".github/workflows/factory-local-loop-windows-validation.yml",
    event: "workflow_dispatch", runId, runAttempt,
    candidatePrNumber: 789, candidateHeadSha: sha,
    displayTitle: `Factory Trusted Live Fencing PR-789 @ ${sha}`,
    trustedHeadSha: trustedMainSha, trustedRef: "refs/heads/main",
    actor: "owner", triggeringActor: "owner",
    status: "completed", conclusion: "success",
    createdAt: "2026-11-30T07:00:00Z", completedAt: "2026-11-30T08:00:00Z",
    jobs: [trustedFencingJob(runId, runAttempt)],
    ...overrides,
  };
}
function valid(overrides = {}) {
  const runId = 12345, runAttempt = 2;
  return {
    currentHeadSha: sha,
    currentBaseSha: trustedMainSha,
    expectedTrustedWorkflowId: 765,
    prNumber: 789,
    repositoryOwner: "owner",
    trustedLiveFencing: validTrustedLiveFencing(),
    ci: { workflowId: 987, workflowPath: ".github/workflows/ci.yml", event: "pull_request",
      runId, runAttempt, headSha: sha, status: "completed", conclusion: "success",
      jobs: REQUIRED_CI_JOBS.map(name => ({ name, runId, runAttempt, status: "completed", conclusion: "success" })) },
    preflight: { applicable: false, status: "not_applicable" },
    factory: { applicable: false, status: "not_applicable" },
    hasCurrentHeadApproval: true, mergeable: true, draft: false, ...overrides,
  };
}
test("accepts a pinned PR base only when it is an ancestor of current main and current main is an ancestor of the PR HEAD", () => {
  const baseSha = "b".repeat(40);
  const currentBaseSha = "d".repeat(40);
  const headSha = "a".repeat(40);
  const lineage = {
    baseSha,
    currentBaseSha,
    headSha,
    baseToCurrentStatus: "ahead",
    currentToHeadStatus: "ahead",
  };
  assert.equal(isPullRequestBasedOnCurrentMain(lineage), true);
  assert.equal(isPullRequestBasedOnCurrentMain({ ...lineage, baseToCurrentStatus: "diverged" }), false);
  assert.equal(isPullRequestBasedOnCurrentMain({ ...lineage, currentToHeadStatus: "behind" }), false);
  assert.equal(isPullRequestBasedOnCurrentMain({ ...lineage, currentToHeadStatus: "diverged" }), false);
  assert.equal(isPullRequestBasedOnCurrentMain({ ...lineage, baseSha: "invalid" }), false);
  assert.equal(isPullRequestBasedOnCurrentMain({
    ...lineage,
    baseSha: currentBaseSha,
    baseToCurrentStatus: "identical",
    currentToHeadStatus: "identical",
  }), true);
});

test("accepts four successful required jobs from one exact CI run and attempt", () => {
  assert.equal(evaluateAcceptance(valid()).accepted, true);
});

const factoryWindowsStepNames = REQUIRED_FACTORY_STEPS;
const factoryAgentStepNames = REQUIRED_FACTORY_AGENT_STEPS;
const factoryStepNames = [...factoryWindowsStepNames, ...factoryAgentStepNames];
function factoryJob(name, runId, runAttempt, steps, headSha = sha) {
  return { name, runId, runAttempt, headSha, status: "completed", conclusion: "success",
    steps: steps.map(stepName => ({ name: stepName, status: "completed", conclusion: "success" })) };
}
function validFactory(overrides = {}) {
  const runId = 54321, runAttempt = 4;
  return {
    applicable: true, workflowId: 765,
    workflowPath: ".github/workflows/factory-local-loop-windows-validation.yml",
    event: "pull_request_target", runId, runAttempt, headSha: sha, runCandidateHeadSha: sha,
    runHeadSha: sha, runBaseSha: trustedMainSha, runBaseIsAncestorOfCurrentMain: true, runBaseIsAncestorOfMerge: true,
    status: "completed", conclusion: "success",
    jobs: [
      factoryJob(REQUIRED_FACTORY_JOB, runId, runAttempt, factoryWindowsStepNames, sha),
      factoryJob(REQUIRED_FACTORY_AGENT_JOB, runId, runAttempt, factoryAgentStepNames, sha)
    ],
    ...overrides,
  };
}
test("accepts both Windows and Linux Factory E2E jobs only from the exact successful workflow run and attempt", () => {
  assert.equal(evaluateAcceptance(valid({ factory: validFactory() })).accepted, true);
});
test("binds pull_request_target candidate HEAD separately from the immutable trusted base SHA", () => {
  const factory = validFactory();
  assert.equal(evaluateAcceptance(valid({ factory })).accepted, true);
  const wrongCandidateSha = { ...factory, runCandidateHeadSha: trustedMainSha };
  assert.ok(evaluateAcceptance(valid({ factory: wrongCandidateSha })).failures.some(item => item.code === "FACTORY_RUN_CANDIDATE_SHA_INVALID"));
  const wrongRunSha = { ...factory, runHeadSha: trustedMainSha };
  assert.ok(evaluateAcceptance(valid({ factory: wrongRunSha })).failures.some(item => item.code === "FACTORY_RUN_HEAD_SHA_INVALID"));
  const wrongJobSha = { ...factory, jobs: factory.jobs.map(job => ({ ...job, headSha: trustedMainSha })) };
  assert.ok(evaluateAcceptance(valid({ factory: wrongJobSha })).failures.some(item => item.code === "FACTORY_JOB_NOT_SUCCESS"));
  const missingBaseSha = { ...factory, runBaseSha: null };
  assert.ok(evaluateAcceptance(valid({ factory: missingBaseSha })).failures.some(item => item.code === "FACTORY_RUN_BASE_SHA_INVALID"));
});
test("rejects queued, failed and skipped Factory Windows E2E evidence", () => {
  const cases = [
    validFactory({ status: "queued", conclusion: null,
      jobs: [{ name: "Windows local queue, worker and SQLite read-back", runId: 54321,
        runAttempt: 4, status: "queued", conclusion: null }] }),
    validFactory({ status: "completed", conclusion: "failure",
      jobs: [{ name: "Windows local queue, worker and SQLite read-back", runId: 54321,
        runAttempt: 4, status: "completed", conclusion: "failure" }] }),
    validFactory({ jobs: [{ name: "Windows local queue, worker and SQLite read-back", runId: 54321,
      runAttempt: 4, status: "completed", conclusion: "skipped" }] }),
  ];
  for (const factory of cases) {
    const result = evaluateAcceptance(valid({ factory }));
    assert.ok(result.failures.some(x => ["FACTORY_NOT_SUCCESS", "FACTORY_JOB_NOT_SUCCESS", "FACTORY_JOB_SKIPPED"].includes(x.code)));
  }
});
test("rejects a missing or duplicate Linux Ollama agent E2E job", () => {
  const missingAgent = validFactory();
  missingAgent.jobs = missingAgent.jobs.filter(job => job.name !== REQUIRED_FACTORY_AGENT_JOB);
  assert.ok(evaluateAcceptance(valid({ factory: missingAgent })).failures.some(x => x.code === "FACTORY_JOB_MISSING"));
  const duplicateAgent = validFactory();
  duplicateAgent.jobs.push({ ...duplicateAgent.jobs[1] });
  assert.ok(evaluateAcceptance(valid({ factory: duplicateAgent })).failures.some(x => x.code === "FACTORY_JOB_DUPLICATE"));
  const failedAgent = validFactory();
  failedAgent.jobs[1].conclusion = "failure";
  assert.ok(evaluateAcceptance(valid({ factory: failedAgent })).failures.some(x => x.code === "FACTORY_JOB_NOT_SUCCESS"));
});

test("rejects missing, duplicate, wrong-SHA, wrong-run and wrong-attempt Factory evidence", () => {
  const missing = evaluateAcceptance(valid({ factory: { applicable: true, status: "missing" } }));
  assert.ok(missing.failures.some(x => x.code === "FACTORY_RUN_IDENTITY_INVALID"));
  assert.ok(missing.failures.some(x => x.code === "FACTORY_JOB_MISSING"));
  const wrongSha = evaluateAcceptance(valid({ factory: validFactory({ headSha: "b".repeat(40) }) }));
  assert.ok(wrongSha.failures.some(x => x.code === "FACTORY_RUN_IDENTITY_INVALID"));
  const wrongRun = validFactory(); wrongRun.jobs[0].runId += 1;
  assert.ok(evaluateAcceptance(valid({ factory: wrongRun })).failures.some(x => x.code === "FACTORY_JOB_NOT_SUCCESS"));
  const wrongAttempt = validFactory(); wrongAttempt.jobs[0].runAttempt += 1;
  assert.ok(evaluateAcceptance(valid({ factory: wrongAttempt })).failures.some(x => x.code === "FACTORY_JOB_NOT_SUCCESS"));
  const duplicate = validFactory(); duplicate.jobs.push({ ...duplicate.jobs[0] });
  assert.ok(evaluateAcceptance(valid({ factory: duplicate })).failures.some(x => x.code === "FACTORY_JOB_DUPLICATE"));
});

test("trusted fencing policy uses the actual generalized workflow step names", () => {
  const workflow = readFileSync(new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url), "utf8");
  const trustedJob = workflow.split("  windows-local-loop-validation:")[0];
  const stepNames = Array.from(trustedJob.matchAll(/^\s+- name: (.+)$/gm), match => match[1]);
  for (const name of REQUIRED_TRUSTED_LIVE_FENCING_STEPS) {
    assert.equal(stepNames.filter(step => step === name).length, 1, name);
  }
  const input = valid({ factory: validFactory() });
  input.trustedLiveFencing.jobs[0].steps = stepNames.map(name => ({ name, status: "completed", conclusion: "success" }));
  assert.equal(evaluateAcceptance(input).accepted, true);
});

test("legacy PR 789 fencing step is accepted only for PR 789 and cannot duplicate the generalized step", () => {
  const generalized = "Re-fetch exact owner PR and bind candidate HEAD";
  const legacy = "Re-fetch exact owner PR #789 and bind candidate HEAD";
  const input = valid({ factory: validFactory() });
  const steps = input.trustedLiveFencing.jobs[0].steps;
  const binding = steps.find(step => step.name === generalized);
  assert.ok(binding);
  binding.name = legacy;
  assert.equal(evaluateAcceptance(input).accepted, true);

  steps.push({ ...binding, name: generalized });
  assert.ok(evaluateAcceptance(input).failures.some(item => item.code === "TRUSTED_FENCING_STEP_DUPLICATE"));
  steps.pop();

  input.prNumber = 790;
  input.trustedLiveFencing.candidatePrNumber = 790;
  input.trustedLiveFencing.displayTitle = `Factory Trusted Live Fencing PR-790 @ ${sha}`;
  assert.ok(evaluateAcceptance(input).failures.some(item => item.code === "TRUSTED_FENCING_STEP_MISSING"));
  binding.name = generalized;
  assert.equal(evaluateAcceptance(input).accepted, true);
});

test("trusted live fencing is mandatory and binds owner-dispatched main evidence to the exact Factory candidate", () => {
  const validInput = valid({ factory: validFactory() });
  assert.equal(evaluateAcceptance(validInput).accepted, true);
  const missing = evaluateAcceptance(valid({ factory: validFactory(), trustedLiveFencing: null }));
  assert.ok(missing.failures.some(item => item.code === "TRUSTED_FENCING_RUN_IDENTITY_INVALID"));
  assert.ok(missing.failures.some(item => item.code === "TRUSTED_FENCING_JOB_MISSING"));

  const cases = [
    [evidence => { evidence.candidateHeadSha = "b".repeat(40); }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.candidatePrNumber = 790; }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.displayTitle += " replay"; }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.workflowPath = ".github/workflows/other.yml"; }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.workflowId = 999; }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.event = "pull_request_target"; }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.trustedRef = "refs/heads/feature"; }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.actor = "attacker"; }, "TRUSTED_FENCING_RUN_IDENTITY_INVALID"],
    [evidence => { evidence.trustedHeadSha = "b".repeat(40); }, "TRUSTED_FENCING_BASE_SHA_MISMATCH"],
    [evidence => { evidence.status = "queued"; evidence.conclusion = null; }, "TRUSTED_FENCING_NOT_SUCCESS"],
    [evidence => { evidence.conclusion = "failure"; }, "TRUSTED_FENCING_NOT_SUCCESS"],
    [evidence => { evidence.jobs[0].id = null; }, "TRUSTED_FENCING_JOB_NOT_SUCCESS"],
    [evidence => { evidence.jobs.push({ ...evidence.jobs[0] }); }, "TRUSTED_FENCING_JOB_DUPLICATE"],
    [evidence => { evidence.jobs[0].runId += 1; }, "TRUSTED_FENCING_JOB_NOT_SUCCESS"],
    [evidence => { evidence.jobs[0].runAttempt += 1; }, "TRUSTED_FENCING_JOB_NOT_SUCCESS"],
    [evidence => { evidence.jobs[0].headSha = "b".repeat(40); }, "TRUSTED_FENCING_JOB_NOT_SUCCESS"],
    [evidence => { evidence.jobs[0].steps.pop(); }, "TRUSTED_FENCING_STEP_MISSING"],
    [evidence => { evidence.jobs[0].steps.push({ ...evidence.jobs[0].steps[0] }); }, "TRUSTED_FENCING_STEP_DUPLICATE"],
    [evidence => { evidence.jobs[0].steps[0].conclusion = "failure"; }, "TRUSTED_FENCING_STEP_NOT_SUCCESS"],
    [evidence => { evidence.createdAt = "2026-11-30T09:00:00Z"; }, "TRUSTED_FENCING_TIME_INVALID"],
  ];
  for (const [mutate, code] of cases) {
    const evidence = validTrustedLiveFencing();
    mutate(evidence);
    const result = evaluateAcceptance(valid({ factory: validFactory(), trustedLiveFencing: evidence }));
    assert.equal(result.accepted, false, code);
    assert.ok(result.failures.some(item => item.code === code), code);
  }
  const collaboratorRerun = evaluateAcceptance(valid({
    factory: validFactory(),
    trustedLiveFencing: validTrustedLiveFencing({ triggeringActor: "trusted-collaborator" }),
  }));
  assert.equal(collaboratorRerun.accepted, false,
    "the workflow requires the triggering actor, not only the original actor, to be the repository owner");
  assert.ok(collaboratorRerun.failures.some(item => item.code === "TRUSTED_FENCING_RUN_IDENTITY_INVALID"));

  const staleBase = evaluateAcceptance(valid({ factory: validFactory(), currentBaseSha: "e".repeat(40) }));
  assert.ok(staleBase.failures.some(item => item.code === "TRUSTED_FENCING_BASE_SHA_MISMATCH"));
  const advancedBase = evaluateAcceptance(valid({ factory: validFactory({ runBaseIsAncestorOfCurrentMain: true }), currentBaseSha: "e".repeat(40),
    trustedLiveFencing: validTrustedLiveFencing({ trustedHeadIsAncestorOfBase: true }) }));
  assert.equal(advancedBase.accepted, true, "a later main commit must retain a previously verified trusted-main ancestor run");
  const divergedBase = evaluateAcceptance(valid({ factory: validFactory(), currentBaseSha: "e".repeat(40),
    trustedLiveFencing: validTrustedLiveFencing({ trustedHeadIsAncestorOfBase: false }) }));
  assert.ok(divergedBase.failures.some(item => item.code === "TRUSTED_FENCING_BASE_SHA_MISMATCH"));
  const late = evaluateAcceptance(valid({ factory: validFactory(), evidenceCutoff: Date.parse("2026-11-30T07:30:00Z") }));
  assert.ok(late.failures.some(item => item.code === "TRUSTED_FENCING_TIME_INVALID"));
  const lateJob = validTrustedLiveFencing();
  lateJob.jobs[0].completedAt = "2026-11-30T08:30:00Z";
  const lateJobResult = evaluateAcceptance(valid({ factory: validFactory(), trustedLiveFencing: lateJob,
    evidenceCutoff: Date.parse("2026-11-30T09:00:00Z") }));
  assert.ok(lateJobResult.failures.some(item => item.code === "TRUSTED_FENCING_JOB_TIME_INVALID"));
});

test("merge cutoff excludes trusted fencing evidence from the merge second", () => {
  const fencing = validTrustedLiveFencing();
  const completion = Date.parse(fencing.completedAt);
  const accepted = (cutoff, evidence) => evaluateAcceptance(valid({
    factory: validFactory(), trustedLiveFencing: evidence, evidenceCutoff: cutoff,
  }));
  assert.equal(accepted(completion + 1_000, fencing).accepted, true);
  const sameSecond = structuredClone(fencing);
  sameSecond.jobs[0].completedAt = sameSecond.completedAt;
  const observed = accepted(completion, sameSecond);
  assert.equal(observed.accepted, false);
  assert.ok(observed.failures.some(item => item.code === "TRUSTED_FENCING_TIME_INVALID"));
  assert.ok(observed.failures.some(item => item.code === "TRUSTED_FENCING_JOB_TIME_INVALID"));
});

test("post-merge trusted fencing must be an ancestor of the immutable merge commit", () => {
  const evidence = validTrustedLiveFencing({ trustedHeadIsAncestorOfMerge: false });
  const rejected = evaluateAcceptance(valid({ factory: validFactory(), currentBaseSha: undefined, trustedLiveFencing: evidence }));
  assert.ok(rejected.failures.some(item => item.code === "TRUSTED_FENCING_NOT_ANCESTOR_OF_MERGE"));
  evidence.trustedHeadIsAncestorOfMerge = true;
  const accepted = evaluateAcceptance(valid({ factory: validFactory(), currentBaseSha: undefined, trustedLiveFencing: evidence }));
  assert.equal(accepted.accepted, true);
});

test("rejects incomplete, ambiguous or unsuccessful Factory critical step evidence", () => {
  for (const [mutate, code] of [
    [job => delete job.steps, "FACTORY_STEP_MISSING"],
    [job => { job.steps = []; }, "FACTORY_STEP_MISSING"],
    [job => job.steps.pop(), "FACTORY_STEP_MISSING"],
    [job => job.steps.push({ ...job.steps[0] }), "FACTORY_STEP_DUPLICATE"],
    [job => { job.steps[0].conclusion = "skipped"; }, "FACTORY_STEP_NOT_SUCCESS"],
    [job => { job.steps[0].conclusion = "failure"; }, "FACTORY_STEP_NOT_SUCCESS"],
    [job => { job.steps[0].status = "in_progress"; }, "FACTORY_STEP_NOT_SUCCESS"],
    [job => { job.steps[0].conclusion = null; }, "FACTORY_STEP_NOT_SUCCESS"],
    [job => { job.headSha = "b".repeat(40); }, "FACTORY_JOB_NOT_SUCCESS"],
    [job => delete job.headSha, "FACTORY_JOB_NOT_SUCCESS"],
  ]) {
    const factory = validFactory();
    mutate(factory.jobs[0]);
    const result = evaluateAcceptance(valid({ factory }));
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(x => x.code === code), code);
  }
});

test("PR Acceptance Gate has a fail-closed current-main ancestry fallback for the trusted main policy", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const match = source.match(/const isPullRequestBasedOnCurrentMain = policy\.isPullRequestBasedOnCurrentMain \?\? \(\(input\) => \{[\s\S]*?\n\s*\}\);/);
  assert.ok(match, "the workflow must define a local fallback because main policy may not export the helper yet");
  const resolveHelper = new Function("policy", match[0] + "; return isPullRequestBasedOnCurrentMain;");
  const fallback = resolveHelper({});
  const validLineage = {
    baseSha: "b".repeat(40),
    currentBaseSha: "d".repeat(40),
    headSha: "a".repeat(40),
    baseToCurrentStatus: "ahead",
    currentToHeadStatus: "ahead",
  };
  assert.equal(fallback(validLineage), true);
  assert.equal(fallback({ ...validLineage, baseToCurrentStatus: "diverged" }), false);
  assert.equal(fallback({ ...validLineage, currentToHeadStatus: "behind" }), false);
  assert.equal(fallback({ ...validLineage, headSha: "invalid" }), false);
  const trustedPolicyHelper = () => false;
  assert.equal(resolveHelper({ isPullRequestBasedOnCurrentMain: trustedPolicyHelper }), trustedPolicyHelper);
});

test("PR acceptance subscribes to Factory Windows E2E completion and evaluates its exact run", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /Factory Local Loop Windows Validation/);
  assert.match(source, /factory-local-loop-windows-validation\.yml/);
  assert.match(source, /policy\.isFactoryE2EApplicable\(changedFiles, pr\.changed_files\)/);
  assert.match(source, /missing the Factory changed-path classifier/);
  assert.doesNotMatch(source, /const factoryApplicable = \[789\]/);
  assert.ok(source.includes("runCandidateHeadSha: parseFactoryTargetRunTitle(selectedFactoryRun)?.candidateHeadSha || null"));
  assert.ok(source.includes("event: 'pull_request_target', per_page: 100"));
  assert.ok(source.includes("matchesPullRequestRun(run, pr, undefined, 'pull_request_target')"));
  assert.match(source, /workflowRun\.head_sha !== factoryTarget\.candidateHeadSha/);
  assert.match(source, /targetPr\.head\?\.ref !== workflowRun\.head_branch/);
  assert.match(source, /targetPr\.head\?\.repo\?\.id !== workflowRun\.head_repository\?\.id/);
  assert.match(source, /branch: pr\.head\.ref, event: 'pull_request_target'/);
  assert.doesNotMatch(source, /branch: pr\.base\.ref, event: 'pull_request_target'/);
  assert.match(source, /runHeadSha: selectedFactoryRun \? selectedFactoryRun\.head_sha : null/);
  assert.match(source, /getBranch\(\{ owner, repo, branch: 'main' \}\)/);
  assert.match(source, /isPullRequestBasedOnCurrentMain/);
  assert.match(source, /compare\/\{base\}\.\.\.\{head\}/);
  assert.doesNotMatch(source, /pr\.base\.sha !== currentBaseSha/);
  assert.match(source, /trustedHeadIsAncestorOfBase/);
  assert.match(source, /runBaseIsAncestorOfCurrentMain/);
  assert.match(source, /workflowRun\.event === 'pull_request_target' && factoryTarget/);
  assert.match(source, /workflowRun\.head_sha !== factoryTarget\.candidateHeadSha/);
  assert.match(source, /targetPr\.head\?\.ref !== workflowRun\.head_branch/);
  assert.match(source, /targetPr\.head\?\.repo\?\.id !== workflowRun\.head_repository\?\.id/);
  assert.match(source, /Factory candidate validation PR-/);
  assert.match(source, /eventSha = factoryTarget\.candidateHeadSha/);
  assert.match(source, /const targetPrResponse = await github\.rest\.pulls\.get\(\{ owner, repo, pull_number: prNumber \}\)/);
  assert.match(source, /normalizeWorkflowPath\(workflowRun\.path\) !== factoryWorkflowPath/);
  assert.match(source, /eventSha !== headSha/);
  assert.match(source, /factory\.jobs = factoryJobsResponse\.data\.jobs\.map/);
  assert.match(source, /trustedLiveFencing =/);
  assert.match(source, /display_title === trustedDisplayTitle/);
  assert.match(source, /trustedLiveFencing,\s*expectedTrustedWorkflowId,[\s\S]*?hasCurrentHeadApproval/);
  assert.match(source, /id: job\.id, name: job\.name, runId: job\.run_id, runAttempt: job\.run_attempt === undefined \? selectedFactoryRun\.run_attempt : job\.run_attempt,[\s\S]*?headSha: job\.head_sha, status: job\.status, conclusion: job\.conclusion,[\s\S]*?steps: Array\.isArray\(job\.steps\)/);
  const localWorkflow = await readFile(new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url), "utf8");
  for (const name of factoryStepNames) assert.ok(localWorkflow.includes("- name: " + name), name);
});
test("PR Acceptance Gate embedded script compiles after trusted-run binding changes", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const marker = "          script: |\n";
  const start = source.indexOf(marker);
  assert.ok(start >= 0, "PR Acceptance Gate script block must exist");
  const lines = source.slice(start + marker.length).split("\n");
  const scriptLines = [];
  for (const line of lines) {
    if (line.trim() && !line.startsWith("            ")) break;
    scriptLines.push(line.trim() ? line.slice(12) : "");
  }
  const compile = () => new Function("require", "process", "context", "github", "core",
    "return (async () => {\n" + scriptLines.join("\n") + "\n})();");
  assert.doesNotThrow(compile);
});


test("accepts either exact portable quality gate name but not both or neither", () => {
  const legacy = "Windows Runner quality gates — tests, types, lint, audit and production build";
  const linux = "Linux hosted quality gates — tests, types, lint, audit and production build";
  for (const name of [legacy, linux]) {
    const input = valid();
    input.ci.jobs[1].name = name;
    assert.equal(evaluateAcceptance(input).accepted, true);
  }
  for (const [names, code] of [
    [[], "REQUIRED_JOB_MISSING"],
    [[legacy, linux], "REQUIRED_JOB_DUPLICATE"],
    [[linux, linux], "REQUIRED_JOB_DUPLICATE"],
    [[linux + " (other)"], "REQUIRED_JOB_MISSING"],
  ]) {
    const input = valid();
    const original = input.ci.jobs[1];
    input.ci.jobs.splice(1, 1, ...names.map(name => ({ ...original, name })));
    const result = evaluateAcceptance(input);
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(failure => failure.code === code));
  }
});
test("Linux portable quality gate preserves status and exact-run identity checks", () => {
  for (const [overrides, code] of [
    [{ conclusion: "skipped" }, "REQUIRED_JOB_SKIPPED"],
    [{ conclusion: "failure" }, "REQUIRED_JOB_NOT_SUCCESS"],
    [{ status: "queued", conclusion: null }, "REQUIRED_JOB_NOT_SUCCESS"],
    [{ runId: 99999 }, "REQUIRED_JOB_NOT_SUCCESS"],
    [{ runAttempt: 999 }, "REQUIRED_JOB_NOT_SUCCESS"],
  ]) {
    const input = valid();
    Object.assign(input.ci.jobs[1], { name: "Linux hosted quality gates — tests, types, lint, audit and production build", ...overrides });
    const result = evaluateAcceptance(input);
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(failure => failure.code === code));
  }
});

test("rejects a required job with SKIPPED", () => {
  const input=valid(); input.ci.jobs[1].conclusion="skipped";
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="REQUIRED_JOB_SKIPPED"));
});
test("rejects old SHA", () => {
  const input=valid(); input.ci.headSha="b".repeat(40);
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="CI_SHA_MISMATCH"));
});
test("rejects pending CI", () => {
  const input=valid(); input.ci.status="in_progress"; input.ci.conclusion=null;
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="CI_NOT_SUCCESS"));
});
test("rejects mixed run IDs", () => {
  const input=valid(); input.ci.jobs[2].runId++;
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="REQUIRED_JOB_NOT_SUCCESS"));
});
test("rejects mixed attempts", () => {
  const input=valid(); input.ci.jobs[1].runAttempt++;
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="REQUIRED_JOB_NOT_SUCCESS"));
});
test("rejects duplicate required jobs", () => {
  const input=valid(); input.ci.jobs.push({...input.ci.jobs[0]});
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="REQUIRED_JOB_DUPLICATE"));
});
test("rejects missing required job", () => {
  const input=valid(); input.ci.jobs.pop();
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="REQUIRED_JOB_MISSING"));
});
test("rejects missing or invalid run identity", () => {
  const input=valid(); input.ci.runId=null;
  assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="CI_RUN_IDENTITY_INVALID"));
});
test("rejects applicable Preflight failure or SKIPPED from the exact trusted workflow attempt", () => {
  for (const conclusion of ["failure","skipped"]) {
    const input=valid({preflight:{
      applicable:true, workflowId:654, workflowPath:".github/workflows/agent-task-preflight.yml",
      event:"pull_request", runId:456, runAttempt:3, headSha:sha,
      status:"completed", conclusion:"success",
      jobs:[{name:"Linux offline scratch fixture validation",runId:456,runAttempt:3,
        status:"completed",conclusion}]
    }});
    assert.ok(evaluateAcceptance(input).failures.some(x=>x.code==="PREFLIGHT_NOT_SUCCESS"));
  }
});
test("rejects missing approval, mergeability false/unknown, and Draft", () => {
  assert.ok(evaluateAcceptance(valid({hasCurrentHeadApproval:false})).failures.some(x=>x.code==="APPROVAL_MISSING"));
  assert.ok(evaluateAcceptance(valid({mergeable:false})).failures.some(x=>x.code==="NOT_MERGEABLE"));
  assert.ok(evaluateAcceptance(valid({mergeable:null})).failures.some(x=>x.code==="MERGEABILITY_UNKNOWN"));
  assert.ok(evaluateAcceptance(valid({draft:true})).failures.some(x=>x.code==="DRAFT_NOT_READY"));
});


test("merge audit renders the exact CI jobs collection without an undefined variable", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /\.\.\.ci\.jobs\.map\(job =>/);
  assert.doesNotMatch(source, /\.\.\.ciJobs\.map\(job =>/);
});

test("manual PR acceptance dispatch always checks out policy from the repository default branch", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(source, /github\.event_name == 'workflow_dispatch' && github\.ref/);
});

test("both acceptance consumers bind original and triggering actors to the exact attempt", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const audit = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /run\.actor\?\.login\?\.toLowerCase\(\) === owner\.toLowerCase\(\)/);
  assert.match(source, /trustedLiveFencing\.actor = trustedAttempt\.actor\?\.login \|\| null/);
  assert.match(source, /trustedLiveFencing\.triggeringActor = trustedAttempt\.triggering_actor\?\.login \|\| null/);
  assert.match(audit, /actor: selected\?\.attempt\.actor\?\.login \|\| null/);
  assert.match(audit, /triggeringActor: selected\?\.attempt\.triggering_actor\?\.login \|\| null/);
});

test("PR acceptance retains a dedicated serial queue without occupying the Windows Runner queue", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /^concurrency:\r?\n(?:  #[^\n]*\n)*  group: global-citizen-ai-network-pr-acceptance\r?\n  cancel-in-progress: false\r?\n  queue: max$/m);
  assert.doesNotMatch(source, /group: global-citizen-ai-network-self-hosted-runner/);
});


test("rejects same-name Preflight check from another workflow without trusted run provenance", () => {
  const input = valid({ preflight: {
    applicable: true, headSha: sha, status: "completed", conclusion: "success",
    requiredJobConclusion: "success"
  }});
  const result = evaluateAcceptance(input);
  assert.ok(result.failures.some(x => x.code === "PREFLIGHT_RUN_IDENTITY_INVALID"));
  assert.ok(result.failures.some(x => x.code === "PREFLIGHT_JOB_MISSING"));
});

test("accepts Preflight only from the exact trusted workflow run and attempt", () => {
  const input = valid({ preflight: {
    applicable: true, workflowId: 654, workflowPath: ".github/workflows/agent-task-preflight.yml",
    event: "pull_request", runId: 456, runAttempt: 3, headSha: sha,
    status: "completed", conclusion: "success",
    jobs: [{ name: "Linux offline scratch fixture validation", runId: 456, runAttempt: 3,
      status: "completed", conclusion: "success" }]
  }});
  assert.equal(evaluateAcceptance(input).accepted, true);
});

test("rejects Preflight job from a different run or attempt", () => {
  const input = valid({ preflight: {
    applicable: true, workflowId: 654, workflowPath: ".github/workflows/agent-task-preflight.yml",
    event: "pull_request", runId: 456, runAttempt: 3, headSha: sha,
    status: "completed", conclusion: "success",
    jobs: [{ name: "Linux offline scratch fixture validation", runId: 456, runAttempt: 2,
      status: "completed", conclusion: "success" }]
  }});
  assert.ok(evaluateAcceptance(input).failures.some(x => x.code === "PREFLIGHT_NOT_SUCCESS"));
});

test("merge audit retains applicable Preflight evidence for final policy evaluation", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const initialDeclaration = source.indexOf("let preflight = changedFilesEvidenceError");
  const applicabilityGuard = source.indexOf("if (preflightApplicable && changedFilesEvidenceError === null) {", initialDeclaration);
  const applicableAssignment = source.indexOf("preflight = {", applicabilityGuard);
  assert.ok(initialDeclaration >= 0, "Preflight must be initialized before the applicability branch");
  assert.ok(applicabilityGuard > initialDeclaration, "Preflight applicability branch must follow initialization");
  assert.ok(applicableAssignment > applicabilityGuard, "Applicable Preflight evidence must be assigned inside the branch");
  assert.equal(source.indexOf("let preflight =", applicabilityGuard), -1,
    "Preflight evidence must not be redeclared inside the applicability branch");
});


test("PR acceptance gate retains applicable Preflight evidence for final policy evaluation", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const initialDeclaration = source.indexOf("let preflight = { applicable: false, status: 'not_applicable' };");
  const applicabilityGuard = source.indexOf("if (preflightApplicable) {", initialDeclaration);
  const applicableAssignment = source.indexOf("preflight = {", applicabilityGuard);
  assert.ok(initialDeclaration >= 0, "Preflight must be initialized before the applicability branch");
  assert.ok(applicabilityGuard > initialDeclaration, "Preflight applicability branch must follow initialization");
  assert.ok(applicableAssignment > applicabilityGuard, "Applicable Preflight evidence must be assigned inside the branch");
  assert.equal(source.indexOf("let preflight =", applicabilityGuard), -1,
    "Preflight evidence must not be redeclared inside the applicability branch");
});


test("acceptance re-evaluates review submit and dismissal events", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /pull_request_review:\s*types: \[submitted, edited, dismissed\]/);
  assert.match(source, /effectiveReviewStates = new Set\(\['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'\]\)/);
});

test("compare request errors persist HOLD only for the same PR snapshot and propagate unchanged", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const evaluate = new Function("require", "process", "context", "github", "core",
    "return (async () => { " + source.split("          script: |\n")[1] + " })();");
  const pr = { number: 7, state: "open", head: { sha, ref: "feature" }, base: { ref: "main", sha: trustedMainSha } };
  for (const stale of [false, true]) {
    const error = new Error("compare unavailable");
    let reads = 0;
    const labels = [], comments = [];
    const github = {
      rest: {
        pulls: { get: async () => ({ data: ++reads > 1 && stale ? { ...pr, state: "closed" } : pr }) },
        repos: { getBranch: async () => ({ data: { commit: { sha: trustedMainSha } } }) },
        issues: {
          listLabelsOnIssue: async () => ({ data: [] }), createLabel: async () => {},
          addLabels: async args => labels.push(...args.labels),
          createComment: async args => comments.push(args.body),
        },
      },
      paginate: async () => [],
      request: async (_route, { head }) => {
        if (head === sha) throw error;
        return { data: { status: "identical" } };
      },
    };
    await assert.rejects(evaluate(require, { env: { GITHUB_WORKSPACE: fileURLToPath(new URL("../", import.meta.url)) } },
      { repo: { owner: "owner", repo: "repo" }, payload: { pull_request: pr } }, github, { warning() {} }),
    thrown => thrown === error);
    assert.deepEqual(labels, stale ? [] : ["merge-hold"]);
    assert.equal(comments.length, stale ? 0 : 1);
    if (!stale) assert.match(comments[0], /Result: \*\*HOLD\*\*/);
  }
});

test("superseded acceptance evaluations fail before writing advisory state", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const start = source.indexOf("const currentPrResponse =");
  assert.ok(start >= 0);
  const finalize = new Function("github", "core", "owner", "repo", "prNumber", "headSha", "pr", "evaluation",
    `return (async () => { ${source.slice(start)} })();`);
  const pr = { head: { ref: "factory/work", sha }, base: { ref: "main" }, draft: false, state: "open" };
  let current;
  const github = {
    rest: {
      pulls: { get: async () => ({ data: current }) },
      get issues() { assert.fail("superseded evaluation accessed issue operations"); },
    },
    paginate() { assert.fail("superseded evaluation read or wrote comments"); },
  };
  for (const changed of [
    { head: { ...pr.head, sha: "b".repeat(40) } },
    { base: { ref: "other" } },
    { draft: true },
  ]) {
    current = { ...pr, ...changed };
    for (const accepted of [false, true]) {
      const failures = [];
      const core = { setFailed: message => failures.push(message), notice() {} };
      await finalize(github, core, "owner", "repo", 623, sha, pr, { accepted });
      assert.equal(failures.length, 1);
      assert.match(failures[0], /skipping stale acceptance updates/);
    }
  }
});

test("merge audit only updates an existing incident created by the trusted GitHub Actions bot", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /issue\.user && issue\.user\.login === 'github-actions\[bot\]'/);
  assert.match(source, /issue\.body\.includes\(marker\)/);
  assert.match(source, /github\.rest\.issues\.create\(/);
});

test("merge audit uses isolated concurrency and effective review decisions", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /group: merge-audit-pr-\$\{\{ github\.event\.pull_request\.number/);
  assert.match(source, /effectiveReviewStates = new Set\(\['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'\]\)/);
});


test("merge audit uses merged_at as a strict cutoff for historical CI and Preflight attempts", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /Date\.parse\(pr\.merged_at \|\| ''\)/);
  assert.match(source, /actions\/runs\/\{run_id\}\/attempts\/\{attempt_number\}/);
  assert.match(source, /attemptCompletedAt < evidenceCutoff/);
  assert.match(source, /completedAt < evidenceCutoff/);
  assert.doesNotMatch(source, /(?:attemptCompletedAt|completedAt) <= evidenceCutoff/);
  assert.match(source, /headSha = String\(sourcePr\.head && sourcePr\.head\.sha/);
  assert.match(source, /requiredJobNames: \['Linux offline scratch fixture validation'\]/);
  assert.match(source, /submittedAt > evidenceCutoff/);
});

test("merge audit evaluates only the latest pre-merge attempt and never falls back to an earlier success", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /return selectLatestPreMergeAttempt\(attempts, evidenceCutoff\)/);
  assert.match(source, /if \(attemptFailedBeforeMerge \|\| \(attemptBeforeMerge && jobsBeforeMerge\)\) return summary/);
  assert.doesNotMatch(source, /eligible\.sort/);
  assert.match(source, /status: 'not_completed_by_merge'/);
});

test("merge audit fails closed when timestamps are missing or reviews were submitted after merge", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /!Number\.isFinite\(mergedAt\)/);
  assert.match(source, /Number\.isFinite\(attemptStartedAt\)/);
  assert.match(source, /Number\.isFinite\(attemptCompletedAt\)/);
  assert.match(source, /Number\.isFinite\(completedAt\)/);
  assert.match(source, /Number\.isFinite\(submittedAt\)/);
  assert.match(source, /event\.event === 'review_dismissed'/);
  assert.match(source, /dismissedAt === evidenceCutoff/);
  assert.match(source, /DISMISSAL_UNVERIFIED/);
});

test("acceptance HOLD does not automatically convert a Ready PR to Draft", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.doesNotMatch(source, /convertPullRequestToDraft/);
  assert.match(source, /merge-hold/);
});

test("main merge audit runs from the trusted base and accepts only the immutable merged closed-event HEAD", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /pull_request_target:\s*branches: \[main\]\s*types: \[closed\]/);
  assert.doesNotMatch(source, /^  pull_request:/m);
  assert.match(source, /github\.event_name == 'pull_request_target' && github\.event\.pull_request\.merged == true/);
  assert.match(source, /repository: \$\{\{ github\.repository \}\}/);
  assert.match(source, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(source, /persist-credentials: false/);
  assert.doesNotMatch(source, /ref:\s*(?:main|\$\{\{\s*github\.event\.pull_request\.head)/);
  assert.match(source, /^  workflow_dispatch:/m);
  assert.match(source, /github\.event_name == 'workflow_dispatch' && github\.actor == github\.repository_owner/);
  assert.match(source, /github\.triggering_actor == github\.repository_owner && github\.ref == 'refs\/heads\/main'/);
  assert.match(source, /const isManualBackfill = context\.eventName === 'workflow_dispatch'/);
  assert.match(source, /matchesManualMergeBackfill\(pr, context\.payload\.inputs, owner \+ '\/' \+ repo\)/);
  assert.match(source, /const eventPr = context\.payload\.pull_request \|\| null;/);
  assert.match(source, /const sourcePr = isManualBackfill \? pr : eventPr/);
  assert.match(source, /sourcePr\.head && sourcePr\.head\.sha/);
  assert.doesNotMatch(source, /expected_head_sha|commits\/\{commit_sha\}\/pulls/);
});

test("matches PR target runs by exact nested candidate identity and trusted base SHA", () => {
  const currentSha = "a".repeat(40);
  const staleNestedSha = "b".repeat(40);
  const baseSha = "d".repeat(40);
  const pull = {
    number: 706,
    head: { sha: currentSha, ref: "codex/factory-p0-local-loop-682", repo: { id: 11 } },
    base: { ref: "main", sha: baseSha, repo: { id: 22 } },
  };
  const prRun = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    head_repository: { id: 11 },
    repository: { id: 22 },
    pull_requests: [{
      number: pull.number,
      head: { sha: staleNestedSha, ref: pull.head.ref, repo: { id: 11 } },
      base: { ref: pull.base.ref, sha: baseSha, repo: { id: 22 } },
    }],
  };
  assert.equal(matchesPullRequestRun(prRun, pull), true);
  assert.equal(matchesPullRequestRun({ ...prRun, head_sha: staleNestedSha }, pull), false);
  const targetRun = {
    ...prRun,
    event: "pull_request_target",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    display_title: "Factory candidate validation PR-" + pull.number + " @ " + currentSha + " base " + baseSha,
    head_repository: { id: 11 },
    pull_requests: [{
      number: pull.number,
      head: { sha: staleNestedSha, ref: pull.head.ref, repo: { id: 11 } },
      base: { ref: pull.base.ref, sha: staleNestedSha, repo: { id: 22 } },
    }],
  };
  assert.equal(matchesPullRequestRun(targetRun, pull, undefined, "pull_request_target"), true);
  assert.deepEqual(parseFactoryTargetRunTitle(targetRun), {
    prNumber: pull.number, candidateHeadSha: currentSha, trustedBaseSha: baseSha
  });
  assert.equal(matchesPullRequestRun({ ...targetRun, head_sha: baseSha }, pull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, head_branch: pull.base.ref }, pull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, head_repository: { id: 22 } }, pull, undefined, "pull_request_target"), false);
  assert.equal(matchesPullRequestRun({ ...targetRun, pull_requests: [{ ...targetRun.pull_requests[0], number: 999 }] },
    pull, undefined, "pull_request_target"), false);
});

test("merge audit accepts pre-merge evidence for the event HEAD after the source branch advances", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const script = source.split("          script: |\n")[1];
  assert.ok(script);
  const audit = new Function("require", "process", "context", "github", "core",
    `return (async () => { ${script} })();`);
  const eventPr = { number: 756, changed_files: 0, created_at: "2026-11-30T06:00:00Z", head: { sha, ref: "fix/audit", repo: { id: 11 } }, base: { ref: "main", repo: { id: 22 } } };
  const advancedSha = "b".repeat(40);
  const completedAt = "2026-11-30T08:00:00Z";
  const run = { id: 101, head_sha: sha, head_branch: eventPr.head.ref, head_repository: { id: 11 }, repository: { id: 22 },
    event: "pull_request", path: ".github/workflows/ci.yml@refs/pull/756/merge",
    run_attempt: 1, status: "completed", conclusion: "success", completed_at: completedAt,
    created_at: "2026-11-30T07:00:00Z", run_started_at: "2026-11-30T07:00:00Z",
    pull_requests: [{ ...eventPr, head: { ...eventPr.head, sha: advancedSha } }] };
  const files = Symbol("PR files");
  const reviews = Symbol("PR reviews");
  const checkRuns = Symbol("check runs");
  const github = {
    rest: {
      pulls: {
        get: async () => ({ data: { ...eventPr, head: { ...eventPr.head, sha: advancedSha },
          merged: true, merged_at: "2026-11-30T09:00:00Z", user: { login: "author" } } }),
        listFiles: files,
        listReviews: reviews,
      },
      checks: { listForRef: checkRuns },
      actions: {
        listWorkflowRuns: Symbol("workflow runs"),
        listJobsForWorkflowRunAttempt: async () => ({ data: { jobs: REQUIRED_CI_JOBS.map(name => ({
          name: name === REQUIRED_CI_JOBS[1] ? "Linux hosted quality gates — tests, types, lint, audit and production build" : name, run_id: run.id, run_attempt: run.run_attempt, status: "completed", conclusion: "success",
          completed_at: completedAt,
        })) } }),
      },
      get issues() { assert.fail("valid merge evidence should not open an incident"); },
    },
    request: async (route) => route.includes("/attempts/")
      ? { data: run } : { data: { id: 987, path: ".github/workflows/ci.yml" } },
    paginate: async (endpoint, params) => {
      if (endpoint === github.rest.actions.listWorkflowRuns) {
        assert.equal(params.created, eventPr.created_at + "..2026-11-30T09:00:00Z");
        assert.equal(params.head_sha, sha);
        return [run];
      }
      if (endpoint === reviews) return [{ user: { login: "reviewer", type: "User" }, state: "APPROVED",
        commit_id: sha, submitted_at: completedAt }];
      assert.ok(endpoint === files || endpoint === checkRuns);
      return [];
    },
  };
  const notices = [];
  await audit(require, { env: { GITHUB_WORKSPACE: fileURLToPath(new URL("../", import.meta.url)) } },
    { repo: { owner: "owner", repo: "repo" }, payload: { pull_request: eventPr } },
    github, { info: message => notices.push(message), warning: assert.fail, setFailed: assert.fail });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /satisfies the configured acceptance evidence/);
});

test("merge audit accepts empty association with immutable closed-event identity after source advances", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const script = source.split("          script: |\n")[1];
  assert.ok(script);
  const audit = new Function("require", "process", "context", "github", "core",
    `return (async () => { ${script} })();`);
  const eventPr = { number: 756, changed_files: 0, head: { sha, ref: "fix/audit", repo: { id: 11, full_name: "owner/repo", owner: { login: "owner" } } }, base: { ref: "main", repo: { id: 22 } }, created_at: "2026-11-30T06:00:00Z", merged_at: "2026-11-30T09:00:00Z" };
  const advancedSha = "b".repeat(40);
  const completedAt = "2026-11-30T08:00:00Z";
  const run = { id: 101, head_sha: sha, head_branch: eventPr.head.ref, head_repository: { id: 11, full_name: "owner/repo" }, repository: { id: 22 },
    event: "pull_request", path: ".github/workflows/ci.yml@refs/pull/756/merge",
    run_attempt: 1, status: "completed", conclusion: "success", completed_at: completedAt,
    run_started_at: "2026-11-30T07:00:00Z",
    created_at: "2026-11-30T07:00:00Z", pull_requests: [] };
  const pulls = Symbol("PR list");
  const events = Symbol("Issue events");
  const files = Symbol("PR files");
  const reviews = Symbol("PR reviews");
  const checkRuns = Symbol("check runs");
  const github = {
    rest: {
      pulls: {
        get: async () => ({ data: { ...eventPr, head: { ...eventPr.head, sha: advancedSha },
          merged: true, merged_at: "2026-11-30T09:00:00Z", user: { login: "author" } } }),
        list: pulls, listFiles: files,
        listReviews: reviews,
      },
      checks: { listForRef: checkRuns },
      actions: {
        listWorkflowRuns: Symbol("workflow runs"),
        listJobsForWorkflowRunAttempt: async () => ({ data: { jobs: REQUIRED_CI_JOBS.map(name => ({
          name, run_id: run.id, run_attempt: run.run_attempt, status: "completed", conclusion: "success",
          completed_at: completedAt,
        })) } }),
      },
      issues: { listEvents: events },
    },
    request: async (route) => route.includes("/attempts/")
      ? { data: run } : { data: { id: 987, path: ".github/workflows/ci.yml" } },
    paginate: async (endpoint, params) => {
      if (endpoint === github.rest.actions.listWorkflowRuns) {
        assert.equal(params.created, eventPr.created_at + "..2026-11-30T09:00:00Z");
        assert.equal(params.head_sha, sha);
        return [run];
      }
      if (endpoint === pulls) return [eventPr];
      if (endpoint === events) return [{ event: "merged", created_at: eventPr.merged_at }];
      if (endpoint === reviews) return [{ user: { login: "reviewer", type: "User" }, state: "APPROVED",
        commit_id: sha, submitted_at: completedAt }];
      assert.ok(endpoint === files || endpoint === checkRuns);
      return [];
    },
  };
  const notices = [];
  await audit(require, { env: { GITHUB_WORKSPACE: fileURLToPath(new URL("../", import.meta.url)) } },
    { repo: { owner: "owner", repo: "repo" }, payload: { pull_request: eventPr } },
    github, { info: message => notices.push(message), warning: assert.fail, setFailed: assert.fail });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /satisfies the configured acceptance evidence/);
});

test("merge audit accepts documented workflow attempt updated_at without completed_at", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const script = source.split("          script: |\n")[1];
  assert.ok(script);
  const audit = new Function("require", "process", "context", "github", "core",
    `return (async () => { ${script} })();`);
  const eventPr = { number: 756, changed_files: 0, created_at: "2026-11-30T06:00:00Z", head: { sha, ref: "fix/audit", repo: { id: 11 } }, base: { ref: "main", repo: { id: 22 } } };
  const advancedSha = "b".repeat(40);
  const completedAt = "2026-11-30T08:00:00Z";
  const run = { id: 101, head_sha: sha, head_branch: eventPr.head.ref, head_repository: { id: 11 }, repository: { id: 22 },
    event: "pull_request", path: ".github/workflows/ci.yml@refs/pull/756/merge",
    run_attempt: 1, status: "completed", conclusion: "success", updated_at: completedAt,
    created_at: "2026-11-30T07:00:00Z", run_started_at: "2026-11-30T07:00:00Z",
    pull_requests: [{ ...eventPr, head: { ...eventPr.head, sha: advancedSha } }] };
  const files = Symbol("PR files");
  const reviews = Symbol("PR reviews");
  const checkRuns = Symbol("check runs");
  const incidents = [];
  const github = {
    rest: {
      pulls: {
        get: async () => ({ data: { ...eventPr, head: { ...eventPr.head, sha: advancedSha },
          merged: true, merged_at: "2026-11-30T09:00:00Z", user: { login: "author" } } }),
        listFiles: files,
        listReviews: reviews,
      },
      checks: { listForRef: checkRuns },
      actions: {
        listWorkflowRuns: Symbol("workflow runs"),
        listJobsForWorkflowRunAttempt: async () => ({ data: { jobs: REQUIRED_CI_JOBS.map(name => ({
          name, run_id: run.id, run_attempt: run.run_attempt, status: "completed", conclusion: "success",
          completed_at: completedAt,
        })) } }),
      },
      issues: { listForRepo: Symbol("incidents"), create: async ({ body }) => { incidents.push(body); return { data: { number: 1000 } }; } },
    },
    request: async (route) => route.includes("/attempts/")
      ? { data: run } : { data: { id: 987, path: ".github/workflows/ci.yml" } },
    paginate: async (endpoint, params) => {
      if (endpoint === github.rest.actions.listWorkflowRuns) {
        assert.equal(params.created, eventPr.created_at + "..2026-11-30T09:00:00Z");
        assert.equal(params.head_sha, sha);
        return [run];
      }
      if (endpoint === reviews) return [{ user: { login: "reviewer", type: "User" }, state: "APPROVED",
        commit_id: sha, submitted_at: completedAt }];
      assert.ok(endpoint === files || endpoint === checkRuns || endpoint === github.rest.issues.listForRepo);
      return [];
    },
  };
  const notices = [];
  await audit(require, { env: { GITHUB_WORKSPACE: fileURLToPath(new URL("../", import.meta.url)) } },
    { repo: { owner: "owner", repo: "repo" }, payload: { pull_request: eventPr } },
    github, { info: message => notices.push(message), warning: assert.fail, setFailed: assert.fail });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /satisfies the configured acceptance evidence/);
  assert.equal(incidents.length, 0);
  // A late, missing or inconsistent timestamp must not authorize a merge.
  for (const updatedAt of ["2026-11-30T09:01:00Z", undefined, "2026-11-30T06:59:00Z", "2026-11-30T07:59:00Z"]) {
    run.updated_at = updatedAt;
    const failures = [];
    const count = incidents.length;
    await audit(require, { env: { GITHUB_WORKSPACE: fileURLToPath(new URL("../", import.meta.url)) } },
      { repo: { owner: "owner", repo: "repo" }, payload: { pull_request: eventPr } }, github,
      { info: assert.fail, warning: assert.fail, setFailed: message => failures.push(message) });
    assert.equal(incidents.length, count + 1);
    assert.match(incidents.at(-1), /ACCEPTANCE BREACH/);
    assert.equal(failures.length, 1);
  }
});

test("post-merge audit requires exact Factory E2E and trusted live fencing for changed paths on any PR", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(source, /requiredJobNames: \[REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_AGENT_JOB\]/);
  assert.match(source, /Factory Trusted Live Fencing PR-/);
  assert.match(source, /isFactoryE2EApplicable\(files, pr\.changed_files\)/);
  assert.doesNotMatch(source, /const factoryApplicable = \[789\]/);
  const audit = new Function("require", "process", "context", "github", "core",
    "return (async () => { " + source.split("          script: |\n")[1] + " })();");
  const factoryRunSha = "c".repeat(40), trustedMainSha = "d".repeat(40), mergeSha = "e".repeat(40);
  const eventPr = { number: 865, changed_files: 1, created_at: "2026-11-30T06:00:00Z", head: { sha, ref: "factory/work", repo: { id: 11 } },
    base: { ref: "main", sha: trustedMainSha, repo: { id: 22 } } };
  const start = "2026-11-30T07:00:00Z", end = "2026-11-30T08:00:00Z", merge = "2026-11-30T09:00:00Z";
  const makeRun = (id, event, path) => ({ id,
    head_sha: sha,
    head_branch: eventPr.head.ref,
    head_repository: { id: 11 }, repository: { id: 22 },
    display_title: event === "pull_request_target"
      ? "Factory candidate validation PR-" + eventPr.number + " @ " + sha + " base " + factoryRunSha : "CI run",
    event, path, run_attempt: 1, status: "completed", conclusion: "success", created_at: start, run_started_at: start, updated_at: end,
    pull_requests: [eventPr] });
  const ci = makeRun(101, "pull_request", ".github/workflows/ci.yml");
  const factory = makeRun(102, "pull_request_target", ".github/workflows/factory-local-loop-windows-validation.yml");
  const trustedRun = { id: 103, head_sha: trustedMainSha, head_branch: "main", event: "workflow_dispatch",
    path: ".github/workflows/factory-local-loop-windows-validation.yml", run_attempt: 1,
    status: "completed", conclusion: "success", created_at: start, run_started_at: start, updated_at: end,
    display_title: `Factory Trusted Live Fencing PR-${eventPr.number} @ ${sha}`,
    actor: { login: "owner" }, triggering_actor: { login: "owner" } };
  const windowsJob = { id: 1021, name: REQUIRED_FACTORY_JOB, run_id: 102, run_attempt: 1,
    head_sha: sha, status: "completed", conclusion: "success", completed_at: end,
    steps: factoryWindowsStepNames.map(name => ({name, status: "completed", conclusion: "success"})) };
  const linuxJob = { id: 1022, name: REQUIRED_FACTORY_AGENT_JOB, run_id: 102, run_attempt: 1,
    head_sha: sha, status: "completed", conclusion: "success", completed_at: end,
    steps: factoryAgentStepNames.map(name => ({name, status: "completed", conclusion: "success"})) };
  const trustedJob = { id: 1031, name: REQUIRED_TRUSTED_LIVE_FENCING_JOB, run_id: 103, run_attempt: 1,
    head_sha: trustedMainSha, status: "completed", conclusion: "success", completed_at: end,
    steps: REQUIRED_TRUSTED_LIVE_FENCING_STEPS.map(name => ({name, status: "completed", conclusion: "success"})) };
  const files = Symbol("files"), reviews = Symbol("reviews"), checkRuns = Symbol("checks"), issues = Symbol("issues");
  for (const mode of ["missing", "skipped", "late", "wrong-sha", "missing-step", "trusted-missing", "trusted-failure",
    "trusted-wrong-sha", "trusted-wrong-attempt", "trusted-missing-step", "trusted-late", "trusted-wrong-actor",
    "trusted-not-ancestor", "factory-not-ancestor", "post-merge-rerun", "failed-pre-merge-rerun",
    "trusted-attempt-missing-actor", "trusted-attempt-other-actor",
    "premerge-rerun-by-collaborator", "attempt-unavailable", "jobs-unavailable", "changed-files-incomplete", "changed-files-api-error", "changed-files-malformed", "changed-files-null-entry", "changed-files-non-array", "changed-files-empty-name", "changed-files-rename-missing-source", "success"]) {
    const incidents = [], notices = [], failures = [];
    const observed = { ...factory, updated_at: mode === "late" ? "2026-11-30T10:00:00Z" : end };
    const actualWindowsJob = { ...windowsJob, conclusion: mode === "skipped" ? "skipped" : "success",
      head_sha: mode === "wrong-sha" ? "b".repeat(40) : sha,
      steps: mode === "missing-step" ? windowsJob.steps.slice(1) : windowsJob.steps };
    const actualLinuxJob = { ...linuxJob };
    const rerun = ["post-merge-rerun", "failed-pre-merge-rerun", "premerge-rerun-by-collaborator"].includes(mode);
    const collaboratorRerun = mode === "premerge-rerun-by-collaborator";
    const actualTrustedRun = { ...trustedRun, run_attempt: rerun ? 2 : 1,
      triggering_actor: { login: mode === "post-merge-rerun" || collaboratorRerun ? "other" : "owner" },
      updated_at: mode === "trusted-late" ? "2026-11-30T10:00:00Z" : end,
      conclusion: mode === "trusted-failure" ? "failure" : "success",
      actor: { login: mode === "trusted-wrong-actor" ? "attacker" : "owner" } };
    const actualTrustedJob = { ...trustedJob,
      head_sha: mode === "trusted-wrong-sha" ? "b".repeat(40) : trustedMainSha,
      run_attempt: mode === "trusted-wrong-attempt" || collaboratorRerun ? 2 : 1,
      completed_at: mode === "trusted-late" ? "2026-11-30T10:00:00Z" : end,
      steps: mode === "trusted-missing-step" ? trustedJob.steps.slice(1) : trustedJob.steps };
    const github = {
      rest: {
        pulls: { get: async () => ({ data: {...eventPr, merged: true, merged_at: merge, merge_commit_sha: mergeSha, user: {login:"author"}} }), listFiles: files, listReviews: reviews },
        checks: { listForRef: checkRuns },
        actions: {
          listWorkflowRuns: Symbol("workflow runs"),
          listJobsForWorkflowRunAttempt: async ({run_id, attempt_number}) => {
            if (run_id === 103 && mode === "jobs-unavailable") throw new Error("jobs unavailable");
            if (run_id === 103 && rerun) assert.equal(attempt_number, mode === "post-merge-rerun" ? 1 : 2);
            return {data:{jobs:run_id === 102 ? [actualWindowsJob, actualLinuxJob] : run_id === 103 ? [actualTrustedJob] : REQUIRED_CI_JOBS.map(name => ({
            id:1010, name, run_id:101, run_attempt:1,status:"completed",conclusion:"success",completed_at:end
          }))}};
          }
        },
        issues: {listForRepo:issues,create:async ({body})=>{incidents.push(body); return {data:{number:1000}};}}
      },
      request: async (route, args) => {
        if (route.includes("/attempts/")) {
          if (args.run_id === 103 && mode === "attempt-unavailable") throw new Error("attempt unavailable");
          if (args.run_id === 103 && rerun) {
            const second = args.attempt_number === 2;
            return { data: { ...trustedRun, run_attempt: args.attempt_number,
              run_started_at: second ? (mode === "post-merge-rerun" ? "2026-11-30T10:00:00Z" : end) : start,
              conclusion: second ? (mode === "failed-pre-merge-rerun" ? "failure" : "success") : "success",
              triggering_actor: second && collaboratorRerun ? { login: "other" } : { login: "owner" } } };
          }
          const base = args.run_id === 102 ? observed : args.run_id === 103 ? actualTrustedRun : ci;
          return {data:{...base, id:args.run_id, run_attempt:args.attempt_number,
            head_sha:args.run_id === 103 ? trustedMainSha : base.head_sha,
            event:base.event, path:base.path,
            actor: args.run_id === 103 && mode === "trusted-attempt-missing-actor" ? undefined :
              args.run_id === 103 && mode === "trusted-attempt-other-actor" ? { login: "other" } : base.actor,
            updated_at:(args.run_id === 103 && mode === "trusted-late") || (args.run_id === 102 && mode === "late") ? "2026-11-30T10:00:00Z" : end}};
        }
        if (route.includes("/compare/")) return {data:{status:(mode === "trusted-not-ancestor" && args.base === trustedMainSha) || (mode === "factory-not-ancestor" && args.base === factoryRunSha) ? "diverged" : "ahead"}};
        return {data:args.workflow_id === "ci.yml" ? {id:987,path:ci.path} : {id:765,path:factory.path}};
      },
      paginate: async (endpoint, params) => {
        if (endpoint === github.rest.actions.listWorkflowRuns) {
          assert.equal(params.created, eventPr.created_at + ".." + merge);
          const runs = [ci, ...(mode === "missing" ? [] : [observed]),
            ...(mode === "trusted-missing" ? [] : [actualTrustedRun])];
          if (params.event === "pull_request") assert.equal(params.head_sha, sha);
          else assert.equal(params.branch, params.event === "workflow_dispatch" ? "main" : observed.head_branch);
          return runs.filter(run => run.event === params.event &&
            (!params.branch || run.head_branch === params.branch) && (!params.head_sha || run.head_sha === params.head_sha));
        }
        if (endpoint === files) {
          if (mode === "changed-files-api-error") throw new Error("listFiles unavailable");
          if (mode === "changed-files-malformed") return [{ filename: 42 }];
          if (mode === "changed-files-null-entry") return [null];
          if (mode === "changed-files-non-array") return {};
          if (mode === "changed-files-empty-name") return [{ filename: "" }];
          if (mode === "changed-files-rename-missing-source") return [{ filename: "docs/renamed-cli.md", status: "renamed" }];
          return mode === "changed-files-incomplete" ? [] : [{ filename: "docs/renamed-cli.md", previous_filename: "scripts/factory-local.mjs" }];
        }
        return endpoint === reviews ? [{user:{login:"reviewer",type:"User"},state:"APPROVED",commit_id:sha,submitted_at:end}] :
        endpoint === checkRuns || endpoint === issues ? [] : assert.fail("unexpected API");
      }
    };
    await audit(require, {env:{GITHUB_WORKSPACE:fileURLToPath(new URL("../", import.meta.url))}}, {repo:{owner:"owner",repo:"repo"},payload:{pull_request:eventPr}}, github,
      {info:message=>notices.push(message),warning:()=>{},setFailed:message=>failures.push(message)});
    if (mode === "success" || mode === "post-merge-rerun") {
      assert.equal(notices.length,1,mode); assert.equal(incidents.length,0,mode);
    }
    else { assert.equal(incidents.length,1,mode); assert.match(incidents[0],/ACCEPTANCE BREACH/); assert.equal(failures.length,1,mode);
      if (mode === "premerge-rerun-by-collaborator" || mode.startsWith("trusted-attempt-")) {
        assert.match(incidents[0], /TRUSTED_FENCING_RUN_IDENTITY_INVALID/);
      }
      if (mode.startsWith("changed-files-")) {
        assert.match(incidents[0], /Changed-file evidence unavailable/);
        assert.match(incidents[0], /Preflight, Factory E2E and trusted live fencing were conservatively required/);
        assert.match(incidents[0], /PREFLIGHT_NOT_SUCCESS/);
        assert.match(incidents[0], /FACTORY_NOT_SUCCESS/);
      }
    }
  }
});

test("manual merge audit backfill requires the exact still-current merged PR HEAD and merge commit", () => {
  const repository = "X84657465/global-citizen-ai-network";
  const sourceHeadSha = "a".repeat(40);
  const mergeCommitSha = "b".repeat(40);
  const pull = {
    number: 789,
    state: "closed",
    merged: true,
    created_at: "2026-11-30T09:00:00Z",
    merged_at: "2026-12-01T10:00:00Z",
    merge_commit_sha: mergeCommitSha,
    head: { sha: sourceHeadSha, ref: "factory/candidate", repo: { full_name: "fork/factory" } },
    base: { ref: "main", repo: { full_name: repository } },
  };
  const inputs = { pr_number: "789", source_head_sha: sourceHeadSha, merge_commit_sha: mergeCommitSha };
  assert.equal(matchesManualMergeBackfill(pull, inputs, repository), true);
  assert.equal(matchesManualMergeBackfill({ ...pull, head: { ...pull.head, sha: "c".repeat(40) } }, inputs, repository), false);
  assert.equal(matchesManualMergeBackfill({ ...pull, merge_commit_sha: "d".repeat(40) }, inputs, repository), false);
  assert.equal(matchesManualMergeBackfill({ ...pull, merged: false }, inputs, repository), false);
  assert.equal(matchesManualMergeBackfill({ ...pull, state: "open" }, inputs, repository), false);
  assert.equal(matchesManualMergeBackfill({ ...pull, base: { ...pull.base, ref: "develop" } }, inputs, repository), false);
  assert.equal(matchesManualMergeBackfill({ ...pull, base: { ...pull.base, repo: { full_name: "other/repo" } } }, inputs, repository), false);
  assert.equal(matchesManualMergeBackfill(pull, { ...inputs, source_head_sha: "not-a-sha" }, repository), false);
  assert.equal(matchesManualMergeBackfill(pull, { ...inputs, pr_number: "790" }, repository), false);
});

test("Factory advisory classification covers core CLI, policy, SQL and rename paths", () => {
  const { isFactoryE2EPath, isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  for (const path of ["scripts/factory-local.mjs","scripts/run-unit-tests.mjs","scripts/pr-acceptance-policy.cjs","lib/github-pagination.mjs","tests/pr-acceptance-policy.test.mjs","tests/pr-acceptance-run-association.test.mjs","tests/factory-local-loop-e2e-oracle.test.mjs","supabase/migrations/202612010001_factory.sql","supabase/tests/factory_fencing.sql","scripts/generate-agent-patch-batches.mjs","scripts/apply-agent-patch-to-scratch-validation.mjs","lib/agent-factory-local-queue.mjs"]) assert.equal(isFactoryE2EPath(path), true, path);
  for (const path of ["README.md","docs/ops/FACTORY_HANDOFF.md","app/workspace/page.tsx","scripts/factory-local.mjs.bak","supabase/migrations/README.md","supabase/tests/notes.md"]) assert.equal(isFactoryE2EPath(path), false, path);
  assert.equal(isFactoryE2EApplicable([{ filename: "docs/new.md", previous_filename: "scripts/factory-local.mjs" }], 1), true);
  assert.equal(isFactoryE2EApplicable([{ filename: "docs/new.md" }], 1), false);
  for (const input of [null, [{}], [{ filename: "x", previous_filename: 42 }]]) {
    assert.throws(() => isFactoryE2EApplicable(input, 1), /complete changed-file metadata/);
  }
});

test("Factory path classification fails closed on incomplete or ambiguous changed-file metadata", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const docs = [{ filename: "README.md" }];
  for (const [files, count] of [
    [docs, 2], [docs, undefined], [docs, null], [docs, -1], [docs, "1"],
    [[], 1], [[{ filename: "docs/new.md", status: "renamed" }], 1],
    [[{ filename: "docs/new.md", status: "renamed", previous_filename: "" }], 1],
    [[{ filename: "docs/new.md", previous_filename: "" }], 1],
    [[{ filename: "README.md" }, { filename: "README.md" }], 2],
    [[{ filename: "docs/a.md", status: "renamed", previous_filename: "scripts/factory-local.mjs" }, { filename: "docs/b.md", status: "renamed", previous_filename: "scripts/factory-local.mjs" }], 2]
  ]) {
    assert.throws(() => isFactoryE2EApplicable(files, count), /complete changed-file metadata/);
  }
  assert.equal(isFactoryE2EApplicable(docs, 1), false);
  assert.equal(isFactoryE2EApplicable([], 0), false);
  assert.equal(isFactoryE2EApplicable([{ filename: "docs/new.md", status: "renamed", previous_filename: "scripts/factory-local.mjs" }], 1), true);
});

test("Factory E2E classification rejects whitespace-only current and previous paths", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  for (const filename of [" ", "\t", "\r\n"]) {
    for (const files of [
      [{ filename }],
      [{ filename: "docs/new.md", status: "renamed", previous_filename: filename }],
      [{ filename: "docs/new.md", previous_filename: filename }],
    ]) {
      assert.throws(() => isFactoryE2EApplicable(files, 1), /complete changed-file metadata/);
    }
  }
  assert.equal(isFactoryE2EApplicable([{ filename: "docs/a file.md" }], 1), false);
  assert.equal(isFactoryE2EApplicable([{ filename: "lib/agent-factory-local-worker.mjs" }], 1), true);
  assert.equal(isFactoryE2EApplicable([{ filename: "docs/new.md", status: "renamed", previous_filename: "scripts/factory-local.mjs" }], 1), true);
});

test("live acceptance and historical audit veto unresolved objections from other reviewers", async () => {
  const { readFile } = await import("node:fs/promises");
  const oldSha = "b".repeat(40);
  const cutoff = Date.parse("2026-12-02T01:00:00Z");
  const review = (login, state, minute, commit_id = sha, type = "User") => ({
    id: minute, user: { login, type }, state, commit_id,
    submitted_at: "2026-12-02T00:" + String(minute).padStart(2, "0") + ":00Z",
  });
  const approval = review("reviewer-a", "APPROVED", 1);
  const objection = review("reviewer-b", "CHANGES_REQUESTED", 2);
  for (const [file, resultName] of [
    ["pr-acceptance.yml", "hasCurrentHeadApproval"],
    ["main-merge-audit.yml", "approved"],
  ]) {
    const source = await readFile(new URL("../.github/workflows/" + file, import.meta.url), "utf8");
    const start = source.indexOf("const latestReviewByUser = new Map();");
    const endMarker = resultName === "approved" ? "const evaluation =" : "const statusResponse =";
    const end = source.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, file + ": review aggregation block");
    const evaluate = new Function("reviews", "pr", "headSha", "evidenceCutoff", "dismissalEvents",
      source.slice(start, end) + "\nreturn " + resultName + ";");
    const cases = [
      ["approval", [approval], true],
      ["self approval", [review("author", "APPROVED", 1)], false],
      ["case-insensitive self approval", [review("AUTHOR", "APPROVED", 1)], false],
      ["bot approval", [review("automation[bot]", "APPROVED", 1, sha, "Bot")], false],
      ["missing reviewer type", [{ ...approval, user: { login: "reviewer-a" } }], false],
      ["case-insensitive later approval", [objection, review("REVIEWER-B", "APPROVED", 3)], true],
      ["case-insensitive later objection", [approval, review("REVIEWER-A", "CHANGES_REQUESTED", 3)], false],
      ["case-insensitive dismissal", [approval, objection, review("REVIEWER-B", "DISMISSED", 3)], true],
      ["same reviewer objection", [approval, review("reviewer-a", "CHANGES_REQUESTED", 2)], false],
      ["different reviewer objection", [approval, objection], false],
      ["later approval", [approval, objection, review("reviewer-b", "APPROVED", 3)], true],
      ["dismissal", [approval, objection, review("reviewer-b", "DISMISSED", 3)], true],
      ["unresolved old SHA objection", [approval, review("reviewer-b", "CHANGES_REQUESTED", 2, oldSha)], false],
      ["old SHA approval", [review("reviewer-a", "APPROVED", 1, oldSha)], false],
    ];
    if (resultName === "approved") cases.push(["post-cutoff objection",
      [approval, { ...objection, submitted_at: "2026-12-02T02:00:00Z" }], true]);
    const dismissal = (created_at) => ({event: "review_dismissed", created_at,
      dismissed_review: {review_id: "3", state: "changes_requested"}});
    const preMergeDismissal = [dismissal("2026-12-02T00:04:00Z")];
    if (resultName === "approved") {
      const dismissed = [approval, objection, review("reviewer-b", "DISMISSED", 3)];
      cases.push(
        ["dismissal after merge does not lift objection", dismissed, false, [dismissal("2026-12-02T02:00:00Z")]],
        ["dismissal in merge second is ambiguous", dismissed, false, [dismissal("2026-12-02T01:00:00Z")]],
        ["missing dismissal evidence blocks", dismissed, false, []],
        ["ambiguous duplicate dismissals block", dismissed, false, [...preMergeDismissal, dismissal("2026-12-02T02:00:00Z")]],
        ["another review's dismissal cannot clear objection", dismissed, false, [{
          ...preMergeDismissal[0], dismissed_review: {review_id: "9", state: "changes_requested"},
        }]],
      );
    }
    for (const [label, records, expected, events = preMergeDismissal] of cases) {
      assert.equal(evaluate([...records], { user: { login: "author" } }, sha, cutoff, events),
        expected, file + ": " + label);
    }
  }
});


test("merge audit supports the pre-compatibility base policy when the head-filter helper is absent", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.ok(source.includes("const resolvePullRequestHeadFilter = typeof policyGetPullRequestHeadFilter === 'function'"));
  assert.ok(source.includes("resolvePullRequestHeadFilter(auditedPr)"));
  assert.ok(!source.includes("const headFilter = getPullRequestHeadFilter(auditedPr)"));
});

test("attempt-scoped job mappings preserve explicit invalid attempts and fill only omitted attempts", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const [file, expected] of [["pr-acceptance.yml", 4], ["main-merge-audit.yml", 2]]) {
    const source = await readFile(new URL("../.github/workflows/" + file, import.meta.url), "utf8");
    const mappings = [...source.matchAll(/runId: job\.run_id, runAttempt: ([^,\r\n]+),/g)];
    assert.equal(mappings.length, expected, file);
    for (const [, expression] of mappings) {
      const map = new Function("job", "selectedRun", "selectedPreflightRun", "selectedFactoryRun", "selected", "attemptNumber",
        "return { runId: job.run_id, runAttempt: " + expression + " };");
      const run = { run_attempt: 3 };
      const selected = { runAttempt: 3, attemptNumber: 3 };
      for (const [job, attempt] of [
        [{run_id: 101}, 3], [{run_id: 101, run_attempt: 3}, 3],
        [{run_id: 101, run_attempt: null}, null], [{run_id: 999, run_attempt: 2}, 2],
      ]) {
        assert.deepEqual(map(job, run, run, run, selected, 3), {runId: job.run_id, runAttempt: attempt}, file);
      }
    }
  }
});
