const REQUIRED_CI_JOBS = [
  "Resolve exact candidate PR metadata",
  "Windows Runner quality gates — tests, types, lint, audit and production build",
  "Windows Ollama and local execution integration",
  "Supabase migrations, PostgreSQL and RLS integration",
];
const REQUIRED_FACTORY_PROFILES = Object.freeze([
  Object.freeze({
    id: "full-local-loop",
    jobName: "Windows local queue, worker and SQLite read-back",
    steps: Object.freeze([
      "Verify local Factory source syntax",
      "Exercise desktop one-click Windows supervisor harness",
      "Verify cross-executor lease fencing against the live Factory control plane",
      "Run local Factory queue, adapter, worker and process-tree tests",
      "Execute one real SQLite-backed local queue task and reopen evidence",
      "Execute one real Ollama-to-sandbox agent task and reopen evidence"
    ])
  }),
  Object.freeze({
    id: "pr993-local",
    jobName: "Windows local Factory regression and SQLite read-back (PR #993, no OIDC)",
    steps: Object.freeze([
      "Checkout exact PR #993 candidate revision",
      "Set up Node.js",
      "Verify exact PR #993 candidate SHA",
      "Validate Factory source syntax",
      "Run Windows-compatible Factory queue, worker, lease, intake and publication regression tests",
      "Execute one local Factory task and verify SQLite close-reopen evidence"
    ])
  })
]);
const REQUIRED_FACTORY_JOB = REQUIRED_FACTORY_PROFILES[0].jobName;
const REQUIRED_FACTORY_STEPS = REQUIRED_FACTORY_PROFILES[0].steps;
const FACTORY_PATH_PATTERNS = Object.freeze([
  /^\.github\/workflows\/factory-local-loop-windows-validation\.yml$/,
  /^lib\/agent-factory-[^/]+$/,
  /^lib\/agent-patch-[^/]+$/,
  /^scripts\/(?:factory-local\.mjs|factory-[^/]+|agent-factory-[^/]+)$/,
  /^tests\/(?:agent-factory-[^/]+|factory-local-[^/]+)$/
]);
function isFactoryApplicable(changedFiles) {
  if (!Array.isArray(changedFiles)) return false;
  return changedFiles.some((entry) => {
    const paths = typeof entry === "string" ? [entry] :
      [entry && entry.filename, entry && entry.previous_filename];
    return paths.some((path) => typeof path === "string" &&
      FACTORY_PATH_PATTERNS.some((pattern) => pattern.test(path)));
  });
}

