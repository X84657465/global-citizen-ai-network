const REQUIRED_CI_JOBS = [
  "Resolve exact candidate PR metadata",
  "Windows Runner quality gates — tests, types, lint, audit and production build",
  "Windows Ollama and local execution integration",
  "Windows Supabase migrations, PostgreSQL and RLS integration",
];
// Treat the portable quality gate as one required job across the runner migration.
// The legacy display name remains the stable logical key for existing consumers.
function matchesRequiredJobName(requiredName, observedName) {
  return observedName === requiredName ||
    (requiredName === "Windows Runner quality gates — tests, types, lint, audit and production build" &&
      observedName === "Linux hosted quality gates — tests, types, lint, audit and production build");
}
const REQUIRED_FACTORY_JOB = "Windows local queue, worker and SQLite read-back";
const REQUIRED_FACTORY_AGENT_JOB = "Linux Ollama agent and sandbox read-back";
const REQUIRED_TRUSTED_LIVE_FENCING_JOB = "Trusted main Coordinator smoke — no candidate checkout";
const REQUIRED_TRUSTED_LIVE_FENCING_STEPS = Object.freeze([
  "Verify trusted main ref and candidate identity before requesting OIDC",
  "Re-fetch exact owner PR and bind candidate HEAD",
  "Verify GitHub Actions OIDC identity claims and cross-executor lease fencing"
]);
const REQUIRED_FACTORY_STEPS = Object.freeze([
  "Verify trusted workflow policy",
  "Verify exact checked-out candidate",
  "Verify local Factory source syntax",
  "Exercise desktop one-click Windows supervisor harness",
  "Run local Factory queue, adapter, worker and process-tree tests",
  "Execute one real SQLite-backed local queue task and reopen evidence"
]);
const REQUIRED_FACTORY_AGENT_STEPS = Object.freeze([
  "Verify trusted workflow policy",
  "Verify exact checked-out candidate",
  "Verify Docker Engine and preload the pinned network-disabled sandbox image",
  "Install and start Ollama and preload the pinned model",
  "Execute one real Ollama-to-sandbox agent task and reopen evidence"
]);

function isPullRequestBasedOnCurrentMain({
  baseSha,
  currentBaseSha,
  headSha,
  baseToCurrentStatus,
  currentToHeadStatus,
} = {}) {
  const validSha = value => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
  const provesAncestor = status => status === "ahead" || status === "identical";
  return validSha(baseSha) && validSha(currentBaseSha) && validSha(headSha) &&
    provesAncestor(baseToCurrentStatus) && provesAncestor(currentToHeadStatus);
}

