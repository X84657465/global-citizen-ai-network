import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { evaluateAcceptance, REQUIRED_CI_JOBS, matchesPullRequestRun, isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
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
test("accepts four successful required jobs from one exact CI run and attempt", () => {
  assert.equal(evaluateAcceptance(valid()).accepted, true);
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

test("malformed CI job entries fail closed as missing evidence instead of throwing", () => {
  const input = valid();
  input.ci.jobs[1] = null;
  const result = evaluateAcceptance(input);
  assert.equal(result.accepted, false);
  assert.ok(result.failures.some(failure => failure.code === "REQUIRED_JOB_MISSING"));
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

const factoryStepNames = [
  "Verify local Factory source syntax",
  "Exercise desktop one-click Windows supervisor harness",
  "Verify cross-executor lease fencing against the live Factory control plane",
  "Run local Factory queue, adapter, worker and process-tree tests",
  "Execute one real SQLite-backed local queue task and reopen evidence",
  "Execute one real Ollama-to-sandbox agent task and reopen evidence"
];
function validFactory(overrides = {}) {
  const runId = 54321, runAttempt = 4;
  return {
    applicable: true, workflowId: 765,
    workflowPath: ".github/workflows/factory-local-loop-windows-validation.yml",
    event: "pull_request", runId, runAttempt, headSha: sha,
    status: "completed", conclusion: "success",
    jobs: [{ name: "Windows local queue, worker and SQLite read-back",
      runId, runAttempt, headSha: sha, status: "completed", conclusion: "success",
      steps: factoryStepNames.map(name => ({ name, status: "completed", conclusion: "success" })) }],
    ...overrides,
  };
}
test("malformed Preflight and Factory job entries fail closed as missing evidence instead of throwing", () => {
  const preflight = valid({
    preflight: {
      applicable: true, workflowId: 654, workflowPath: ".github/workflows/agent-task-preflight.yml",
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
  assert.ok(factoryResult.failures.some(failure => failure.code === "FACTORY_JOB_MISSING"));
});

test("accepts Factory Windows E2E only from the exact successful workflow run and attempt", () => {
  assert.equal(evaluateAcceptance(valid({ factory: validFactory() })).accepted, true);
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
  assert.match(source, /factory-local-loop-windows-validation\.yml/);
  assert.match(source, /factory\.jobs = factoryJobsResponse\.data\.jobs\.map/);
  assert.match(source, /headSha: job\.head_sha, status: job\.status, conclusion: job\.conclusion,\s*steps: Array\.isArray\(job\.steps\)/);
  const localWorkflow = await readFile(new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url), "utf8");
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
    { base: { ...pr.base, sha: "c".repeat(40) } },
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


test("Factory E2E applicability fails closed for incomplete or malformed changed-file inventories", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  for (const input of [
    [null], [{}], [{ filename: "" }], [{ filename: "   " }],
    [{ filename: "README.md", status: "renamed" }],
    [{ filename: "README.md", previous_filename: null }],
    [""], [null, { filename: "README.md" }]
  ]) assert.equal(isFactoryE2EApplicable(input, input.length), true, JSON.stringify(input));
  assert.equal(isFactoryE2EApplicable(["README.md"], 2), true);
  assert.equal(isFactoryE2EApplicable(Array(3000).fill("README.md"), 3000), true);
});

test("Factory E2E applicability detects current and renamed Factory paths but not valid docs-only changes", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  assert.equal(isFactoryE2EApplicable([{ filename: "README.md" }], 1), false);
  assert.equal(isFactoryE2EApplicable([{ filename: ".github/workflows/pr-acceptance.yml" }], 1), false);
  assert.equal(isFactoryE2EApplicable([{ filename: "lib/agent-factory-local-queue.mjs" }], 1), true);
  assert.equal(isFactoryE2EApplicable([{ filename: "README.md", status: "renamed",
    previous_filename: "lib/agent-factory-local-queue.mjs" }], 1), true);
});

test("trusted Factory E2E admission remains limited to the historical same-repository owner PRs", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url), "utf8");
  const jobGuard = source.match(/^\s+if:\s*(.+)$/m)?.[1] ?? "";
  assert.match(jobGuard, /github\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.repository/);
  assert.match(jobGuard, /github\.event\.pull_request\.user\.login\s*==\s*github\.repository_owner/);
  assert.match(jobGuard, /pull_request\.number\s*==\s*706/);
  assert.match(jobGuard, /pull_request\.number\s*==\s*710/);
  assert.match(source, /runs-on:\s*\[self-hosted, Windows, X64\]/);
});;


test("Factory E2E applicability fails closed when the expected changed-file count is absent or invalid", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  const docsOnly = [{ filename: "README.md" }];
  for (const count of [undefined, null, NaN, -1, 1.5, "1"]) {
    assert.equal(isFactoryE2EApplicable(docsOnly, count), true, String(count));
  }
  assert.equal(isFactoryE2EApplicable(docsOnly), true);
});

test("acceptance inventory is invalidated when the PR base commit changes during evaluation", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /currentPrResponse\.data\.base\.sha !== pr\.base\.sha/);
});

test("Factory E2E concurrency preserves the primary PR queue and cancellation boundary", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url), "utf8");
  const group = source.match(/^  group: (.+)$/m)?.[1] ?? "";
  const cancel = source.match(/^  cancel-in-progress: (.+)$/m)?.[1] ?? "";
  assert.match(group, /pull_request\.number\s*!=\s*706/);
  assert.match(group, /factory-local-loop-windows-validation-excluded-pr/);
  // Main isolates non-primary PRs in their own PR-number group, so a
  // synchronize may replace only the obsolete revision within that group.
  assert.match(group, /format\('factory-local-loop-windows-validation-excluded-pr-\{0\}', github\.event\.pull_request\.number\)/);
  assert.equal(cancel, "${{ github.event_name == 'pull_request' && github.event.action == 'synchronize' }}");
});;

