export function summarizePublicationOutcomes(outcomes = []) {
  const records = Array.isArray(outcomes) ? outcomes : [];
  return {
    attempts: records.length,
    recovered: records.filter((item) => item?.state === "draft_pr_created").length,
    pending: records.filter((item) => item?.state === "pending").length,
    failed: records.filter((item) => !["draft_pr_created", "pending"].includes(item?.state)).length,
  };
}

export function classifyUnclaimedRun(result) {
  if (result?.coordinator_lease) {
    return {
      stop_reason: "coordinator_lease_unavailable",
      coordinator_lease_reason: result.coordinator_lease,
    };
  }
  if (result?.queue_wide_system_cooldown) {
    return {
      stop_reason: "system_cooldown_active",
      cooldown_until: result.cooldown_until,
      system_failure_count: result.system_failure_count,
    };
  }
  return { stop_reason: "no_eligible_task" };
}

export function classifyPublicationAttempt(result) {
  if (!result || (!result.publication && !result.publication_error)) return null;
  const state = result.publication?.state ?? null;
  if (result.publication_error) {
    if (state === "prepared" || state === "branch_created" || state === "draft_pr_created") {
      return { status: "pending", publication_state: state };
    }
    return { status: "failed", publication_state: state };
  }
  if (state === "draft_pr_created" || state === "deferred_local_only") return null;
  if (state === "prepared" || state === "branch_created" || state === "pending") {
    return { status: "pending", publication_state: state };
  }
  return { status: "failed", publication_state: state };
}

export function hasIncompletePublicationRecovery(outcomes = []) {
  const summary = summarizePublicationOutcomes(outcomes);
  return summary.pending > 0 || summary.failed > 0;
}

export function runOnceNeedsRetry(result) {
  return Boolean(result.queue_wide_system_cooldown || result.coordinator_sync_error || result.coordinator_lease ||
    (result.claimed && !result.completed) || classifyPublicationAttempt(result) ||
    hasIncompletePublicationRecovery(result.recovered_publications));
}