function evaluateAcceptance(input) {
  const failures = [];
  const validSha = value => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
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
    const matches = jobs.filter(job => matchesRequiredJobName(name, job.name));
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
        factory.event !== "pull_request_target" ||
        !Number.isSafeInteger(factory.runId) || factory.runId < 1 ||
        !Number.isSafeInteger(factory.runAttempt) || factory.runAttempt < 1) {
      failures.push({ code: "FACTORY_RUN_IDENTITY_INVALID",
        detail: "Applicable Factory E2E requires the exact trusted workflow path, pull_request_target event, current HEAD SHA, run ID, and attempt." });
    }
    if (factory.status !== "completed" || factory.conclusion !== "success") {
      failures.push({ code: "FACTORY_NOT_SUCCESS",
        detail: `Factory E2E workflow run must be completed/success; observed ${factory.status || "UNKNOWN"}/${factory.conclusion || "UNKNOWN"}.` });
    }
    const factoryRunHeadSha = factory.event === "pull_request_target"
      ? factory.runHeadSha
      : factory.headSha;
    if (factory.event === "pull_request_target" &&
        (!validSha(factory.runCandidateHeadSha) || factory.runCandidateHeadSha !== factory.headSha)) {
      failures.push({ code: "FACTORY_RUN_CANDIDATE_SHA_INVALID",
        detail: "The immutable target-run name must bind the exact current candidate PR HEAD SHA." });
    }
    if (factory.event === "pull_request_target" &&
        (!validSha(factory.runHeadSha) || factory.runHeadSha !== factory.headSha || !validSha(factory.runBaseSha))) {
      failures.push({ code: "FACTORY_RUN_HEAD_SHA_INVALID",
        detail: "The pull_request_target run HEAD must equal the exact candidate PR HEAD; the trusted base SHA is bound separately in the immutable run name." });
    }
    if (factory.event === "pull_request_target" && !validSha(factory.runBaseSha)) {
      failures.push({ code: "FACTORY_RUN_BASE_SHA_INVALID",
        detail: "Trusted pull_request_target evidence must retain the exact workflow base SHA from its immutable run name." });
    }
    if (typeof input.currentBaseSha === "string") {
      if (factory.runBaseSha !== input.currentBaseSha && factory.runBaseIsAncestorOfCurrentMain !== true) {
        failures.push({ code: "FACTORY_BASE_SHA_MISMATCH",
          detail: "Factory E2E must use the current main base SHA or a trusted workflow base SHA proven to be its ancestor." });
      }
    } else if (factory.runBaseIsAncestorOfMerge !== true) {
      failures.push({ code: "FACTORY_RUN_BASE_NOT_ANCESTOR_OF_MERGE",
        detail: "Post-merge audit must prove the trusted base SHA recorded in the target run name is an ancestor of the immutable merge commit." });
    }
    const factoryJobs = Array.isArray(factory.jobs) ? factory.jobs : [];
    const requiredFactoryJobs = [
      { name: REQUIRED_FACTORY_JOB, steps: REQUIRED_FACTORY_STEPS },
      { name: REQUIRED_FACTORY_AGENT_JOB, steps: REQUIRED_FACTORY_AGENT_STEPS }
    ];
    for (const required of requiredFactoryJobs) {
      const matches = factoryJobs.filter(job => job.name === required.name);
      if (matches.length !== 1) {
        failures.push({ code: matches.length === 0 ? "FACTORY_JOB_MISSING" : "FACTORY_JOB_DUPLICATE",
          detail: `Expected exactly one ${required.name} job in Factory run ${factory.runId || "UNKNOWN"} attempt ${factory.runAttempt || "UNKNOWN"}; observed ${matches.length}.` });
        continue;
      }
      const job = matches[0];
      if (job.runId !== factory.runId || job.runAttempt !== factory.runAttempt || job.headSha !== factoryRunHeadSha ||
          job.status !== "completed" || job.conclusion !== "success") {
        failures.push({ code: job.conclusion === "skipped" ? "FACTORY_JOB_SKIPPED" : "FACTORY_JOB_NOT_SUCCESS",
          detail: `${required.name}: job must belong to run ${factory.runId} attempt ${factory.runAttempt} and exact workflow-run HEAD ${factoryRunHeadSha}; observed run=${job.runId || "UNKNOWN"}, attempt=${job.runAttempt || "UNKNOWN"}, head=${job.headSha || "UNKNOWN"}, ${job.status || "UNKNOWN"}/${job.conclusion || "UNKNOWN"}.` });
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      for (const name of required.steps) {
        const stepMatches = steps.filter(step => step?.name === name);
        if (stepMatches.length !== 1) {
          failures.push({ code: stepMatches.length === 0 ? "FACTORY_STEP_MISSING" : "FACTORY_STEP_DUPLICATE",
            detail: `${required.name} / ${name}: expected exactly one critical step; observed ${stepMatches.length}.` });
        } else if (stepMatches[0].status !== "completed" || stepMatches[0].conclusion !== "success") {
          failures.push({ code: "FACTORY_STEP_NOT_SUCCESS",
            detail: `${required.name} / ${name}: critical step must be completed/success; observed ${stepMatches[0].status || "UNKNOWN"}/${stepMatches[0].conclusion || "UNKNOWN"}.` });
        }
      }
    }
  }
  if (factory.applicable) {
    const trusted = input.trustedLiveFencing || {};
    const expectedDisplayTitle = Number.isSafeInteger(input.prNumber) && input.prNumber > 0 && input.currentHeadSha
      ? `Factory Trusted Live Fencing PR-${input.prNumber} @ ${input.currentHeadSha}` : null;
    if (!Number.isSafeInteger(trusted.workflowId) || trusted.workflowId < 1 ||
        !Number.isSafeInteger(input.expectedTrustedWorkflowId) || trusted.workflowId !== input.expectedTrustedWorkflowId ||
        trusted.workflowPath !== ".github/workflows/factory-local-loop-windows-validation.yml" ||
        trusted.event !== "workflow_dispatch" ||
        !Number.isSafeInteger(trusted.runId) || trusted.runId < 1 ||
        !Number.isSafeInteger(trusted.runAttempt) || trusted.runAttempt < 1 ||
        trusted.candidatePrNumber !== input.prNumber ||
        trusted.candidateHeadSha !== input.currentHeadSha ||
        trusted.displayTitle !== expectedDisplayTitle ||
        trusted.trustedRef !== "refs/heads/main" ||
        typeof trusted.actor !== "string" || trusted.actor.toLowerCase() !== String(input.repositoryOwner || "").toLowerCase() ||
        typeof trusted.triggeringActor !== "string" || trusted.triggeringActor.toLowerCase() !== String(input.repositoryOwner || "").toLowerCase() ||
        !validSha(trusted.trustedHeadSha)) {
      failures.push({ code: "TRUSTED_FENCING_RUN_IDENTITY_INVALID",
        detail: "Trusted live fencing requires an owner-created main workflow_dispatch run whose workflow, run identity, PR number, candidate SHA, main ref, original actor, triggering actor, and run title all match; collaborator-triggered re-runs are rejected." });
    }
    if (typeof input.currentBaseSha === "string") {
      if (!validSha(input.currentBaseSha) ||
          (trusted.trustedHeadSha !== input.currentBaseSha && trusted.trustedHeadIsAncestorOfBase !== true)) {
        failures.push({ code: "TRUSTED_FENCING_BASE_SHA_MISMATCH",
          detail: "Trusted live fencing must run from the current main base SHA or a commit proven to be its ancestor; stale or divergent evidence is rejected." });
      }
    } else if (trusted.trustedHeadIsAncestorOfMerge !== true) {
      failures.push({ code: "TRUSTED_FENCING_NOT_ANCESTOR_OF_MERGE",
        detail: "Post-merge audit must prove the trusted main workflow revision is an ancestor of the immutable merge commit." });
    }
    const createdAt = Date.parse(trusted.createdAt || "");
    const completedAt = Date.parse(trusted.completedAt || "");
    if (!Number.isFinite(createdAt) || !Number.isFinite(completedAt) || createdAt > completedAt ||
        (Number.isFinite(input.evidenceCutoff) && completedAt >= input.evidenceCutoff)) {
      failures.push({ code: "TRUSTED_FENCING_TIME_INVALID",
        detail: "Trusted live fencing must have a valid creation/completion interval and, for merge audit, complete before the merge cutoff." });
    }
    if (trusted.status !== "completed" || trusted.conclusion !== "success") {
      failures.push({ code: "TRUSTED_FENCING_NOT_SUCCESS",
        detail: `Trusted live fencing must be completed/success; observed ${trusted.status || "UNKNOWN"}/${trusted.conclusion || "UNKNOWN"}.` });
    }
    const trustedJobs = Array.isArray(trusted.jobs) ? trusted.jobs : [];
    const matchingTrustedJobs = trustedJobs.filter(job => job.name === REQUIRED_TRUSTED_LIVE_FENCING_JOB);
    if (matchingTrustedJobs.length !== 1) {
      failures.push({ code: matchingTrustedJobs.length === 0 ? "TRUSTED_FENCING_JOB_MISSING" : "TRUSTED_FENCING_JOB_DUPLICATE",
        detail: `Expected exactly one ${REQUIRED_TRUSTED_LIVE_FENCING_JOB} job in trusted run ${trusted.runId || "UNKNOWN"} attempt ${trusted.runAttempt || "UNKNOWN"}; observed ${matchingTrustedJobs.length}.` });
    } else {
      const job = matchingTrustedJobs[0];
      const jobCompletedAt = Date.parse(job.completedAt || "");
      if (!Number.isSafeInteger(job.id) || job.id < 1 ||
          job.runId !== trusted.runId || job.runAttempt !== trusted.runAttempt ||
          job.headSha !== trusted.trustedHeadSha ||
          job.status !== "completed" || job.conclusion !== "success") {
        failures.push({ code: "TRUSTED_FENCING_JOB_NOT_SUCCESS",
          detail: `${REQUIRED_TRUSTED_LIVE_FENCING_JOB}: job ID, run ID, attempt, trusted main SHA, and completed/success state must match the selected workflow run.` });
      }
      if (!Number.isFinite(jobCompletedAt) || jobCompletedAt < createdAt || jobCompletedAt > completedAt ||
          (Number.isFinite(input.evidenceCutoff) && jobCompletedAt >= input.evidenceCutoff)) {
        failures.push({ code: "TRUSTED_FENCING_JOB_TIME_INVALID",
          detail: "Trusted fencing job must complete within its selected run and before the merge cutoff." });
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      for (const name of REQUIRED_TRUSTED_LIVE_FENCING_STEPS) {
        // Older trusted main runs used the PR-specific name only for PR 789.
        // Count both spellings as one logical step to reject ambiguous evidence.
        const legacyName = name === "Re-fetch exact owner PR and bind candidate HEAD" && input.prNumber === 789
          ? "Re-fetch exact owner PR #789 and bind candidate HEAD" : null;
        const matches = steps.filter(step => step?.name === name || (legacyName !== null && step?.name === legacyName));
        if (matches.length !== 1) {
          failures.push({ code: matches.length === 0 ? "TRUSTED_FENCING_STEP_MISSING" : "TRUSTED_FENCING_STEP_DUPLICATE",
            detail: `${name}: expected exactly one critical trusted fencing step; observed ${matches.length}.` });
        } else if (matches[0].status !== "completed" || matches[0].conclusion !== "success") {
          failures.push({ code: "TRUSTED_FENCING_STEP_NOT_SUCCESS",
            detail: `${name}: critical trusted fencing step must be completed/success; observed ${matches[0].status || "UNKNOWN"}/${matches[0].conclusion || "UNKNOWN"}.` });
        }
      }
    }
  }
  if (input.hasCurrentHeadApproval !== true) failures.push({ code: "APPROVAL_MISSING", detail: "No effective non-author APPROVED review against the current HEAD SHA, or an unresolved non-author CHANGES_REQUESTED review remains." });
  if (input.mergeable !== true) failures.push({ code: input.mergeable === false ? "NOT_MERGEABLE" : "MERGEABILITY_UNKNOWN", detail: "GitHub must explicitly report mergeable=true; false or unknown is rejected." });
  if (input.draft !== false) failures.push({ code: "DRAFT_NOT_READY", detail: "Pull request must be Ready for review, not Draft." });
  return { accepted: failures.length === 0, currentHeadSha: input.currentHeadSha || "UNKNOWN",
    ciRun: { runId: ci.runId || null, runAttempt: ci.runAttempt || null },
    preflight: preflight.applicable ? "REQUIRED" : "NOT_APPLICABLE",
    factory: factory.applicable ? "REQUIRED" : "NOT_APPLICABLE",
    trustedLiveFencing: factory.applicable ? "REQUIRED" : "NOT_APPLICABLE",
    failures, requiredCiJobs: REQUIRED_CI_JOBS,
    requiredFactoryJobs: factory.applicable ? [REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_AGENT_JOB] : [],
    requiredTrustedLiveFencingJob: factory.applicable ? REQUIRED_TRUSTED_LIVE_FENCING_JOB : null };
}
function normalizeWorkflowPath(path) {
  return typeof path === "string" ? path.replace(/@.*$/, "") : null;
}

