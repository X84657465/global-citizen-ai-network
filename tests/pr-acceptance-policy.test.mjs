import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { evaluateAcceptance, REQUIRED_CI_JOBS, REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS, isFactoryAcceptanceApplicable, isFactoryCandidateAdmissionApplicable, matchesPullRequestRun, matchesTrustedCandidateAdmissionRun, matchesTrustedCandidateAdmissionAssociationRun, selectStructuredCandidateAdmissionRun, hasTrustedCandidateAdmissionTopLevelIdentity, isNoopSkippedWorkflowRun, selectCandidateAdmissionRun } = require("../scripts/pr-acceptance-policy.cjs");
const sha = "a".repeat(40);
function valid(overrides = {}) {
  const runId = 12345, runAttempt = 2;
  return {
    currentHeadSha: sha,
    currentBaseSha: "b".repeat(40),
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

test("CI declares the canonical RLS job name required by acceptance", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const database = /^  database:\r?\n([\s\S]*?)(?=^  [\w-]+:\r?$|(?![\s\S]))/m.exec(source);
  assert.ok(database, "CI must define the database job");
  const name = /^    name: (.+)$/m.exec(database[1])?.[1];
  assert.equal(name, "Supabase migrations, PostgreSQL and RLS integration");
  assert.ok(REQUIRED_CI_JOBS.includes(name));
  assert.ok(!REQUIRED_CI_JOBS.includes("Windows Supabase migrations, PostgreSQL and RLS integration"));
});

const factoryStepNames = [
  "Verify local Factory source syntax",
  "Exercise desktop one-click Windows supervisor harness",
  "Verify cross-executor lease fencing against the live Factory control plane",
  "Run local Factory queue, adapter, worker and process-tree tests",
  "Execute one real SQLite-backed local queue task and reopen evidence",
  "Execute one real Ollama-to-sandbox agent task and reopen evidence"
];
const privilegedFactoryStepNames = [
  "Authorize exact privileged Factory PR",
  "Confirm checkout of authorized Factory PR"
];
function validFactory(overrides = {}) {
  const runId = 54321, runAttempt = 4;
  return {
    applicable: true, workflowId: 765,
    workflowPath: ".github/workflows/factory-local-loop-windows-validation.yml",
    event: "workflow_dispatch", trustedBaseSha: "b".repeat(40), runId, runAttempt, headSha: sha,
    status: "completed", conclusion: "success",
    jobs: [{ name: "Windows local queue, worker and SQLite read-back",
      runId, runAttempt, headSha: "b".repeat(40), status: "completed", conclusion: "success",
      steps: [...factoryStepNames, ...privilegedFactoryStepNames].map(name => ({ name, status: "completed", conclusion: "success" })) }],
    ...overrides,
  };
}
test("accepts Factory Windows E2E only from the exact successful workflow run and attempt", () => {
  assert.equal(evaluateAcceptance(valid({ factory: validFactory() })).accepted, true);
});

test("PR #993 credential-free regression cannot replace the full Factory evidence", () => {
  const factory = validFactory();
  const fullJob = factory.jobs[0];
  factory.jobs = [{
    ...fullJob,
    name: "Windows local Factory regression and SQLite read-back (PR #993, no OIDC)",
    steps: [
      "Checkout exact PR #993 candidate revision",
      "Set up Node.js",
      "Verify exact PR #993 candidate SHA",
      "Validate Factory source syntax",
      "Run Windows-compatible Factory queue, worker, lease, intake and publication regression tests",
      "Execute one local Factory task and verify SQLite close-reopen evidence"
    ].map(name => ({ name, status: "completed", conclusion: "success" })),
  }];
  const input = valid({ factory });
  const regressionOnly = evaluateAcceptance(input);
  assert.equal(regressionOnly.accepted, false);
  assert.ok(regressionOnly.failures.some(failure => failure.code === "FACTORY_JOB_MISSING"));
  factory.jobs.push(fullJob);
  assert.equal(evaluateAcceptance(input).accepted, true);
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
    [job => { job.headSha = "c".repeat(40); }, "FACTORY_JOB_NOT_SUCCESS"],
    [job => delete job.headSha, "FACTORY_JOB_NOT_SUCCESS"],
  ]) {
    const factory = validFactory();
    mutate(factory.jobs[0]);
    const result = evaluateAcceptance(valid({ factory }));
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(x => x.code === code), code);
  }
});

test("PR acceptance subscribes to Factory Windows E2E completion and evaluates its exact run", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /Factory Local Loop Windows Validation/);
  assert.match(source, /factory-local-loop-windows-validation\.yml/);
  assert.match(source, /factory\.jobs = factoryJobsResponse\.data\.jobs\.map/);
  assert.match(source, /headSha: job\.head_sha, status: job\.status, conclusion: job\.conclusion,\s*steps: Array\.isArray\(job\.steps\)/);
  const localWorkflow = await readFile(new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url), "utf8");
  for (const name of [...factoryStepNames, ...privilegedFactoryStepNames]) assert.ok(localWorkflow.includes("- name: " + name), name);
  assert.match(source, /factory,\s*hasCurrentHeadApproval/);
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
test("accepts either exact portable quality job name but rejects missing, duplicate, or near-match aliases", () => {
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

test("Linux portable quality alias preserves exact run, attempt, and successful terminal-state checks", () => {
  const linux = "Linux hosted quality gates — tests, types, lint, audit and production build";
  for (const [overrides, code] of [
    [{ conclusion: "skipped" }, "REQUIRED_JOB_SKIPPED"],
    [{ conclusion: "failure" }, "REQUIRED_JOB_NOT_SUCCESS"],
    [{ status: "queued", conclusion: null }, "REQUIRED_JOB_NOT_SUCCESS"],
    [{ runId: 99999 }, "REQUIRED_JOB_NOT_SUCCESS"],
    [{ runAttempt: 999 }, "REQUIRED_JOB_NOT_SUCCESS"],
  ]) {
    const input = valid();
    Object.assign(input.ci.jobs[1], { name: linux, ...overrides });
    const result = evaluateAcceptance(input);
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(failure => failure.code === code));
  }
});

test("defers missing downstream jobs for every recognized non-terminal CI run status without accepting pending evidence", () => {
  for (const status of ["queued", "pending", "in_progress", "waiting", "requested"]) {
    const input = valid();
    input.ci.status = status;
    input.ci.conclusion = null;
    input.ci.jobs.splice(1);
    const result = evaluateAcceptance(input);
    assert.equal(result.accepted, false, status + " must remain HOLD");
    assert.ok(result.failures.some(failure => failure.code === "CI_NOT_SUCCESS"), status);
    assert.equal(result.failures.some(failure => failure.code === "REQUIRED_JOB_MISSING"), false, status);
    assert.deepEqual(result.deferredJobs, REQUIRED_CI_JOBS.slice(1), status);
  }
});

test("reports required jobs missing after the exact CI workflow has completed", () => {
  const input = valid();
  input.ci.jobs.splice(2, 2);
  const result = evaluateAcceptance(input);
  assert.equal(result.accepted, false);
  assert.equal(result.failures.filter(failure => failure.code === "REQUIRED_JOB_MISSING").length, 2);
  assert.deepEqual(result.deferredJobs, []);
});

test("does not defer required jobs when no exact CI workflow run exists", () => {
  const input = valid();
  input.ci.status = "missing";
  input.ci.conclusion = null;
  input.ci.jobs = [];
  const result = evaluateAcceptance(input);
  assert.equal(result.accepted, false);
  assert.ok(result.failures.some(failure => failure.code === "CI_NOT_SUCCESS"));
  assert.equal(result.failures.filter(failure => failure.code === "REQUIRED_JOB_MISSING").length, REQUIRED_CI_JOBS.length);
  assert.deepEqual(result.deferredJobs, []);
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

test("PR acceptance serializes writes per resolved PR without globally blocking unrelated PRs", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^concurrency:/m);
  assert.match(source, /^    concurrency:\r?\n      group: global-citizen-ai-network-pr-acceptance-\$\{\{ needs\.resolve-pr\.outputs\.pr_number \}\}\r?\n      cancel-in-progress: false\r?\n      queue: max$/m);
  assert.match(source, /if: needs\.resolve-pr\.result == 'success' && needs\.resolve-pr\.outputs\.pr_number != ''/);
  assert.doesNotMatch(source, /group: global-citizen-ai-network-pr-acceptance\s*\n/);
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
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /issue\.user && issue\.user\.login === 'github-actions\[bot\]'/);
  assert.match(source, /issue\.body\.includes\(marker\)/);
  assert.match(source, /github\.rest\.issues\.create\(/);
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
  assert.match(source, /let authoritativePreMerge = null/);
  assert.match(source, /candidate\.startedAt > authoritativePreMerge\.startedAt/);
  assert.match(source, /if \(authoritativePreMerge\.accepted\) return authoritativePreMerge\.summary/);
  assert.match(source, /status: 'not_completed_by_merge'/);
});

test("merge audit fails closed when timestamps are missing or reviews were submitted after merge", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(source, /!Number\.isFinite\(mergedAt\)/);
  assert.match(source, /Number\.isFinite\(attemptStartedAt\)/);
  assert.match(source, /Number\.isFinite\(attemptCompletedAt\)/);
  assert.match(source, /Number\.isFinite\(completedAt\)/);
  assert.match(source, /Number\.isFinite\(submittedAt\)/);
  assert.match(source, /REVIEW_HISTORY_INSUFFICIENT/);
});

test("acceptance HOLD does not automatically convert a Ready PR to Draft", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.doesNotMatch(source, /convertPullRequestToDraft/);
  assert.match(source, /merge-hold/);
});

test("matches a PR workflow run by exact nested identity and authoritative top-level SHA", () => {
  const currentSha = "a".repeat(40);
  const staleNestedSha = "b".repeat(40);
  const repositoryId = 1460944830;
  const pull = {
    number: 706,
    head: { sha: currentSha, ref: "codex/factory-p0-local-loop-682", repo: { id: repositoryId } },
    base: { ref: "main", repo: { id: repositoryId } },
  };
  const run = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    pull_requests: [{
      number: pull.number,
      head: { sha: staleNestedSha, ref: pull.head.ref, repo: { id: repositoryId } },
      base: { ref: pull.base.ref, repo: { id: repositoryId } },
    }],
  };
  assert.equal(matchesPullRequestRun(run, pull), true);
  assert.equal(matchesPullRequestRun({ ...run, head_sha: staleNestedSha }, pull), false);
  assert.equal(matchesPullRequestRun({
    ...run,
    pull_requests: [{ ...run.pull_requests[0], number: 999 }],
  }, pull), false);
  assert.equal(matchesPullRequestRun({
    ...run,
    pull_requests: [
      run.pull_requests[0],
      { ...run.pull_requests[0], head: { ref: "conflicting-branch" } },
    ],
  }, pull), false);
  assert.equal(matchesPullRequestRun({
    ...run,
    pull_requests: [{
      ...run.pull_requests[0],
      base: { ref: "main", repo: { id: 999 } },
    }],
  }, pull), false);
  assert.equal(matchesPullRequestRun({
    ...run,
    pull_requests: [{
      ...run.pull_requests[0],
      head: { ...run.pull_requests[0].head, repo: { id: 999 } },
    }],
  }, pull), false, "a fork or mismatched head repository cannot impersonate the candidate PR");
});


test("matches merged PR workflow runs only with one exact trusted-repository association", () => {
  const currentSha = "a".repeat(40);
  const pull = {
    number: 1049,
    head: { sha: currentSha, ref: "codex/test-factory-sqlite-lease-clock-682", repo: { id: 987654321 } },
    base: { ref: "main", repo: { id: 1460944830, full_name: "owner/repo" } },
  };
  const run = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    pull_requests: [],
  };
  const associated = [{
    number: pull.number,
    state: "closed",
    head: { ref: pull.head.ref, repo: { id: 987654321 } },
    base: { ref: "main", repo: { id: 1460944830, full_name: "owner/repo" } },
  }];
  assert.equal(matchesPullRequestRun(run, pull, associated), true);
  assert.equal(matchesPullRequestRun(run, pull, [
    { ...associated[0], number: 999 },
  ]), false);
  assert.equal(matchesPullRequestRun(run, pull, [
    { ...associated[0], head: { ref: "another-branch" } },
  ]), false);
  assert.equal(matchesPullRequestRun(run, pull, [
    { ...associated[0], base: { ref: "release", repo: { id: 1460944830, full_name: "owner/repo" } } },
  ]), false);
  assert.equal(matchesPullRequestRun(run, pull, [
    { ...associated[0], base: { ref: "main", repo: { id: 999, full_name: "owner/repo" } } },
  ]), false, "matching repository names cannot replace the trusted repository ID");
  assert.equal(matchesPullRequestRun(run, pull, [
    associated[0],
    { ...associated[0], head: { ref: "conflicting-branch" } },
  ]), false, "a contradictory duplicate association for the same PR is ambiguous");
  assert.equal(matchesPullRequestRun(run, pull, [
    associated[0],
    { ...associated[0] },
  ]), false, "duplicate identical associations for the same PR are ambiguous");
  assert.equal(matchesPullRequestRun(run, pull, [
    associated[0],
    { ...associated[0], number: 999 },
  ]), true, "unrelated PR associations do not make the target PR ambiguous");
  assert.equal(matchesPullRequestRun(run, pull, [
    { ...associated[0], base: { ref: "main", repo: { full_name: "owner/repo" } } },
  ]), false, "missing trusted repository ID fails closed");
  assert.equal(matchesPullRequestRun({
    ...run,
    pull_requests: [{ number: 999, head: { ref: pull.head.ref }, base: { ref: "main" } }],
  }, pull, associated), false);
});

