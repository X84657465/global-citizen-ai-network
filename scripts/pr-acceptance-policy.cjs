// Versioned identity contract used by post-merge audit to select the policy in force at merge time.
const TRUSTED_ADMISSION_IDENTITY_CONTRACT = "strict-v1";
const TRUSTED_ADMISSION_BINDING_ARTIFACT_CONTRACT = "binding-v1";

const FACTORY_ACCEPTANCE_EXACT_PATHS = new Set([
  ".github/workflows/agent-task-preflight.yml",
  ".github/workflows/factory-exact-head-linux-regression.yml",
  ".github/workflows/factory-local-loop-windows-validation.yml",
  "lib/agent-factory-coordinator-oidc-identity.mjs",
  "lib/agent-factory-cross-executor-coordinator.mjs",
  "lib/agent-factory-issue-intake-reservation.mjs",
  "lib/agent-factory-policy.mjs",
  "lib/agent-factory-publication-fencing.mjs",
  "lib/agent-factory-trusted-oracle.mjs",
  "lib/agent-generated-test-contract.mjs",
  "lib/agent-neural-decision.mjs",
  "lib/agent-patch-validation.mjs",
  "lib/agent-path-safety.mjs",
  "lib/agent-plan-validation.mjs",
  "lib/agent-write-policy.mjs",
  "lib/ollama-generate-stream.mjs",
  "lib/ollama-patch-batches.mjs",
  "scripts/factory-coordinator-smoke-test.mjs",
  "scripts/factory-local.mjs",
  "scripts/run-unit-tests.mjs",
  "scripts/windows/Start-FactoryWorker.ps1",
  "scripts/windows/Test-FactoryWorker.ps1",
  "tests/agent-factory-coordinator-oidc-identity.test.mjs",
  "tests/agent-factory-cross-executor-coordinator.test.mjs",
  "tests/agent-factory-issue-intake-reservation.test.mjs",
  "tests/agent-factory-publication-fencing.test.mjs",
  "tests/agent-factory-trusted-oracle.test.mjs",
  "tests/ci-trigger-policy.test.mjs",
  "tests/factory-coordinator-authorization.test.mjs",
  "tests/factory-local-loop-e2e-oracle.test.mjs",
  "scripts/agent-factory-controller.mjs",
  "scripts/agent-factory-v2-controller.mjs",
  "scripts/prepare-agent-task.mjs",
  "scripts/select-agent-task.mjs",
  "scripts/resolve-agent-task-pr.mjs",
  "scripts/generate-agent-plan.mjs",
  "scripts/generate-agent-patch.mjs",
  "scripts/apply-agent-patch-to-scratch.mjs",
  "scripts/publish-agent-patch.mjs",
  "lib/agent-factory-controller.mjs",
  "lib/agent-factory-state-machine.mjs",
  "lib/agent-factory-state-store.mjs",
  "lib/agent-task-validation.mjs",
  "lib/agent-task-queue.mjs",
  "lib/agent-failure-scope.mjs",
  "lib/agent-scratch-evidence.mjs",
  "lib/agent-publisher-branch.mjs",
  "lib/agent-task-pr-metadata.mjs",
  "lib/github-api-client.mjs",
  "lib/github-pagination.mjs",
  "tests/agent-factory-controller.test.mjs",
  "tests/agent-factory-lifecycle.integration.test.mjs",
  "tests/agent-factory-state-machine.test.mjs",
  "tests/agent-factory-state-store.test.mjs",
  "tests/agent-factory-policy.test.mjs",
  "tests/agent-failure-scope.test.mjs",
  "tests/agent-task-queue.test.mjs",
  "tests/github-api-client.test.mjs",
  "tests/github-pagination.test.mjs",
  "tests/agent-patch-to-scratch.test.mjs",
  "tests/agent-task-validation.test.mjs",
  "tests/agent-plan-validation.test.mjs",
  "tests/agent-patch-validation.test.mjs",
  "tests/agent-path-safety.test.mjs",
  "tests/agent-scratch-evidence.test.mjs",
  "tests/agent-publisher-branch.test.mjs",
  "tests/agent-task-pr-metadata.test.mjs",
  "tests/factory-local-loop-workflow-policy.test.mjs"
]);

function isFactoryAcceptancePath(path) {
  return typeof path === "string" && (
    FACTORY_ACCEPTANCE_EXACT_PATHS.has(path) ||
    path.startsWith("supabase/functions/factory-coordinator/") ||
    // SQL filenames do not establish impact: conservatively require Factory E2E.
    /^supabase\/(?:migrations|tests)\/[^/]+\.sql$/.test(path) ||
    (path.startsWith("lib/agent-factory-local-") && path.endsWith(".mjs")) ||
    (path.startsWith("tests/agent-factory-local-") && path.endsWith(".test.mjs"))
  );
}