function isMetadataOnlyCiRun(run, headSha) {
  return run.event === "pull_request" && normalizeWorkflowPath(run.path) === ".github/workflows/ci.yml" &&
    run.head_sha === headSha && run.display_title === "CI metadata-only — " + headSha;
}

function parseFactoryTargetRunTitle(run) {
  const title = typeof run === "string" ? run : run?.display_title;
  const match = /^Factory candidate validation PR-(\d+) @ ([0-9a-f]{40}) base ([0-9a-f]{40})$/i.exec(title || "");
  if (!match) return null;
  const prNumber = Number(match[1]);
  if (!Number.isSafeInteger(prNumber) || prNumber < 1) return null;
  return { prNumber, candidateHeadSha: match[2].toLowerCase(), trustedBaseSha: match[3].toLowerCase() };
}

function matchesPullRequestRun(run, pull, fallbackEvidence, event = "pull_request") {
  // Reject incomplete identity before comparing fields: equal missing values are not evidence.
  if (!Number.isSafeInteger(pull?.number) || pull.number < 1 ||
      typeof pull.head?.sha !== "string" || !/^[0-9a-f]{40}$/i.test(pull.head.sha) ||
      typeof pull.head.ref !== "string" || !pull.head.ref.trim() ||
      typeof pull.base?.ref !== "string" || !pull.base.ref.trim()) return false;
  if (!["pull_request", "pull_request_target"].includes(event) || run?.event !== event) return false;

  // pull_request_target executes trusted base workflow code, while REST run
  // metadata retains the candidate PR HEAD/ref/repository. The immutable run-name
  // separately binds the trusted workflow base SHA.
  if (event === "pull_request_target") {
    const associations = run.pull_requests;
    const hasNoAssociation = associations == null ||
      (Array.isArray(associations) && associations.length === 0);
    const hasOneAssociation = Array.isArray(associations) && associations.length === 1 &&
      associations[0] && typeof associations[0] === "object" && !Array.isArray(associations[0]);
    if (!hasNoAssociation && !hasOneAssociation) return false;
    const candidate = hasOneAssociation ? associations[0] : null;
    const identity = parseFactoryTargetRunTitle(run);
    const headRepoId = pull.head?.repo?.id;
    const baseRepoId = pull.base?.repo?.id;
    return identity !== null &&
      identity.prNumber === pull.number &&
      identity.candidateHeadSha === pull.head.sha &&
      /^[0-9a-f]{40}$/i.test(identity.trustedBaseSha) &&
      run.head_sha === pull.head.sha &&
      run.head_branch === pull.head.ref &&
      Number.isSafeInteger(headRepoId) && headRepoId > 0 &&
      Number.isSafeInteger(baseRepoId) && baseRepoId > 0 &&
      run.head_repository?.id === headRepoId &&
      run.repository?.id === baseRepoId &&
      (!candidate || (
        candidate.number === pull.number &&
        candidate.head?.ref === pull.head.ref &&
        candidate.head?.repo?.id === headRepoId &&
        candidate.base?.ref === pull.base.ref &&
        candidate.base?.repo?.id === baseRepoId
      ));
  }

  if (run.head_sha !== pull.head.sha || run.head_branch !== pull.head.ref) return false;
  // GitHub can omit pull_requests entirely. A caller may enable the fallback
  // only after proving this exact head branch/SHA/base identifies one PR.
  if (run.pull_requests == null || (Array.isArray(run.pull_requests) && run.pull_requests.length === 0)) {
    const expectedHeadRepository = pull.head?.repo?.full_name;
    return typeof expectedHeadRepository === "string" && expectedHeadRepository.length > 0 &&
      run.head_repository?.full_name === expectedHeadRepository &&
      Number.isSafeInteger(pull.head.repo.id) && pull.head.repo.id > 0 &&
      Number.isSafeInteger(pull.base?.repo?.id) && pull.base.repo.id > 0 &&
      run.head_repository?.id === pull.head.repo.id &&
      run.repository?.id === pull.base.repo.id &&
      isUnambiguousPullRequestFallback(run, pull, fallbackEvidence?.candidates) &&
      hasHistoricalBaseEvidence(run, pull, fallbackEvidence.issueEvents);
  }
  // GitHub may retain a stale nested PR association SHA for pull_request.
  // The top-level run SHA remains authoritative for that event.
  if (!Array.isArray(run.pull_requests) || run.pull_requests.length !== 1) return false;
  const candidate = run.pull_requests[0];
  const headRepoId = pull.head?.repo?.id;
  const baseRepoId = pull.base?.repo?.id;
  return Number.isSafeInteger(headRepoId) && headRepoId > 0 &&
    Number.isSafeInteger(baseRepoId) && baseRepoId > 0 &&
    run.head_repository?.id === headRepoId &&
    run.repository?.id === baseRepoId &&
    candidate?.number === pull.number &&
    candidate.head?.ref === pull.head.ref &&
    candidate.head?.repo?.id === headRepoId &&
    candidate.base?.ref === pull.base.ref &&
    candidate.base?.repo?.id === baseRepoId;
}