test("Factory acceptance applicability follows changed Factory paths rather than PR numbers", async () => {
  const oldFactoryPr = [
    "lib/agent-factory-local-adapter.mjs",
    "lib/agent-factory-local-queue.mjs",
    "tests/agent-factory-local-queue.test.mjs",
  ];
  const oldCoordinatorPr = [
    ".github/workflows/factory-local-loop-windows-validation.yml",
    "scripts/factory-coordinator-smoke-test.mjs",
    "lib/agent-factory-coordinator-oidc-identity.mjs",
    "supabase/functions/factory-coordinator/index.ts",
    "tests/factory-coordinator-authorization.test.mjs",
  ];
  assert.equal(isFactoryCandidateAdmissionApplicable(oldFactoryPr), true,
    "general Factory runtime changes must require trusted hosted candidate admission regardless of PR number");
  assert.equal(isFactoryAcceptanceApplicable(oldFactoryPr), false,
    "general Factory runtime changes must not require the privileged self-hosted/OIDC lane");
  assert.equal(isFactoryAcceptanceApplicable([".github/workflows/factory-local-loop-windows-validation.yml"]), true,
    "privileged workflow changes must still require the live-control-plane lane");
  assert.equal(isFactoryCandidateAdmissionApplicable(oldCoordinatorPr), true,
    "Coordinator and OIDC changes must also require trusted hosted candidate admission");
  assert.equal(isFactoryAcceptanceApplicable(oldCoordinatorPr), true,
    "Coordinator and OIDC changes must retain the privileged live-control-plane E2E lane");
  assert.equal(isFactoryAcceptanceApplicable([
    ".github/workflows/ci.yml",
    ".github/workflows/factory-candidate-admission.yml",
    "scripts/factory-candidate-policy-applicability.mjs",
    "scripts/pr-acceptance-policy.cjs",
    "tests/pr-acceptance-policy.test.mjs",
    "tests/factory-candidate-admission-policy.test.mjs",
  ]), false,
    "the bootstrap and acceptance-classifier repair must not require a trusted Factory workflow that does not yet exist on Main");
  assert.equal(isFactoryAcceptanceApplicable([
    "docs/AGENT_HANDOFF.md",
    "docs/B_PRODUCT_BASELINE_REPORT.md",
    "app/api/projects/route.ts",
  ]), false,
    "documentation-only and unrelated B Product changes must not trigger Factory E2E");
  assert.throws(() => isFactoryAcceptanceApplicable([""]), /changed-file paths are required/);
});

test("trusted PR acceptance uses one immutable base/head changed-file inventory", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /GET \/repos\/\{owner\}\/\{repo\}\/compare\/\{basehead\}/);
  assert.match(source, /compareCandidate\(pr\.base\.sha \+ '\.\.\.' \+ headSha\)/);
  assert.match(source, /comparison\.base_commit\?\.sha === pr\.base\.sha/);
  assert.match(source, /comparisonHead === headSha/);
  assert.match(source, /pr\.changed_files <= 300/);
  assert.match(source, /comparisonFiles\.length === pr\.changed_files/);
  assert.match(source, /!inventoryComplete/);
  assert.doesNotMatch(source, /github\.paginate\(github\.rest\.pulls\.listFiles/);
  assert.match(source, /isFactoryCandidateAdmissionApplicable\(/);
  assert.match(source, /isFactoryAcceptanceApplicable\(/);
  assert.doesNotMatch(source, /pullRequestE2EEligible/);
  assert.ok(!source.includes("const factoryRuns = await github.paginate"));
  assert.ok(source.includes("Privileged Windows E2E is accepted only from an owner-triggered"));
  assert.ok(source.includes("run.event === 'workflow_dispatch'"));
  assert.ok(source.includes("run.actor?.login === owner && run.triggering_actor?.login === owner"));
  assert.ok(source.includes("run.display_title === 'Privileged Factory PR #' + prNumber + ' HEAD ' + headSha"));
  assert.ok(source.includes("event: selectedFactoryRun?.event || 'missing'"));
});

test("PR acceptance github-script compiles and shares one changed-file snapshot", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const evaluateStart = lines.findIndex(line => line.includes("Evaluate exact-head acceptance policy"));
  assert.ok(evaluateStart >= 0);
  const start = lines.findIndex((line, index) => index > evaluateStart && line.trim() === "script: |");
  assert.ok(start >= 0, "expected github-script block");
  const script = lines.slice(start + 1).map(line => line.slice(12)).join("\n");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  assert.doesNotThrow(() => new AsyncFunction("github", "context", "core", "require", script));
  assert.equal([...script.matchAll(/const changedFiles =/g)].length, 1);
  assert.match(script, /changedFiles\.flatMap\(file => \[file\.filename, file\.previous_filename\]/);
});


test("isolated Factory Coordinator changes require full Windows E2E", () => {
  for (const [path, expected] of [
    [
      "supabase/functions/factory-coordinator/index.ts",
      true
    ],
    [
      "supabase/functions/factory-coordinator/authorization.ts",
      true
    ],
    [
      "supabase/functions/factory-coordinator/deno.json",
      true
    ],
    [
      "supabase/functions/factory-coordinator-legacy/index.ts",
      false
    ],
    [
      "supabase/functions/other/index.ts",
      false
    ],
    [
      "docs/AGENT_HANDOFF.md",
      false
    ]
  ]) {
    assert.equal(isFactoryAcceptanceApplicable([path]), expected, path);
  }
});


test("acceptance only trusts complete immutable changed-file snapshots", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  const begin = source.indexOf("            const comparisonFiles = ");
  const end = source.indexOf("            const preflightApplicable = ", begin);
  assert.ok(begin >= 0 && end > begin);
  const validate = new ((async () => {}).constructor)("pr", "headSha", "comparison", "comparisonHead",
    source.slice(begin, end) + "return { inventoryComplete, changedFiles };");
  const base = "a".repeat(40);
  const exact = { base_commit: { sha: base }, commits: [{ sha }] };
  const file = { filename: "a", status: "modified" };
  for (const [name, changedCount, files, overrides, expected] of [
    ["complete", 1, [file], {}, true],
    ["truncated", 2, [file], {}, false],
    ["unknown count", undefined, [file], {}, false],
    ["duplicate names", 2, [file, file], {}, false],
    ["rename valid", 1, [{ filename: "a", status: "renamed", previous_filename: "b" }], {}, true],
    ["rename missing source", 1, [{ filename: "a", status: "renamed" }], {}, false],
    ["blank filename", 1, [{ filename: " " }], {}, false],
    ["wrong base", 1, [file], { base_commit: { sha: "wrong" } }, false],
    ["wrong head", 1, [file], { commits: [{ sha: "wrong" }] }, false],
    ["missing files at zero count", 0, undefined, {}, false],
    ["explicit empty list", 0, [], {}, true],
  ]) {
    const comparison = { ...exact, files, ...overrides };
    const result = await validate({ base: { sha: base }, changed_files: changedCount }, sha, comparison, comparison.commits.at(-1)?.sha);
    assert.equal(result.inventoryComplete, expected, name);
    if (expected) assert.deepEqual(result.changedFiles, files, name);
    else assert.equal(result.changedFiles[0].filename, "__incomplete_immutable_changed_file_inventory__", name);
  }
});


