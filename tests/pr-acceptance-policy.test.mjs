import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { evaluateAcceptance, REQUIRED_CI_JOBS, REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_STEPS, normalizeWorkflowPath } = require("../scripts/pr-acceptance-policy.cjs");
const sha = "a".repeat(40);

test("normalizes workflow attempt paths before matching", () => {
  const source = readFileSync(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /normalizeWorkflowPath\(attempt\.path\)\s*!==\s*workflowPath/);
});

test("normalizes GitHub workflow paths with optional ref suffixes", () => {
  assert.equal(normalizeWorkflowPath(".github/workflows/factory.yml"), ".github/workflows/factory.yml");
  assert.equal(normalizeWorkflowPath(".github/workflows/factory.yml@refs/heads/main"), ".github/workflows/factory.yml");
  assert.equal(normalizeWorkflowPath("./.github/workflows/factory.yml"), ".github/workflows/factory.yml");
  assert.equal(normalizeWorkflowPath(null), "");
});
function valid(overrides = {}) {
  const runId = 12345, runAttempt = 2;
  return {
    currentHeadSha: sha,
    ci: { workflowId: 987, workflowPath: ".github/workflows/ci.yml", event: "pull_request",
      runId, runAttempt, headSha: sha, status: "completed", conclusion: "success",
      jobs: REQUIRED_CI_JOBS.map(name => ({ name, runId, runAttempt, status: "completed", conclusion: "success" })) },
    preflight: { applicable: false, status: "not_applicable" },
    factory: { applicable: false, status: "not_applicable" },
    hasCurrentHeadApproval: true, mergeable: true, draft: false, ...overrides,
  };
}
test("accepts four successful required jobs from one exact CI run and attempt", () => {
  assert.equal(evaluateAcceptance(valid()).accepted, true);
});
function validFactory(overrides = {}) {
  const runId = 54321, runAttempt = 4;
  return {
    applicable: true, workflowId: 765,
    workflowPath: ".github/workflows/factory-local-loop-windows-validation.yml",
    event: "workflow_dispatch", runId, runAttempt, headSha: sha,
    status: "completed", conclusion: "success",
    jobs: [{
      name: REQUIRED_FACTORY_JOB, runId, runAttempt, headSha: sha,
      status: "completed", conclusion: "success",
      steps: REQUIRED_FACTORY_STEPS.map(name => ({ name, status: "completed", conclusion: "success" }))
    }],
    ...overrides,
  };
}
test("accepts Factory evidence only from the exact successful workflow run, attempt and HEAD", () => {
  assert.equal(evaluateAcceptance(valid({ factory: validFactory() })).accepted, true);
});
test("rejects missing or unsupported Factory run identity and incomplete jobs", () => {
  const missing = evaluateAcceptance(valid({ factory: { applicable: true, status: "missing" } }));
  assert.ok(missing.failures.some(item => item.code === "FACTORY_RUN_IDENTITY_INVALID"));
  assert.ok(missing.failures.some(item => item.code === "FACTORY_JOB_MISSING"));
  const wrongEvent = evaluateAcceptance(valid({ factory: validFactory({ event: "pull_request" }) }));
  assert.ok(wrongEvent.failures.some(item => item.code === "FACTORY_RUN_IDENTITY_INVALID"));
  const wrongSha = evaluateAcceptance(valid({ factory: validFactory({ headSha: "b".repeat(40) }) }));
  assert.ok(wrongSha.failures.some(item => item.code === "FACTORY_RUN_IDENTITY_INVALID"));
});
test("rejects skipped Factory jobs and missing, duplicate or failed critical steps", () => {
  const skipped = validFactory();
  skipped.jobs[0].conclusion = "skipped";
  assert.ok(evaluateAcceptance(valid({ factory: skipped })).failures.some(item => item.code === "FACTORY_JOB_SKIPPED"));
  for (const [mutate, code] of [
    [job => { job.steps = []; }, "FACTORY_STEP_MISSING"],
    [job => job.steps.push({ ...job.steps[0] }), "FACTORY_STEP_DUPLICATE"],
    [job => { job.steps[0].conclusion = "failure"; }, "FACTORY_STEP_NOT_SUCCESS"],
    [job => { job.headSha = "b".repeat(40); }, "FACTORY_JOB_NOT_SUCCESS"],
  ]) {
    const factory = validFactory();
    mutate(factory.jobs[0]);
    assert.ok(evaluateAcceptance(valid({ factory })).failures.some(item => item.code === code), code);
  }
});
test("Factory acceptance requires the Windows supervisor harness independently of the configured step list", () => {
  const name = "Exercise desktop one-click Windows supervisor harness";
  assert.ok(REQUIRED_FACTORY_STEPS.includes(name));
  for (const [mutate, code] of [
    [steps => steps.filter(step => step.name !== name), "FACTORY_STEP_MISSING"],
    [steps => steps.map(step => step.name === name ? { ...step, conclusion: "skipped" } : step), "FACTORY_STEP_NOT_SUCCESS"],
    [steps => [...steps, { name, status: "completed", conclusion: "success" }], "FACTORY_STEP_DUPLICATE"],
  ]) {
    const factory = validFactory();
    factory.jobs[0].steps = mutate(factory.jobs[0].steps);
    const result = evaluateAcceptance(valid({ factory }));
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(item => item.code === code && item.detail.includes(name)), code);
  }
});
test("PR acceptance requires exact-head Factory E2E before evaluating the acceptance policy", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /workflows:\s*\["CI", "AI Agent Task Preflight", "Factory Local Loop Windows Validation"\]/);
  assert.match(source, /const factoryApplicable = changedFiles\.some/);
  assert.match(source, /head_sha: headSha/);
  assert.match(source, /run\.head_sha === headSha && run\.head_branch === pr\.head\.ref/);
  assert.match(source, /run\.status === 'completed' && run\.conclusion === 'success'/);
  assert.match(source, /attempt_number: selectedFactoryRun\.run_attempt/);
  assert.match(source, /normalizeWorkflowPath/);
  assert.match(source, /candidateFactoryDefinitionSha === trustedFactoryDefinitionSha/);
  assert.match(source, /ref: pr\.base\.sha/);
  assert.match(source, /trustedFactoryWorkflowDefinition/);
  assert.match(source, /headSha: job\.head_sha/);
  assert.match(source, /factory,\s*hasCurrentHeadApproval/);
  assert.match(source, /Factory Windows E2E:/);
});

