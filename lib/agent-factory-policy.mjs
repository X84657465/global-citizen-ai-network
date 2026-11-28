export const FAILURE_THRESHOLD = 3;
export const COOLDOWN_MS = 15 * 60 * 1000;
export const MAX_API_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function cooldownActive(state, now = Date.now()) {
  const until = Date.parse(state?.cooldown_until ?? "");
  return Number.isFinite(until) && until > now;
}

export function apiCooldownUntil(error, now = Date.now()) {
  const message = String(error?.message ?? error ?? "");
  const status = Number(error?.status) || Number(/HTTP ([0-9]{3})/i.exec(message)?.[1]) || 0;
  const retryAfter = error?.retryAfter ?? /Retry-After=([^;]+)/i.exec(message)?.[1]?.trim();
  const resetHeader = error?.rateLimitReset ?? /rate-limit-reset=([^;]+)/i.exec(message)?.[1]?.trim();
  const candidates = [];

  if (retryAfter !== undefined && retryAfter !== null && String(retryAfter).trim() !== "") {
    const value = String(retryAfter).trim();
    const seconds = Number(value);
    const timestamp = Number.isFinite(seconds)
      ? now + Math.max(0, seconds) * 1000
      : Date.parse(value);
    if (Number.isFinite(timestamp) && timestamp > now) candidates.push(timestamp);
  }

  if (resetHeader !== undefined && resetHeader !== null && String(resetHeader).trim() !== "") {
    const value = Number(resetHeader);
    const timestamp = Number.isFinite(value) ? (value > 1e12 ? value : value * 1000) : Date.parse(String(resetHeader));
    if (Number.isFinite(timestamp) && timestamp > now) candidates.push(timestamp);
  }

  const rateLimited = status === 429 ||
    (status === 403 && /rate.?limit|secondary rate|abuse detection/i.test(message));
  const fallback = now + COOLDOWN_MS;
  const target = candidates.length ? Math.max(...candidates) : fallback;
  const bounded = Math.min(Math.max(target, now + 60_000), now + MAX_API_COOLDOWN_MS);
  if (rateLimited && !candidates.length) return new Date(fallback).toISOString();
  return new Date(bounded).toISOString();
}

export function nextFailureState(previous, errorSummary, now = Date.now(), issueNumber = null, scope = "system") {
  if (scope !== "task" && scope !== "system") {
    throw new TypeError("Failure scope must be explicitly task or system.");
  }

  const taskFailures = { ...(previous?.task_failures ?? {}) };
  const skipped = new Set(previous?.skipped_issue_numbers ?? []);
  const hasIssue = Number.isInteger(issueNumber) && issueNumber > 0;

  if (scope === "task") {
    if (!hasIssue) throw new TypeError("Task-scoped failures require a valid issue number.");
    const key = String(issueNumber);
    taskFailures[key] = Math.max(0, Number(taskFailures[key]) || 0) + 1;
    if (taskFailures[key] >= FAILURE_THRESHOLD) skipped.add(issueNumber);

    return {
      ...previous,
      consecutive_failures: Math.max(0, Number(previous?.consecutive_failures) || 0),
      cooldown_until: previous?.cooldown_until ?? null,
      task_failures: taskFailures,
      skipped_issue_numbers: [...skipped].sort((a, b) => a - b),
      last_task_failure_at: new Date(now).toISOString(),
      last_task_error: String(errorSummary || "Unspecified task failure").slice(0, 1200),
      updated_at: new Date(now).toISOString(),
    };
  }

  const failures = Math.max(0, Number(previous?.consecutive_failures) || 0) + 1;
  return {
    ...previous,
    consecutive_failures: failures,
    cooldown_until: failures >= FAILURE_THRESHOLD ? new Date(now + COOLDOWN_MS).toISOString() : null,
    task_failures: taskFailures,
    skipped_issue_numbers: [...skipped].sort((a, b) => a - b),
    last_failure_at: new Date(now).toISOString(),
    last_error: String(errorSummary || "Unspecified system failure").slice(0, 1200),
    updated_at: new Date(now).toISOString(),
  };
}

export function successState(now = Date.now(), previous = {}, issueNumber = null, scope = "system") {
  if (scope !== "task" && scope !== "system" && scope !== "task_and_system") {
    throw new TypeError("Success scope must be task, system, or task_and_system.");
  }

  if (scope === "task_and_system") {
    if (!Number.isInteger(issueNumber) || issueNumber < 1) {
      throw new TypeError("Combined task and system success requires a valid issue number.");
    }
    const taskReset = successState(now, previous, issueNumber, "task");
    return successState(now, taskReset, null, "system");
  }

  const taskFailures = { ...(previous?.task_failures ?? {}) };
  const skipped = new Set(previous?.skipped_issue_numbers ?? []);

  if (scope === "task") {
    if (!Number.isInteger(issueNumber) || issueNumber < 1) {
      throw new TypeError("Task-scoped success requires a valid issue number.");
    }
    delete taskFailures[String(issueNumber)];
    skipped.delete(issueNumber);
    return {
      ...previous,
      task_failures: taskFailures,
      skipped_issue_numbers: [...skipped].sort((a, b) => a - b),
      last_task_success_at: new Date(now).toISOString(),
      last_task_error: null,
      updated_at: new Date(now).toISOString(),
    };
  }

  return {
    ...previous,
    consecutive_failures: 0,
    cooldown_until: null,
    task_failures: taskFailures,
    skipped_issue_numbers: [...skipped].sort((a, b) => a - b),
    last_failure_at: null,
    last_error: null,
    updated_at: new Date(now).toISOString(),
  };
}

