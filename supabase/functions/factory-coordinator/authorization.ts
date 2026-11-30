export const EXPECTED_REPOSITORY = "X84657465/global-citizen-ai-network";
const workflowPrefix = EXPECTED_REPOSITORY + "/.github/workflows/";
const workerScope = "repo/" + EXPECTED_REPOSITORY + "/factory-worker";
const smokeActions = new Set(["acquire", "renew", "release", "assert", "persist_state", "reserve_publication", "record_publication"]);
const workerActions = new Set([...smokeActions, "issue_intake_intent"]);

export function factoryWorkflowRole(claims: Record<string, unknown>): "smoke" | "worker" | null {
  const expectedOwner = EXPECTED_REPOSITORY.split("/")[0];
  const normalize = (value: unknown): string => typeof value === "string" ? value.toLowerCase() : "";
  if (normalize(claims.repository) !== EXPECTED_REPOSITORY.toLowerCase() ||
      normalize(claims.repository_owner) !== expectedOwner.toLowerCase() ||
      typeof claims.ref !== "string" || typeof claims.event_name !== "string" ||
      typeof claims.workflow_sha !== "string" || !/^[0-9a-f]{40}$/i.test(claims.workflow_sha)) return null;
  const workflowRef = normalize(claims.workflow_ref);
  if (workflowRef === (workflowPrefix + "factory-local-loop-windows-validation.yml@" + claims.ref).toLowerCase()) {
    const ownerTriggeredSmoke = normalize(claims.actor) === expectedOwner.toLowerCase();
    if (ownerTriggeredSmoke && claims.event_name === "pull_request" && claims.ref === "refs/pull/706/merge") return "smoke";
    if (ownerTriggeredSmoke && claims.event_name === "push" && claims.ref === "refs/heads/feat/factory-local-loop-v1") return "smoke";
    if (ownerTriggeredSmoke && claims.event_name === "workflow_dispatch" && ["refs/heads/main", "refs/heads/feat/factory-local-loop-v1", "refs/heads/codex/factory-p0-local-loop-682"].includes(claims.ref)) return "smoke";
  }
  if (workflowRef === (workflowPrefix + "agent-task-preflight.yml@refs/heads/main").toLowerCase() &&
      claims.ref === "refs/heads/main" &&
      ["push", "issues", "schedule", "repository_dispatch", "workflow_dispatch"].includes(claims.event_name)) return "worker";
  return null;
}

export function factoryActionAuthorized(claims: Record<string, unknown>, action: string, scope: unknown): boolean {
  const role = factoryWorkflowRole(claims);
  if (role === "worker") return workerActions.has(action) && scope === workerScope;
  if (role !== "smoke" || typeof claims.run_id !== "string" || !/^[0-9]+$/.test(claims.run_id) ||
      typeof claims.run_attempt !== "string" || !/^[0-9]+$/.test(claims.run_attempt)) return false;
  return smokeActions.has(action) && scope === "repo/" + EXPECTED_REPOSITORY + "/factory-smoke/" + claims.run_id + "/" + claims.run_attempt;
}