test("post-merge audit binds Factory E2E to a pre-merge exact-head attempt and records its evidence", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /const factoryApplicable = files\.some/);
  assert.match(source, /^  pull_request_target:/m);
  assert.doesNotMatch(source, /^  pull_request:/m);
  assert.match(source, /context\.eventName !== 'pull_request_target'/);
  assert.match(source, /context\.ref !== 'refs\/heads\/main'/);
  assert.match(source, /\['push', 'workflow_dispatch'\]/);
  assert.match(source, /factory-local-loop-windows-validation\.yml/);
  assert.match(source, /normalizeWorkflowPath\(run\.path\)/);
  assert.match(source, /requiredJobNames: \['Windows local queue, worker and SQLite read-back'\]/);
  assert.match(source, /attemptCompletedAt <= evidenceCutoff/);
  assert.match(source, /completedAt <= evidenceCutoff/);
  assert.match(source, /missing_completion_timestamp/);
  assert.match(source, /status: timingIndeterminate \? 'indeterminate' : 'not_completed_by_merge'/);
  assert.match(source, /Factory E2E evidence eligibility/);
  assert.match(source, /candidateFactoryDefinitionSha === trustedFactoryDefinitionSha/);
  assert.match(source, /ref: trustedFactoryBaseSha/);
  assert.match(source, /trustedFactoryWorkflowDefinition \? \['push', 'workflow_dispatch'\]/);
  assert.match(source, /headSha: job\.head_sha/);
  assert.match(source, /factory,\s*hasCurrentHeadApproval/);
  assert.match(source, /Factory E2E job evidence/);
  assert.match(source, /let factory = \{ applicable: false, status: 'not_applicable', jobs: \[\] \};/);
});