test("candidate admission policy changes require exact CI jobs and executed TAP steps", () => {
  const { isCandidateAdmissionPolicyApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const paths = [".github/workflows/ci.yml",".github/workflows/factory-candidate-admission.yml","tests/factory-candidate-admission-policy.test.mjs","scripts/factory-candidate-policy-applicability.mjs","scripts/pr-acceptance-policy.cjs",".github/workflows/pr-acceptance.yml","tests/pr-acceptance-policy.test.mjs"];
  for (const path of paths) assert.equal(isCandidateAdmissionPolicyApplicable([path]), true);
  assert.equal(isCandidateAdmissionPolicyApplicable(["docs/a.md"]), false);
  assert.equal(isCandidateAdmissionPolicyApplicable(["lib/agent-factory-local-worker.mjs"]), false);
  const required = [
  {
    "name": "Generate candidate admission policy TAP — GitHub-hosted",
    "steps": [
      "Resolve candidate policy-lane applicability against stable PR identity",
      "Run candidate admission policy regression tests with TAP evidence",
      "Upload candidate admission policy TAP"
    ]
  },
  {
    "name": "Candidate admission policy regression — GitHub-hosted",
    "steps": [
      "Require successful candidate TAP producer and explicit applicability",
      "Checkout trusted base TAP verifier",
      "Verify immutable trusted parser",
      "Verify candidate-controlled TAP in isolated job"
    ]
  }
];
  for (const name of ["missing","valid","skipped-job","wrong-attempt","missing-step","skipped-step","duplicate-step","duplicate-job","unrelated"]) {
    const input = valid({ candidateAdmissionPolicyApplicable: name !== "unrelated" });
    const { ci } = input;
    if (name !== "missing" && name !== "unrelated") ci.jobs.push(...required.map(job => ({
      name: job.name, runId: ci.runId, runAttempt: ci.runAttempt, status: "completed", conclusion: "success",
      steps: job.steps.map(name => ({ name, status: "completed", conclusion: "success" }))
    })));
    const job = ci.jobs[4];
    if (name === "skipped-job") job.conclusion = "skipped";
    if (name === "wrong-attempt") job.runAttempt++;
    if (name === "missing-step") job.steps.pop();
    if (name === "skipped-step") job.steps[0].conclusion = "skipped";
    if (name === "duplicate-step") job.steps.push({ ...job.steps[0] });
    if (name === "duplicate-job") ci.jobs.push({ ...job });
    assert.equal(evaluateAcceptance(input).accepted, name === "valid" || name === "unrelated", name);
  }
});

test("trusted PR acceptance workflow tolerates an older default-branch policy module", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /typeof policy\.isFactoryAcceptanceApplicable === ['"]function['"]/);
  assert.match(source, /typeof policy\.isCandidateAdmissionPolicyApplicable === ['"]function['"]/);
  assert.match(source, /Privileged Factory E2E applicability requires complete changed-file paths/);
  assert.match(source, /Candidate admission applicability fallback requires complete changed-file paths/);
  assert.doesNotMatch(source, /const \{ evaluateAcceptance, REQUIRED_CI_JOBS, isFactoryAcceptanceApplicable, isCandidateAdmissionPolicyApplicable \} = policy;/);
});

test("acceptance uses one resolved PR lock across direct and associated events", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.doesNotMatch(source, /^concurrency:/m);
  assert.ok(source.includes("group: global-citizen-ai-network-pr-acceptance-" + "$" + "{{ needs.resolve-pr.outputs.pr_number }}"));
  assert.ok(source.includes("if: needs.resolve-pr.result == 'success' && needs.resolve-pr.outputs.pr_number != ''"));
  assert.match(source, /permissions:\n      pull-requests: read\n    outputs:/);
  assert.match(source, /const prNumber = Number\(process.env.RESOLVED_PR_NUMBER\)/);
  const lines = source.split("\n");
  const step = lines.findIndex(line => line.includes("Resolve unique PR before acquiring acceptance lock"));
  const start = lines.findIndex((line, index) => index > step && line.trim() === "script: |");
  assert.ok(step >= 0 && start > step);
  let end = start + 1;
  while (end < lines.length && (lines[end] === "" || lines[end].startsWith("            "))) end++;
  const script = lines.slice(start + 1, end).map(line => line.slice(12)).join("\n");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const resolve = new AsyncFunction("github", "context", "core", script);
  const cases = [["direct","pull_request_target",{"pull_request":{"number":929,"head":{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}},[],929,0],["review","pull_request_review",{"pull_request":{"number":929,"head":{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}},[],929,0],["manual","workflow_dispatch",{"inputs":{"pr_number":"929"}},[],929,0],["associated","workflow_run",{"workflow_run":{"head_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","head_branch":"branch","pull_requests":[{"number":929}]}},[],929,0],["missing association","workflow_run",{"workflow_run":{"head_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","head_branch":"branch","pull_requests":[]}},[{"number":929,"state":"open","head":{"ref":"branch"},"base":{"ref":"main","repo":{"full_name":"owner/repo"}}}],929,1],["ambiguous","workflow_run",{"workflow_run":{"head_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","head_branch":"branch","pull_requests":[]}},[{"number":929,"state":"open","head":{"ref":"branch"},"base":{"ref":"main","repo":{"full_name":"owner/repo"}}},{"number":930,"state":"open","head":{"ref":"branch"},"base":{"ref":"main","repo":{"full_name":"owner/repo"}}}],null,1],["unrelated","workflow_run",{"workflow_run":{"head_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","head_branch":"branch","pull_requests":[]}},[{"number":929,"state":"open","head":{"ref":"other"},"base":{"ref":"main","repo":{"full_name":"owner/repo"}}}],null,1],["closed","workflow_run",{"workflow_run":{"head_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","head_branch":"branch","pull_requests":[]}},[{"number":929,"state":"closed","head":{"ref":"branch"},"base":{"ref":"main","repo":{"full_name":"owner/repo"}}}],null,1],["invalid manual","workflow_dispatch",{"inputs":{"pr_number":"0"}},[],null,0],["invalid SHA","workflow_run",{"workflow_run":{"head_sha":"x","head_branch":"branch","pull_requests":[]}},[{"number":929,"state":"open","head":{"ref":"branch"},"base":{"ref":"main","repo":{"full_name":"owner/repo"}}}],null,0],["invalid direct","pull_request_review",{"pull_request":{"number":-1}},[],null,0]];
  for (const [name, eventName, payload, associated, expected, calls] of cases) {
    const outputs = {};
    let count = 0;
    const summary = { addHeading() { return this; }, addRaw() { return this; }, async write() {} };
    await resolve({ paginate: async () => { count++; return associated; } },
      { repo: { owner: "owner", repo: "repo" }, eventName, payload },
      { setOutput: (key, value) => { outputs[key] = value; }, warning() {}, summary });
    assert.equal(count, calls, name);
    assert.equal(outputs.pr_number, expected === null ? undefined : String(expected), name);
    if (expected === null) assert.equal(outputs.acceptance_result, "NOT_APPLICABLE", name);
  }
});

test("conflicting current-head reviews hold acceptance, including on pre-bootstrap trusted policy", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("            const latestReviewByUser = new Map();");
  const end = source.indexOf("            const statusResponse =", start);
  assert.ok(start >= 0 && end > start);
  const evaluateReviews = new Function("reviews", "pr", "headSha",
    source.slice(start, end) + "\nreturn { hasCurrentHeadApproval, hasCurrentHeadChangesRequested };");
  const cases = [
  [
    "author only",
    [
      [
        "owner",
        "APPROVED"
      ]
    ],
    false,
    false
  ],
  [
    "independent approval",
    [
      [
        "qa1",
        "APPROVED"
      ]
    ],
    true,
    false
  ],
  [
    "conflicting independent review",
    [
      [
        "qa1",
        "APPROVED"
      ],
      [
        "qa2",
        "CHANGES_REQUESTED"
      ]
    ],
    false,
    true
  ],
  [
    "same reviewer later rejects",
    [
      [
        "qa1",
        "APPROVED"
      ],
      [
        "qa1",
        "CHANGES_REQUESTED"
      ]
    ],
    false,
    true
  ],
  [
    "same reviewer later approves",
    [
      [
        "qa1",
        "CHANGES_REQUESTED"
      ],
      [
        "qa1",
        "APPROVED"
      ]
    ],
    true,
    false
  ],
  [
    "different reviewer dismissal",
    [
      [
        "qa1",
        "APPROVED"
      ],
      [
        "qa2",
        "CHANGES_REQUESTED"
      ],
      [
        "qa2",
        "DISMISSED"
      ]
    ],
    true,
    false
  ],
  [
    "old-head rejection",
    [
      [
        "qa1",
        "APPROVED"
      ],
      [
        "qa2",
        "CHANGES_REQUESTED",
        "old"
      ]
    ],
    true,
    false
  ],
  [
    "old-head approval",
    [
      [
        "qa1",
        "APPROVED",
        "old"
      ]
    ],
    false,
    false
  ],
  [
    "comment does not erase objection",
    [
      [
        "qa1",
        "APPROVED"
      ],
      [
        "qa2",
        "CHANGES_REQUESTED"
      ],
      [
        "qa2",
        "COMMENTED"
      ]
    ],
    false,
    true
  ],
  [
    "author objection excluded",
    [
      [
        "qa1",
        "APPROVED"
      ],
      [
        "owner",
        "CHANGES_REQUESTED"
      ]
    ],
    true,
    false
  ]
];
  for (const [name, rows, approval, objection] of cases) {
    const reviews = rows.map(([login, state, revision], index) => ({
      user: { login }, state, commit_id: revision === "old" ? "b".repeat(40) : sha,
      submitted_at: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString()
    }));
    const evidence = evaluateReviews(reviews, { user: { login: "owner" } }, sha);
    assert.deepEqual(evidence, { hasCurrentHeadApproval: approval, hasCurrentHeadChangesRequested: objection }, name);
    const result = evaluateAcceptance(valid(evidence));
    assert.equal(result.accepted, approval && !objection, name);
    assert.equal(result.failures.some(f => f.code === "REVIEW_CHANGES_REQUESTED"), objection, name);
  }
  assert.equal(evaluateAcceptance(valid({ hasCurrentHeadApproval: true, hasCurrentHeadChangesRequested: true })).accepted, false);
});


test("All top-level SQL migrations and tests require full Factory acceptance in both policy and trusted fallback", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("            const isFactoryAcceptanceApplicable =");
  const end = source.indexOf("            const isCandidateAdmissionPolicyApplicable =", start);
  assert.ok(start >= 0 && end > start);
  const fallback = new Function("policy", source.slice(start, end) + "\nreturn isFactoryAcceptanceApplicable;")({});
  const cases = [
    [
      "supabase/migrations/20261128042422_factory_control_plane_fencing.sql",
      true
    ],
    [
      "supabase/migrations/20261128043308_factory_renew_lease_qualify_expiry.sql",
      true
    ],
    [
      "supabase/migrations/20261128070000_factory_publication_monotonicity.sql",
      true
    ],
    [
      "supabase/migrations/20261128071000_factory_task_state_fenced_replay.sql",
      true
    ],
    [
      "supabase/migrations/20261128072000_factory_issue_intake_intents.sql",
      true
    ],
    [
      "supabase/migrations/20261129000000_factory_publication_branch_checkpoint.sql",
      true
    ],
    [
      "supabase/migrations/20261129001000_factory_issue_dispatch_fence.sql",
      true
    ],
    [
      "supabase/tests/factory_control_fencing.test.sql",
      true
    ],
    [
      "supabase/tests/factory_issue_intake_intents.test.sql",
      true
    ],
    [
      "supabase/migrations/20261203000000_factory_future_contract.sql",
      true
    ],
    [
      "supabase/tests/factory_future_contract.test.sql",
      true
    ],
    [
      "supabase/migrations/20261118003031_initial_schema.sql",
      true
    ],
    [
      "supabase/tests/database_security.test.sql",
      true
    ],
    [
      "supabase/migrations/20261203000000_not_factory_contract.sql",
      true
    ],
    [
      "supabase/tests/factory_subdir/contract.test.sql",
      false
    ],
    [
      "supabase/tests/factory_contract.txt",
      false
    ],
    ["supabase/migrations/20261203000000_generic_schema_change.sql", true],
    ["supabase/tests/generic_schema_contract.sql", true],
    ["supabase/migrations/README.md", false],
    ["supabase/tests/notes.md", false],
    ["supabase/migrations/other/nested.sql", false],
    ["docs/schema.sql", false]
  ];
  for (const [path, expected] of cases) {
    assert.equal(isFactoryAcceptanceApplicable([path]), expected, path);
    assert.equal(fallback([path]), expected, "fallback: " + path);
  }
});


test("Factory test runner and E2E oracle changes require isolated candidate admission", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("            const isFactoryCandidateAdmissionApplicable =");
  const end = source.indexOf("            const isFactoryAcceptanceApplicable =", start);
  assert.ok(start >= 0 && end > start);
  const fallback = new Function("policy", source.slice(start, end) + "\nreturn isFactoryCandidateAdmissionApplicable;")({});
  for (const [path, expected] of [["scripts/run-unit-tests.mjs",true],["tests/factory-local-loop-e2e-oracle.test.mjs",true],["scripts/run-unit-tests.mjs.bak",false],["tests/factory-local-loop-e2e-oracle.test.mjs.bak",false],[".github/workflows/ci.yml",false],["scripts/pr-acceptance-policy.cjs",false],["tests/factory-candidate-admission-policy.test.mjs",false]]) {
    assert.equal(isFactoryCandidateAdmissionApplicable([path]), expected, path);
    assert.equal(isFactoryAcceptanceApplicable([path]), false, "privileged: " + path);
    assert.equal(fallback([path]), expected, "fallback: " + path);
  }
});

test("Factory applicability rejects whitespace-only metadata in policy and trusted fallback", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("            const isFactoryAcceptanceApplicable =");
  const end = source.indexOf("            const isCandidateAdmissionPolicyApplicable =", start);
  assert.ok(start >= 0 && end > start);
  const fallback = new Function("policy", source.slice(start, end) + "\nreturn isFactoryAcceptanceApplicable;")({});
  for (const classify of [isFactoryAcceptanceApplicable, fallback]) {
    for (const path of ["", " ", "\t", "\r\n"]) {
      assert.throws(() => classify([path]), /changed-file paths/);
    }
    assert.equal(classify(["docs/a file.md"]), false);
    assert.equal(classify(["lib/agent-factory-local-worker.mjs"]), false);
    assert.equal(classify(["lib/agent-factory-coordinator-oidc-identity.mjs"]), true);
  }
});

test("merge audit rejects conflicting effective exact-head reviews at the merge cutoff", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const latestReviewByUser = new Map();");
  const end = source.indexOf("const evaluation = evaluateAcceptance", start);
  assert.ok(start >= 0 && end > start);
  const reduce = new Function("reviews", "timeline", "pr", "headSha", "evidenceCutoff",
    source.slice(start, end) + "return { approved, hasCurrentHeadChangesRequested, reviewHistoryComplete };");
  const review = (login, state, commit_id = sha, submitted_at = "2026-12-01T00:00:00Z") =>
    ({ id: login === "qa" ? 1 : 2, user: { login }, state, commit_id, submitted_at });
  const approval = review("qa", "APPROVED");
  const block = review("security", "CHANGES_REQUESTED");
  const later = "2026-12-01T01:00:00Z";
  const dismissal = (review_id, state, created_at = later) => ({
    event: "review_dismissed", created_at, dismissed_review: { review_id, state }
  });
  const dismissedBlock = { ...block, state: "DISMISSED" };
  const dismissedApproval = { ...approval, state: "DISMISSED" };
  const cases = [
    ["approval only", [approval], true, false],
    ["conflicting reviewers", [approval, block], false, true],
    ["later approval supersedes block", [approval, block, review("security", "APPROVED", sha, later)], true, false],
    ["block dismissed before merge", [approval, dismissedBlock], true, false, [dismissal("2", "changes_requested")]],
    ["block dismissed after merge", [approval, dismissedBlock], false, true,
      [dismissal("2", "changes_requested", "2026-12-03T00:00:00Z")]],
    ["approval dismissed after merge", [dismissedApproval], true, false,
      [dismissal(1, "approved", "2026-12-03T00:00:00Z")]],
    ["approval dismissed before merge", [dismissedApproval], false, false, [dismissal(1, "approved")]],
    ["unrelated dismissal is insufficient", [approval, dismissedBlock], false, false, [dismissal(1, "approved")], false],
    ["missing dismissal time is insufficient", [approval, dismissedBlock], false, false,
      [dismissal(2, "changes_requested", "invalid")], false],
    ["comment does not clear block", [approval, block, review("security", "COMMENTED", sha, later)], false, true],
    ["author block excluded", [approval, review("author", "CHANGES_REQUESTED")], true, false],
    ["stale head block excluded", [approval, review("security", "CHANGES_REQUESTED", "b".repeat(40))], true, false],
    ["post-merge block excluded", [approval, review("security", "CHANGES_REQUESTED", sha, "2026-12-03T00:00:00Z")], true, false],
    ["author approval insufficient", [review("author", "APPROVED")], false, false],
  ];
  for (const [name, reviews, approved, hasCurrentHeadChangesRequested, timeline = [], reviewHistoryComplete = true] of cases) {
    const result = reduce([...reviews], timeline, { user: { login: "author" } }, sha, Date.parse("2026-12-02"));
    assert.deepEqual(result, { approved, hasCurrentHeadChangesRequested, reviewHistoryComplete }, name);
    assert.equal(evaluateAcceptance(valid({
      hasCurrentHeadApproval: result.approved,
      hasCurrentHeadChangesRequested: result.hasCurrentHeadChangesRequested,
    })).accepted, approved, name);
  }
  assert.match(source, /hasCurrentHeadApproval: approved,\s*hasCurrentHeadChangesRequested,/);
});

test("merge audit uses terminal attempt updated_at only as a conservative historical bound", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const attemptCompletionEvidence =");
  const end = source.indexOf("const summary =", start);
  const gateStart = source.indexOf("const attemptBeforeMerge =", end);
  const gateEnd = source.indexOf("const completeJobSet", gateStart);
  assert.ok(start >= 0 && end > start && gateStart > end && gateEnd > gateStart);
  const evaluate = new Function("attempt", "selectedJobs", "run", "attemptNumber", "evidenceCutoff",
    "const admissionRuns = undefined, evidenceBaseSha = undefined, event = 'pull_request';" + source.slice(start, end) + source.slice(gateStart, gateEnd) + "return attemptBeforeMerge && jobsBeforeMerge;");
  const cutoff = Date.parse("2026-12-02T03:00:00Z");
  const attempt = { status: "completed", conclusion: "success",
    run_started_at: "2026-12-02T02:57:07Z", updated_at: "2026-12-02T02:57:23Z" };
  const job = { runId: 42, runAttempt: 1, status: "completed", conclusion: "success",
    completedAt: "2026-12-02T02:57:22Z" };
  const cases = [
    ["REST attempt without completed_at", {}, {}, true],
    ["explicit valid completion", { completed_at: "2026-12-02T02:57:23Z" }, {}, true],
    ["update after merge", { updated_at: "2026-12-02T03:01:00Z" }, {}, false],
    ["missing both timestamps", { updated_at: undefined }, {}, false],
    ["invalid explicit completion", { completed_at: "invalid" }, {}, false],
    ["completion precedes start", { updated_at: "2026-12-02T02:56:00Z" }, {}, false],
    ["job precedes attempt", {}, { completedAt: "2026-12-02T02:56:00Z" }, false],
    ["job later than observation bound", {}, { completedAt: "2026-12-02T02:58:00Z" }, false],
    ["job after merge", {}, { completedAt: "2026-12-02T03:01:00Z" }, false],
    ["nonterminal attempt", { status: "in_progress" }, {}, false],
    ["failed attempt", { conclusion: "failure" }, {}, false],
    ["skipped required job", {}, { conclusion: "skipped" }, false],
    ["wrong attempt job", {}, { runAttempt: 2 }, false],
  ];
  for (const [name, attemptChanges, jobChanges, expected] of cases) {
    assert.equal(evaluate({ ...attempt, ...attemptChanges }, [{ ...job, ...jobChanges }],
      { id: 42 }, 1, cutoff), expected, name);
  }
});


