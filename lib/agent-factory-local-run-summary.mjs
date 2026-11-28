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