test("Factory applicability classifiers cover core production paths and rename sources", async () => {
  const { readFile } = await import("node:fs/promises");
  const requiredPaths = [
    "lib/agent-factory-issue-intake-reservation.mjs",
    "lib/agent-factory-policy.mjs",
    "lib/agent-factory-controller.mjs",
    "lib/agent-factory-state-machine.mjs",
    "lib/agent-factory-state-store.mjs",
    "lib/agent-task-queue.mjs",
    "lib/agent-publisher-branch.mjs",
    "scripts/agent-factory-controller.mjs",
    "scripts/agent-factory-v2-controller.mjs",
    "scripts/generate-agent-plan.mjs",
    "scripts/publish-agent-patch.mjs",
    ".github/workflows/agent-task-preflight.yml",
    "tests/agent-publisher-branch.test.mjs",
    "tests/agent-task-queue.test.mjs",
    "tests/agent-factory-policy.test.mjs"
  ];
  for (const workflow of ["pr-acceptance.yml", "main-merge-audit.yml"]) {
    const source = await readFile(new URL("../.github/workflows/" + workflow, import.meta.url), "utf8");
    const matcher = source.match(/const factoryPathMatches = ([\s\S]*?);\s*const factoryApplicable =/);
    assert.ok(matcher, workflow + " must define a Factory classifier");
    const factoryPathMatches = new Function("return (" + matcher[1] + ");")();
    for (const path of requiredPaths) assert.equal(factoryPathMatches(path), true, workflow + " misses " + path);
    for (const unrelated of ["docs/README.md", "lib/user-profile.mjs", "src/random-feature.ts"]) {
      assert.equal(factoryPathMatches(unrelated), false, workflow + " must not classify " + unrelated);
    }
    assert.ok(source.includes("file.previous_filename && factoryPathMatches(file.previous_filename)"));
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
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /\.\.\.ci\.jobs\.map\(job =>/);
  assert.doesNotMatch(source, /\.\.\.ciJobs\.map\(job =>/);
});

test("manual PR acceptance dispatch always checks out policy from the repository default branch", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.doesNotMatch(source, /github\.event_name == 'workflow_dispatch' && github\.ref/);
});

test("PR acceptance retains a dedicated serial queue without occupying the Windows Runner queue", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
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
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const initialDeclaration = source.indexOf("let preflight = { applicable: false, status: 'not_applicable' };");
  const applicabilityGuard = source.indexOf("if (preflightApplicable) {", initialDeclaration);
  const applicableAssignment = source.indexOf("preflight = {", applicabilityGuard);
  assert.ok(initialDeclaration >= 0, "Preflight must be initialized before the applicability branch");
  assert.ok(applicabilityGuard > initialDeclaration, "Preflight applicability branch must follow initialization");
  assert.ok(applicableAssignment > applicabilityGuard, "Applicable Preflight evidence must be assigned inside the branch");
  assert.equal(source.indexOf("let preflight =", applicabilityGuard), -1,
    "Preflight evidence must not be redeclared inside the applicability branch");
});


test("PR acceptance gate retains applicable Preflight evidence for final policy evaluation", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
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
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /pull_request_review:\s*types: \[submitted, edited, dismissed\]/);
  assert.match(source, /effectiveReviewStates = new Set\(\['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'\]\)/);
});

