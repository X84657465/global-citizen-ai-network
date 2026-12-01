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
    if (ownerTriggeredSmoke && claims.event_name === "workflow_dispatch" && claims.ref === "refs/heads/main") return "smoke";
  }
  if (workflowRef === (workflowPrefix + "agent-task-preflight.yml@refs/heads/main").toLowerCase() &&
      claims.ref === "refs/heads/main" &&
      ["push", "issues", "schedule", "repository_dispatch", "workflow_dispatch"].includes(claims.event_name)) return "worker";
  return null;
}


export async function isCurrentFactoryWorkflowRevision(
  claims: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const role = factoryWorkflowRole(claims);
  const isSha = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
  if (!role || !isSha(claims.sha) || !isSha(claims.workflow_sha)) return false;

  // GitHub re-runs retain their original SHA and actor. Bind both OIDC SHAs to
  // the live main ref so a superseded privileged workflow run is revoked.
  const apiUrl = "https://api.github.com/repos/" + EXPECTED_REPOSITORY + "/branches/main";
  const requestInit: RequestInit = {
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  };

  try {
    const response = await fetchImpl(apiUrl, requestInit);
    if (!response.ok) return false;
    const branchBody: unknown = await response.json();
    const branchCommit = branchBody && typeof branchBody === "object"
      ? (branchBody as Record<string, unknown>).commit
      : null;
    const currentMainSha = branchCommit && typeof branchCommit === "object"
      ? (branchCommit as Record<string, unknown>).sha
      : null;

    return isSha(currentMainSha) &&
      currentMainSha.toLowerCase() === claims.sha.toLowerCase() &&
      currentMainSha.toLowerCase() === claims.workflow_sha.toLowerCase();
  } catch {
    return false;
  }
}

export function factoryActionAuthorized(claims: Record<string, unknown>, action: string, scope: unknown): boolean {
  const role = factoryWorkflowRole(claims);
  if (role === "worker") return workerActions.has(action) && scope === workerScope;
  if (role !== "smoke" || typeof claims.run_id !== "string" || !/^[0-9]+$/.test(claims.run_id) ||
      typeof claims.run_attempt !== "string" || !/^[0-9]+$/.test(claims.run_attempt)) return false;
  return smokeActions.has(action) && scope === "repo/" + EXPECTED_REPOSITORY + "/factory-smoke/" + claims.run_id + "/" + claims.run_attempt;
}