test("trusted candidate admission is required as an exact base-bound run for applicable PRs", () => {
  const runId = 67890, runAttempt = 2, baseSha = "c".repeat(40);
  const validAdmission = {
    applicable: true, workflowId: 321, workflowPath: ".github/workflows/factory-candidate-admission.yml",
    event: "pull_request_target", runId, runAttempt, headSha: sha, baseSha,
    trustedWorkflowSha: baseSha, status: "completed", conclusion: "success",
    jobs: REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS.map(required => ({
      name: required.name, runId, runAttempt, headSha: sha,
      status: "completed", conclusion: "success",
      steps: required.steps.map(name => ({ name, status: "completed", conclusion: "success" }))
    }))
  };
  assert.equal(evaluateAcceptance(valid({ candidateAdmissionApplicable: true, candidateAdmission: validAdmission })).accepted, true);
  const missing = evaluateAcceptance(valid({ candidateAdmissionApplicable: true }));
  assert.ok(missing.failures.some(item => item.code === "CANDIDATE_ADMISSION_RUN_IDENTITY_INVALID"));
  assert.ok(missing.failures.some(item => item.code === "TRUSTED_ADMISSION_JOB_MISSING"));
  for (const [name, mutate, expected] of [
    ["wrong candidate SHA", value => { value.headSha = "d".repeat(40); }, "CANDIDATE_ADMISSION_RUN_IDENTITY_INVALID"],
    ["wrong trusted base SHA", value => { value.trustedWorkflowSha = "e".repeat(40); }, "CANDIDATE_ADMISSION_RUN_IDENTITY_INVALID"],
    ["wrong event", value => { value.event = "pull_request"; }, "CANDIDATE_ADMISSION_RUN_IDENTITY_INVALID"],
    ["wrong run attempt", value => { value.jobs[0].runAttempt++; }, "TRUSTED_ADMISSION_JOB_NOT_SUCCESS"],
    ["skipped job", value => { value.jobs[0].conclusion = "skipped"; }, "TRUSTED_ADMISSION_JOB_NOT_SUCCESS"],
    ["missing critical step", value => { value.jobs[0].steps.pop(); }, "TRUSTED_ADMISSION_STEP_NOT_SUCCESS"],
    ["skipped critical step", value => { value.jobs[0].steps[0].conclusion = "skipped"; }, "TRUSTED_ADMISSION_STEP_NOT_SUCCESS"],
    ["duplicate critical step", value => { value.jobs[0].steps.push({ ...value.jobs[0].steps[0] }); }, "TRUSTED_ADMISSION_STEP_NOT_SUCCESS"]
  ]) {
    const admission = structuredClone(validAdmission);
    mutate(admission);
    const result = evaluateAcceptance(valid({ candidateAdmissionApplicable: true, candidateAdmission: admission }));
    assert.ok(result.failures.some(item => item.code === expected), name);
    assert.equal(result.accepted, false, name);
  }
  assert.equal(evaluateAcceptance(valid({ candidateAdmissionApplicable: false })).accepted, true,
    "non-applicable PRs and the explicit one-time bootstrap exception do not require this lane");
});


test("trusted candidate admission is wired into live acceptance and post-merge audit", async () => {
  const { readFile } = await import("node:fs/promises");
  const acceptance = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const audit = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(acceptance, /Factory Trusted Candidate Admission/);
  const admissionWorkflow = await readFile(new URL("../.github/workflows/factory-candidate-admission.yml", import.meta.url), "utf8");
  assert.match(admissionWorkflow, /Factory Trusted Candidate Admission metadata-only/);
  assert.match(acceptance, /event: 'pull_request_target'/);
  assert.match(acceptance, /run\.head_sha === headSha/);
  assert.match(acceptance, /baseSha: pr\.base\.sha, headRef: pr\.head\.ref, baseRef: pr\.base\.ref/);
  assert.match(acceptance, /Array\.isArray\(run\.pull_requests\) && run\.pull_requests\.length > 0/);
  assert.match(acceptance, /typeof policy\.matchesTrustedCandidateAdmissionAssociationRun === 'function'/);
  assert.match(acceptance, /policy\.matchesTrustedCandidateAdmissionAssociationRun\(run, admissionIdentity\)/);
  assert.match(acceptance, /policy\.selectStructuredCandidateAdmissionRun\(matchingAdmissionRuns, admissionIdentity, selectSuccessfulAdmissionAttempt\)/);
  assert.match(acceptance, /candidateAdmissionApplicable: candidateAdmission\.applicable,\s*candidateAdmission,/);
  assert.match(acceptance, /Trusted candidate admission:/);
  assert.match(acceptance, /prNumber !== 929/);
  assert.match(acceptance, /factoryCandidateApplicable \|\| candidateAdmissionPolicyApplicable/);
  assert.match(audit, /factoryAdmissionApplicable \|\| candidateAdmissionPolicyApplicable/);
  assert.match(audit, /isCandidateAdmissionPolicyApplicable/);
  const policy = await readFile(new URL("../scripts/pr-acceptance-policy.cjs", import.meta.url), "utf8");
  assert.match(audit, /const admissionIdentity = \{\s*prNumber, headSha, baseSha: mergedBaseSha/);
  assert.match(audit, /selectStructuredCandidateAdmissionRun\(admissionRuns, admissionIdentity,/);
  assert.match(audit, /selectCandidateAdmissionRun\(admissionRuns, admissionIdentity,/);
  assert.doesNotMatch(policy, /Date\.parse\(run\.updated_at\)/);
  assert.match(policy, /run\.head_sha === headSha/);
  assert.match(audit, /candidateAdmissionApplicable,\s*candidateAdmission,/);
  assert.match(audit, /Trusted candidate admission:/);
});


test("post-merge audit paginates trusted candidate admission runs before exact identity filtering", async () => {
  const { readFile } = await import("node:fs/promises");
  const audit = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  assert.match(audit, /github\.paginate\(github\.rest\.actions\.listWorkflowRuns/);
  assert.doesNotMatch(audit, /const admissionRunsResponse = await github\.rest\.actions\.listWorkflowRuns\(/);
  assert.match(audit, /selectCandidateAdmissionRun\(admissionRuns/);
});


test("post-merge audit selects a valid historical admission on page two after 100 newer unrelated runs", async () => {
  const baseSha = "c".repeat(40);
  const unrelated = Array.from({ length: 100 }, (_, index) => ({
    id: 9000 + index, event: "pull_request_target",
    path: ".github/workflows/factory-candidate-admission.yml",
    run_attempt: 1, head_sha: "d".repeat(40),
    updated_at: "2026-12-02T03:01:00Z",
    pull_requests: []
  }));
  const historical = {
    id: 42, event: "pull_request_target",
    path: ".github/workflows/factory-candidate-admission.yml",
    run_attempt: 1, head_sha: sha,
    display_title: "Factory Trusted Candidate Admission — PR #929 — HEAD " + sha + " — BASE " + baseSha,
    updated_at: "2026-12-02T02:59:00Z",
    pull_requests: []
  };
  const allPaginatedRuns = [...unrelated, historical];
  assert.equal(allPaginatedRuns.slice(0, 100).some(run => run.id === historical.id), false,
    "the valid historical admission is outside page one");
  const identity = { prNumber: 929, headSha: sha, headRef: "factory/candidate", baseSha, headRepoId: 1460944830, baseRepoId: 1460944830 };
  const pick = runs => runs[0];
  assert.equal((await selectCandidateAdmissionRun(allPaginatedRuns, identity, pick))?.id, historical.id);
  assert.equal(await selectCandidateAdmissionRun([historical], { ...identity, baseSha: "e".repeat(40) }, pick), null);
  assert.equal(await selectCandidateAdmissionRun([{ ...historical, head_sha: baseSha }], identity, pick), null);
  const staleBase = { ...historical, display_title: historical.display_title.replace(baseSha, "e".repeat(40)) };
  assert.equal(await selectCandidateAdmissionRun([staleBase], identity, pick), null,
    "refreshed nested PR metadata cannot rebind a run created on an older main");

  const associated = {
    ...historical,
    display_title: "Factory Trusted Candidate Admission",
    head_branch: "factory/candidate",
    repository: { id: 11 },
    pull_requests: [{
      number: 929,
      head: { ref: "factory/candidate", repo: { id: 11 } },
      base: { ref: "main", sha: baseSha, repo: { id: 11 } }
    }]
  };
  const associatedIdentity = { ...identity, baseRef: "main", headRepoId: 11, baseRepoId: 11 };
  assert.equal(matchesTrustedCandidateAdmissionRun(associated, associatedIdentity), true,
    "exact GitHub PR association is sufficient when run-name metadata is omitted");
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity({ ...associated, head_branch: "other" }, associatedIdentity), false,
    "top-level workflow branch must match the PR head ref");
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity({ ...associated, repository: { id: 12 } }, associatedIdentity), false,
    "a workflow run from another repository cannot impersonate the trusted candidate");
  const missingTopLevelRepository = { ...associated, repository: undefined };
  assert.equal(matchesTrustedCandidateAdmissionAssociationRun(missingTopLevelRepository, associatedIdentity), true,
    "structured PR association must keep a missing-identity attempt visible for newest-attempt ordering");
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity(missingTopLevelRepository, associatedIdentity), false,
    "missing top-level repository identity must not qualify as trusted live evidence");
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity(missingTopLevelRepository, associatedIdentity), false,
    "missing top-level repository identity must remain ineligible for acceptance");
  const malformedTopLevelRepository = { ...associated, repository: {} };
  assert.equal(matchesTrustedCandidateAdmissionAssociationRun(malformedTopLevelRepository, associatedIdentity), true,
    "structured PR association must keep malformed-identity attempts visible for newest-attempt ordering");
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity(malformedTopLevelRepository, associatedIdentity), false,
    "malformed top-level repository identity must not qualify as trusted live evidence");
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity(malformedTopLevelRepository, associatedIdentity), false,
    "malformed top-level repository identity must fail the acceptance identity check");
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity(associated, associatedIdentity), true,
    "complete top-level branch and repository identity remains eligible");
  const metadataOnly = {
    ...associated,
    display_title: "Factory Trusted Candidate Admission metadata-only — PR #929 — HEAD " + sha + " — BASE " + baseSha
  };
  assert.equal(matchesTrustedCandidateAdmissionRun(metadataOnly, associatedIdentity), false,
    "metadata-only edited events must never shadow a real admission run");
  assert.equal(await selectCandidateAdmissionRun([metadataOnly], associatedIdentity, pick), null);
  assert.equal((await selectCandidateAdmissionRun([associated], associatedIdentity, pick))?.id, historical.id);
  const { readFile } = await import("node:fs/promises");
  const liveWorkflow = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const selectionStart = liveWorkflow.indexOf("const matchingAdmissionRuns = admissionRuns.filter(run =>");
  const selectionEnd = liveWorkflow.indexOf("candidateAdmission = {", selectionStart);
  assert.ok(selectionStart >= 0 && selectionEnd > selectionStart,
    "live Gate selection block must be extractable through the no-op-aware run loop");
  const selectLiveAdmission = new Function(
    "admissionRuns", "admissionIdentity", "policy", "github", "owner", "repo",
    `return (async () => {
      ${liveWorkflow.slice(selectionStart, selectionEnd)}
      return { selectedAdmissionEvidence, selectedAdmissionRun, selectedAdmissionJobs };
    })();`
  );
  const liveFilterStart = liveWorkflow.indexOf("const matchingAdmissionRuns = admissionRuns.filter(");
  const liveFilterEnd = liveWorkflow.indexOf("const selectSuccessfulAdmissionAttempt", liveFilterStart);
  assert.ok(liveFilterStart >= 0 && liveFilterEnd > liveFilterStart);
  const filterLive = new Function("admissionRuns", "admissionIdentity", "policy",
    liveWorkflow.slice(liveFilterStart, liveFilterEnd) + "return matchingAdmissionRuns;");
  const livePolicy = { matchesTrustedCandidateAdmissionAssociationRun, hasTrustedCandidateAdmissionTopLevelIdentity };
  const titleOnlyForFilter = { ...historical, pull_requests: [] };
  assert.deepEqual(filterLive([titleOnlyForFilter], identity, livePolicy), [],
    "live Gate must not use the historical title-only compatibility path");
  assert.deepEqual(filterLive([associated], associatedIdentity, {}), [],
    "an older trusted policy without a matcher stays on HOLD");
  assert.deepEqual(filterLive([associated], associatedIdentity, livePolicy), [associated]);
  const titleOnly = { ...historical, pull_requests: [], created_at: "2026-12-04T03:00:00Z" };
  const noOpRun = {
    ...associated, id: 43, created_at: "2026-12-03T03:00:00Z",
    status: "completed", conclusion: "skipped"
  };
  const successfulRun = {
    ...associated, id: 42, created_at: "2026-12-02T03:00:00Z",
    status: "completed", conclusion: "success"
  };
  const jobsByRun = new Map([
    [noOpRun.id, [{ name: "trusted job", status: "completed", conclusion: "skipped" }]],
    [successfulRun.id, [{ name: "trusted job", status: "completed", conclusion: "success" }]]
  ]);
  const github = { rest: { actions: {
    listJobsForWorkflowRunAttempt: async ({ run_id }) => ({ data: { jobs: jobsByRun.get(run_id) || [] } })
  } } };
  const policy = { matchesTrustedCandidateAdmissionAssociationRun, hasTrustedCandidateAdmissionTopLevelIdentity, isNoopSkippedWorkflowRun, selectStructuredCandidateAdmissionRun };
  const selected = await selectLiveAdmission(
    [titleOnly, noOpRun, successfulRun], associatedIdentity, policy, github, "owner", "repo"
  );
  assert.equal(selected.selectedAdmissionEvidence?.run.id, successfulRun.id,
    "live Gate rejects title-only records and skips a fully skipped no-op before selecting the prior exact-identity success");
  assert.equal(selected.selectedAdmissionJobs[0]?.conclusion, "success");
  const withoutMatcher = await selectLiveAdmission([associated], associatedIdentity, {}, github, "owner", "repo");
  assert.equal(withoutMatcher.selectedAdmissionRun, null,
    "a trusted workflow without the strict association matcher stays on HOLD");
  const failedRun = {
    ...associated, id: 44, created_at: "2026-12-05T03:00:00Z",
    status: "completed", conclusion: "failure"
  };
  jobsByRun.set(failedRun.id, [{ name: "trusted job", status: "completed", conclusion: "failure" }]);
  const failedSelection = await selectLiveAdmission(
    [failedRun, successfulRun], associatedIdentity, policy, github, "owner", "repo"
  );
  assert.equal(failedSelection.selectedAdmissionEvidence?.run.id, failedRun.id,
    "a real failed admission remains authoritative and must not fall back to older success");
  const incompleteRun = {
    ...associated, id: 45, created_at: "2026-12-06T03:00:00Z",
    status: "completed", conclusion: "skipped"
  };
  jobsByRun.set(incompleteRun.id, []);
  const incompleteSelection = await selectLiveAdmission(
    [incompleteRun, successfulRun], associatedIdentity, policy, github, "owner", "repo"
  );
  assert.equal(incompleteSelection.selectedAdmissionEvidence?.run.id, incompleteRun.id,
    "missing job evidence is not classified as a no-op and remains fail-closed");
  const missingIdentityRun = {
    ...associated, id: 46, created_at: "2026-12-07T03:00:00Z",
    repository: undefined, status: "completed", conclusion: "success"
  };
  const missingIdentitySelection = await selectLiveAdmission(
    [missingIdentityRun, successfulRun], associatedIdentity, policy, github, "owner", "repo"
  );
  assert.equal(missingIdentitySelection.selectedAdmissionEvidence?.run.id, missingIdentityRun.id,
    "newer structured run with missing top-level repository must remain authoritative over older success");
  assert.equal(missingIdentitySelection.selectedAdmissionEvidence?.identityComplete, false,
    "incomplete top-level identity must be explicitly marked ineligible for acceptance");
  assert.equal(matchesTrustedCandidateAdmissionAssociationRun(titleOnly, identity), false,
    "live matcher rejects historical title-only records without top-level run identity");
  assert.equal(matchesTrustedCandidateAdmissionRun(titleOnly, identity), true,
    "historical matcher retains title-only compatibility for post-merge audits");
  assert.equal(matchesTrustedCandidateAdmissionRun(associated, associatedIdentity), true,
    "exact GitHub PR association remains accepted");

  for (const [name, mutate] of [
    ["wrong PR", value => { value.pull_requests[0].number = 930; }],
    ["wrong head ref", value => { value.pull_requests[0].head.ref = "other"; }],
    ["wrong base SHA", value => { value.pull_requests[0].base.sha = "e".repeat(40); }],
    ["wrong repository identity", value => { value.pull_requests[0].head.repo.id = 12; }]
  ]) {
    const invalid = structuredClone(associated);
    mutate(invalid);
    assert.equal(matchesTrustedCandidateAdmissionRun(invalid, associatedIdentity), false, name);
  }
  const duplicateAssociation = structuredClone(associated);
  duplicateAssociation.pull_requests.push(structuredClone(associated.pull_requests[0]));
  assert.equal(matchesTrustedCandidateAdmissionRun(duplicateAssociation, associatedIdentity), false,
    "duplicate target-PR associations are ambiguous even when both entries match");
  const conflictingAssociation = structuredClone(associated);
  conflictingAssociation.pull_requests.push({
    ...structuredClone(associated.pull_requests[0]),
    head: { ref: "conflicting-branch", repo: { id: 11 } }
  });
  assert.equal(matchesTrustedCandidateAdmissionRun(conflictingAssociation, associatedIdentity), false,
    "a matching entry cannot hide a contradictory duplicate target-PR association");

});