test("superseded acceptance evaluations fail before writing advisory state", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("const currentPrResponse =");
  assert.ok(start >= 0);
  const finalize = new Function("github", "core", "owner", "repo", "prNumber", "headSha", "evaluation",
    `return (async () => { ${source.slice(start)} })();`);
  const github = {
    rest: {
      pulls: { get: async () => ({ data: { head: { sha: "b".repeat(40) } } }) },
      get issues() { assert.fail("superseded evaluation accessed issue operations"); },
    },
    paginate() { assert.fail("superseded evaluation read or wrote comments"); },
  };
  for (const accepted of [false, true]) {
    const failures = [];
    const core = { setFailed: message => failures.push(message), notice() {} };
    await finalize(github, core, "owner", "repo", 623, sha, { accepted });
    assert.equal(failures.length, 1);
    assert.match(failures[0], /skipping stale acceptance updates/);
  }
});

test("merge audit uses isolated concurrency and effective review decisions", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /group: merge-audit-pr-\$\{\{ github\.event\.pull_request\.number/);
  assert.match(source, /effectiveReviewStates = new Set\(\['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'\]\)/);
});


test("merge audit uses merged_at as a strict cutoff for historical CI and Preflight attempts", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /Date\.parse\(pr\.merged_at \|\| ''\)/);
  assert.match(source, /actions\/runs\/\{run_id\}\/attempts\/\{attempt_number\}/);
  assert.match(source, /attemptCompletedAt <= evidenceCutoff/);
  assert.match(source, /completedAt <= evidenceCutoff/);
  assert.match(source, /requiredJobNames: \['Linux offline scratch fixture validation'\]/);
  assert.match(source, /submittedAt > evidenceCutoff/);
});

test("merge audit does not select a post-merge retry over an earlier eligible attempt", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /for \(let attemptNumber = 1; attemptNumber <= run\.run_attempt; attemptNumber \+= 1\)/);
  assert.match(source, /eligible\.sort\(\(a, b\) => b\.completedAt - a\.completedAt\)/);
  assert.match(source, /if \(eligible\.length\) return eligible\[0\]\.summary/);
  assert.match(source, /status: timingIndeterminate \? 'indeterminate' : 'not_completed_by_merge'/);
});

test("merge audit fails closed when timestamps are missing or reviews were submitted after merge", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /!Number\.isFinite\(mergedAt\)/);
  assert.match(source, /Number\.isFinite\(attemptStartedAt\)/);
  assert.match(source, /Number\.isFinite\(attemptCompletedAt\)/);
  assert.match(source, /Number\.isFinite\(completedAt\)/);
  assert.match(source, /Number\.isFinite\(submittedAt\)/);
  assert.match(source, /DISMISSED reviews are conservatively treated as non-approvals/);
});

test("acceptance HOLD does not automatically convert a Ready PR to Draft", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.doesNotMatch(source, /convertPullRequestToDraft/);
  assert.match(source, /merge-hold/);
});

test("merge audit binds closed-event evidence to the final immutable PR commit, not an earlier associated commit", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /context\.payload\.pull_request[\s\S]*?\.head\.sha/);
  assert.match(source, /const headSha = isManualDispatch[\s\S]*?context\.payload\.pull_request/);
  assert.doesNotMatch(source, /const headSha = pr\.head\.sha/);
  assert.match(source, /github\.rest\.pulls\.listCommits/);
  assert.match(source, /mergedPrCommits\[mergedPrCommits\.length - 1\]\.sha/);
  assert.match(source, /mergedPrHeadSha !== headSha/);
  assert.match(source, /does not match the final commit of the specified merged PR/);
});

test("manual merge audit requires an explicit expected source HEAD SHA and validates the final merged commit", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /expected_head_sha:[\s\S]*?required: true[\s\S]*?type: string/);
  assert.match(source, /context\.payload\.inputs && context\.payload\.inputs\.expected_head_sha/);
  assert.match(source, /\^\[0-9a-f\]\{40\}\$/i);
  assert.match(source, /github\.rest\.pulls\.listCommits/);
  assert.match(source, /mergedPrHeadSha !== headSha/);
});
