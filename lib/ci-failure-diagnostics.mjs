const SHA = /^[a-f0-9]{40}$/i;

const RULES = [
  ["quota_rate_limit", /\bHTTP(?:\/\d(?:\.\d)?)?\s+429\b|\b(?:status(?: code)?|response)\s*[:=]?\s*429\b|\btoo many requests\b|\b(?:API quota|(?:API |build[- ])?rate[- ]limit)\b.{0,50}\b(?:exceed(?:ed)?|reached|exhausted|hit)\b/i],
  ["runner_dependency", /no runner|waiting for a runner|runner.*offline|docker daemon|ollama.*unavailable|ENOSPC|ECONNRESET|ETIMEDOUT|ECONNREFUSED/i],
  ["database_migration_rls", /supabase|migration|pgtap|rls|postgres|database.*(connect|permission|schema)/i],
  ["test_environment", /command not found|ENOENT|module not found|cannot find module|configuration.*(missing|invalid)/i],
  ["code_logic", /AssertionError|assert\.(?:equal|deepEqual|throws)|TypeError:|ReferenceError:|SyntaxError:/i],
];

const DATABASE_JOB_NAME = "Supabase migrations, PostgreSQL and RLS integration";
const LEGACY_DATABASE_JOB_NAME = "Windows Supabase migrations, PostgreSQL and RLS integration";

const REQUIRED_JOBS = [
  "Resolve exact candidate PR metadata",
  "Windows Runner quality gates — tests, types, lint, audit and production build",
  "Windows Ollama and local execution integration",
  DATABASE_JOB_NAME,
];

export function redactCiLog(value, maxLength = 2400) {
  if (typeof value !== "string") throw new TypeError("CI log must be text.");
  let safe = value.replace(/\r\n?/g, "\n");
  for (const pattern of [
    /gh[pousr]_[A-Za-z0-9_]{20,}/g,
    /github_pat_[A-Za-z0-9_]{20,}/g,
    /(authorization\s*:\s*bearer\s+)[^\s]+/gi,
    /((?:password|token|secret|api[_-]?key)=)[^\s&]+/gi,
  ]) safe = safe.replace(pattern, "$1[REDACTED]");
  return safe.length > maxLength ? safe.slice(-maxLength) : safe;
}