test("malformed null CI, Preflight, and Factory jobs fail closed without throwing", () => {
  const ciInput = valid();
  ciInput.ci.jobs = [null];
  assert.doesNotThrow(() => evaluateAcceptance(ciInput));
  assert.ok(evaluateAcceptance(ciInput).failures.some(item => item.code === "REQUIRED_JOB_MISSING"));

  const preflightInput = valid({ preflight: {
    applicable: true, workflowId: 654, workflowPath: ".github/workflows/agent-task-preflight.yml",
    event: "pull_request", runId: 456, runAttempt: 3, headSha: sha,
    status: "completed", conclusion: "success", jobs: [null]
  } });
  assert.doesNotThrow(() => evaluateAcceptance(preflightInput));
  assert.ok(evaluateAcceptance(preflightInput).failures.some(item => item.code === "PREFLIGHT_JOB_MISSING"));

  const factoryInput = valid({ factory: validFactory({ jobs: [null] }) });
  assert.doesNotThrow(() => evaluateAcceptance(factoryInput));
  assert.ok(evaluateAcceptance(factoryInput).failures.some(item => item.code === "FACTORY_JOB_MISSING"));
});



test("acceptance changed-file inventory is bound to immutable base/head SHAs and fails closed when capped", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /GET \/repos\/\{owner\}\/\{repo\}\/compare\/\{basehead\}/);
  assert.match(source, /compareCandidate\(pr\.base\.sha \+ '\.\.\.' \+ headSha\)/);
  assert.match(source, /comparison\.base_commit\?\.sha === pr\.base\.sha/);
  assert.match(source, /comparisonHead === headSha/);
  assert.match(source, /pr\.changed_files <= 300/);
  assert.match(source, /comparisonFiles\.length === pr\.changed_files/);
  assert.match(source, /!inventoryComplete/);
  assert.doesNotMatch(source, /github\.paginate\(github\.rest\.pulls\.listFiles/);
});

test("incomplete inventory holds acceptance without guessing admission applicability", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const declaration = source.match(/const candidateAdmissionPolicyApplicable = ([^;\r\n]+);/);
  assert.ok(declaration);
  const evaluation = source.match(/const evaluation = evaluateWithBootstrapCompatibility\(\{\s*currentHeadSha: headSha,\s*currentBaseSha: pr\.base\.sha,\s*candidateAdmissionPolicyApplicable(?:: ([^\r\n]+?))?,\s*candidateAdmissionApplicable:/);
  assert.ok(evaluation);
  const compute = new Function("inventoryComplete", "changedFiles", "isCandidateAdmissionPolicyApplicable",
    "const changedPaths = changedFiles.flatMap(file => [file.filename, file.previous_filename].filter(Boolean));\n" +
    "const candidateAdmissionPolicyApplicable = " + declaration[1] + ";\nreturn " + (evaluation[1] || "candidateAdmissionPolicyApplicable") + ";");
  const classify = paths => paths.includes(".github/workflows/factory-candidate-admission.yml");
  assert.equal(compute(false, [{ filename: "__incomplete_immutable_changed_file_inventory__" }], classify), false);
  assert.match(source, /if \(!inventoryComplete\) \{\s*evaluation.accepted = false;\s*evaluation.failures.push\(\{ code: 'CHANGED_FILE_INVENTORY_INCOMPLETE'/);
  assert.equal(compute(true, [{ filename: "README.md" }], classify), false);
  assert.equal(compute(true, [{ filename: ".github/workflows/factory-candidate-admission.yml" }], classify), true);
});

test("acceptance follows all Compare pages with the same SHAs and uses only the first page's files", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("const compareCandidate =");
  const end = source.indexOf("const validChangedFile =", start);
  assert.ok(start >= 0 && end > start);
  const compare = new Function("github", "owner", "repo", "pr", "headSha",
    `return (async () => { ${source.slice(start, end)} return { comparisonFiles, comparisonHead }; })();`);
  const base = "b".repeat(40);
  const files = [{ filename: "first-page.txt" }];
  const pages = [
    { headers: { link: '<https://example.invalid/?page=2>; rel="next", <https://example.invalid/?page=3>; rel="last"' },
      data: { files, commits: [{ sha: "1".repeat(40) }] } },
    { headers: { link: '<https://example.invalid/?page=3>; rel="next"' },
      data: { files: [{ filename: "ignore.txt" }], commits: [{ sha: "2".repeat(40) }] } },
    { headers: { link: '<https://example.invalid/?page=2>; rel="prev"' }, data: { commits: [{ sha }] } },
  ];
  let calls = 0;
  const github = { request: async (route, { basehead, page }) => {
    assert.equal(route, "GET /repos/{owner}/{repo}/compare/{basehead}");
    assert.equal(basehead, base + "..." + sha);
    assert.equal(page, ++calls);
    return pages[page - 1];
  } };
  assert.deepEqual(await compare(github, "owner", "repo", { base: { sha: base } }, sha),
    { comparisonFiles: files, comparisonHead: sha });
  assert.equal(calls, 3);
});

test("merge audit selects one historical attempt with the Linux quality alias and both TAP jobs", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const selectPreMergeAttempt =");
  const end = source.indexOf("const mergeSha =", start);
  assert.ok(start >= 0 && end > start);
  const { REQUIRED_CANDIDATE_ADMISSION_JOBS, REQUIRED_CI_JOBS, evaluateAcceptance, matchesRequiredJobName } = require("../scripts/pr-acceptance-policy.cjs");
  const workflowPath = ".github/workflows/ci.yml";
  const run = { id: 42, head_sha: sha, head_branch: "candidate", event: "pull_request", path: workflowPath,
    run_attempt: 2, pull_requests: [{ number: 1000, head: { ref: "candidate", repo: { id: 42 } }, base: { ref: "main", repo: { id: 42 } } }] };
  const pr = { number: 1000, head: { sha, ref: "candidate", repo: { id: 42 } }, base: { ref: "main", repo: { id: 42, full_name: "owner/repo" } } };
  const quality = REQUIRED_CI_JOBS[1];
  const linux = "Linux hosted quality gates — tests, types, lint, audit and production build";
  const requiredSteps = REQUIRED_CANDIDATE_ADMISSION_JOBS;
  const started = "2026-12-02T02:00:00Z";
  const cutoff = Date.parse("2026-12-02T04:00:00Z");
  const job = (attempt, name, steps = []) => ({ name, run_id: run.id, run_attempt: attempt, status: "completed",
    conclusion: "success", completed_at: "2026-12-02T02:10:00Z",
    steps: steps.map(step => ({ name: step, status: "completed", conclusion: "success" })) });
  const jobs = (attempt, includeVerifier) => [
    job(attempt, linux),
    ...requiredSteps.map(({ name, steps }, index) => job(attempt, name, index === 1 && !includeVerifier ? [] : steps)),
  ];
  let firstAttemptJobs = jobs(1, true);
  let associationLookups = 0;
  let associationUnavailable = false;
  const warnings = [];
  const workflowRuns = [run];
  const listAssociatedPulls = async () => ({ data: [{
    number: pr.number, state: "closed", head: { ref: pr.head.ref, repo: { id: pr.head.repo.id } },
    base: { ref: pr.base.ref, repo: { id: pr.base.repo.id, full_name: pr.base.repo.full_name } }
  }] });
  const github = {
    paginate: async (method) => {
      assert.equal(method, listAssociatedPulls);
      associationLookups++;
      if (associationUnavailable) throw Object.assign(new Error('fixture provider denial'), { status: 403 });
      return (await method()).data;
    },
    request: async (_, { attempt_number }) => ({ data: { ...run, run_attempt: attempt_number, status: "completed",
      conclusion: "success", run_started_at: attempt_number === 1 ? started : "2026-12-02T04:30:00Z",
      updated_at: attempt_number === 1 ? "2026-12-02T02:30:00Z" : "2026-12-02T04:45:00Z" } }),
    rest: {
      repos: { listPullRequestsAssociatedWithCommit: listAssociatedPulls },
      actions: {
        listWorkflowRuns: async () => ({ data: { workflow_runs: workflowRuns } }),
        listJobsForWorkflowRunAttempt: async ({ attempt_number }) => ({ data: {
          jobs: attempt_number === 1 ? firstAttemptJobs : jobs(2, false)
        } }),
      }
    },
  };
  const select = new Function("github", "owner", "repo", "pr", "evidenceCutoff", "matchesRequiredJobName",
    "matchesPullRequestRun", "isMetadataOnlyCiRun", "normalizeWorkflowPath", "core",
    source.slice(start, end) + "return selectPreMergeAttempt;")(
    github, "owner", "repo", pr, cutoff, matchesRequiredJobName, matchesPullRequestRun,
    () => false, path => path, { warning: value => warnings.push(value) });
  const input = { workflow: { id: 7 }, workflowPath, event: "pull_request", headSha: sha, headBranch: "candidate",
    requiredJobNames: [quality, ...requiredSteps.map(required => required.name)], requiredSteps };
  const result = await select(input);
  assert.equal(result.runAttempt, 1);
  assert.equal(result.jobs[0].name, linux);
  assert.deepEqual(result.jobs[2].steps.map(step => step.name), requiredSteps[1].steps);
  assert.equal(associationLookups, 0, "existing nested PR identity must not call the fallback API");

  run.pull_requests = [];
  const fallbackResult = await select(input);
  assert.equal(fallbackResult.runAttempt, 1);
  assert.equal(associationLookups, 1, "empty nested PR identity must resolve via commit association");
  associationUnavailable = true;
  assert.equal((await select(input)).status, "missing", "unavailable association evidence cannot authorize an empty identity");
  workflowRuns.push({ ...run, id: run.id + 1, pull_requests: [] });
  run.pull_requests = [{ number: 1000, head: { ref: "candidate", repo: { id: 42 } }, base: { ref: "main", repo: { id: 42 } } }];

  const structuredResult = await select(input);
  assert.equal(structuredResult?.runId, run.id, "provider denial does not discard independently verified runs");
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /Historical commit-to-PR association unavailable/);
  associationUnavailable = false;
  workflowRuns.pop();

  firstAttemptJobs = [...firstAttemptJobs, job(1, quality)];
  const duplicateResult = await select(input);
  const duplicateAcceptance = evaluateAcceptance({
    currentHeadSha: sha,
    ci: {
      headSha: sha, runId: duplicateResult.runId, runAttempt: duplicateResult.runAttempt,
      workflowId: 7, workflowPath: ".github/workflows/ci.yml", event: "pull_request",
      status: duplicateResult.status, conclusion: duplicateResult.conclusion,
      jobs: [...duplicateResult.jobs, job(1, REQUIRED_CI_JOBS[2]), job(1, REQUIRED_CI_JOBS[3])]
    },
    hasCurrentHeadApproval: true, mergeable: true, draft: false
  });
  assert.equal(duplicateAcceptance.accepted, false);
  assert.ok(duplicateAcceptance.failures.some(failure => failure.code === "REQUIRED_JOB_DUPLICATE"),
    "two names for the same logical quality gate must be rejected by final acceptance");
});

test("historical base distinguishes merge, squash, and single or multi-commit rebase", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const resolveMergedBase =");
  const end = source.indexOf("let mergedBaseSha =", start);
  assert.ok(start >= 0 && end > start);
  const AsyncFunction = (async () => {}).constructor;
  const resolve = new AsyncFunction("github", "owner", "repo", "mergeSha", "headSha", "context", "pr", "prNumber",
    source.slice(start, end) + "return resolveMergedBase();");
  const mergeSha = "b".repeat(40), base = "c".repeat(40), intermediate = "d".repeat(40);
  const closed = { merged: true, number: 999, merge_commit_sha: mergeSha, head: { sha },
    base: { ref: "main", sha: base, repo: { full_name: "owner/repo" } } };
  const run = (parents, commits, snapshot = closed, ahead = commits) => resolve({
    rest: { repos: {
      getCommit: async () => ({ data: { sha: mergeSha, parents: parents.map(sha => ({ sha })) } }),
      compareCommits: async args => {
        assert.equal(args.base, base);
        assert.equal(args.head, mergeSha);
        return { data: { base_commit: { sha: base }, merge_base_commit: { sha: base }, status: "ahead", ahead_by: ahead } };
      },
    } },
  }, "owner", "repo", mergeSha, sha, { eventName: snapshot ? "pull_request" : "workflow_dispatch",
    payload: { pull_request: snapshot } }, { commits, base: { sha: intermediate } }, 999);
  assert.equal(await run([base, sha], 3, null), base);
  assert.equal(await run([base, intermediate], 3), null);
  assert.equal(await run([base], 3), base, "squash");
  assert.equal(await run([base], 1, null), base, "single-commit rebase");
  assert.equal(await run([intermediate], 3), base, "multi-commit rebase");
  assert.equal(await run([intermediate], 3, closed, 2), null, "snapshot does not bound the full rebase");
  assert.equal(await run([intermediate], 3, null), null, "ambiguous manual audit must fail closed");
});