const plannerTasks = [
  {
    title: "[AI Task] Factory: verify durable single-worker lease and duplicate-claim safety",
    goal: "Verify the Agent Factory V2 local queue's single-worker claim semantics, durable lease ownership, duplicate-claim rejection, and safe lease release. Produce reproducible Node-native tests and evidence without changing production state.",
    paths: ["tests/agent-factory-lease-safety.test.mjs"],
    criteria: [
      "Prove two concurrent claim attempts cannot both own the same task.",
      "Prove an expired or mismatched lease cannot mutate task state.",
      "Preserve existing retry, quarantine, and system cooldown semantics.",
    ],
    exclusions: [
      "Do not modify machine-managed Factory state or reset leases, retries, quarantine, or cooldown.",
      "Do not grant write access to control-plane files or weaken task and patch validation.",
    ],
  },
  {
    title: "[AI Task] Factory: verify SQLite restart recovery and idempotent task intake",
    goal: "Verify that Agent Factory V2 recovers queued and interrupted task state after process restart, preserves durable event history, and prevents duplicate Issue intake. Use disposable test databases only.",
    paths: ["tests/agent-factory-restart-recovery.test.mjs"],
    criteria: [
      "Reopen a disposable SQLite database after process restart and verify task state and events.",
      "Prove repeated intake of the same canonical Issue identity is idempotent.",
      "Distinguish recoverable task interruption from system-wide infrastructure failure.",
    ],
    exclusions: [
      "Do not access or mutate production task state or machine-managed Issue #100.",
      "Do not add a second scheduler or bypass the shared lease contract.",
    ],
  },
  {
    title: "[AI Task] Factory: verify exact-SHA Trusted Acceptance and Draft PR evidence",
    goal: "Verify the Agent Factory V2 acceptance and publication boundary binds every trusted test result, patch digest, base commit, candidate commit, and Draft PR to the exact same task execution evidence.",
    paths: ["tests/agent-factory-exact-sha-acceptance.test.mjs"],
    criteria: [
      "Reject stale, missing, skipped, or mismatched-SHA acceptance evidence.",
      "Prove Trusted Acceptance is independent from Worker-generated test claims.",
      "Verify publication is idempotent and remains Draft until independent QA accepts it.",
    ],
    exclusions: [
      "Do not merge a PR, change branch protection, or weaken independent review requirements.",
      "Do not modify publisher authorization or control-plane task allowlists.",
    ],
  },
];

export function nextPlannerTask(existingTitles = []) {
  const known = new Set(existingTitles.map((title) => String(title).toLowerCase()));
  return plannerTasks.find((task) => !known.has(task.title.toLowerCase())) ?? null;
}

export function plannerIssueBody(task) {
  const bullets = (items) => items.map((item) => "- " + item).join("\n");
  return [
    "<!-- ai-task-generated-by-planner -->",
    "## Goal", task.goal, "",
    "## Allowed paths", bullets(task.paths), "",
    "## Acceptance criteria", bullets(task.criteria), "",
    "## Explicit exclusions", bullets(task.exclusions), "",
  ].join("\n");
}

export function candidateContainerFailureScope(state, dockerStartExitCode = state?.DockerStartExitCode) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return "system";
  if (String(state.Error ?? "").trim() !== "") return "system";
  if (state.Status !== "exited") return "system";

  // Docker reports OOM kills and dead containers as exited processes too.
  // Missing or non-boolean runtime flags are incomplete evidence and fail closed.
  // Only an explicit false for both flags permits candidate-test classification.
  if (state.OOMKilled !== false || state.Dead !== false) return "system";

  // Docker inspect evidence must contain an actual, canonical exit code.
  // Number(null), Number(""), and Number(false) all become zero; accepting
  // those coercions could turn missing or malformed evidence into success.
  const rawExitCode = state.ExitCode;
  let exitCode;
  if (typeof rawExitCode === "number") {
    if (!Number.isSafeInteger(rawExitCode) || rawExitCode < 0) return "system";
    exitCode = rawExitCode;
  } else if (typeof rawExitCode === "string" && /^(0|[1-9][0-9]*)$/.test(rawExitCode)) {
    exitCode = Number(rawExitCode);
    if (!Number.isSafeInteger(exitCode)) return "system";
  } else {
    return "system";
  }

  // When the Docker CLI exit code is available, it must agree with the
  // inspected container process exit code. A disagreement can indicate an
  // attach/transport/daemon failure and must never be accepted as candidate success.
  // A matching non-zero process exit is explicit evidence for task-scoped failure.
  if (dockerStartExitCode !== undefined) {
    if (!Number.isSafeInteger(dockerStartExitCode) || dockerStartExitCode < 0) return "system";
    if (dockerStartExitCode !== exitCode) return "system";
  }

  // 130 and 143 conventionally represent SIGINT and SIGTERM. Like SIGKILL,
  // Docker inspect metadata cannot prove whether these signals came from the
  // candidate or an external cancellation/termination. Fail closed to system
  // scope so infrastructure cancellation cannot consume task retry/quarantine.
  if (exitCode === 130 || exitCode === 137 || exitCode === 143) return "system";

  return exitCode === 0 ? "none" : "task";
}
