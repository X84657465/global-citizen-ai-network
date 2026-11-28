export function summarizePublicationOutcomes(outcomes = []) {
  const records = Array.isArray(outcomes) ? outcomes : [];
  return {
    attempts: records.length,
    recovered: records.filter((item) => item?.state === "draft_pr_created").length,
    pending: records.filter((item) => item?.state === "pending").length,
    failed: records.filter((item) => item?.state === "failed").length,
  };
}

export function classifyUnclaimedRun(result) {
  if (result?.coordinator_lease) {
    return {
      stop_reason: "coordinator_lease_unavailable",
      coordinator_lease_reason: result.coordinator_lease,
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