test("privileged dispatch requires successful exact checkout evidence and the current trusted base", () => {
  const baseSha = "b".repeat(40);
  const factory = validFactory({ event: "workflow_dispatch", trustedBaseSha: baseSha });
  const job = factory.jobs[0];
  job.headSha = baseSha;
  job.steps = job.steps.filter(step => !privilegedFactoryStepNames.includes(step.name));
  const input = valid({ currentBaseSha: baseSha, factory });
  assert.equal(evaluateAcceptance(input).accepted, false);
  for (const name of privilegedFactoryStepNames) {
    job.steps.push({ name, status: "completed", conclusion: "success" });
  }
  assert.equal(evaluateAcceptance(input).accepted, true);
  assert.equal(evaluateAcceptance({ ...input, currentBaseSha: "c".repeat(40) }).accepted, false);
  job.steps.at(-1).conclusion = "skipped";
  assert.equal(evaluateAcceptance(input).accepted, false);
});

test("bootstrap bridge accepts a unique Linux quality job but rejects missing TAP evidence", async () => {
  const { readFile } = await import("node:fs/promises");
  const { REQUIRED_CANDIDATE_ADMISSION_JOBS } = require("../scripts/pr-acceptance-policy.cjs");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("const evaluateWithBootstrapCompatibility =");
  const end = source.indexOf("// The workflow intentionally", start);
  assert.ok(start >= 0 && end > start);
  const legacyEvaluate = input => {
    assert.ok(input.ci.jobs.every(job => !job.name.startsWith("Linux hosted quality gates")));
    return evaluateAcceptance({ ...input, candidateAdmissionPolicyApplicable: false });
  };
  const bridge = new Function("policy", "evaluateAcceptance",
    source.slice(start, end) + "return evaluateWithBootstrapCompatibility;")({}, legacyEvaluate);
  const input = valid({ candidateAdmissionPolicyApplicable: true });
  const { ci } = input;
  ci.jobs[1].name = "Linux hosted quality gates — tests, types, lint, audit and production build";
  assert.equal(bridge(input).accepted, false);
  ci.jobs.push(...REQUIRED_CANDIDATE_ADMISSION_JOBS.map(job => ({
    name: job.name, runId: ci.runId, runAttempt: ci.runAttempt, status: "completed", conclusion: "success",
    steps: job.steps.map(name => ({ name, status: "completed", conclusion: "success" }))
  })));
  assert.equal(bridge(input).accepted, true);
  assert.equal(bridge({ ...input, candidateAdmissionApplicable: true }).accepted, false);
  ci.jobs.push({ ...ci.jobs[1], name: REQUIRED_CI_JOBS[1] });
  assert.equal(bridge(input).accepted, false);
  ci.jobs.pop();
  ci.jobs.at(-1).steps.at(-1).conclusion = "skipped";
  assert.equal(bridge(input).accepted, false);
});

test("migration-only privileged E2E exemption is limited to complete owner PR inventories", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("const migrationOnlyOwnerPr =");
  const end = source.indexOf("let factory =", start);
  assert.ok(start >= 0 && end > start);
  const classify = new Function("inventoryComplete", "changedPaths", "prNumber", "pr", "owner", "repo",
    "isFactoryAcceptanceApplicable", source.slice(start, end) + "return factoryApplicable;");
  const pr = { head: { repo: { full_name: "owner/repo" } }, user: { login: "owner" } };
  const paths = ["supabase/migrations/1.sql"];
  const evaluate = (complete, paths, number, pr) => classify(complete, paths, number, pr, "owner", "repo", isFactoryAcceptanceApplicable);
  for (const number of [999, 706, 710]) {
    assert.equal(evaluate(true, paths, number, pr), false, "the complete owner-only migration exemption is independent of PR number");
  }
  assert.equal(evaluate(false, paths, 999, pr), false, "the explicit inventory HOLD handles unknown applicability");
  assert.equal(evaluate(true, [...paths, "lib/agent-factory-cross-executor-coordinator.mjs"], 999, pr), true);
  assert.equal(evaluate(true, paths, 999, { ...pr, head: { repo: { full_name: "fork/repo" } } }), true);
});

test("historical admission survives a later rerun but never uses post-merge or incomplete evidence", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const selectPreMergeAttempt =");
  const end = source.indexOf("const mergeSha =", start);
  assert.ok(start >= 0 && end > start);
  const { matchesRequiredJobName, normalizeWorkflowPath } = require("../scripts/pr-acceptance-policy.cjs");
  const path = ".github/workflows/factory-candidate-admission.yml", event = "pull_request_target";
  const baseSha = "b".repeat(40);
  const cutoff = Date.parse("2026-12-02T03:00:00Z");
  const run = { id: 42, head_sha: sha, event, path, run_attempt: 2, updated_at: "2026-12-02T03:30:00Z",
    display_title: "Factory Trusted Candidate Admission — PR #123 — HEAD " + sha + " — BASE " + baseSha,
    pull_requests: [{ number: 123, head: { sha, ref: "candidate", repo: { id: 1460944830 } }, base: { sha: baseSha, ref: "main", repo: { id: 1460944830 } } }] };
  let skipStep = false;
  let secondAttemptStartedBeforeMerge = false;
  let secondAttemptConclusion = "success";
  const github = {
    request: async (_, { attempt_number }) => ({ data: {
      ...run, run_attempt: attempt_number, status: "completed",
      conclusion: attempt_number === 2 ? secondAttemptConclusion : "success",
      run_started_at: attempt_number === 1 ? "2026-12-02T02:00:00Z" :
        (secondAttemptStartedBeforeMerge ? "2026-12-02T02:40:00Z" : "2026-12-02T03:01:00Z"),
      updated_at: attempt_number === 1 ? "2026-12-02T02:30:00Z" :
        (secondAttemptStartedBeforeMerge ? "2026-12-02T02:50:00Z" : "2026-12-02T03:30:00Z")
    } }),
    rest: { actions: { listJobsForWorkflowRunAttempt: async ({ attempt_number }) => ({ data: {
      jobs: REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS.map(job => ({
        name: job.name, head_sha: sha, run_id: run.id, run_attempt: attempt_number, status: "completed", conclusion: "success",
        completed_at: attempt_number === 1 ? "2026-12-02T02:20:00Z" : "2026-12-02T03:20:00Z",
        steps: job.steps.map(name => ({ name, status: "completed", conclusion: skipStep && attempt_number === 2 ? "skipped" : "success" }))
      }))
    } }) } },
  };
  const select = new Function("github", "owner", "repo", "evidenceCutoff", "matchesRequiredJobName",
    "normalizeWorkflowPath", source.slice(start, end) + "return selectPreMergeAttempt;")(
    github, "owner", "repo", cutoff, matchesRequiredJobName, normalizeWorkflowPath);
  const requiredSteps = REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS;
  const pick = runs => selectCandidateAdmissionRun(runs, { prNumber: 123, headSha: sha, headRef: "candidate", baseSha, headRepoId: 1460944830, baseRepoId: 1460944830 },
    admissionRuns => select({ workflowPath: path, event, headSha: sha,
      requiredJobNames: requiredSteps.map(job => job.name), requiredSteps, admissionRuns }));
  assert.equal((await pick([{ ...run, run_attempt: 1 }])).runAttempt, 1);
  assert.equal((await pick([run])).runAttempt, 1, "a retry started after merge cannot replace pre-merge success");
  secondAttemptStartedBeforeMerge = true;
  secondAttemptConclusion = "failure";
  const failedRetry = await pick([run]);
  assert.equal(failedRetry.runAttempt, 2, "the latest pre-merge retry is authoritative");
  assert.equal(failedRetry.conclusion, "failure", "a failed retry must not fall back to attempt 1 success");
  secondAttemptConclusion = "success";
  skipStep = true;
  const incompleteRetry = await pick([run]);
  assert.equal(incompleteRetry.runAttempt, 2);
  assert.ok(incompleteRetry.jobs.some(job => job.steps.some(step => step.conclusion === "skipped")),
    "an incomplete latest pre-merge retry must remain visible instead of falling back");
});

test("complete Git trees recover the capped comparison inventory and reject ambiguous evidence", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("const readChangedTrees =");
  const end = source.indexOf("const { comparison, comparisonHead }", start);
  assert.ok(start >= 0 && end > start);
  const read = new Function("github", "owner", "repo", source.slice(start, end) + "return readChangedTrees;");
  const baseSha = "b".repeat(40), baseTree = "c".repeat(40), headTree = "d".repeat(40);
  const old = { type: "blob", path: "old-path", mode: "100644", sha: "e".repeat(40) };
  const newPaths = Array.from({ length: 300 }, (_, i) => ({ ...old, path: "new-" + i }));
  const fixtures = { truncated: false, wrongTree: false };
  const github = { rest: { git: {
    getCommit: async ({ commit_sha }) => ({ data: { sha: commit_sha, tree: { sha: commit_sha === baseSha ? baseTree : headTree } } }),
    getTree: async ({ tree_sha, recursive }) => {
      assert.equal(recursive, "true");
      return { data: { sha: fixtures.wrongTree ? sha : tree_sha, truncated: fixtures.truncated,
        tree: tree_sha === baseTree ? [old] : newPaths } };
    },
  } } };
  const inventory = read(github, "owner", "repo");
  assert.equal((await inventory(baseSha, sha, 301)).length, 301);
  assert.equal((await inventory(baseSha, sha, 301))[0].filename, "old-path");
  assert.equal(await inventory(baseSha, sha, 300), null, "count mismatch remains unverified");
  fixtures.truncated = true;
  assert.equal(await inventory(baseSha, sha, 301), null);
  fixtures.truncated = false;
  fixtures.wrongTree = true;
  assert.equal(await inventory(baseSha, sha, 301), null);
});

