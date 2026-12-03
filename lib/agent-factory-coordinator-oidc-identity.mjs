const EXPECTED_REPOSITORY = "X84657465/global-citizen-ai-network";
const EXPECTED_REPOSITORY_ID = "1460944830";
const EXPECTED_REPOSITORY_OWNER_ID = "95466521";
const EXPECTED_AUDIENCE = "gcan-factory-control-plane";
const TRUSTED_WORKFLOW_PATH = ".github/workflows/factory-local-loop-windows-validation.yml";

export function validateFactoryCoordinatorOidcIdentity(claims, env = process.env) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    throw new TypeError("GitHub Actions OIDC claims are required.");
  }
  const repository = env.GITHUB_REPOSITORY ?? "";
  const owner = env.GITHUB_REPOSITORY_OWNER ?? "";
  const normalizeIdentity = value => typeof value === "string" ? value.toLowerCase() : "";
  // GitHub repository names are case-insensitive; Git paths and refs are not.
  const normalizeWorkflowRef = value => typeof value === "string"
    ? value.slice(0, EXPECTED_REPOSITORY.length).toLowerCase() + value.slice(EXPECTED_REPOSITORY.length)
    : "";
  const expectedWorkflowRef = EXPECTED_REPOSITORY.toLowerCase() + "/" + TRUSTED_WORKFLOW_PATH + "@refs/heads/main";
  const expectedSubject = "repo:x84657465@95466521/global-citizen-ai-network@1460944830:ref:refs/heads/main";
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const isPositiveDecimal = value => typeof value === "string" && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
  const candidatePrNumber = Number(env.FACTORY_CANDIDATE_PR_NUMBER);
  const candidateHeadSha = env.FACTORY_CANDIDATE_HEAD_SHA ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const runAttempt = env.GITHUB_RUN_ATTEMPT ?? "";

  const checks = [
    [normalizeIdentity(repository) === EXPECTED_REPOSITORY.toLowerCase(), "repository"],
    [normalizeIdentity(owner) === "x84657465", "repository owner"],
    [claims.iss === "https://token.actions.githubusercontent.com", "issuer"],
    [audiences.includes(EXPECTED_AUDIENCE), "audience"],
    [normalizeIdentity(claims.repository) === EXPECTED_REPOSITORY.toLowerCase(), "OIDC repository claim"],
    [String(claims.repository_id ?? "") === EXPECTED_REPOSITORY_ID, "OIDC repository ID"],
    [normalizeIdentity(claims.repository_owner) === normalizeIdentity(owner), "OIDC repository owner claim"],
    [String(claims.repository_owner_id ?? "") === EXPECTED_REPOSITORY_OWNER_ID, "OIDC repository owner ID"],
    [normalizeIdentity(claims.actor) === normalizeIdentity(owner) && normalizeIdentity(env.GITHUB_ACTOR) === normalizeIdentity(owner), "owner actor"],
    [claims.ref === "refs/heads/main" && env.GITHUB_REF === "refs/heads/main", "main ref"],
    [claims.event_name === "workflow_dispatch" && env.GITHUB_EVENT_NAME === "workflow_dispatch", "workflow event"],
    [normalizeWorkflowRef(claims.workflow_ref) === expectedWorkflowRef, "trusted workflow ref"],
    [claims.job_workflow_ref == null || normalizeWorkflowRef(claims.job_workflow_ref) === expectedWorkflowRef, "job workflow ref"],
    [typeof env.GITHUB_WORKFLOW_SHA === "string" && /^[0-9a-f]{40}$/i.test(env.GITHUB_WORKFLOW_SHA) && claims.workflow_sha === env.GITHUB_WORKFLOW_SHA, "trusted workflow SHA"],
    [typeof env.GITHUB_SHA === "string" && /^[0-9a-f]{40}$/i.test(env.GITHUB_SHA) && claims.sha === env.GITHUB_SHA, "run SHA"],
    [normalizeIdentity(claims.sub) === expectedSubject, "OIDC subject"],
    [isPositiveDecimal(runId) && claims.run_id === runId, "run ID"],
    [isPositiveDecimal(runAttempt) && claims.run_attempt === runAttempt, "run attempt"],
    [isPositiveDecimal(env.FACTORY_CANDIDATE_PR_NUMBER), "candidate PR number"],
    [/^[0-9a-f]{40}$/i.test(candidateHeadSha), "candidate HEAD SHA"],
  ];
  const failed = checks.filter(([passed]) => !passed).map(([, name]) => name);
  if (failed.length) {
    throw new Error("GitHub Actions OIDC identity rejected: " + failed.join(", ") + ".");
  }
  return Object.freeze({
    issuer: claims.iss,
    audience: EXPECTED_AUDIENCE,
    repository: claims.repository,
    repository_id: claims.repository_id,
    repository_owner: claims.repository_owner,
    repository_owner_id: claims.repository_owner_id,
    actor: claims.actor,
    ref: claims.ref,
    event_name: claims.event_name,
    workflow_ref: claims.workflow_ref,
    workflow_sha: claims.workflow_sha,
    sha: claims.sha,
    run_id: claims.run_id,
    run_attempt: claims.run_attempt,
    subject: claims.sub,
    candidate_pr_number: candidatePrNumber,
    candidate_head_sha: candidateHeadSha,
  });
}
