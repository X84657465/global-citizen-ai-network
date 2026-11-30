import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { evaluateAcceptance, REQUIRED_CI_JOBS, normalizeWorkflowRunPath } = require("../scripts/pr-acceptance-policy.cjs");
const sha = "a".repeat(40);
function valid(overrides = {}) {
  const runId = 12345, runAttempt = 2;
  return {
    currentHeadSha: sha,
    ci: { workflowId: 987, workflowPath: ".github/workflows/ci.yml", event: "pull_request",
      runId, runAttempt, headSha: sha, status: "completed", conclusion: "success",
      jobs: REQUIRED_CI_JOBS.map(name => ({ name, runId, runAttempt, status: "completed", conclusion: "success" })) },
    preflight: { applicable: false, status: "not_applicable" },
    hasCurrentHeadApproval: true, mergeable: true, draft: false, ...overrides,
  };
}
test("accepts four successful required jobs from one exact CI run and attempt", () => {
  assert.equal(evaluateAcceptance(valid()).accepted, true);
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

test("CI candidate selection skips only an explicitly identified metadata-only run", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /candidateRun\.name === 'CI metadata-only — ' \+ headSha/);
  assert.match(source, /candidateRun\.status === 'completed'/);
  assert.match(source, /candidateRun\.conclusion === 'skipped'/);
  assert.match(source, /candidateJobs\.length > 0/);
  assert.match(source, /candidateJobs\.every\(job =>[\s\S]*?job\.status === 'completed' && job\.conclusion === 'skipped'/);
  assert.match(source, /if \(isExplicitMetadataOnlyRun\)[\s\S]*?continue;/);
  assert.match(source, /selectedRun = candidateRun;[\s\S]*?selectedJobs = candidateJobs;/);
  assert.doesNotMatch(source, /hasUniqueRequiredJobs/);
  assert.match(source, /conclusion: selectedRun \? selectedRun\.conclusion : null/);
});

test("incomplete or duplicate required jobs in a real CI run are preserved for fail-closed evaluation", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const { start, end } = (() => {
    const start = source.indexOf("for (const candidateRun of matchingRuns)");
    const end = source.indexOf("let ci =", start);
    return { start, end };
  })();
  assert.ok(start >= 0 && end > start);
  const selection = source.slice(start, end);
  assert.match(selection, /selectedRun = candidateRun/);
  assert.doesNotMatch(selection, /hasUniqueRequiredJobs|candidateJobs\.filter\(job => job\.name === name\)/);
  const policy = await readFile(new URL("../scripts/pr-acceptance-policy.cjs", import.meta.url), "utf8");
  assert.match(policy, /REQUIRED_JOB_MISSING/);
  assert.match(policy, /REQUIRED_JOB_DUPLICATE/);
});


test("PR acceptance uses trusted policy normalization with a backward-compatible fallback", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  assert.match(source, /const acceptancePolicy = require\(policyPath\)/);
  assert.match(source, /typeof acceptancePolicy\.normalizeWorkflowRunPath === 'function'/);
  assert.match(source, /workflowPath => typeof workflowPath === 'string' \? workflowPath\.split\('@', 1\)\[0\] : ''/);
  assert.ok(source.includes("normalizeWorkflowRunPath(run.path) === '.github/workflows/ci.yml'"));
  assert.ok(source.includes("normalizeWorkflowRunPath(run.path) === '.github/workflows/agent-task-preflight.yml'"));
  assert.match(source, /Checkout trusted policy from default branch/);
  assert.doesNotMatch(source, /require\(['"].*head\.ref.*pr-acceptance-policy/);
});


test("workflow run path normalization is a shared, executable policy helper", () => {
  assert.equal(normalizeWorkflowRunPath(".github/workflows/ci.yml@refs/heads/main"), ".github/workflows/ci.yml");
  assert.equal(normalizeWorkflowRunPath(".github/workflows/agent-task-preflight.yml@refs/pull/711/merge"), ".github/workflows/agent-task-preflight.yml");
  assert.equal(normalizeWorkflowRunPath(".github/workflows/ci.yml"), ".github/workflows/ci.yml");
  assert.equal(normalizeWorkflowRunPath(null), "");
  assert.equal(normalizeWorkflowRunPath({ path: ".github/workflows/ci.yml" }), "");
});


test("CI and Preflight run association requires the exact PR number, head ref/SHA, and base ref", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../.github/workflows/pr-acceptance.yml", import.meta.url), "utf8");
  const match = source.match(/function matchesPullRequestRun\(run, pr\) \{[\s\S]*?\n            \}/);
  assert.ok(match, "workflow must define an explicit PR-run association predicate");
  const predicate = new Function(`${match[0]}; return matchesPullRequestRun;`)();
  const pr = { number: 711, head: { ref: "topic", sha: "a".repeat(40) }, base: { ref: "main" } };
  const exact = { pull_requests: [{ number: 711, head: { ref: "topic", sha: "a".repeat(40) }, base: { ref: "main" } }] };
  assert.equal(predicate(exact, pr), true);
  assert.equal(predicate({ pull_requests: [{ ...exact.pull_requests[0], number: 712 }] }, pr), false);
  assert.equal(predicate({ pull_requests: [{ ...exact.pull_requests[0], head: { ref: "topic", sha: "b".repeat(40) } }] }, pr), false);
  assert.equal(predicate({ pull_requests: [{ ...exact.pull_requests[0], base: { ref: "release" } }] }, pr), false);
  assert.equal(predicate({ pull_requests: [] }, pr), false);
  assert.equal(predicate({}, pr), false);
  assert.equal((source.match(/\.filter\(run => matchesPullRequestRun\(run, pr\)/g) || []).length, 2,
    "both CI and Preflight selection must enforce PR association");
});