test("acceptance changed-file inventory is bound to immutable base/head SHAs and fails closed when capped", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /GET \/repos\/\{owner\}\/\{repo\}\/compare\/\{basehead\}/);
  assert.match(source, /basehead: pr\.base\.sha \+ '\.\.\.' \+ headSha/);
  assert.match(source, /comparison\.base_commit\?\.sha === pr\.base\.sha/);
  assert.match(source, /comparisonHead === headSha/);
  assert.match(source, /pr\.changed_files <= 300/);
  assert.match(source, /comparisonFiles\.length === pr\.changed_files/);
  assert.match(source, /!inventoryComplete/);
  assert.doesNotMatch(source, /github\.paginate\(github\.rest\.pulls\.listFiles/);
});


test("Factory E2E applicability includes neural decision, write policy, and generated-test contract paths", () => {
  const { isFactoryE2EApplicable } = require("../scripts/pr-acceptance-policy.cjs");
  for (const path of [
    "lib/agent-neural-decision.mjs",
    "lib/agent-write-policy.mjs",
    "lib/agent-generated-test-contract.mjs",
    "tests/agent-neural-decision.test.mjs",
    "tests/agent-write-policy.test.mjs",
    "tests/agent-generated-test-contract.test.mjs"
  ]) {
    assert.equal(isFactoryE2EApplicable([{ filename: path }], 1), true, path);
  }
});


test("pull_request_target keeps Factory applicability available from trusted main before candidate policy lands", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /policy\.isFactoryE2EApplicable \?\?/);
  assert.match(source, /const isFactoryE2EApplicable = policy\.isFactoryE2EApplicable/);
  assert.match(source, /files\.length !== expectedCount/);
  assert.match(source, /file\.previous_filename/);
  assert.match(source, /const factoryApplicable = !inventoryComplete \|\| isFactoryE2EApplicable\(changedFiles, pr\.changed_files\)/);
});


test("Factory E2E applicability fails closed when the authoritative changed-file count is missing or inconsistent", () => {
  assert.equal(isFactoryE2EApplicable([], null), true);
  assert.equal(isFactoryE2EApplicable([], undefined), true);
  assert.equal(isFactoryE2EApplicable([], 1), true);
  assert.equal(isFactoryE2EApplicable([{ filename: "README.md" }], 2), true);
  assert.equal(isFactoryE2EApplicable([{ filename: "README.md" }], 1), false);
  assert.equal(isFactoryE2EApplicable([], 0), false);
});

test("Factory E2E applicability includes renamed source paths", () => {
  assert.equal(isFactoryE2EApplicable([{
    filename: "docs/factory-notes.md",
    previous_filename: "lib/agent-factory-local-worker.mjs",
    status: "renamed"
  }], 1), true);
});

test("Factory E2E applicability rejects malformed or incomplete changed-file entries", () => {
  assert.equal(isFactoryE2EApplicable([{ filename: "" }], 1), true);
  assert.equal(isFactoryE2EApplicable([{ filename: "README.md", status: "renamed" }], 1), true);
  assert.equal(isFactoryE2EApplicable([null], 1), true);
});

test("Factory E2E applicability does not require privileged E2E for unrelated complete changes", () => {
  assert.equal(isFactoryE2EApplicable([
    { filename: "scripts/pr-acceptance-policy.cjs", status: "modified" },
    { filename: "tests/pr-acceptance-policy.test.mjs", status: "modified" }
  ], 2), false);
});