function isFactoryCandidateAdmissionApplicable(changedFiles) {
  if (!Array.isArray(changedFiles) ||
      changedFiles.some((path) => typeof path !== "string" || !path.trim())) {
    throw new TypeError("Pull request changed-file paths are required for Factory candidate admission applicability.");
  }
  return changedFiles.some(isFactoryAcceptancePath);
}

const PRIVILEGED_FACTORY_ACCEPTANCE_PATHS = new Set([
  ".github/workflows/factory-local-loop-windows-validation.yml",
  "lib/agent-factory-coordinator-oidc-identity.mjs",
  "lib/agent-factory-cross-executor-coordinator.mjs",
  "scripts/factory-coordinator-smoke-test.mjs",
  "tests/agent-factory-coordinator-oidc-identity.test.mjs",
  "tests/agent-factory-cross-executor-coordinator.test.mjs",
  "tests/factory-coordinator-authorization.test.mjs"
]);
function isFactoryAcceptanceApplicable(changedFiles) {
  if (!Array.isArray(changedFiles) ||
      changedFiles.some((path) => typeof path !== "string" || !path.trim())) {
    throw new TypeError("Pull request changed-file paths are required for privileged Factory E2E applicability.");
  }
  return changedFiles.some(path => PRIVILEGED_FACTORY_ACCEPTANCE_PATHS.has(path) ||
    path.startsWith("supabase/functions/factory-coordinator/") ||
    /^supabase\/(?:migrations|tests)\/[^/]+\.sql$/.test(path));
}

const CANDIDATE_ADMISSION_POLICY_PATHS = new Set([
  ".github/workflows/ci.yml",
  ".github/workflows/factory-candidate-admission.yml",
  ".github/workflows/agent-task-preflight.yml",
  ".github/workflows/factory-exact-head-linux-regression.yml",
  ".github/workflows/main-merge-audit.yml",
  "lib/agent-factory-publication-fencing.mjs",
  "tests/factory-candidate-admission-policy.test.mjs",
  "scripts/factory-candidate-policy-applicability.mjs",
  "scripts/pr-acceptance-policy.cjs",
  ".github/workflows/pr-acceptance.yml",
  "tests/pr-acceptance-policy.test.mjs",
]);
function isCandidateAdmissionPolicyApplicable(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.some(path => typeof path !== "string" || !path.trim())) {
    throw new TypeError("Pull request changed-file paths are required for candidate admission policy applicability.");
  }
  return changedFiles.some(path => CANDIDATE_ADMISSION_POLICY_PATHS.has(path));
}
const REQUIRED_CANDIDATE_ADMISSION_JOBS = [
  {
    "name": "Generate candidate admission policy TAP — GitHub-hosted",
    "steps": []
  },
  {
    "name": "Candidate admission policy regression — GitHub-hosted",
    // The job can succeed without validating TAP when the producer reports
    // that the lane is not applicable. Require the verification step itself.
    "steps": ["Verify candidate-controlled TAP in isolated job"]
  }
];

// Immutable regression fixture for the pre-relaxation TAP evidence contract.
// The merge audit loads the actual policy module from each PR's immutable merge-base;
// this fixture keeps the known pre-relaxation contract covered by unit tests.
const REQUIRED_HISTORICAL_CANDIDATE_ADMISSION_JOBS = [
  {
    name: "Generate candidate admission policy TAP — GitHub-hosted",
    steps: [
      "Resolve candidate policy-lane applicability against stable PR identity",
      "Run candidate admission policy regression tests with TAP evidence",
      "Upload candidate admission policy TAP"
    ]
  },
  {
    name: "Candidate admission policy regression — GitHub-hosted",
    steps: [
      "Require successful candidate TAP producer and explicit applicability",
      "Checkout trusted base TAP verifier",
      "Verify immutable trusted parser",
      "Verify candidate-controlled TAP in isolated job"
    ]
  }
];

const REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS = [
  {
    name: "Trusted-base Windows candidate validation",
    steps: [
      "Verify admission policy from trusted base before candidate checkout",
      "Verify event identity and exact candidate checkout",
      "Resolve OIDC validation scope",
      "Verify Factory source syntax",
      "Run Windows Factory regression and scoped OIDC authorization tests",
      "Upload candidate TAP report",
      "Exercise desktop supervisor harness",
      "Execute and reopen one SQLite-backed Factory task"
    ]
  },
  {
    name: "Isolated trusted TAP verification",
    steps: [
      "Verify trusted parser matches immutable base",
      "Download candidate TAP report",
      "Validate candidate TAP using isolated trusted parser"
    ]
  }
];