function hasHistoricalBaseEvidence(run, pull, issueEvents) {
  if (!Array.isArray(issueEvents) || !pull.base?.ref) return false;
  const runCreatedAt = Date.parse(run.created_at || "");
  const pullCreatedAt = Date.parse(pull.created_at || "");
  const mergedAt = Date.parse(pull.merged_at || "");
  if (!Number.isFinite(pullCreatedAt) || !Number.isFinite(runCreatedAt) ||
      !Number.isFinite(mergedAt) || runCreatedAt < pullCreatedAt || runCreatedAt >= mergedAt) return false;

  // Anchor the paginated issue events to this merge. GitHub timestamps have second
  // precision, so a base change in the run's creation second is ambiguous too.
  return issueEvents.some(entry => entry?.event === "merged" && Date.parse(entry.created_at) === mergedAt) &&
    issueEvents.every(entry => typeof entry?.event === "string" &&
      (entry.event !== "base_ref_changed" || Date.parse(entry.created_at) < runCreatedAt));
}

function selectLatestPreMergeAttempt(attempts, evidenceCutoff) {
  const cutoff = typeof evidenceCutoff === "number"
    ? evidenceCutoff
    : Date.parse(evidenceCutoff || "");
  if (!Array.isArray(attempts) || !Number.isFinite(cutoff)) {
    return { status: "invalid_evidence_cutoff", attempt: null };
  }

  const candidates = [];
  for (const attempt of attempts) {
    const startedAt = Date.parse(attempt?.startedAt || "");
    if (!Number.isFinite(startedAt)) {
      if (["queued", "requested", "waiting", "pending"].includes(attempt?.status)) continue;
      return { status: "unknown_attempt_start_time", attempt: attempt || null };
    }
    if (startedAt <= cutoff) candidates.push({ attempt, startedAt });
  }
  if (candidates.length === 0) return { status: "no_pre_merge_attempt", attempt: null };

  candidates.sort((left, right) => right.startedAt - left.startedAt);
  const latest = candidates[0];
  if (candidates.some(({ startedAt, attempt }) => startedAt === latest.startedAt &&
      (attempt.runId !== latest.attempt.runId || attempt.runAttempt !== latest.attempt.runAttempt))) {
    return { status: "ambiguous_attempt_start_time", attempt: null };
  }
  return { status: "selected", attempt: latest.attempt };
}