test("PR acceptance binds changed-file inventory to immutable base and head SHAs and fails closed on truncation", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /GET \/repos\/\{owner\}\/\{repo\}\/compare\/\{basehead\}/);
  assert.match(source, /basehead: pr\.base\.sha \+ '\.\.\.' \+ headSha/);
  assert.match(source, /comparison\.base_commit\?\.sha === pr\.base\.sha/);
  assert.match(source, /comparisonHead === headSha/);
  assert.match(source, /pr\.changed_files <= 300/);
  assert.match(source, /changedFiles = inventoryComplete\s*\? comparisonFiles\s*:\s*\[\{ filename: '__incomplete_immutable_changed_file_inventory__' \}\]/);
});


test("defers downstream required-job absence while the exact CI workflow is still running", () => {
  const input = valid();
  input.ci.status = "in_progress";
  input.ci.conclusion = null;
  input.ci.jobs.splice(2, 2);
  input.ci.jobs[1].status = "queued";
  input.ci.jobs[1].conclusion = null;
  const result = evaluateAcceptance(input);
  assert.equal(result.accepted, false);
  assert.ok(result.failures.some(failure => failure.code === "CI_NOT_SUCCESS"));
  assert.equal(result.failures.some(failure => failure.code === "REQUIRED_JOB_MISSING"), false);
  assert.deepEqual(result.deferredJobs, [
    "Windows Ollama and local execution integration",
    "Windows Supabase migrations, PostgreSQL and RLS integration"
  ]);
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

test("invalid immutable inventory cannot exempt single-file Factory PRs", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const inventoryStart = source.indexOf("const comparison = comparisonResponse.data");
  const inventoryEnd = source.indexOf("let preflight =", inventoryStart);
  const classifierStart = source.indexOf("const isFactoryE2EApplicable = policy.isFactoryE2EApplicable");
  const classifierEnd = source.indexOf("let factory =", classifierStart);
  assert.ok(inventoryStart >= 0 && inventoryEnd > inventoryStart);
  assert.ok(classifierStart >= 0 && classifierEnd > classifierStart);
  const evaluate = new Function("comparisonResponse", "pr", "headSha", "preflightPaths", "policy",
    "const terminalResponse = comparisonResponse;\n" + source.slice(inventoryStart, inventoryEnd) + source.slice(classifierStart, classifierEnd) +
    "; return { factoryApplicable, preflightApplicable };");
  const base = "a".repeat(40), head = "b".repeat(40);
  const validComparison = { base_commit: { sha: base }, commits: [{ sha: head }], files: [{ filename: "README.md" }] };
  for (const policy of [{}, { isFactoryE2EApplicable }]) {
    const run = (data, count = 1) => evaluate({ data }, { base: { sha: base }, changed_files: count }, head, new Set(), policy);
    for (const data of [
      null,
      { ...validComparison, base_commit: { sha: "c".repeat(40) } },
      { ...validComparison, commits: [{ sha: "c".repeat(40) }] },
      { ...validComparison, files: undefined },
      { ...validComparison, files: [null] },
      { ...validComparison, files: [{ filename: "" }] },
      { ...validComparison, files: [{ filename: "README.md", status: "renamed" }] },
    ]) assert.deepEqual(run(data), { factoryApplicable: true, preflightApplicable: true });
    assert.deepEqual(run({ ...validComparison, files: undefined }, 0), { factoryApplicable: true, preflightApplicable: true });
    assert.equal(run(validComparison).factoryApplicable, false);
    assert.equal(run({ ...validComparison, files: [{ filename: "lib/agent-factory-local-queue.mjs" }] }).factoryApplicable, true);
  }
});

test("immutable compare inventory follows commit pagination without losing first-page files", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const start = source.indexOf("            // The PR-number listFiles endpoint");
  const end = source.indexOf("            const preflightApplicable", start);
  assert.ok(start >= 0 && end > start);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const evaluate = new AsyncFunction("github", "owner", "repo", "pr", "headSha",
    source.slice(start, end) + "\nreturn { inventoryComplete, changedFiles };");
  const base = "a".repeat(40), head = "b".repeat(40);
  const files = [{filename:"README.md"}];
  const called = [];
  const github = {request: async (route, args) => {
    assert.equal(args.basehead, base + "..." + head);
    called.push(args.page || 1);
    if (!args.page || args.page === 1) return {data:{base_commit:{sha:base}, files, commits:[{sha:"c".repeat(40)}]},
      headers:{link:'<https://api.github.com/example?page=2>; rel="next"'}};
    return {data:{base_commit:{sha:base},commits:[{sha:head}]},headers:{}};
  }};
  const result = await evaluate(github,"owner","repo",{base:{sha:base},changed_files:1},head);
  assert.equal(result.inventoryComplete,true);
  assert.deepEqual(result.changedFiles,files);
  assert.deepEqual(called,[1,2]);
});
