export const EXPECTED_REPOSITORY = "X84657465/global-citizen-ai-network";
const EXPECTED_REPOSITORY_ID = "1460944830";
const EXPECTED_REPOSITORY_OWNER_ID = "95466521";
const workflowPrefix = EXPECTED_REPOSITORY.toLowerCase() + "/.github/workflows/";
const workerScope = "repo/" + EXPECTED_REPOSITORY + "/factory-worker";
const smokeActions = new Set(["acquire", "renew", "release", "assert", "persist_state", "reserve_publication", "record_publication"]);
const workerActions = new Set([...smokeActions, "issue_intake_intent"]);

// Reuse one successful GitHub main-ref check for the lifetime of the same
// workflow run attempt. A GitHub re-run increments run_attempt and must fetch
// main again, so a superseded run cannot inherit another attempt's approval.
const TRUSTED_RUN_FRESHNESS_CACHE_TTL_MS = 5 * 60_000;
const MAX_TRUSTED_RUN_FRESHNESS_CACHE_ENTRIES = 256;
const trustedRunFreshnessCache = new Map<string, number>();
// Share invalidation only across overlapping checks for the same run attempt.
const inFlightFreshnessChecks = new Map<string, { pending: number; invalidated: boolean }>();

function trustedRunFreshnessCacheKey(role: "smoke" | "worker", claims: Record<string, unknown>): string | null {
  if (typeof claims.run_id !== "string" || !/^[0-9]+$/.test(claims.run_id) ||
      typeof claims.run_attempt !== "string" || !/^[0-9]+$/.test(claims.run_attempt) ||
      typeof claims.sha !== "string" || typeof claims.workflow_sha !== "string") return null;
  return [role, claims.run_id, claims.run_attempt, claims.sha.toLowerCase(), claims.workflow_sha.toLowerCase()].join(":");
}

export function factoryWorkflowRole(claims: Record<string, unknown>): "smoke" | "worker" | null {
  const expectedOwner = EXPECTED_REPOSITORY.split("/")[0];
  const normalize = (value: unknown): string => typeof value === "string" ? value.toLowerCase() : "";
  if (normalize(claims.repository) !== EXPECTED_REPOSITORY.toLowerCase() ||
      normalize(claims.repository_owner) !== expectedOwner.toLowerCase() ||
      String(claims.repository_id ?? "") !== EXPECTED_REPOSITORY_ID ||
      String(claims.repository_owner_id ?? "") !== EXPECTED_REPOSITORY_OWNER_ID ||
      typeof claims.ref !== "string" || typeof claims.event_name !== "string" ||
      typeof claims.workflow_sha !== "string" || !/^[0-9a-f]{40}$/i.test(claims.workflow_sha)) return null;
  // GitHub repository names are case-insensitive; Git paths and refs are not.
  const normalizeWorkflowRef = (value: unknown): string => typeof value === "string"
    ? value.slice(0, EXPECTED_REPOSITORY.length).toLowerCase() + value.slice(EXPECTED_REPOSITORY.length)
    : "";
  const workflowRef = normalizeWorkflowRef(claims.workflow_ref);
  const expectedSubject = "repo:x84657465@95466521/global-citizen-ai-network@1460944830:ref:refs/heads/main";
  const jobWorkflowRef = claims.job_workflow_ref;
  if (normalize(claims.sub) !== expectedSubject ||
      (jobWorkflowRef != null && normalizeWorkflowRef(jobWorkflowRef) !== workflowRef)) return null;
  if (workflowRef === (workflowPrefix + "factory-local-loop-windows-validation.yml@" + claims.ref)) {
    const ownerTriggeredSmoke = normalize(claims.actor) === expectedOwner.toLowerCase();
    if (ownerTriggeredSmoke && claims.event_name === "workflow_dispatch" && claims.ref === "refs/heads/main") return "smoke";
  }
  if (workflowRef === (workflowPrefix + "agent-task-preflight.yml@refs/heads/main") &&
      claims.ref === "refs/heads/main" &&
      ["push", "issues", "schedule", "repository_dispatch", "workflow_dispatch"].includes(claims.event_name)) return "worker";
  return null;
}


export class GitHubMainRefRateLimitError extends Error {
  readonly retryAfter: string | null;
  constructor(retryAfter: string | null) {
    super("github_api_rate_limited");
    this.name = "GitHubMainRefRateLimitError";
    this.retryAfter = retryAfter;
  }
}