export function classifyCiFailure(log, steps = []) {
  const lines = log.split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+/, "").replace(/^#\s+/, ""))
    .filter((line) => !/^(?:Subtest:|ok\s+\d+\b|tests\s+\d|pass\s+\d|fail\s+\d|skipped\s+\d)/i.test(line));
  // A concrete terminal error is stronger evidence than a generic startup
  // summary that mentions migration and infrastructure in the same sentence.
  // A later database assertion is the terminal failure even if an earlier
  // retryable Docker bind collision appears in the combined job log.
  if (lines.some(line => /(?:\bSQLSTATE\b|\bmigration\s+failed\b|\bpgTAP\b[^\n]*\b(?:fail(?:ed)?|not ok)\b|\b(?:fail|failed)\b[^\n]*\bpgTAP\b)/i.test(line))) {
    return "database_migration_rls";
  }
  // Prefer a concrete terminal error from a later failed step over an
  // infrastructure message left behind by an earlier, successfully retried attempt.
  const terminalErrors = lines
    .map(line => line.replace(/^##\[error\]\s*/i, ""))
    .filter(line => /^(?:npm (?:ERR!|error)\b|(?:\w+)?Error(?:\s+\[[^\]]+\])?:|ERR_[A-Z_]+\b)/i.test(line) || /\bcommand not found\b|\bCannot find module\b/i.test(line));
  for (const evidence of [terminalErrors.join("\n")]) {
    const rule = RULES.find(([, pattern]) => pattern.test(evidence));
    if (rule) return rule[0];
  }
  if (lines.some(line => /^failed to start docker container\b[^\n]*\bfailed to bind host port\b[^\n]*:\s*address already in use\b/i.test(line))) {
    return "runner_dependency";
  }
  if (lines.some(line => /^error from registry:\s*Rate exceeded\s*$/i.test(line))) return "quota_rate_limit";
  const allExplicitErrors = lines.filter((line) => /^(?:##\[error\]|npm (?:ERR!|error)\b|(?:\w+)?Error(?:\s+\[[^\]]+\])?:|ERR_[A-Z_]+\b)/i.test(line));
  for (const evidence of [allExplicitErrors.join("\n"), lines.join("\n"), steps.map((step) => step.name || "").join("\n")]) {
    const rule = RULES.find(([, pattern]) => pattern.test(evidence));
    if (rule) return rule[0];
  }
  return "unknown";
}

export function createCiFailureReport({
  run,
  jobs,
  siblingRuns = [],
  logText = "",
  expectedHeadSha,
  capture = {},
}) {
  if (!run || !Array.isArray(jobs) || !Array.isArray(siblingRuns)) {
    throw new TypeError("Invalid CI evidence input.");
  }
  if (typeof expectedHeadSha !== "string" || !SHA.test(expectedHeadSha) ||
      !SHA.test(run.head_sha || "")) {
    throw new TypeError("Full expected and actual SHA values are required.");
  }
  if (run.head_sha.toLowerCase() !== expectedHeadSha.toLowerCase()) {
    throw new Error("Stale CI evidence rejected: run SHA differs from expected head SHA.");
  }

  const failed = jobs.filter((job) => ["failure", "timed_out"].includes(job.conclusion));
  const failedSteps = failed.flatMap((job) => (job.steps || [])
    .filter((step) => ["failure", "timed_out"].includes(step.conclusion))
    .map((step) => ({
      job: job.name,
      job_id: job.id,
      name: step.name,
      conclusion: step.conclusion,
      number: step.number ?? null,
    })));

  let blocker = null;
  if (capture.run_metadata?.status === "UNAVAILABLE") blocker = "run_metadata_unavailable";
  else if (capture.jobs?.status === "UNAVAILABLE" && run.status === "completed") blocker = "jobs_metadata_unavailable";
  if (!blocker && run.status !== "completed" && jobs.length === 0) {
    const olderRun = siblingRuns.some((item) =>
      item.id !== run.id &&
      item.workflow_id === run.workflow_id &&
      item.head_branch === run.head_branch &&
      ["queued", "pending", "in_progress", "waiting", "requested"].includes(item.status));
    blocker = olderRun ? "workflow_concurrency_wait" : "github_actions_job_creation_delay";
  } else if (!blocker && run.status !== "completed") {
    const unassigned = jobs.find((job) => job.status !== "completed" && !job.runner_name);
    if (unassigned) {
      blocker = (unassigned.labels || []).some((label) => /self-hosted/i.test(label))
        ? "self_hosted_runner_queue"
        : "runner_assignment_wait";
    }
  }

  const jobsByName = new Map(jobs.map((job) => [job.name, job]));
  const databaseJobs = jobs.filter(({ name }) => name === DATABASE_JOB_NAME || name === LEGACY_DATABASE_JOB_NAME);
  const databaseConclusion = databaseJobs.length === 1
    ? databaseJobs[0].conclusion ?? "missing_or_not_started"
    : "missing_or_not_started";
  const requiredJobs = REQUIRED_JOBS.map((name) => ({
    name,
    conclusion: name === DATABASE_JOB_NAME
      ? databaseConclusion
      : jobsByName.get(name)?.conclusion ?? "missing_or_not_started",
  }));
  const complete = run.status === "completed" &&
    run.conclusion === "success" &&
    requiredJobs.every((job) => job.conclusion === "success");

  return {
    schema_version: 1,
    run_id: Number(run.id),
    run_attempt: Number(run.run_attempt),
    head_sha: run.head_sha.toLowerCase(),
    expected_head_sha: expectedHeadSha.toLowerCase(),
    exact_sha_match: true,
    capture_sources: {
      run_metadata: capture.run_metadata ?? { status: "UNKNOWN" },
      jobs: capture.jobs ?? { status: "UNKNOWN" },
      sibling_runs: capture.sibling_runs ?? { status: "UNKNOWN" },
      logs: capture.logs ?? { status: logText ? "SUCCESS" : "UNAVAILABLE" },
    },
    status: run.status,
    conclusion: run.conclusion ?? null,
    complete_ci_pass: complete,
    blocker,
    failure_category: failed.length ? classifyCiFailure(logText, failedSteps) : null,
    failed_jobs: failed.map((job) => ({
      id: job.id,
      name: job.name,
      conclusion: job.conclusion,
      runner_name: job.runner_name ?? null,
      labels: job.labels ?? [],
    })),
    failed_steps: failedSteps,
    required_jobs: requiredJobs,
    log_excerpt: failed.length ? redactCiLog(logText) : "",
    generated_at: new Date().toISOString(),
  };
}