function evaluateAcceptance(input) {
  const failures = [];
  const ci = input.ci || {};
  if (!input.currentHeadSha || ci.headSha !== input.currentHeadSha) {
    failures.push({ code: "CI_SHA_MISMATCH", detail: "CI result is missing or does not match the current PR HEAD SHA." });
  }
  if (!Number.isSafeInteger(ci.runId) || ci.runId < 1 ||
      !Number.isSafeInteger(ci.runAttempt) || ci.runAttempt < 1 ||
      !Number.isSafeInteger(ci.workflowId) || ci.workflowId < 1 ||
      ci.workflowPath !== ".github/workflows/ci.yml" || ci.event !== "pull_request") {
    failures.push({ code: "CI_RUN_IDENTITY_INVALID", detail: "A unique CI workflow run identity (workflow, event, run ID, attempt and exact path) is required." });
  }
  if (ci.status !== "completed" || ci.conclusion !== "success") {
    failures.push({ code: "CI_NOT_SUCCESS", detail: `CI must be completed/success; observed ${ci.status || "UNKNOWN"}/${ci.conclusion || "UNKNOWN"}.` });
  }
  const jobs = Array.isArray(ci.jobs) ? ci.jobs : [];
  for (const name of REQUIRED_CI_JOBS) {
    const matches = jobs.filter(job => job.name === name);
    if (matches.length !== 1) {
      failures.push({ code: matches.length === 0 ? "REQUIRED_JOB_MISSING" : "REQUIRED_JOB_DUPLICATE",
        detail: `${name}: expected exactly one job in CI run ${ci.runId || "UNKNOWN"} attempt ${ci.runAttempt || "UNKNOWN"}; observed ${matches.length}.` });
      continue;
    }
    const job = matches[0];
    if (job.runId !== ci.runId || job.runAttempt !== ci.runAttempt ||
        job.status !== "completed" || job.conclusion !== "success") {
      failures.push({ code: job.conclusion === "skipped" ? "REQUIRED_JOB_SKIPPED" : "REQUIRED_JOB_NOT_SUCCESS",
        detail: `${name}: job must belong to run ${ci.runId} attempt ${ci.runAttempt} and be completed/success; observed run=${job.runId || "UNKNOWN"}, attempt=${job.runAttempt || "UNKNOWN"}, ${job.status || "UNKNOWN"}/${job.conclusion || "UNKNOWN"}.` });
    }
  }

  const preflight = input.preflight || { applicable: false, status: "not_applicable" };
  if (preflight.applicable) {
    if (preflight.headSha !== input.currentHeadSha ||
        !Number.isSafeInteger(preflight.workflowId) || preflight.workflowId < 1 ||
        preflight.workflowPath !== ".github/workflows/agent-task-preflight.yml" ||
        preflight.event !== "pull_request" ||
        !Number.isSafeInteger(preflight.runId) || preflight.runId < 1 ||
        !Number.isSafeInteger(preflight.runAttempt) || preflight.runAttempt < 1) {
      failures.push({ code: "PREFLIGHT_RUN_IDENTITY_INVALID",
        detail: "Applicable Preflight requires the exact trusted workflow path, pull_request event, current HEAD SHA, run ID, and attempt." });
    }
    if (preflight.status !== "completed" || preflight.conclusion !== "success") {
      failures.push({ code: "PREFLIGHT_NOT_SUCCESS",
        detail: `Applicable Preflight run must be completed/success; observed ${preflight.status || "UNKNOWN"}/${preflight.conclusion || "UNKNOWN"}.` });
    }
    const preflightJobs = Array.isArray(preflight.jobs) ? preflight.jobs : [];
    const requiredJobs = preflightJobs.filter(job => job.name === "Linux offline scratch fixture validation");
    if (requiredJobs.length !== 1) {
      failures.push({ code: requiredJobs.length === 0 ? "PREFLIGHT_JOB_MISSING" : "PREFLIGHT_JOB_DUPLICATE",
        detail: `Expected exactly one Linux offline scratch fixture validation job in Preflight run ${preflight.runId || "UNKNOWN"} attempt ${preflight.runAttempt || "UNKNOWN"}; observed ${requiredJobs.length}.` });
    } else {
      const job = requiredJobs[0];
      if (job.runId !== preflight.runId || job.runAttempt !== preflight.runAttempt ||
          job.status !== "completed" || job.conclusion !== "success") {
        failures.push({ code: "PREFLIGHT_NOT_SUCCESS",
          detail: `Required Preflight job must belong to run ${preflight.runId} attempt ${preflight.runAttempt} and be completed/success; observed run=${job.runId || "UNKNOWN"}, attempt=${job.runAttempt || "UNKNOWN"}, ${job.status || "UNKNOWN"}/${job.conclusion || "UNKNOWN"}.` });
      }
    }
  }
  const factory = input.factory || { applicable: false, status: "not_applicable" };
  if (factory.applicable) {
    if (factory.headSha !== input.currentHeadSha ||
        !Number.isSafeInteger(factory.workflowId) || factory.workflowId < 1 ||
        factory.workflowPath !== ".github/workflows/factory-local-loop-windows-validation.yml" ||
        factory.event !== "pull_request" ||
        !Number.isSafeInteger(factory.runId) || factory.runId < 1 ||
        !Number.isSafeInteger(factory.runAttempt) || factory.runAttempt < 1) {
      failures.push({ code: "FACTORY_RUN_IDENTITY_INVALID",
        detail: "Applicable Factory E2E requires the exact trusted workflow path, pull_request event, current HEAD SHA, run ID, and attempt." });
    }
    if (factory.status !== "completed" || factory.conclusion !== "success") {
      failures.push({ code: "FACTORY_NOT_SUCCESS",
        detail: `Factory Windows E2E run must be completed/success; observed ${factory.status || "UNKNOWN"}/${factory.conclusion || "UNKNOWN"}.` });
    }
    const factoryJobs = Array.isArray(factory.jobs) ? factory.jobs : [];
    const candidates = REQUIRED_FACTORY_PROFILES.flatMap(profile =>
      factoryJobs.filter(job => job.name === profile.jobName).map(job => ({ profile, job })));
    const successful = candidates.filter(({ job }) =>
      job.status === "completed" && job.conclusion === "success");
    if (candidates.length === 0) {
      failures.push({ code: "FACTORY_JOB_MISSING",
        detail: `No recognized Factory validation profile exists in run ${factory.runId || "UNKNOWN"} attempt ${factory.runAttempt || "UNKNOWN"}.` });
    } else if (successful.length !== 1) {
      const allSkipped = candidates.every(({ job }) =>
        job.status === "completed" && job.conclusion === "skipped");
      failures.push({ code: successful.length > 1 ? "FACTORY_JOB_DUPLICATE" :
        allSkipped ? "FACTORY_JOB_SKIPPED" : "FACTORY_JOB_NOT_SUCCESS",
        detail: `Expected exactly one successful recognized Factory validation profile; observed ${successful.length} successful among ${candidates.length} candidates.` });
    } else {
      const selected = successful[0];
      const job = selected.job;
      const nonSelectedActive = candidates.some(candidate => candidate !== selected &&
        !(candidate.job.status === "completed" && candidate.job.conclusion === "skipped"));
      if (nonSelectedActive || job.runId !== factory.runId || job.runAttempt !== factory.runAttempt ||
          job.headSha !== factory.headSha) {
        failures.push({ code: "FACTORY_JOB_NOT_SUCCESS",
          detail: `Factory profile ${selected.profile.id} must be the unique successful candidate from run ${factory.runId} attempt ${factory.runAttempt} and exact HEAD SHA.` });
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      for (const name of selected.profile.steps) {
        const matches = steps.filter(step => step?.name === name);
        if (matches.length !== 1) {
          failures.push({ code: matches.length === 0 ? "FACTORY_STEP_MISSING" : "FACTORY_STEP_DUPLICATE",
            detail: `${name}: expected exactly one critical step; observed ${matches.length}.` });
        } else if (matches[0].status !== "completed" || matches[0].conclusion !== "success") {
          failures.push({ code: "FACTORY_STEP_NOT_SUCCESS",
            detail: `${name}: critical step must be completed/success; observed ${matches[0].status || "UNKNOWN"}/${matches[0].conclusion || "UNKNOWN"}.` });
        }
      }
    }
  }
  if (input.hasCurrentHeadApproval !== true) failures.push({ code: "APPROVAL_MISSING", detail: "No APPROVED review by someone other than the PR author is recorded against the current HEAD SHA." });
  if (input.mergeable !== true) failures.push({ code: input.mergeable === false ? "NOT_MERGEABLE" : "MERGEABILITY_UNKNOWN", detail: "GitHub must explicitly report mergeable=true; false or unknown is rejected." });
  if (input.draft !== false) failures.push({ code: "DRAFT_NOT_READY", detail: "Pull request must be Ready for review, not Draft." });
  return { accepted: failures.length === 0, currentHeadSha: input.currentHeadSha || "UNKNOWN",
    ciRun: { runId: ci.runId || null, runAttempt: ci.runAttempt || null },
    preflight: preflight.applicable ? "REQUIRED" : "NOT_APPLICABLE",
    factory: factory.applicable ? "REQUIRED" : "NOT_APPLICABLE",
    failures, requiredCiJobs: REQUIRED_CI_JOBS,
    requiredFactoryJob: factory.applicable ? REQUIRED_FACTORY_JOB : null };
}
function normalizeWorkflowPath(path) {
  return typeof path === "string" ? path.replace(/@.*$/, "") : null;
}

function isMetadataOnlyCiRun(run, headSha) {
  return run.event === "pull_request" && normalizeWorkflowPath(run.path) === ".github/workflows/ci.yml" &&
    run.head_sha === headSha && run.display_title === "CI metadata-only — " + headSha;
}

function matchesPullRequestRun(run, pull) {
  if (run?.event !== "pull_request" || run.head_sha !== pull?.head?.sha ||
      run.head_branch !== pull.head.ref || !Array.isArray(run.pull_requests)) return false;
  // GitHub may retain a stale nested PR association SHA. The workflow run's
  // top-level head_sha is authoritative; nested metadata identifies PR and refs.
  return run.pull_requests.some((candidate) =>
    candidate.number === pull.number &&
    candidate.head?.ref === pull.head.ref &&
    candidate.base?.ref === pull.base.ref);
}

module.exports = { REQUIRED_CI_JOBS, REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_PROFILES, evaluateAcceptance, isFactoryApplicable, isMetadataOnlyCiRun, matchesPullRequestRun, normalizeWorkflowPath };