test("bootstrap fallback requires TAP for audit-only changes and recognizes the v2 runtime", async () => {
  const { readFile } = await import("node:fs/promises");
  const { isCandidateAdmissionPolicyApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const { CANDIDATE_ADMISSION_POLICY_PATHS } = await import("../scripts/factory-candidate-policy-applicability.mjs");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("const evaluateWithBootstrapCompatibility =");
  const end = source.indexOf("// Keep metadata-run filtering local", start);
  assert.ok(start >= 0 && end > start);
  const classify = new Function("policy", "evaluateAcceptance", source.slice(start, end) + "\nreturn { " +
    "evaluateWithBootstrapCompatibility, isCandidateAdmissionPolicyApplicable, isFactoryCandidateAdmissionApplicable };");
  const bootstrap = classify({}, evaluateAcceptance);
  for (const path of CANDIDATE_ADMISSION_POLICY_PATHS) {
    assert.equal(bootstrap.isCandidateAdmissionPolicyApplicable([path]), isCandidateAdmissionPolicyApplicable([path]), path);
  }
  assert.equal(bootstrap.isFactoryCandidateAdmissionApplicable(["scripts/agent-factory-v2-controller.mjs"]), true);
  const result = bootstrap.evaluateWithBootstrapCompatibility(valid({
    candidateAdmissionPolicyApplicable: bootstrap.isCandidateAdmissionPolicyApplicable([".github/workflows/main-merge-audit.yml"])
  }));
  assert.equal(result.accepted, false);
  assert.ok(result.failures.some(failure => failure.code === "CANDIDATE_POLICY_JOB_NOT_SUCCESS"));
});

test("historical applicability keeps legacy E2E and gates migration and TAP rules on deployment", async () => {
  const { readFile } = await import("node:fs/promises");
  const { isCandidateAdmissionPolicyApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const candidateAdmissionPolicyApplicable =");
  const end = source.indexOf("const requiredPolicyJobs", start);
  const admissionStart = source.indexOf("const candidateAdmissionApplicable =");
  const admissionEnd = source.indexOf("let candidateAdmission =", admissionStart);
  const factoryStart = source.indexOf("const sameRepoOwner =");
  const factoryEnd = source.indexOf("let factory =", factoryStart);
  const classify = new Function("historicalGate", "historicalAdmissionDeployed", "prNumber", "admissionChangedPaths",
    "isCandidateAdmissionPolicyApplicable", "isFactoryCandidateAdmissionApplicable", "isFactoryAcceptanceApplicable",
    `const admissionFilesComplete = true;
      const owner = 'owner', repo = 'repo';
      const pr = { head: { repo: { full_name: 'owner/repo' } }, user: { login: 'owner' } };
      const factoryAdmissionApplicable = isFactoryCandidateAdmissionApplicable(admissionChangedPaths);
      ${source.slice(start, end)}${source.slice(admissionStart, admissionEnd)}${source.slice(factoryStart, factoryEnd)}
      return { candidateAdmissionPolicyApplicable, candidateAdmissionApplicable, factoryApplicable };`);
  const check = (number, gate, deployed, paths) => classify(gate, deployed, number, paths,
    isCandidateAdmissionPolicyApplicable, isFactoryCandidateAdmissionApplicable, isFactoryAcceptanceApplicable);
  const audit = [".github/workflows/main-merge-audit.yml"];
  assert.deepEqual(check(998, "legacy", false, audit), {
    candidateAdmissionPolicyApplicable: false, candidateAdmissionApplicable: false, factoryApplicable: false,
  });
  assert.deepEqual(check(929, "legacy", false, audit), {
    candidateAdmissionPolicyApplicable: true, candidateAdmissionApplicable: false, factoryApplicable: false,
  });
  assert.deepEqual(check(998, "candidateAdmissionPolicyApplicable", true, audit), {
    candidateAdmissionPolicyApplicable: true, candidateAdmissionApplicable: true, factoryApplicable: false,
  });
  const migration = ["supabase/migrations/1.sql"];
  assert.equal(check(706, "legacy", false, migration).factoryApplicable, true);
  assert.equal(check(998, "isFactoryAcceptanceApplicable", true, migration).factoryApplicable, true);
  assert.equal(check(998, "isFactoryAcceptanceApplicable migrationOnlyOwnerPr", true, migration).factoryApplicable, false);
});

test("legacy and platform-neutral RLS job names are one exact required slot", () => {
  const name = "Supabase migrations, PostgreSQL and RLS integration";
  const legacy = "Windows Supabase migrations, PostgreSQL and RLS integration";
  const input = valid();
  const job = input.ci.jobs.find(entry => entry.name === name);
  assert.ok(job);
  job.name = legacy;
  assert.equal(evaluateAcceptance(input).accepted, true);
  job.conclusion = "skipped";
  assert.ok(evaluateAcceptance(input).failures.some(entry => entry.code === "REQUIRED_JOB_SKIPPED"));
  job.conclusion = "success";
  job.runAttempt += 1;
  assert.ok(evaluateAcceptance(input).failures.some(entry => entry.code === "REQUIRED_JOB_NOT_SUCCESS"));
  job.runAttempt -= 1;
  input.ci.jobs.push({ ...job, name });
  assert.ok(evaluateAcceptance(input).failures.some(entry => entry.code === "REQUIRED_JOB_DUPLICATE"));
  input.ci.jobs.pop();
  job.name += " lookalike";
  assert.ok(evaluateAcceptance(input).failures.some(entry => entry.code === "REQUIRED_JOB_MISSING"));
});


test("live acceptance keeps the newest exact candidate admission authoritative", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("const matchingAdmissionRuns = admissionRuns.filter(");
  const end = source.indexOf("const selectedAdmissionRun = selectedAdmissionEvidence?.run", start);
  assert.ok(start >= 0 && end > start, "live Gate must use the success-aware admission selector");
  assert.match(source, /policy\.selectStructuredCandidateAdmissionRun\(matchingAdmissionRuns, admissionIdentity, selectSuccessfulAdmissionAttempt\)/);
  const selectLive = new Function("admissionRuns", "admissionIdentity", "policy", "github", "owner", "repo", "headSha",
    "return (async () => { " + source.slice(start, end) + " return selectedAdmissionEvidence; })();");
  const headSha = "a".repeat(40);
  const baseSha = "b".repeat(40);
  const identity = { prNumber: 1122, headSha, baseSha, headRef: "candidate", baseRef: "main",
    headRepoId: 1460944830, baseRepoId: 1460944830 };
  const makeRun = (id, conclusion, created_at) => ({
    id, event: "pull_request_target", path: ".github/workflows/factory-candidate-admission.yml",
    head_sha: headSha, head_branch: "candidate", repository: { id: 1460944830 },
    run_attempt: 1, status: "completed", conclusion, created_at,
    pull_requests: [{ number: 1122, head: { ref: "candidate", repo: { id: 1460944830 } },
      base: { ref: "main", sha: baseSha, repo: { id: 1460944830 } } }]
  });
  const successful = makeRun(100, "success", "2026-12-05T06:00:00Z");
  const skipped = makeRun(101, "skipped", "2026-12-05T06:10:00Z");
  const failed = makeRun(102, "failure", "2026-12-05T06:20:00Z");
  const makeJobs = (run, conclusion) => REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS.map(required => ({
    name: required.name, run_id: run.id, run_attempt: run.run_attempt, head_sha: headSha,
    status: "completed", conclusion,
    steps: required.steps.map(name => ({ name, status: "completed", conclusion }))
  }));
  const byRun = new Map([[100, makeJobs(successful, "success")], [101, []], [102, makeJobs(failed, "failure")]]);
  const unavailableRuns = new Set();
  const jobLookups = [];
  const github = { rest: { actions: { listJobsForWorkflowRunAttempt: async ({ run_id, attempt_number }) => {
    jobLookups.push({ run_id, attempt_number });
    if (unavailableRuns.has(run_id)) throw new Error("job attempt is no longer available");
    return { data: { jobs: byRun.get(run_id) } };
  } } } };
  const policy = { REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS, matchesTrustedCandidateAdmissionRun,
    matchesTrustedCandidateAdmissionAssociationRun, hasTrustedCandidateAdmissionTopLevelIdentity,
    isNoopSkippedWorkflowRun, selectStructuredCandidateAdmissionRun };
  const selected = await selectLive([successful, skipped], identity, policy, github, "owner", "repo", headSha);
  assert.deepEqual(selected, { run: skipped, jobs: [], identityComplete: true }, "an unmarked skip must not revive old success");
  assert.deepEqual(jobLookups, [{ run_id: skipped.id, attempt_number: skipped.run_attempt }],
    "completed/skipped evidence must fetch exactly that run's jobs once");
  const selectedAfterFailure = await selectLive([successful, failed], identity, policy, github, "owner", "repo", headSha);
  assert.deepEqual(selectedAfterFailure, { run: failed, jobs: [], identityComplete: true }, "a failure must not revive old success");
  assert.equal(jobLookups.some(call => call.run_id === failed.id), false,
    "a completed/failure result must not trigger a jobs API lookup");
  const selectedSuccess = await selectLive([successful], identity, policy, github, "owner", "repo", headSha);
  assert.equal(selectedSuccess.run.id, successful.id);
  assert.deepEqual(jobLookups.filter(call => call.run_id === successful.id),
    [{ run_id: successful.id, attempt_number: successful.run_attempt }],
    "completed/success evidence must fetch exactly that run's jobs once");
  const wrongBase = { ...skipped, pull_requests: [{ ...skipped.pull_requests[0], base: { ...skipped.pull_requests[0].base, sha: "c".repeat(40) } }] };
  const selectedWithWrongBase = await selectLive([successful, wrongBase], identity, policy, github, "owner", "repo", headSha);
  assert.equal(selectedWithWrongBase.run.id, successful.id, "different base SHA cannot replace or borrow evidence");
  const selectedWithoutSuccess = await selectLive([skipped, failed], identity, policy, github, "owner", "repo", headSha);
  assert.equal(selectedWithoutSuccess.run.id, failed.id, "when no verified success exists, retain the newest failure and never fail open");
  const startupFailure = makeRun(103, "startup_failure", "2026-12-05T06:30:00Z");
  byRun.set(startupFailure.id, []);
  const selectedWithStartupFailure = await selectLive([successful, skipped, failed, startupFailure], identity, policy, github, "owner", "repo", headSha);
  assert.equal(selectedWithStartupFailure.run.id, startupFailure.id, "a newer zero-job startup_failure must remain visible as non-success evidence");
  const skippedLookupUnavailable = makeRun(109, "skipped", "2026-12-05T06:35:00Z");
  unavailableRuns.add(skippedLookupUnavailable.id);
  const selectedWithSkippedLookupUnavailable = await selectLive([successful, skippedLookupUnavailable], identity, policy, github, "owner", "repo", headSha);
  assert.deepEqual(selectedWithSkippedLookupUnavailable,
    { run: skippedLookupUnavailable, jobs: [], identityComplete: true },
    "a failed jobs lookup for the newest skipped run must retain verified identity and cannot revive older success");
  const olderUnavailable = makeRun(104, "success", "2026-12-05T06:15:00Z");
  const latestFailure = makeRun(105, "failure", "2026-12-05T06:20:00Z");
  byRun.set(latestFailure.id, makeJobs(latestFailure, "failure"));
  unavailableRuns.add(olderUnavailable.id);
  const selectedAfterOlderLookupFailure = await selectLive([successful, olderUnavailable, latestFailure], identity, policy, github, "owner", "repo", headSha);
  assert.deepEqual(selectedAfterOlderLookupFailure, { run: latestFailure, jobs: [], identityComplete: true }, "older unreadable attempts cannot override the latest failure");
  const selectedWithoutReadableSuccess = await selectLive([olderUnavailable, latestFailure], identity, policy, github, "owner", "repo", headSha);
  assert.equal(selectedWithoutReadableSuccess.run.id, latestFailure.id, "unreadable older success metadata must not replace the latest failure evidence");
  const latestUnavailable = makeRun(106, "failure", "2026-12-05T06:30:00Z");
  unavailableRuns.add(latestUnavailable.id);
  const selectedAfterLatestLookupFailure = await selectLive([successful, latestUnavailable], identity, policy, github, "owner", "repo", headSha);
  assert.equal(selectedAfterLatestLookupFailure.run.id, latestUnavailable.id, "retain newest failure even when jobs are unavailable");
  assert.deepEqual(selectedAfterLatestLookupFailure.jobs, [], "an unavailable newest attempt must not borrow jobs from older attempts");
  const latestUnavailableSuccess = { ...latestUnavailable, conclusion: "success" };
  const selectedWithoutLatestJobs = await selectLive([successful, latestUnavailableSuccess], identity, policy, github, "owner", "repo", headSha);
  assert.deepEqual(selectedWithoutLatestJobs, { run: latestUnavailableSuccess, jobs: [], identityComplete: true },
    "newest success metadata without job evidence must still produce HOLD evidence");
  const duplicatedAssociation = { ...skipped, pull_requests: [...skipped.pull_requests, { ...skipped.pull_requests[0] }] };
  const selectedWithDuplicateAssociation = await selectLive([duplicatedAssociation], identity, policy, github, "owner", "repo", headSha);
  assert.equal(selectedWithDuplicateAssociation, null, "duplicate structured PR associations must not establish live admission identity");

  const cancelled = { ...makeRun(107, "cancelled", "2026-12-05T06:40:00Z"), status: "completed" };
  const selectedWithCancelled = await selectLive([successful, cancelled], identity, policy, github, "owner", "repo", headSha);
  assert.deepEqual(selectedWithCancelled, { run: cancelled, jobs: [], identityComplete: true },
    "a newer cancelled admission must remain authoritative and cannot revive an older success");
  const inProgress = { ...makeRun(108, null, "2026-12-05T06:50:00Z"), status: "in_progress", conclusion: null };
  const lookupsBeforeInProgress = jobLookups.length;
  const selectedWithInProgress = await selectLive([successful, inProgress], identity, policy, github, "owner", "repo", headSha);
  assert.deepEqual(selectedWithInProgress, { run: inProgress, jobs: [], identityComplete: true },
    "a newer in-progress admission must remain authoritative until terminal evidence exists");
  assert.equal(jobLookups.length, lookupsBeforeInProgress,
    "an in-progress result must not trigger a jobs API lookup");

  const conflictingTopLevel = {
    ...makeRun(110, "startup_failure", "2026-12-05T07:00:00Z"),
    head_branch: "unexpected-branch",
    repository: { id: 999999 }
  };
  assert.equal(hasTrustedCandidateAdmissionTopLevelIdentity(conflictingTopLevel, identity), false,
    "conflicting top-level identity must never qualify as trusted evidence");
  const selectedWithConflictingTopLevel = await selectLive(
    [successful, conflictingTopLevel], identity, policy, github, "owner", "repo", headSha
  );
  assert.deepEqual(selectedWithConflictingTopLevel,
    { run: conflictingTopLevel, jobs: [], identityComplete: false },
    "a newer structured-associated attempt with conflicting top-level identity must remain HOLD and block older success");
});


test("Main Merge Audit preserves legacy PR-event E2E only when the recorded historical gate allowed it", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const legacyFactoryPR = [706, 710].includes(prNumber);");
  const end = source.indexOf("const migrationOnly =", start);
  assert.ok(start >= 0 && end > start, "expected historical legacy evidence classifier");
  const classify = new Function("prNumber", "historicalGate",
    source.slice(start, end) +
    "return { legacyFactoryPR, historicalPullRequestFactoryEvidenceAllowed };");
  const oldGate = "const pullRequestE2EEligible = [706, 710].includes(prNumber)";
  const dispatchOnlyGate = "Privileged Factory PR #";
  assert.deepEqual(classify(706, oldGate), {
    legacyFactoryPR: true, historicalPullRequestFactoryEvidenceAllowed: true
  });
  assert.deepEqual(classify(710, oldGate), {
    legacyFactoryPR: true, historicalPullRequestFactoryEvidenceAllowed: true
  });
  assert.deepEqual(classify(706, dispatchOnlyGate), {
    legacyFactoryPR: true, historicalPullRequestFactoryEvidenceAllowed: false
  });
  assert.deepEqual(classify(998, oldGate), {
    legacyFactoryPR: false, historicalPullRequestFactoryEvidenceAllowed: false
  });
  assert.match(source, /if \(sameRepoOwner && historicalPullRequestFactoryEvidenceAllowed\)/);
});