export async function isCurrentFactoryWorkflowRevision(
  claims: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
  githubApiToken: string | null = null,
): Promise<boolean> {
  const role = factoryWorkflowRole(claims);
  const isSha = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
  if (!role || !isSha(claims.sha) || !isSha(claims.workflow_sha)) return false;

  const cacheKey = trustedRunFreshnessCacheKey(role, claims);
  const now = Date.now();
  if (cacheKey) {
    const cachedExpiry = trustedRunFreshnessCache.get(cacheKey);
    // A concurrent check may still invalidate a provisional positive result.
    if (!bypassCache && !inFlightFreshnessChecks.has(cacheKey) &&
        cachedExpiry !== undefined && cachedExpiry > now) return true;
    if (cachedExpiry !== undefined) trustedRunFreshnessCache.delete(cacheKey);
  }

  // GitHub re-runs increment run_attempt. Cache only a successful check for
  // that exact attempt, bounded by the OIDC token expiry and five minutes.
  const apiUrl = "https://api.github.com/repos/" + EXPECTED_REPOSITORY + "/branches/main";
  const githubHeaders: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };
  if (typeof githubApiToken === "string" && githubApiToken.trim()) githubHeaders.authorization = "Bearer " + githubApiToken.trim();
  const requestInit: RequestInit = {
    headers: githubHeaders,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  };

  const inFlight = cacheKey ? (inFlightFreshnessChecks.get(cacheKey) ?? { pending: 0, invalidated: false }) : undefined;
  if (cacheKey && inFlight) {
    inFlight.pending++;
    inFlightFreshnessChecks.set(cacheKey, inFlight);
  }
  let confirmedFresh = false;
  try {
    const response = await fetchImpl(apiUrl, requestInit);
    if (!response.ok) {
      const retryAfter = response.headers?.get("retry-after") ?? null;
      const remaining = response.headers?.get("x-ratelimit-remaining") ?? null;
      if (response.status === 429 || (response.status === 403 && (remaining === "0" || retryAfter !== null))) {
        throw new GitHubMainRefRateLimitError(retryAfter);
      }
      return false;
    }
    const branchBody: unknown = await response.json();
    const branchCommit = branchBody && typeof branchBody === "object"
      ? (branchBody as Record<string, unknown>).commit
      : null;
    const currentMainSha = branchCommit && typeof branchCommit === "object"
      ? (branchCommit as Record<string, unknown>).sha
      : null;
    const fresh = isSha(currentMainSha) &&
      currentMainSha.toLowerCase() === claims.sha.toLowerCase() &&
      currentMainSha.toLowerCase() === claims.workflow_sha.toLowerCase();
    if (!fresh || inFlight?.invalidated) return false;
    confirmedFresh = true;
    if (cacheKey && typeof claims.exp === "number" && Number.isFinite(claims.exp)) {
      const expiry = Math.min(now + TRUSTED_RUN_FRESHNESS_CACHE_TTL_MS, claims.exp * 1000);
      if (expiry > now) {
        trustedRunFreshnessCache.set(cacheKey, expiry);
        while (trustedRunFreshnessCache.size > MAX_TRUSTED_RUN_FRESHNESS_CACHE_ENTRIES) {
          const oldestKey = trustedRunFreshnessCache.keys().next().value;
          if (oldestKey === undefined) break;
          trustedRunFreshnessCache.delete(oldestKey);
        }
      }
    }
    return true;
  } catch (error) {
    if (error instanceof GitHubMainRefRateLimitError) throw error;
    return false;
  } finally {
    if (cacheKey && inFlight) {
      if (!confirmedFresh) {
        inFlight.invalidated = true;
        trustedRunFreshnessCache.delete(cacheKey);
      }
      if (--inFlight.pending === 0) inFlightFreshnessChecks.delete(cacheKey);
    }
  }
}

export function factoryActionRequiresCurrentMain(action: string): boolean {
  return action !== "release" && action !== "record_publication";
}

// Critical operations recheck main even within a cached run attempt.
export function factoryActionRequiresUncachedMain(action: string): boolean {
  return ["acquire", "renew", "assert", "persist_state", "reserve_publication", "issue_intake_intent"].includes(action);
}

export function factoryActionAuthorized(claims: Record<string, unknown>, action: string, scope: unknown): boolean {
  const role = factoryWorkflowRole(claims);
  if (role === "worker") return workerActions.has(action) && scope === workerScope;
  if (role !== "smoke" || typeof claims.run_id !== "string" || !/^[0-9]+$/.test(claims.run_id) ||
      typeof claims.run_attempt !== "string" || !/^[0-9]+$/.test(claims.run_attempt)) return false;
  return smokeActions.has(action) && scope === "repo/" + EXPECTED_REPOSITORY + "/factory-smoke/" + claims.run_id + "/" + claims.run_attempt;
}