const REQUIRED_CI_JOBS = [
  "Resolve exact candidate PR metadata",
  "Windows Runner quality gates — tests, types, lint, audit and production build",
  "Windows Ollama and local execution integration",
  "Supabase migrations, PostgreSQL and RLS integration",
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

// Treat the portable quality gate as one required logical job across the runner migration.
// Keep the legacy name as the stable policy key while accepting the exact Linux-hosted alias.
function matchesRequiredJobName(requiredName, observedName) {
  return observedName === requiredName ||
    (requiredName === "Windows Runner quality gates — tests, types, lint, audit and production build" &&
      observedName === "Linux hosted quality gates — tests, types, lint, audit and production build") ||
    (requiredName === "Supabase migrations, PostgreSQL and RLS integration" &&
      observedName === "Windows Supabase migrations, PostgreSQL and RLS integration");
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
        // GitHub may not instantiate jobs gated by needs: until prerequisites finish.
        // The workflow remains HOLD because CI_NOT_SUCCESS is independently emitted.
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

  if (input.candidateAdmissionPolicyApplicable === true) {
    for (const required of REQUIRED_CANDIDATE_ADMISSION_JOBS) {
      const matching = jobs.filter(job => job?.name === required.name);
      if (matching.length !== 1) {
        failures.push({ code: "CANDIDATE_POLICY_JOB_MISSING_OR_DUPLICATE", detail: required.name + ": expected exactly one job." });
        continue;
      }
      const job = matching[0];
      if (job.runId !== ci.runId || job.runAttempt !== ci.runAttempt ||
          job.status !== "completed" || job.conclusion !== "success") {
        failures.push({ code: "CANDIDATE_POLICY_JOB_NOT_SUCCESS", detail: required.name + ": exact-run successful evidence required." });
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      // The Jobs API may omit or lag step projections for a successful job.
      // An explicitly unsuccessful or duplicate critical step is not missing
      // evidence: it contradicts the job summary and must keep the Gate closed.
      const criticalSteps = REQUIRED_HISTORICAL_CANDIDATE_ADMISSION_JOBS
        .find(previous => previous.name === required.name)?.steps
        .filter(name => !required.steps.includes(name)) ?? [];
      for (const name of criticalSteps) {
        const projected = steps.filter(step => step?.name === name);
        if (projected.length > 1 || projected.some(step =>
          typeof step.conclusion === "string" && step.conclusion !== "" && step.conclusion !== "success")) {
          failures.push({ code: "CANDIDATE_POLICY_STEP_NOT_SUCCESS",
            detail: required.name + ": " + name + ": projected evidence contradicts the successful job." });
        }
      }
      for (const name of required.steps) {
        const matches = steps.filter(step => step?.name === name);
        if (matches.length !== 1 || matches[0].status !== "completed" || matches[0].conclusion !== "success") {
          failures.push({ code: "CANDIDATE_POLICY_STEP_NOT_SUCCESS", detail: required.name + ": " + name + ": exactly one successful step required." });
        }
      }
    }
  }

  if (input.candidateAdmissionApplicable === true) {
    const admission = input.candidateAdmission || {};
    if (admission.headSha !== input.currentHeadSha ||
        !/^[0-9a-f]{40}$/i.test(admission.baseSha || "") ||
        admission.trustedWorkflowSha !== admission.baseSha ||
        !Number.isSafeInteger(admission.workflowId) || admission.workflowId < 1 ||
        admission.workflowPath !== ".github/workflows/factory-candidate-admission.yml" ||
        admission.event !== "pull_request_target" ||
        !Number.isSafeInteger(admission.runId) || admission.runId < 1 ||
        !Number.isSafeInteger(admission.runAttempt) || admission.runAttempt < 1) {
      failures.push({ code: "CANDIDATE_ADMISSION_RUN_IDENTITY_INVALID",
        detail: "Trusted candidate admission must bind the exact PR HEAD to a pull_request_target run executed from the exact base SHA and workflow path." });
    }
    if (admission.identityComplete === false) {
      failures.push({ code: "CANDIDATE_ADMISSION_TOP_LEVEL_IDENTITY_INVALID",
        detail: "The newest structured Admission attempt does not match the trusted top-level head branch and repository identity." });
    }
    if (admission.bindingVerified !== true) {
      failures.push({ code: "CANDIDATE_ADMISSION_BINDING_INVALID",
        detail: "The exact Admission run attempt must have one valid immutable base/head binding artifact." });
    }
    if (admission.status !== "completed" || admission.conclusion !== "success") {
      failures.push({ code: "CANDIDATE_ADMISSION_NOT_SUCCESS",
        detail: "Trusted candidate admission must be completed/success; observed " + (admission.status || "UNKNOWN") + "/" + (admission.conclusion || "UNKNOWN") + "." });
    }
    const admissionJobs = Array.isArray(admission.jobs) ? admission.jobs : [];
    for (const required of REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS) {
      const matches = admissionJobs.filter(job => job?.name === required.name);
      if (matches.length !== 1) {
        failures.push({ code: matches.length === 0 ? "TRUSTED_ADMISSION_JOB_MISSING" : "TRUSTED_ADMISSION_JOB_DUPLICATE",
          detail: required.name + ": expected exactly one job in the trusted admission run." });
        continue;
      }
      const job = matches[0];
      if (job.runId !== admission.runId || job.runAttempt !== admission.runAttempt ||
          job.headSha !== admission.headSha ||
          job.status !== "completed" || job.conclusion !== "success") {
        failures.push({ code: "TRUSTED_ADMISSION_JOB_NOT_SUCCESS",
          detail: required.name + ": exact run/attempt/head SHA completed-success evidence is required." });
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      for (const stepName of required.steps) {
        const stepMatches = steps.filter(step => step?.name === stepName);
        if (stepMatches.length !== 1 || stepMatches[0].status !== "completed" || stepMatches[0].conclusion !== "success") {
          failures.push({ code: "TRUSTED_ADMISSION_STEP_NOT_SUCCESS",
            detail: required.name + ": " + stepName + ": exactly one completed-success step is required." });
        }
      }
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
    const trustedDispatch = factory.event === "workflow_dispatch" &&
      /^[0-9a-f]{40}$/i.test(input.currentBaseSha || "") && factory.trustedBaseSha === input.currentBaseSha;
    const factoryJobSha = trustedDispatch ? factory.trustedBaseSha : factory.headSha;
    if (factory.headSha !== input.currentHeadSha ||
        !Number.isSafeInteger(factory.workflowId) || factory.workflowId < 1 ||
        factory.workflowPath !== ".github/workflows/factory-local-loop-windows-validation.yml" ||
        (factory.event !== "pull_request" && !trustedDispatch) ||
        !Number.isSafeInteger(factory.runId) || factory.runId < 1 ||
        !Number.isSafeInteger(factory.runAttempt) || factory.runAttempt < 1) {
      failures.push({ code: "FACTORY_RUN_IDENTITY_INVALID",
        detail: "Applicable Factory E2E requires the exact trusted workflow path, authorized event, current HEAD SHA, run ID, and attempt." });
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
      if (job.runId !== factory.runId || job.runAttempt !== factory.runAttempt || job.headSha !== factoryJobSha ||
          job.status !== "completed" || job.conclusion !== "success") {
        failures.push({ code: job.conclusion === "skipped" ? "FACTORY_JOB_SKIPPED" : "FACTORY_JOB_NOT_SUCCESS",
          detail: `${REQUIRED_FACTORY_JOB}: job must belong to run ${factory.runId} attempt ${factory.runAttempt} and be completed/success; observed run=${job.runId || "UNKNOWN"}, attempt=${job.runAttempt || "UNKNOWN"}, ${job.status || "UNKNOWN"}/${job.conclusion || "UNKNOWN"}.` });
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      const requiredSteps = trustedDispatch
        ? [...REQUIRED_FACTORY_STEPS, "Authorize exact privileged Factory PR", "Confirm checkout of authorized Factory PR"]
        : REQUIRED_FACTORY_STEPS;
      for (const name of requiredSteps) {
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
  if (input.hasCurrentHeadChangesRequested === true) failures.push({ code: "REVIEW_CHANGES_REQUESTED", detail: "An effective non-author CHANGES_REQUESTED review is recorded against the current HEAD SHA." });
  else if (input.hasCurrentHeadApproval !== true) failures.push({ code: "APPROVAL_MISSING", detail: "No APPROVED review by someone other than the PR author is recorded against the current HEAD SHA." });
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

function matchesPullRequestRun(run, pull, associatedPulls) {
  if (run?.event !== "pull_request" || run.head_sha !== pull?.head?.sha ||
      run.head_branch !== pull.head.ref || !Array.isArray(run.pull_requests)) return false;
  const headRepositoryId = pull.head?.repo?.id;
  const baseRepositoryId = pull.base?.repo?.id;
  if (!Number.isSafeInteger(headRepositoryId) || headRepositoryId < 1 ||
      !Number.isSafeInteger(baseRepositoryId) || baseRepositoryId < 1) return false;
  const matchesIdentity = candidate =>
    candidate?.number === pull.number &&
    candidate.head?.ref === pull.head.ref &&
    candidate.head?.repo?.id === headRepositoryId &&
    candidate.base?.ref === pull.base.ref &&
    candidate.base?.repo?.id === baseRepositoryId;
  // GitHub may retain stale nested PR SHAs. The run's top-level SHA is authoritative,
  // but every nested association for this PR must still be unique and exact.
  if (Array.isArray(run.pull_requests) && run.pull_requests.length > 0) {
    const samePull = run.pull_requests.filter(candidate => candidate?.number === pull.number);
    return samePull.length === 1 && matchesIdentity(samePull[0]);
  }
  // Some completed/merged PR runs are returned with pull_requests: [].
  // Recover the association from GitHub's commit-to-PR endpoint; never infer
  // identity from title text or accept duplicate/conflicting target-PR entries.
  if (!Array.isArray(associatedPulls)) return false;
  const samePull = associatedPulls.filter(candidate => candidate?.number === pull.number);
  return samePull.length === 1 && matchesIdentity(samePull[0]);
}

function isNoopSkippedWorkflowRun(run, jobs) {
  return run?.status === "completed" &&
    run?.conclusion === "skipped" &&
    Array.isArray(jobs) &&
    jobs.length > 0 &&
    jobs.every(job => job?.status === "completed" && job?.conclusion === "skipped");
}

function matchesTrustedCandidateAdmissionRun(run, identity) {
  const { prNumber, headSha, baseSha, headRef, baseRef = "main", headRepoId, baseRepoId } = identity || {};
  if (typeof run?.display_title === "string" &&
      run.display_title.startsWith("Factory Trusted Candidate Admission metadata-only — ")) return false;
  if (run?.event !== "pull_request_target" || run.head_sha !== headSha ||
      run.head_branch !== headRef ||
      normalizeWorkflowPath(run.path) !== ".github/workflows/factory-candidate-admission.yml" ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 ||
      !Number.isSafeInteger(run.repository?.id) || run.repository.id !== baseRepoId ||
      !Number.isSafeInteger(prNumber) || prNumber < 1 ||
      !/^[0-9a-f]{40}$/i.test(headSha || "") || !/^[0-9a-f]{40}$/i.test(baseSha || "") ||
      typeof headRef !== "string" || headRef.length === 0 ||
      typeof baseRef !== "string" || baseRef.length === 0 ||
      !Number.isSafeInteger(headRepoId) || headRepoId < 1 ||
      !Number.isSafeInteger(baseRepoId) || baseRepoId < 1 || headRepoId !== baseRepoId) return false;

  const nestedAssociations = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  if (nestedAssociations.length > 0) {
    // Prefer GitHub's structured PR association. The top-level run head SHA is authoritative;
    // nested head.sha may be stale, so bind PR number/refs/base SHA and both repository IDs.
    if (!Number.isSafeInteger(prNumber) || prNumber < 1 ||
        !/^[0-9a-f]{40}$/i.test(baseSha || "") ||
        typeof headRef !== "string" || headRef.length === 0 ||
        typeof baseRef !== "string" || baseRef.length === 0 ||
        !Number.isSafeInteger(headRepoId) || !Number.isSafeInteger(baseRepoId) ||
        headRepoId !== baseRepoId) return false;
    const samePull = nestedAssociations.filter(candidate => candidate?.number === prNumber);
    return samePull.length === 1 &&
      samePull[0].head?.ref === headRef &&
      samePull[0].base?.ref === baseRef &&
      samePull[0].base?.sha === baseSha &&
      samePull[0].head?.repo?.id === headRepoId &&
      samePull[0].base?.repo?.id === baseRepoId;
  }

  // Older GitHub run payloads may omit nested PR associations; retain the exact
  // trusted run-name binding only for that metadata-absent compatibility case.
  return run.display_title === "Factory Trusted Candidate Admission — PR #" + prNumber +
    " — HEAD " + headSha + " — BASE " + baseSha;
}

// Frozen compatibility matcher for post-merge audits. Historical runs must be
// evaluated under the identity contract that existed before top-level branch/repository
// fields became mandatory. This does not authorize new candidate admissions.
function matchesHistoricalTrustedCandidateAdmissionRun(run, identity) {
  const { prNumber, headSha, baseSha, headRef, baseRef = "main", headRepoId, baseRepoId } = identity || {};
  if (run?.event !== "pull_request_target" || run.head_sha !== headSha ||
      normalizeWorkflowPath(run.path) !== ".github/workflows/factory-candidate-admission.yml" ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) return false;

  const nestedAssociations = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  if (nestedAssociations.length > 0) {
    if (!Number.isSafeInteger(prNumber) || prNumber < 1 ||
        !/^[0-9a-f]{40}$/i.test(baseSha || "") ||
        typeof headRef !== "string" || headRef.length === 0 ||
        typeof baseRef !== "string" || baseRef.length === 0 ||
        !Number.isSafeInteger(headRepoId) || !Number.isSafeInteger(baseRepoId) ||
        headRepoId !== baseRepoId) return false;
    const samePull = nestedAssociations.filter(candidate => candidate?.number === prNumber);
    return samePull.length === 1 &&
      samePull[0].head?.ref === headRef &&
      samePull[0].base?.ref === baseRef &&
      samePull[0].base?.sha === baseSha &&
      samePull[0].head?.repo?.id === headRepoId &&
      samePull[0].base?.repo?.id === baseRepoId;
  }
  return run.display_title === "Factory Trusted Candidate Admission — PR #" + prNumber +
    " — HEAD " + headSha + " — BASE " + baseSha;
}

async function selectHistoricalCandidateAdmissionRun(runs, identity, selectAttempt) {
  const { prNumber, headSha, baseSha } = identity || {};
  if (!Array.isArray(runs) || !Number.isSafeInteger(prNumber) || prNumber < 1 ||
      !/^[0-9a-f]{40}$/i.test(headSha || "") ||
      !/^[0-9a-f]{40}$/i.test(baseSha || "") || typeof selectAttempt !== "function") {
    throw new TypeError("Complete historical candidate admission evidence is required.");
  }
  const matching = runs.filter(run => matchesHistoricalTrustedCandidateAdmissionRun(run, identity));
  return matching.length ? selectAttempt(matching) : null;
}

function isMetadataOnlyTrustedCandidateAdmissionRun(run) {
  // The trusted admission workflow marks only metadata-only PR edits in its
  // server-generated run title. A skipped required run without this marker
  // remains evidence and must shadow older success so acceptance fails closed.
  return run?.event === "pull_request_target" &&
    normalizeWorkflowPath(run.path) === ".github/workflows/factory-candidate-admission.yml" &&
    typeof run.display_title === "string" &&
    run.display_title.startsWith("METADATA-ONLY — Factory Trusted Candidate Admission — PR #");
}

async function selectCandidateAdmissionRun(runs, identity, selectAttempt) {
  const { prNumber, headSha, baseSha } = identity || {};
  if (!Array.isArray(runs) || !Number.isSafeInteger(prNumber) || prNumber < 1 ||
      !/^[0-9a-f]{40}$/i.test(headSha || "") ||
      !/^[0-9a-f]{40}$/i.test(baseSha || "") || typeof selectAttempt !== "function") {
    throw new TypeError("Complete trusted candidate admission run evidence is required.");
  }
  const matching = runs.filter(run =>
    !isMetadataOnlyTrustedCandidateAdmissionRun(run) && matchesTrustedCandidateAdmissionRun(run, identity));
  return matching.length ? selectAttempt(matching) : null;
}

function candidateAdmissionBindingArtifactName({ runId, runAttempt, prNumber, headSha, baseSha }) {
  if (!Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(runAttempt) || runAttempt < 1 ||
      !Number.isSafeInteger(prNumber) || prNumber < 1 ||
      !/^[0-9a-f]{40}$/i.test(headSha || "") || !/^[0-9a-f]{40}$/i.test(baseSha || "")) {
    throw new TypeError("Complete immutable candidate admission binding identity is required.");
  }
  return `factory-admission-binding-run-${runId}-attempt-${runAttempt}-pr-${prNumber}-head-${headSha}-base-${baseSha}`;
}

// Classify only the workflow source fetched from the immutable PR base SHA.
// The legacy contract is narrowly recognized by its complete trusted TAP + SQLite
// evidence path and absence of every binding-v1 producer marker. Unknown or partial
// workflow shapes fail closed instead of silently downgrading the evidence contract.
function classifyTrustedAdmissionBindingContract(source) {
  if (typeof source !== "string" || source.length === 0 || source.length > 131072) return null;
  const legacyAnchors = [
    "name: Factory Trusted Candidate Admission",
    "Checkout trusted base policy",
    "Verify admission policy from trusted base before candidate checkout",
    "Upload candidate TAP report",
    "Execute and reopen one SQLite-backed Factory task",
    "Isolated trusted TAP verification",
    "Validate candidate TAP using isolated trusted parser",
  ];
  if (!legacyAnchors.every(anchor => source.includes(anchor))) return null;
  const bindingMarkers = [
    "Write immutable trusted admission base binding",
    "Upload immutable trusted admission base binding",
    "gcan.trusted-candidate-admission-binding.v1",
    "factory-admission-binding-run-",
  ];
  const present = bindingMarkers.filter(marker => source.includes(marker)).length;
  if (present === bindingMarkers.length) return "binding-v1";
  if (present === 0) return "legacy-v0";
  return null;
}

// The name is an index, not the binding itself. Validate the immutable manifest.
function matchesCandidateAdmissionBindingManifest(text, repository, identity) {
  try {
    candidateAdmissionBindingArtifactName(identity);
    if (typeof text !== "string" || text.length > 8192 || typeof repository !== "string" || !repository) return false;
    const manifest = JSON.parse(text);
    const expected = {
      schema: "gcan.trusted-candidate-admission-binding.v1",
      repository,
      workflow_path: ".github/workflows/factory-candidate-admission.yml",
      event: "pull_request_target",
      run_id: identity.runId,
      run_attempt: identity.runAttempt,
      pr_number: identity.prNumber,
      head_sha: identity.headSha,
      base_sha: identity.baseSha,
    };
    return manifest !== null && typeof manifest === "object" && !Array.isArray(manifest) &&
      Object.keys(manifest).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, value]) => Object.hasOwn(manifest, key) && manifest[key] === value);
  } catch {
    return false;
  }
}

// Gate and audit run on trusted Ubuntu hosts. Never extract archive paths to
// the workspace; read only the single expected file, with bounded output/time.
async function readCandidateAdmissionBindingZip(data) {
  const [{ mkdtempSync, writeFileSync, rmSync }, { tmpdir }, { join }, { execFileSync }] =
    await Promise.all([import("node:fs"), import("node:os"), import("node:path"), import("node:child_process")]);
  const bytes = Buffer.from(data);
  if (bytes.length < 1 || bytes.length > 65536) throw new Error("Invalid binding archive size");
  const directory = mkdtempSync(join(tmpdir(), "gcan-admission-binding-"));
  try {
    const archive = join(directory, "binding.zip");
    writeFileSync(archive, bytes, { flag: "wx" });
    const options = { encoding: "utf8", timeout: 5000, maxBuffer: 8192, stdio: ["ignore", "pipe", "pipe"] };
    const entries = execFileSync("unzip", ["-Z1", archive], options).trimEnd().split(/\r?\n/);
    if (entries.length !== 1 || entries[0] !== "trusted-admission-binding.json") throw new Error("Unexpected binding archive entries");
    return execFileSync("unzip", ["-p", archive, "trusted-admission-binding.json"], options);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function verifyCandidateAdmissionBindingArtifact(github, owner, repo, artifact, identity,
    readManifest = readCandidateAdmissionBindingZip) {
  if (!artifact || artifact.name !== candidateAdmissionBindingArtifactName(identity) ||
      artifact.expired !== false || !Number.isSafeInteger(artifact.id) || artifact.id < 1 ||
      !Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes < 1 || artifact.size_in_bytes > 65536) return false;
  try {
    const response = await github.rest.actions.downloadArtifact({
      owner, repo, artifact_id: artifact.id, archive_format: "zip",
      request: { signal: AbortSignal.timeout(15000) },
    });
    return matchesCandidateAdmissionBindingManifest(await readManifest(response.data), owner + "/" + repo, identity);
  } catch {
    return false;
  }
}


// Match only structured PR association fields here. Live acceptance checks the
// run's top-level repository/ref separately after ordering so a newer conflict
// remains visible as HOLD evidence instead of disappearing behind an older pass.
function matchesTrustedCandidateAdmissionAssociationRun(run, identity) {
  // When GitHub omits structured PR associations, accept only the separate
  // strict matcher’s exact PR/HEAD/BASE title plus matching top-level branch
  // and repository identity. This compatibility path cannot hide conflicts.
  if (run?.pull_requests == null ||
      (Array.isArray(run.pull_requests) && run.pull_requests.length === 0)) {
    return matchesTrustedCandidateAdmissionRun(run, identity);
  }
  // For structured associations, order the exact PR attempt before checking
  // top-level branch/repository identity. A newer conflicting attempt must
  // remain visible as HOLD evidence instead of disappearing behind old success.
  const { prNumber, headSha, baseSha, headRef, baseRef = "main", headRepoId, baseRepoId } = identity || {};
  if (typeof run?.display_title === "string" &&
      run.display_title.startsWith("Factory Trusted Candidate Admission metadata-only — ")) return false;
  if (run?.event !== "pull_request_target" || run.head_sha !== headSha ||
      normalizeWorkflowPath(run.path) !== ".github/workflows/factory-candidate-admission.yml" ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 ||
      !Number.isSafeInteger(prNumber) || prNumber < 1 ||
      !/^[0-9a-f]{40}$/i.test(headSha || "") || !/^[0-9a-f]{40}$/i.test(baseSha || "") ||
      typeof headRef !== "string" || headRef.length === 0 ||
      typeof baseRef !== "string" || baseRef.length === 0 ||
      !Number.isSafeInteger(headRepoId) || headRepoId < 1 ||
      !Number.isSafeInteger(baseRepoId) || baseRepoId < 1 || headRepoId !== baseRepoId ||
      !Array.isArray(run.pull_requests) || run.pull_requests.length === 0) return false;
  const samePull = run.pull_requests.filter(candidate => candidate?.number === prNumber);
  return samePull.length === 1 &&
    samePull[0].head?.ref === headRef &&
    samePull[0].base?.ref === baseRef &&
    samePull[0].base?.sha === baseSha &&
    samePull[0].head?.repo?.id === headRepoId &&
    samePull[0].base?.repo?.id === baseRepoId;
}

async function selectStructuredCandidateAdmissionRun(runs, identity, selectAttempt) {
  const { prNumber, headSha, baseSha } = identity || {};
  if (!Array.isArray(runs) || !Number.isSafeInteger(prNumber) || prNumber < 1 ||
      !/^[0-9a-f]{40}$/i.test(headSha || "") ||
      !/^[0-9a-f]{40}$/i.test(baseSha || "") || typeof selectAttempt !== "function") {
    throw new TypeError("Complete structured trusted candidate admission evidence is required.");
  }
  const matching = runs.filter(run => matchesTrustedCandidateAdmissionAssociationRun(run, identity));
  return matching.length ? selectAttempt(matching) : null;
}

function hasTrustedCandidateAdmissionTopLevelIdentity(run, identity) {
  const { headRef, baseRepoId } = identity || {};
  return typeof headRef === "string" && run?.head_branch === headRef &&
    Number.isSafeInteger(baseRepoId) && Number.isSafeInteger(run?.repository?.id) &&
    run.repository.id === baseRepoId;
}

// Additive cutover API: order exact structured attempts before checking
// top-level identity, so conflicting newer evidence remains visible to the Gate.
module.exports = {
  TRUSTED_ADMISSION_IDENTITY_CONTRACT,
  TRUSTED_ADMISSION_BINDING_ARTIFACT_CONTRACT,
  classifyTrustedAdmissionBindingContract,
  candidateAdmissionBindingArtifactName,
  matchesCandidateAdmissionBindingManifest,
  verifyCandidateAdmissionBindingArtifact,
  matchesTrustedCandidateAdmissionAssociationRun,
  selectStructuredCandidateAdmissionRun,
  hasTrustedCandidateAdmissionTopLevelIdentity,
  REQUIRED_FACTORY_STEPS,
  REQUIRED_CANDIDATE_ADMISSION_JOBS,
  REQUIRED_HISTORICAL_CANDIDATE_ADMISSION_JOBS,
  isCandidateAdmissionPolicyApplicable,
  isFactoryCandidateAdmissionApplicable,
  matchesRequiredJobName,
  REQUIRED_TRUSTED_CANDIDATE_ADMISSION_JOBS,
  REQUIRED_CI_JOBS,
  REQUIRED_FACTORY_JOB,
  evaluateAcceptance,
  isFactoryAcceptanceApplicable,
  isMetadataOnlyCiRun,
  matchesPullRequestRun,
  matchesTrustedCandidateAdmissionRun,
  matchesHistoricalTrustedCandidateAdmissionRun,
  isNoopSkippedWorkflowRun,
  normalizeWorkflowPath,
  isMetadataOnlyTrustedCandidateAdmissionRun,
  selectCandidateAdmissionRun,
  selectHistoricalCandidateAdmissionRun,
};