function splitCreatedAtRange(startAt, endAt) {
  const startMs = typeof startAt === "number" ? startAt : Date.parse(startAt || "");
  const endMs = typeof endAt === "number" ? endAt : Date.parse(endAt || "");
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) return null;

  const firstSecond = Math.floor(startMs / 1000);
  const lastSecond = Math.floor(endMs / 1000);
  if (lastSecond <= firstSecond) return null;

  const middleSecond = Math.floor((firstSecond + lastSecond) / 2);
  const isoSecond = (second) => new Date(second * 1000).toISOString().replace(".000Z", "Z");
  return [
    { start: isoSecond(firstSecond), end: isoSecond(middleSecond) },
    { start: isoSecond(middleSecond + 1), end: isoSecond(lastSecond) },
  ];
}

async function collectCompleteWorkflowRuns({ query, startAt, endAt, fetchRuns, maxResults = 1000 }) {
  const startMs = typeof startAt === "number" ? startAt : Date.parse(startAt || "");
  const endMs = typeof endAt === "number" ? endAt : Date.parse(endAt || "");
  if (!query || typeof fetchRuns !== "function" || !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) || startMs > endMs ||
      !Number.isSafeInteger(maxResults) || maxResults < 1) {
    throw new TypeError("A valid query, fetch function, time range, and result cap are required.");
  }

  const collect = async (fromMs, toMs) => {
    const firstSecond = Math.floor(fromMs / 1000);
    const lastSecond = Math.floor(toMs / 1000);
    const isoSecond = (second) => new Date(second * 1000).toISOString().replace(".000Z", "Z");
    const runs = await fetchRuns({
      ...query,
      created: isoSecond(firstSecond) + ".." + isoSecond(lastSecond),
      per_page: 100,
    });
    if (!Array.isArray(runs)) throw new Error("Workflow run history response is incomplete.");
    if (runs.length < maxResults) return runs;

    const windows = splitCreatedAtRange(firstSecond * 1000, lastSecond * 1000);
    if (!windows) {
      throw new Error("Workflow run history reached the " + maxResults +
        "-result API cap within one second; refusing incomplete evidence.");
    }
    const older = await collect(Date.parse(windows[0].start), Date.parse(windows[0].end));
    const newer = await collect(Date.parse(windows[1].start), Date.parse(windows[1].end));
    return older.concat(newer);
  };

  const runs = await collect(startMs, endMs);
  const unique = new Map();
  for (const run of runs) {
    if (!Number.isSafeInteger(run?.id)) {
      throw new Error("Workflow run history contains an entry without a valid numeric run ID.");
    }
    unique.set(run.id, run);
  }
  return [...unique.values()];
}


