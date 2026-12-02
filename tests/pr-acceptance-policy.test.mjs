import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { evaluateAcceptance, REQUIRED_CI_JOBS, matchesPullRequestRun, isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
const acceptanceWorkflow = readFileSync(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
test("acceptance gate ignores metadata-only edits but still rechecks base retargets", () => {
  assert.ok(acceptanceWorkflow.includes("github.event.changes.base.ref.from != null"));
  assert.ok(acceptanceWorkflow.includes("!startsWith(github.event.workflow_run.display_title, 'CI metadata-only — ')"));
});

const sha = "a".repeat(40);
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
test("accepts three successful required CI jobs from one exact CI run and attempt", () => {
  assert.equal(evaluateAcceptance(valid()).accepted, true);
});

const factoryStepNames = [
  "Verify local Factory source syntax",
  "Exercise desktop one-click Windows supervisor harness",
  "Run local Factory queue, adapter, worker and process-tree tests",
  "Execute one real SQLite-backed local queue task and reopen evidence",
  "Execute one real Ollama-to-sandbox agent task and reopen evidence",
  "Provision Ollama and qwen3:8b model"
];
function validFactory(overrides = {}) {
  const runId = 54321, runAttempt = 4;
  return {
    applicable: true, workflowId: 765,
    workflowPath: ".github/workflows/factory-local-loop-windows-validation.yml",
    event: "workflow_dispatch", dispatchTargetVerified: true, trustedWorkflowSha: "c".repeat(40),
    runId, runAttempt, headSha: sha, status: "completed", conclusion: "success",
    jobs: [
      { name: "Linux local queue, worker and SQLite read-back",
        runId, runAttempt, headSha: "c".repeat(40), status: "completed", conclusion: "success",
        steps: [factoryStepNames[0], factoryStepNames[2], factoryStepNames[3]].map(name => ({ name, status: "completed", conclusion: "success" })) },
      { name: "Trusted main Coordinator smoke — no candidate checkout",
        runId, runAttempt, headSha: "c".repeat(40), status: "completed", conclusion: "success",
        steps: [{ name: "Verify cross-executor lease fencing against the live Factory control plane", status: "completed", conclusion: "success" }] },
      { name: "Windows desktop supervisor and Ollama validation",
        runId, runAttempt, headSha: "c".repeat(40), status: "completed", conclusion: "success",
        steps: [factoryStepNames[1], factoryStepNames[4], factoryStepNames[5]].map(name => ({ name, status: "completed", conclusion: "success" })) },
    ],
    ...overrides,
  };
}
test("accepts Factory Windows E2E only from the exact successful workflow run and attempt", () => {
  assert.equal(evaluateAcceptance(valid({ factory: validFactory() })).accepted, true);
});
test("rejects PR-triggered Factory evidence without an artifact-bound trusted-main Coordinator smoke", () => {
  const factory = validFactory({ event: "pull_request", dispatchTargetVerified: false });
  const result = evaluateAcceptance(valid({ factory }));
  assert.ok(result.failures.some(x => x.code === "FACTORY_TRUSTED_DISPATCH_MISSING"));
});

test("rejects missing, skipped, wrong-run or wrong-main-revision trusted Coordinator evidence", () => {
  const missing = validFactory({ jobs: validFactory().jobs.filter(job => job.name !== "Trusted main Coordinator smoke — no candidate checkout") });
  assert.ok(evaluateAcceptance(valid({ factory: missing })).failures.some(x => x.code === "FACTORY_TRUSTED_JOB_MISSING"));
  const skipped = validFactory(); skipped.jobs[1].steps[0].conclusion = "skipped";
  assert.ok(evaluateAcceptance(valid({ factory: skipped })).failures.some(x => x.code === "FACTORY_TRUSTED_STEP_NOT_SUCCESS"));
  const wrongRun = validFactory(); wrongRun.jobs[1].runId += 1;
  assert.ok(evaluateAcceptance(valid({ factory: wrongRun })).failures.some(x => x.code === "FACTORY_TRUSTED_JOB_NOT_SUCCESS"));
  const wrongMain = validFactory(); wrongMain.jobs[1].headSha = "d".repeat(40);
  assert.ok(evaluateAcceptance(valid({ factory: wrongMain })).failures.some(x => x.code === "FACTORY_TRUSTED_JOB_NOT_SUCCESS"));
});

test("rejects queued, failed and skipped Factory Windows E2E evidence", () => {
  const cases = [
    validFactory({ status: "queued", conclusion: null,
      jobs: [{ name: "Linux local queue, worker and SQLite read-back", runId: 54321,
        runAttempt: 4, status: "queued", conclusion: null }] }),
    validFactory({ status: "completed", conclusion: "failure",
      jobs: [{ name: "Linux local queue, worker and SQLite read-back", runId: 54321,
        runAttempt: 4, status: "completed", conclusion: "failure" }] }),
    validFactory({ jobs: [{ name: "Linux local queue, worker and SQLite read-back", runId: 54321,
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

test("PR acceptance subscribes to Factory Windows E2E completion and evaluates its exact run", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /Factory Local Loop Windows Validation/);
  assert.match(source, /policy\.isFactoryE2EApplicable\(changedFiles,\s*pr\.changed_files\)/);
  assert.doesNotMatch(source, /factoryApplicable = \[706, 710\]\.includes\(prNumber\)/);
  assert.match(source, /factory-local-loop-windows-validation\.yml/);
  assert.match(source, /factory\.jobs = factoryJobsResponse\.data\.jobs\.map/);
  assert.match(source, /headSha: job\.head_sha, status: job\.status, conclusion: job\.conclusion,\s*steps: Array\.isArray\(job\.steps\)/);
  const localWorkflow = await readFile(new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url), "utf8");
  assert.match(localWorkflow, /detect-factory-scope:/);
  assert.match(source, /GET \/repos\/\{owner\}\/\{repo\}\/compare\/\{basehead\}/);
  assert.match(source, /comparison\.base_commit\?\.sha === pr\.base\.sha/);
  assert.doesNotMatch(source, /comparison\.head_commit/);
  assert.match(source, /currentPrAfterCompare\.data\.head\?\.sha === headSha/);
  assert.match(localWorkflow, /GET \/repos\/\{owner\}\/\{repo\}\/compare\/\{basehead\}/);
  assert.match(localWorkflow, /comparison\.base_commit\?\.sha === baseSha/);
  assert.doesNotMatch(localWorkflow, /comparison\.head_commit/);
  assert.match(localWorkflow, /currentPullResponse\.data\.head\?\.sha === headSha/);
  assert.match(localWorkflow, /needs\.detect-factory-scope\.outputs\.applicable/);
  const windowsJob = localWorkflow.match(/windows-local-loop-validation:[\s\S]*?(?=\n  [a-zA-Z0-9_-]+:|$)/)?.[0] || "";
  const windowsJobIf = windowsJob.match(/^    if:\s*(.+)$/m)?.[1] || "";
  assert.match(windowsJobIf, /^\$\{\{\s*!cancelled\(\)/);
  assert.match(windowsJobIf, /needs\.detect-factory-scope\.outputs\.applicable == 'true'/);
  assert.match(windowsJobIf, /needs\.detect-factory-scope\.outputs\.trusted_runner == 'true'/);
  const linuxJob = localWorkflow.match(/linux-local-loop-regression:[\s\S]*?(?=\n  [a-zA-Z0-9_-]+:|$)/)?.[0] || "";
  assert.match(linuxJob, /runs-on: ubuntu-latest/);
  assert.match(linuxJob, /id: local_regression/);
  assert.match(linuxJob, /id: sqlite_readback/);
  assert.match(linuxJob, /node scripts\/factory-local-loop-sqlite-smoke\.mjs/);
  assert.doesNotMatch(windowsJob, /local_regression|sqlite_readback/);
  const summaryJob = localWorkflow.match(/factory-e2e-acceptance-summary:[\s\S]*?(?=\n  [a-zA-Z0-9_-]+:|$)/)?.[0] || "";
  assert.match(summaryJob, /needs: \[linux-local-loop-regression, windows-local-loop-validation\]/);
  for (const name of factoryStepNames) assert.ok(summaryJob.includes("- name: " + name), name);

  const detectJob = localWorkflow.match(/detect-factory-scope:[\s\S]*?(?=\n  factory-untrusted-pr-block:)/)?.[0] || "";
  assert.match(detectJob, /if: github\.event_name == 'pull_request_target'/);
  assert.doesNotMatch(detectJob, /pull_request\.user\.login == github\.repository_owner/);
  assert.match(detectJob, /core\.setOutput\('trusted_runner', String\(trustedRunner\)\)/);
  assert.match(localWorkflow, /factory-untrusted-pr-block:/);
  assert.match(localWorkflow, /needs\.detect-factory-scope\.outputs\.trusted_runner != 'true'/);
  assert.match(localWorkflow, /Factory E2E is required for this PR's changed paths/);
  assert.doesNotMatch(localWorkflow, /pull_request\.number\s*==\s*(706|710)/);
  for (const name of factoryStepNames) assert.ok(localWorkflow.includes("- name: " + name), name);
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
  assert.match(source, /eligible\.sort\(\(a, b\) => b\.completedAt - a\.completedAt\)/);
  assert.match(source, /if \(eligible\.length\) return eligible\[0\]\.summary/);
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
  assert.match(source, /DISMISSED reviews are conservatively treated as non-approvals/);
});

test("acceptance HOLD does not automatically convert a Ready PR to Draft", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.doesNotMatch(source, /convertPullRequestToDraft/);
  assert.match(source, /merge-hold/);
});

test("matches a PR workflow run by authoritative top-level SHA when nested PR SHA is stale", () => {
  const currentSha = "a".repeat(40);
  const staleNestedSha = "b".repeat(40);
  const pull = {
    number: 706,
    head: { sha: currentSha, ref: "codex/factory-p0-local-loop-682" },
    base: { ref: "main" },
  };
  const run = {
    event: "pull_request",
    head_sha: currentSha,
    head_branch: pull.head.ref,
    pull_requests: [{
      number: pull.number,
      head: { sha: staleNestedSha, ref: pull.head.ref },
      base: { ref: pull.base.ref },
    }],
  };
  assert.equal(matchesPullRequestRun(run, pull), true);
  assert.equal(matchesPullRequestRun({ ...run, head_sha: staleNestedSha }, pull), false);
  assert.equal(matchesPullRequestRun({
    ...run,
    pull_requests: [{ ...run.pull_requests[0], number: 999 }],
  }, pull), false);
});


test("Factory E2E applicability is derived from changed Factory files, not hard-coded PR numbers", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const factoryChanges = [
    { filename: "lib/agent-factory-local-queue.mjs" },
    { filename: "tests/agent-factory-local-queue.test.mjs" },
    { filename: "scripts/factory-local.mjs" },
    { filename: ".github/workflows/factory-local-loop-windows-validation.yml" },
    { filename: "supabase/functions/factory-coordinator/index.ts" },
    { filename: "supabase/migrations/20261128071000_factory_task_state_fenced_replay.sql" },
    { filename: "tests/agent-patch-validation.test.mjs" },
    { filename: "lib/agent-task-queue.mjs" },
    { filename: "lib/agent-path-safety.mjs" },
    { filename: "scripts/generate-agent-plan.mjs" },
    { filename: "scripts/publish-agent-patch.mjs" },
    { filename: "tests/agent-task-validation.test.mjs" },
    { filename: "lib/github-api-client.mjs" },
    { filename: "docs/FACTORY_LOCAL_LOOP_1_0.md" },
    { filename: "lib/ollama-generate-stream.mjs" },
    { filename: "lib/agent-factory-local-publisher.mjs", previous_filename: "lib/agent-factory-local-publisher-old.mjs" },
  ];
  assert.equal(isFactoryE2EApplicable(factoryChanges), true);
  assert.equal(isFactoryE2EApplicable([{ filename: "README.md" }]), false);
  assert.equal(isFactoryE2EApplicable([
    { filename: ".github/workflows/pr-acceptance.yml" },
    { filename: "scripts/pr-acceptance-policy.cjs" },
    { filename: "tests/pr-acceptance-policy.test.mjs" },
  ]), false);
  assert.equal(isFactoryE2EApplicable([{ filename: "docs/ops/factory-runbook.md" }]), false);
});


test("Factory E2E applicability covers the exact runtime and workflow paths changed by PR #789", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const pr789FactoryFiles = [
    ".github/workflows/factory-exact-head-linux-regression.yml",
    ".github/workflows/factory-local-loop-windows-validation.yml",
    "lib/agent-factory-local-adapter.mjs",
    "lib/agent-factory-local-queue.mjs",
    "lib/agent-factory-local-run-summary.mjs",
    "lib/agent-factory-local-worker.mjs",
    "lib/agent-patch-validation.mjs",
    "lib/ollama-generate-stream.mjs",
    "lib/ollama-patch-batches.mjs",
    "scripts/factory-local.mjs",
    "scripts/windows/Test-FactoryWorker.ps1",
    "tests/agent-factory-local-adapter.test.mjs",
    "tests/agent-factory-local-cli.test.mjs",
    "tests/agent-factory-local-issue-intake.test.mjs",
    "tests/agent-factory-local-queue.test.mjs",
    "tests/agent-factory-local-worker.test.mjs",
    "tests/agent-patch-control-plane-script-allowlist.test.mjs",
    "tests/agent-patch-validation.test.mjs",
    "tests/factory-local-loop-workflow-policy.test.mjs",
    "tests/ollama-generate-stream.test.mjs",
    "tests/ollama-patch-batches.test.mjs",
  ];
  for (const filename of pr789FactoryFiles) {
    assert.equal(isFactoryE2EApplicable([{ filename }]), true, filename);
  }
  for (const filename of [
    "docs/ops/factory-global-system-breaker-contract.md",
    "README.md",
    "docs/ops/factory-runbook.md",
  ]) {
    assert.equal(isFactoryE2EApplicable([{ filename }]), false, filename);
  }
});


test("Factory applicability fails closed when the changed-file list is incomplete or capped", () => {
  const factoryFile = { filename: "lib/agent-factory-local-queue.mjs" };
  const ordinaryFile = { filename: "README.md" };
  assert.equal(isFactoryE2EApplicable([ordinaryFile], 1), false);
  assert.equal(isFactoryE2EApplicable([factoryFile], 1), true);
  assert.equal(isFactoryE2EApplicable([ordinaryFile], 2), true,
    "a count mismatch means the API file list is incomplete and cannot prove non-applicability");
  assert.equal(isFactoryE2EApplicable([ordinaryFile], null), false);
  assert.equal(isFactoryE2EApplicable(Array.from({ length: 3000 }, () => ordinaryFile), 3000), true,
    "the API's maximum page inventory must be treated as potentially truncated");
  assert.equal(isFactoryE2EApplicable([ordinaryFile], "unknown"), true,
    "an invalid expected count must fail closed");
});

test("Factory applicability fails closed when changed-file inventory is missing or malformed", () => {
  for (const invalidInventory of [undefined, null, {}, "README.md"]) {
    assert.equal(isFactoryE2EApplicable(invalidInventory), true,
      "missing or malformed changed-file inventory must require Factory E2E");
  }
  for (const invalidEntry of [
    null,
    {},
    { filename: "" },
    { filename: "README.md", previous_filename: "" },
    { filename: "README.md", status: "renamed" },
  ]) {
    assert.equal(isFactoryE2EApplicable([invalidEntry], 1), true,
      "a malformed entry must require Factory E2E even when the inventory count matches");
  }
});


test("accepts Factory dispatch evidence only when a trusted artifact binds PR, SHA, run and attempt", () => {
  const { matchesFactoryDispatchArtifact } = require("../scripts/pr-acceptance-policy.cjs");
  const run = {
    id: 54321, run_attempt: 4, event: "workflow_dispatch",
    path: ".github/workflows/factory-local-loop-windows-validation.yml",
    head_branch: "main", status: "completed", conclusion: "success",
  };
  const artifact = {
    name: "factory-dispatch-target-945-" + sha + "-54321-4",
    expired: false,
  };
  assert.equal(matchesFactoryDispatchArtifact(artifact, run, 945, sha), true);
  assert.equal(matchesFactoryDispatchArtifact({ ...artifact, expired: true }, run, 945, sha), false);
  assert.equal(matchesFactoryDispatchArtifact({ ...artifact, name: artifact.name.replace("-945-", "-946-") }, run, 945, sha), false);
  assert.equal(matchesFactoryDispatchArtifact({ ...artifact, name: artifact.name.replace(sha, "b".repeat(40)) }, run, 945, sha), false);
  assert.equal(matchesFactoryDispatchArtifact(artifact, { ...run, event: "pull_request" }, 945, sha), false);
  assert.equal(matchesFactoryDispatchArtifact(artifact, { ...run, head_branch: "attacker" }, 945, sha), false);
  assert.equal(matchesFactoryDispatchArtifact(artifact, { ...run, conclusion: "failure" }, 945, sha), true, "identity binding remains valid so the acceptance policy can report the failed conclusion as HOLD");
  assert.equal(matchesFactoryDispatchArtifact(artifact, { ...run, path: ".github/workflows/untrusted.yml" }, 945, sha), false);
});

test("accepts dispatch Factory job evidence only when the exact target artifact was verified", () => {
  const dispatchFactory = validFactory({
    event: "workflow_dispatch",
    dispatchTargetVerified: true,
    jobs: validFactory().jobs,
  });
  assert.equal(evaluateAcceptance(valid({ factory: dispatchFactory })).accepted, true);
  const unverified = validFactory({ event: "workflow_dispatch", dispatchTargetVerified: false });
  assert.ok(evaluateAcceptance(valid({ factory: unverified })).failures.some(x => x.code === "FACTORY_RUN_IDENTITY_INVALID"));
});


test("trusted PR Acceptance Gate discovers and binds Factory workflow_dispatch artifacts to the current PR HEAD", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /listWorkflowRunArtifacts/);
  assert.match(source, /matchesFactoryDispatchArtifact/);
  assert.match(source, /event: 'workflow_dispatch'/);
  assert.match(source, /dispatchTargetVerified/);
  assert.match(source, /factory-dispatch-target-/);
  assert.ok(source.includes(String.raw`const match = /^factory-dispatch-target-(\d+)-([a-f0-9]{40})-(\d+)-(\d+)$/`),
    "dispatch artifact parser must bind numeric PR, run and attempt identifiers plus the exact SHA");
});

test("rejects successful echo summary when actual Factory producer evidence is missing or skipped", () => {
  for (const mutate of [
    f => { f.jobs = f.jobs.slice(0, 2); },
    f => { f.jobs[2].steps[1].conclusion = "skipped"; },
    f => { f.jobs[2].steps.pop(); },
    f => { f.jobs[2].steps[0].conclusion = "failure"; },
    f => { f.jobs[2].runAttempt++; },
    f => { f.jobs[2].headSha = "d".repeat(40); },
    f => { f.jobs.push({...f.jobs[2]}); },
    f => { f.jobs[2].steps.push({...f.jobs[2].steps[1]}); },
  ]) {
    const factory = validFactory();
    mutate(factory);
    const result = evaluateAcceptance(valid({factory}));
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(f => f.code.startsWith("FACTORY_PRODUCER_")));
  }
});

test("Factory applicability requires E2E for malformed individual changed-file entries", () => {
  for (const [entry, expected] of [
    [null, true], [{}, true], [{ filename: "" }, true],
    [{ filename: "   " }, true], [{ filename: "README.md", status: "renamed" }, true],
    [{ filename: "README.md", previous_filename: null }, true],
    [{ filename: "README.md" }, false],
    [{ filename: "README.md", status: "renamed", previous_filename: "lib/agent-factory-local-queue.mjs" }, true],
    [{ filename: "lib/agent-factory-local-queue.mjs" }, true],
    ["", true], ["README.md", false],
  ]) {
    assert.equal(isFactoryE2EApplicable([entry], 1), expected, JSON.stringify(entry));
  }
  assert.equal(isFactoryE2EApplicable(Array(1), 1), true);
});


test("accepts the exact Linux alias for the portable quality gate without weakening run identity", () => {
  const input = valid();
  input.ci.jobs[1].name = "Linux hosted quality gates — tests, types, lint, audit and production build";
  assert.equal(evaluateAcceptance(input).accepted, true);
  const wrongRun = valid();
  wrongRun.ci.jobs[1].name = "Linux hosted quality gates — tests, types, lint, audit and production build";
  wrongRun.ci.jobs[1].runId += 1;
  assert.ok(evaluateAcceptance(wrongRun).failures.some(failure => failure.code === "REQUIRED_JOB_NOT_SUCCESS"));
  const duplicate = valid();
  duplicate.ci.jobs.push({ ...duplicate.ci.jobs[1], name: "Linux hosted quality gates — tests, types, lint, audit and production build" });
  assert.ok(evaluateAcceptance(duplicate).failures.some(failure => failure.code === "REQUIRED_JOB_DUPLICATE"));
});

test("pending CI defers only absent downstream jobs and never becomes PASS", () => {
  for (const status of ["queued", "pending", "in_progress", "waiting", "requested"]) {
    const input = valid();
    input.ci.status = status;
    input.ci.conclusion = null;
    input.ci.jobs = [input.ci.jobs[0]];
    const result = evaluateAcceptance(input);
    assert.equal(result.accepted, false);
    assert.ok(result.failures.some(failure => failure.code === "CI_NOT_SUCCESS"));
    assert.equal(result.failures.some(failure => failure.code === "REQUIRED_JOB_MISSING"), false);
    assert.deepEqual(result.deferredJobs, REQUIRED_CI_JOBS.slice(1));
  }
});


test("Factory E2E applicability includes neural decision, write policy and generated-test contract paths", () => {
  const factoryPaths = [
    "lib/agent-neural-decision.mjs",
    "lib/agent-write-policy.mjs",
    "lib/agent-generated-test-contract.mjs",
    "tests/agent-neural-decision.test.mjs",
    "tests/agent-write-policy.test.mjs",
    "tests/agent-generated-test-contract.test.mjs",
  ];
  for (const filename of factoryPaths) {
    assert.equal(isFactoryE2EApplicable([{ filename }], 1), true, filename);
  }
  for (const filename of ["README.md", "docs/ops/factory-runbook.md"]) {
    assert.equal(isFactoryE2EApplicable([{ filename }], 1), false, filename);
  }
});


test("incomplete immutable inventory cannot exempt a one-file Factory PR", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /const factoryApplicable = !inventoryComplete \|\| !inventoryStable \|\|\s*policy\.isFactoryE2EApplicable\(changedFiles, pr\.changed_files\)/);
  const invalidInventorySentinel = [{ filename: "__incomplete_immutable_changed_file_inventory__" }];
  assert.equal(isFactoryE2EApplicable(invalidInventorySentinel, 1), false,
    "the sentinel alone is not sufficient evidence; the workflow-level completeness guard must force E2E");
  const inventoryComplete = false;
  const inventoryStable = false;
  assert.equal(!inventoryComplete || !inventoryStable ||
    isFactoryE2EApplicable(invalidInventorySentinel, 1), true);
});

test("malformed Preflight and Factory job entries fail closed without throwing", () => {
  const preflight = valid({
    preflight: {
      applicable: true, workflowId: 654,
      workflowPath: ".github/workflows/agent-task-preflight.yml",
      event: "pull_request", runId: 456, runAttempt: 3, headSha: sha,
      status: "completed", conclusion: "success", jobs: [null]
    }
  });
  const preflightResult = evaluateAcceptance(preflight);
  assert.equal(preflightResult.accepted, false);
  assert.ok(preflightResult.failures.some(failure => failure.code === "PREFLIGHT_JOB_MISSING"));

  const factory = validFactory({ jobs: [null] });
  const factoryResult = evaluateAcceptance(valid({ factory }));
  assert.equal(factoryResult.accepted, false);
  for (const code of ["FACTORY_JOB_MISSING", "FACTORY_PRODUCER_MISSING", "FACTORY_TRUSTED_JOB_MISSING"]) {
    assert.ok(factoryResult.failures.some(failure => failure.code === code), code);
  }
});


test("keeps an in-progress exact-head Preflight on HOLD until its required job is terminal", () => {
  const input = valid({ preflight: {
    applicable: true, workflowId: 654, workflowPath: ".github/workflows/agent-task-preflight.yml",
    event: "pull_request", runId: 456, runAttempt: 3, headSha: sha,
    status: "in_progress", conclusion: null,
    jobs: [{ name: "Linux offline scratch fixture validation", runId: 456, runAttempt: 3,
      status: "in_progress", conclusion: null }]
  }});
  const result = evaluateAcceptance(input);
  assert.equal(result.accepted, false);
  assert.ok(result.failures.some(failure => failure.code === "PREFLIGHT_NOT_SUCCESS"));
});

test("does not treat PR-skipped Ollama integration placeholder as required CI evidence", () => {
  const input = valid();
  const placeholder = {
    name: "Windows Ollama and local execution integration",
    runId: 12345, runAttempt: 2, status: "completed", conclusion: "success",
    steps: [
      { name: "Verify Windows Runner, Docker and Ollama", status: "completed", conclusion: "skipped" },
      { name: "Verify bounded local Ollama inference", status: "completed", conclusion: "skipped" }
    ]
  };
  input.ci.jobs.push(placeholder);
  assert.equal(REQUIRED_CI_JOBS.includes(placeholder.name), false);
  assert.equal(evaluateAcceptance(input).accepted, true,
    "A successful wrapper job with skipped Ollama steps must not count as integration evidence.");
});