test("post-merge audit mirrors strict deployed trusted-admission identity policy", async () => {
  const { readFile } = await import("node:fs/promises");
  const audit = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");

  assert.match(audit, /matchesTrustedCandidateAdmissionAssociationRun/);
  assert.match(audit, /hasTrustedCandidateAdmissionTopLevelIdentity/);
  assert.match(audit, /selectStructuredCandidateAdmissionRun\(admissionRuns, admissionIdentity/);
  assert.match(audit, /const strictAdmissionAudit = historicalGate\?\.includes\('matchesTrustedCandidateAdmissionAssociationRun'\)/);
  assert.match(audit, /identityComplete: selectedAdmissionAttempt\?\.identityComplete !== false/);
  assert.match(audit, /candidateAdmission\.identityComplete === false/);
  assert.match(audit, /TRUSTED_ADMISSION_IDENTITY_INCOMPLETE/);
  assert.match(audit, /: await selectCandidateAdmissionRun\(admissionRuns, admissionIdentity/);
  assert.match(audit, /const orderedRuns = \[\.\.\.matchingRuns\]\.sort/);
});

test("strict merge audit ignores only complete all-skipped Admission no-op runs", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const selectStrictAdmissionAttempt = async matchingRuns =>");
  const end = source.indexOf("const selectedAdmissionAttempt =", start);
  assert.ok(start >= 0 && end > start, "strict historical selector must be independently testable");
  const identity = { headRef: "candidate", baseRepoId: 1460944830 };
  const workflow = { path: ".github/workflows/factory-candidate-admission.yml" };
  const makeRun = (id, created_at, conclusion = "success", overrides = {}) => ({
    id, created_at, run_attempt: 1, status: "completed", conclusion,
    head_branch: "candidate", repository: { id: 1460944830 }, ...overrides
  });
  const noOp = makeRun(3, "2026-12-02T03:00:00Z", "skipped");
  const success = makeRun(2, "2026-12-02T02:00:00Z", "success");
  const partialSkip = makeRun(4, "2026-12-02T04:00:00Z", "skipped");
  const unreadable = makeRun(5, "2026-12-02T05:00:00Z", "skipped");
  const conflictingIdentity = makeRun(6, "2026-12-02T06:00:00Z", "skipped", {
    repository: { id: 999999 }
  });
  const jobsByRun = new Map([
    [noOp.id, [{ status: "completed", conclusion: "skipped" }]],
    [success.id, [{ status: "completed", conclusion: "success" }]],
    [partialSkip.id, [
      { status: "completed", conclusion: "skipped" },
      { status: "completed", conclusion: "failure" }
    ]],
    [conflictingIdentity.id, [{ status: "completed", conclusion: "skipped" }]]
  ]);
  const unreadableRuns = new Set([unreadable.id]);
  const calls = [];
  const github = { rest: { actions: { listJobsForWorkflowRunAttempt: async ({ run_id }) => {
    if (unreadableRuns.has(run_id)) throw new Error("jobs API unavailable");
    return { data: { jobs: jobsByRun.get(run_id) || [] } };
  } } } };
  const selectPreMergeAttempt = async ({ admissionRuns }) => {
    const run = admissionRuns[0];
    calls.push(run.id);
    return { runId: run.id, runAttempt: run.run_attempt, headSha: "a".repeat(40),
      status: "completed", conclusion: run.id === partialSkip.id ? "failure" : run.conclusion,
      completedAt: "2026-12-02T02:30:00Z", jobs: [] };
  };
  const buildSelector = new Function("github", "owner", "repo", "admissionWorkflow",
    "admissionIdentity", "headSha", "REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS",
    "hasTrustedCandidateAdmissionTopLevelIdentity", "isNoopSkippedWorkflowRun",
    "selectPreMergeAttempt", "core",
    source.slice(start, end) + "return selectStrictAdmissionAttempt;");
  const select = buildSelector(github, "owner", "repo", workflow, identity, "a".repeat(40),
    REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS, hasTrustedCandidateAdmissionTopLevelIdentity,
    isNoopSkippedWorkflowRun, selectPreMergeAttempt, { warning() {} });

  const afterNoop = await select([noOp, success]);
  assert.equal(afterNoop.runId, success.id,
    "a fully skipped metadata-only run must not mask the earlier valid admission");
  assert.deepEqual(calls, [success.id]);

  calls.length = 0;
  const afterPartialSkip = await select([partialSkip, success]);
  assert.equal(afterPartialSkip.runId, partialSkip.id,
    "a partially skipped/failed run is not a no-op and remains authoritative");
  assert.equal(afterPartialSkip.conclusion, "failure");
  assert.deepEqual(calls, [partialSkip.id], "do not fall back to older success after a real failure");

  calls.length = 0;
  const afterUnreadable = await select([unreadable, success]);
  assert.equal(afterUnreadable.runId, unreadable.id);
  assert.equal(afterUnreadable.status, "attempt_unreadable");
  assert.deepEqual(calls, [], "unreadable jobs evidence must not fall back to older success");

  calls.length = 0;
  const afterIdentityConflict = await select([conflictingIdentity, success]);
  assert.equal(afterIdentityConflict.runId, conflictingIdentity.id);
  assert.equal(afterIdentityConflict.identityComplete, false,
    "identity conflicts remain HOLD even when the workflow appears all-skipped");
  assert.deepEqual(calls, [conflictingIdentity.id]);
});


test("merge audit keeps the newest failed pre-merge run authoritative over an older success", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/main-merge-audit.yml", import.meta.url), "utf8");
  const start = source.indexOf("const selectPreMergeAttempt =");
  const end = source.indexOf("const mergeSha =", start);
  assert.ok(start >= 0 && end > start);
  const head = "a".repeat(40);
  const older = { id: 42, head_sha: head, head_branch: "candidate", event: "pull_request",
    path: ".github/workflows/ci.yml", run_attempt: 1,
    pull_requests: [{ number: 1000, head: { ref: "candidate", repo: { id: 42 } },
      base: { ref: "main", repo: { id: 42 } } }] };
  const newer = { ...older, id: 43, created_at: "2026-12-03T03:00:00Z" };
  const workflowRuns = [newer, older];
  const job = (runId, conclusion) => ({ name: "quality", run_id: runId, run_attempt: 1,
    head_sha: head, status: "completed", conclusion, completed_at: "2026-12-02T03:30:00Z", steps: [] });
  const github = {
    rest: {
      actions: {
        listWorkflowRuns: async () => ({ data: { workflow_runs: workflowRuns } }),
        listJobsForWorkflowRunAttempt: async ({ run_id }) => ({ data: {
          jobs: [job(run_id, run_id === newer.id ? "failure" : "success")]
        } }),
      },
    },
    request: async (_, { run_id }) => ({ data: {
      id: run_id, head_sha: head, path: ".github/workflows/ci.yml", event: "pull_request",
      run_attempt: 1, status: "completed", conclusion: run_id === newer.id ? "failure" : "success",
      run_started_at: run_id === newer.id ? "2026-12-02T03:00:00Z" : "2026-12-02T02:00:00Z",
      updated_at: run_id === newer.id ? "2026-12-02T03:40:00Z" : "2026-12-02T02:30:00Z",
    } }),
  };
  const select = new Function("github", "owner", "repo", "pr", "evidenceCutoff",
    "matchesRequiredJobName", "matchesPullRequestRun", "isMetadataOnlyCiRun",
    "normalizeWorkflowPath", "core", source.slice(start, end) + "return selectPreMergeAttempt;")(
      github, "owner", "repo",
      { number: 1000, head: { sha: head, ref: "candidate", repo: { id: 42 } },
        base: { ref: "main", repo: { id: 42 } } },
      Date.parse("2026-12-02T04:00:00Z"),
      (expected, actual) => expected === actual,
      () => true, () => false, value => value, { warning() {} });
  const result = await select({ workflow: { id: 7 }, workflowPath: ".github/workflows/ci.yml",
    event: "pull_request", headSha: head, headBranch: "candidate", requiredJobNames: ["quality"] });
  assert.equal(result.runId, newer.id);
  assert.equal(result.conclusion, "failure");

  // A retry is another attempt of the same workflow run, not a new run.
  // Attempt 2 started before merge and failed, so attempt 1 SUCCESS must not be revived.
  const retriedRun = { ...older, id: 44, run_attempt: 2, created_at: "2026-12-02T02:00:00Z" };
  const retryGithub = {
    rest: {
      actions: {
        listWorkflowRuns: async () => ({ data: { workflow_runs: [retriedRun] } }),
        listJobsForWorkflowRunAttempt: async ({ run_id, attempt_number }) => ({ data: {
          jobs: [{
            name: "quality", run_id, run_attempt: attempt_number, head_sha: head,
            status: "completed", conclusion: attempt_number === 1 ? "success" : "failure",
            completed_at: attempt_number === 1 ? "2026-12-02T02:30:00Z" : "2026-12-02T03:40:00Z",
            steps: []
          }]
        } })
      }
    },
    request: async (_, { run_id, attempt_number }) => ({ data: {
      id: run_id, head_sha: head, path: ".github/workflows/ci.yml", event: "pull_request",
      run_attempt: attempt_number, status: "completed",
      conclusion: attempt_number === 1 ? "success" : "failure",
      run_started_at: attempt_number === 1 ? "2026-12-02T02:00:00Z" : "2026-12-02T03:00:00Z",
      updated_at: attempt_number === 1 ? "2026-12-02T02:30:00Z" : "2026-12-02T03:40:00Z"
    } })
  };
  const retrySelect = new Function("github", "owner", "repo", "pr", "evidenceCutoff",
    "matchesRequiredJobName", "matchesPullRequestRun", "isMetadataOnlyCiRun",
    "normalizeWorkflowPath", "core", source.slice(start, end) + "return selectPreMergeAttempt;")(
      retryGithub, "owner", "repo",
      { number: 1000, head: { sha: head, ref: "candidate", repo: { id: 42 } },
        base: { ref: "main", repo: { id: 42 } } },
      Date.parse("2026-12-02T04:00:00Z"),
      (expected, actual) => expected === actual,
      () => true, () => false, value => value, { warning() {} });
  const retryResult = await retrySelect({ workflow: { id: 7 }, workflowPath: ".github/workflows/ci.yml",
    event: "pull_request", headSha: head, headBranch: "candidate", requiredJobNames: ["quality"] });
  assert.equal(retryResult.runId, retriedRun.id);
  assert.equal(retryResult.runAttempt, 2);
  assert.equal(retryResult.conclusion, "failure");
});