function matchesManualMergeBackfill(pr, inputs, repositoryFullName) {
  const validSha = value => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
  const sourceHeadSha = inputs?.source_head_sha;
  const mergeCommitSha = inputs?.merge_commit_sha;
  const inputPrNumber = Number(inputs?.pr_number);
  const createdAt = Date.parse(pr?.created_at || "");
  const mergedAt = Date.parse(pr?.merged_at || "");
  return Boolean(
    pr && pr.state === "closed" && pr.merged === true &&
    Number.isSafeInteger(inputPrNumber) && inputPrNumber > 0 && pr.number === inputPrNumber &&
    pr.base?.ref === "main" &&
    typeof repositoryFullName === "string" && repositoryFullName.length > 0 &&
    pr.base?.repo?.full_name?.toLowerCase() === repositoryFullName.toLowerCase() &&
    typeof pr.head?.ref === "string" && pr.head.ref.length > 0 &&
    validSha(sourceHeadSha) && validSha(pr.head?.sha) &&
    sourceHeadSha.toLowerCase() === pr.head.sha.toLowerCase() &&
    validSha(mergeCommitSha) && validSha(pr.merge_commit_sha) &&
    mergeCommitSha.toLowerCase() === pr.merge_commit_sha.toLowerCase() &&
    Number.isFinite(createdAt) && Number.isFinite(mergedAt) && createdAt <= mergedAt
  );
}

