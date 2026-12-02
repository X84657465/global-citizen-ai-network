const REQUIRED_CI_JOBS = [
  "Resolve exact candidate PR metadata",
  "Windows Runner quality gates — tests, types, lint, audit and production build",
  "Windows Ollama and local execution integration",
  "Windows Supabase migrations, PostgreSQL and RLS integration",
];
const REQUIRED_FACTORY_JOB = "Windows local queue, worker and SQLite read-back";
const REQUIRED_FACTORY_STEPS = Object.freeze([
  "Verify local Factory source syntax",
  "Exercise desktop one-click Windows supervisor harness",
  "Verify cross-executor lease fencing against the live Factory control plane",
  "Run local Factory queue, adapter, worker and process-tree tests",
  "Execute one real SQLite-backed local queue task and reopen evidence",
  "Execute one real Ollama-to-sandbox agent task and reopen evidence"
]);

const FACTORY_E2E_PATH_PATTERNS = Object.freeze([
  /^\.github\/workflows\/(?:factory-|agent-task-preflight)/,
  /^lib\/(?:agent-(?:factory|task|plan|patch|publisher|path|scratch|failure)(?:-|\.)|agent-(?:neural-decision|write-policy|generated-test-contract)\.|ollama-)/,
  /^scripts\/(?:factory-|agent-factory-|ollama-|report-factory-|(?:prepare|select|resolve)-agent-task|generate-agent-(?:plan|patch)|apply-agent-patch-to-scratch|publish-agent-patch)/,
  /^scripts\/windows\/(?:Start|Test)-FactoryWorker\.ps1$/,
  /^supabase\/functions\/factory-coordinator\//,
  /^supabase\/migrations\/\d+_factory_/,
  /^supabase\/tests\/factory_/,
  /^tests\/(?:agent-(?:factory|task|plan|patch|publisher|path|scratch|failure)(?:-|\.)|agent-(?:neural-decision|write-policy|generated-test-contract)\.|factory-|ollama-)/
]);

function isFactoryE2EApplicable(changedFiles, expectedFileCount) {
  // Both the inventory and its authoritative count are required to prove
  // non-applicability. Missing or malformed metadata must fail closed.
  if (!Number.isSafeInteger(expectedFileCount) || expectedFileCount < 0) return true;
  if (!Array.isArray(changedFiles) || changedFiles.length >= 3000 ||
      changedFiles.length !== expectedFileCount) return true;
  const validPath = value => typeof value === "string" && value.trim().length > 0;
  const validEntry = file => typeof file === "string" ? validPath(file) :
    !!file && typeof file === "object" && !Array.isArray(file) &&
    validPath(file.filename) &&
    (file.previous_filename === undefined || validPath(file.previous_filename)) &&
    (file.status !== "renamed" || validPath(file.previous_filename));
  if (!changedFiles.every(validEntry)) return true;
  return changedFiles.some(file => {
    const paths = typeof file === "string" ? [file] : [file.filename, file.previous_filename];
    return paths.some(path => typeof path === "string" &&
      FACTORY_E2E_PATH_PATTERNS.some(pattern => pattern.test(path)));
  });
}

// Treat the portable quality gate as one required logical job across the runner migration.
// Keep the legacy name as the stable policy key while accepting the exact Linux-hosted alias.
function matchesRequiredJobName(requiredName, observedName) {
  return observedName === requiredName ||
    (requiredName === "Windows Runner quality gates — tests, types, lint, audit and production build" &&
      observedName === "Linux hosted quality gates — tests, types, lint, audit and production build");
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
  const deferredJobs = [];
  for (const name of REQUIRED_CI_JOBS) {
    const matches = jobs.filter(job => matchesRequiredJobName(name, job?.name));
    if (matches.length !== 1) {
      const ciRunInProgress = ["queued", "pending", "in_progress", "waiting", "requested"].includes(ci.status);
      if (matches.length === 0 && ciRunInProgress) {
        // GitHub may not instantiate jobs gated by needs: until their prerequisites
        // finish. While the exact workflow run is non-terminal, absence is pending
        // evidence rather than a missing-job defect. CI_NOT_SUCCESS keeps this HOLD.
        deferredJobs.push(name);
      } else {
        failures.push({ code: matches.length === 0 ? "REQUIRED_JOB_MISSING" : "REQUIRED_JOB_DUPLICATE",
          detail: `${name}: expected exactly one job in CI run ${ci.runId || "UNKNOWN"} attempt ${ci.runAttempt || "UNKNOWN"}; observed ${matches.length}.` });
      }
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
    const requiredJobs = preflightJobs.filter(job => job?.name === "Linux offline scratch fixture validation");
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
    const requiredFactoryJobs = factoryJobs.filter(job => job?.name === REQUIRED_FACTORY_JOB);
    if (requiredFactoryJobs.length !== 1) {
      failures.push({ code: requiredFactoryJobs.length === 0 ? "FACTORY_JOB_MISSING" : "FACTORY_JOB_DUPLICATE",
        detail: `Expected exactly one ${REQUIRED_FACTORY_JOB} job in Factory run ${factory.runId || "UNKNOWN"} attempt ${factory.runAttempt || "UNKNOWN"}; observed ${requiredFactoryJobs.length}.` });
    } else {
      const job = requiredFactoryJobs[0];
      if (job.runId !== factory.runId || job.runAttempt !== factory.runAttempt || job.headSha !== factory.headSha ||
          job.status !== "completed" || job.conclusion !== "success") {
        failures.push({ code: job.conclusion === "skipped" ? "FACTORY_JOB_SKIPPED" : "FACTORY_JOB_NOT_SUCCESS",
          detail: `${REQUIRED_FACTORY_JOB}: job must belong to run ${factory.runId} attempt ${factory.runAttempt} and be completed/success; observed run=${job.runId || "UNKNOWN"}, attempt=${job.runAttempt || "UNKNOWN"}, ${job.status || "UNKNOWN"}/${job.conclusion || "UNKNOWN"}.` });
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      for (const name of REQUIRED_FACTORY_STEPS) {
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
    failures, deferredJobs, requiredCiJobs: REQUIRED_CI_JOBS,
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

module.exports = { REQUIRED_CI_JOBS, REQUIRED_FACTORY_JOB, evaluateAcceptance, isFactoryE2EApplicable, isMetadataOnlyCiRun, matchesPullRequestRun, matchesRequiredJobName, normalizeWorkflowPath };