function getPullRequestHeadFilter(pull) {
  const owner = pull?.head?.repo?.owner?.login;
  const ref = pull?.head?.ref;
  return typeof owner === "string" && owner.length > 0 &&
    typeof ref === "string" && ref.length > 0 ? owner + ":" + ref : null;
}

function isUnambiguousPullRequestFallback(run, pull, candidates) {
  const headRepo = pull?.head?.repo?.full_name;
  const headRef = pull?.head?.ref;
  const runCreatedAt = Date.parse(run?.created_at || "");
  if (!Number.isSafeInteger(pull?.number) || !headRepo || !headRef ||
      !Number.isFinite(runCreatedAt) || !Array.isArray(candidates)) return false;

  // A same-branch PR may have advanced to a different SHA since this run.
  // It is only safe to exclude a possible competitor if it opened later.
  // Missing identity fields or timestamps leave the candidate ambiguous.
  const possiblePulls = candidates.filter(candidate => {
    const candidateRepoId = candidate?.head?.repo?.id;
    const candidateRef = candidate?.head?.ref;
    if ((Number.isSafeInteger(candidateRepoId) && candidateRepoId > 0 && candidateRepoId !== pull.head.repo.id) ||
        (typeof candidateRef === "string" && candidateRef !== "" && candidateRef !== headRef)) return false;
    return !(Date.parse(candidate?.created_at || "") > runCreatedAt);
  });
  return possiblePulls.length === 1 &&
    possiblePulls[0]?.number === pull.number &&
    possiblePulls[0]?.head?.repo?.full_name === headRepo &&
    possiblePulls[0]?.head?.repo?.id === pull.head.repo.id &&
    possiblePulls[0]?.base?.repo?.id === pull.base?.repo?.id &&
    possiblePulls[0]?.base?.ref === pull.base?.ref &&
    possiblePulls[0]?.head?.ref === headRef;
}

// Advisory path classification; not authority to widen trusted E2E admission.
const FACTORY_E2E_EXACT_PATHS = new Set([
  "scripts/factory-local.mjs",
  "scripts/run-unit-tests.mjs",
  "scripts/pr-acceptance-policy.cjs",
  "lib/github-pagination.mjs",
  "tests/pr-acceptance-policy.test.mjs",
  "tests/pr-acceptance-run-association.test.mjs",
  "tests/factory-local-loop-e2e-oracle.test.mjs",
  ".github/workflows/factory-local-loop-windows-validation.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/agent-task-preflight.yml",
  ".github/workflows/main-merge-audit.yml",
  ".github/workflows/pr-acceptance.yml",
  "lib/agent-task-validation.mjs",
  "lib/agent-plan-validation.mjs",
  "lib/agent-patch-validation.mjs",
  "lib/agent-task-queue.mjs",
  "lib/agent-path-safety.mjs",
  "lib/agent-scratch-evidence.mjs",
  "lib/agent-failure-scope.mjs",
  "lib/agent-factory-policy.mjs",
  "lib/ollama-patch-batches.mjs",
  "lib/ollama-generate-stream.mjs",
  "lib/github-api-client.mjs",
  "scripts/prepare-agent-task.mjs",
  "scripts/select-agent-task.mjs",
  "scripts/generate-agent-plan.mjs",
  "scripts/generate-agent-patch.mjs",
  "scripts/apply-agent-patch-to-scratch.mjs",
  "scripts/windows/Start-FactoryWorker.ps1",
  "scripts/windows/Test-FactoryWorker.ps1",
  "tests/agent-task-validation.test.mjs",
  "tests/agent-plan-validation.test.mjs",
  "tests/agent-patch-validation.test.mjs",
  "tests/agent-task-queue.test.mjs",
  "tests/agent-path-safety.test.mjs",
  "tests/agent-scratch-evidence.test.mjs",
  "tests/agent-failure-scope.test.mjs",
  "tests/agent-factory-policy.test.mjs",
  "tests/ollama-patch-batches.test.mjs",
  "tests/ollama-generate-stream.test.mjs",
  "tests/github-api-client.test.mjs",
  "tests/github-pagination.test.mjs",
  "tests/factory-local-loop-workflow-policy.test.mjs",
  "tests/ci-trigger-policy.test.mjs"
]);
const FACTORY_E2E_PREFIXES = Object.freeze([
  "lib/agent-factory-",
  "lib/agent-factory/",
  "lib/agent-publisher-",
  "lib/agent-task-pr-metadata",
  "scripts/agent-factory-",
  "scripts/agent-factory/",
  "scripts/factory-coordinator-",
  "scripts/publish-agent-patch",
  "scripts/resolve-agent-task-pr",
  "scripts/generate-agent-patch",
  "scripts/apply-agent-patch-to-scratch",
  "supabase/functions/factory-coordinator/",
  "tests/agent-factory",
  "tests/agent-publisher",
  "tests/agent-task-pr-metadata",
  "tests/factory-coordinator-"
]);

function isFactoryE2EPath(value) {
  return typeof value === "string" &&
    (FACTORY_E2E_EXACT_PATHS.has(value) || /^supabase\/(?:migrations|tests)\/[^/]+\.sql$/.test(value) || FACTORY_E2E_PREFIXES.some(prefix => value.startsWith(prefix)));
}

function isFactoryE2EApplicable(changedFiles, expectedChangedFiles) {
  // The paginated API can return a partial list. Never use incomplete or
  // ambiguous metadata to mark Factory E2E as not applicable.
  if (!Number.isSafeInteger(expectedChangedFiles) || expectedChangedFiles < 0 ||
      !Array.isArray(changedFiles) || changedFiles.length !== expectedChangedFiles ||
      changedFiles.some(file =>
        !file || typeof file.filename !== "string" || !file.filename.trim() ||
        (file.status === "renamed" && (typeof file.previous_filename !== "string" || !file.previous_filename.trim())) ||
        (file.previous_filename != null && (typeof file.previous_filename !== "string" || !file.previous_filename.trim()))) ||
      new Set(changedFiles.map(file => file.filename)).size !== changedFiles.length ||
      new Set(changedFiles.map(file => file.previous_filename).filter(value => value != null)).size !== changedFiles.filter(file => file.previous_filename != null).length) {
    throw new Error("Factory path classification requires complete changed-file metadata.");
  }
  return changedFiles.some(file => [file.filename, file.previous_filename].some(isFactoryE2EPath));
}

module.exports = { matchesRequiredJobName, isFactoryE2EPath, isFactoryE2EApplicable, REQUIRED_CI_JOBS, REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_AGENT_JOB, REQUIRED_FACTORY_STEPS, REQUIRED_FACTORY_AGENT_STEPS, REQUIRED_TRUSTED_LIVE_FENCING_JOB, REQUIRED_TRUSTED_LIVE_FENCING_STEPS, evaluateAcceptance, getPullRequestHeadFilter, isMetadataOnlyCiRun, isPullRequestBasedOnCurrentMain, isUnambiguousPullRequestFallback, matchesManualMergeBackfill, matchesPullRequestRun, parseFactoryTargetRunTitle, normalizeWorkflowPath, selectLatestPreMergeAttempt, splitCreatedAtRange, collectCompleteWorkflowRuns };
