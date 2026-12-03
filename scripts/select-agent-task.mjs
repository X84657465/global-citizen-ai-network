import { appendFileSync } from "node:fs";
import { trustedTaskPullIssueNumber } from "../lib/agent-task-pr-metadata.mjs";
import { collectGitHubPages, collectGitHubHistoryPages } from "../lib/github-pagination.mjs";
import { hydrateHighestPriorityTaskDependencies } from "../lib/agent-task-dependencies.mjs";
import { sortTaskIssues, isMergedTaskPullRequest, isTaskAlreadyPublished, isTrustedTaskIssue } from "../lib/agent-task-queue.mjs";
import { createGitHubApiClient } from "../lib/github-api-client.mjs";
import { createFactoryStateStore } from "../lib/agent-factory-state-store.mjs";
import { persistApiCooldownDeadline } from "../lib/agent-factory-api-cooldown.mjs";

const fail = (message, error = null) => {
  if (error?.rateLimited === true) {
    try { persistApiCooldownDeadline(error); } catch {
      console.error("Unable to persist the provider rate-limit deadline; retaining the fail-closed breaker fallback.");
    }
  }
  console.error("Agent task selection failed: " + message);
  process.exit(1);
};

const repository = process.env.GITHUB_REPOSITORY ?? "";
const token = process.env.GITHUB_TOKEN ?? "";
const output = process.env.GITHUB_OUTPUT ?? "";
const repositoryParts = repository.split("/");
if (repositoryParts.length !== 2 || !repositoryParts.every((part) => /^[A-Za-z0-9_.-]+$/.test(part))) {
  fail("GITHUB_REPOSITORY is missing or invalid.");
}
if (!token) fail("GITHUB_TOKEN is unavailable.");
if (!output) fail("GITHUB_OUTPUT is unavailable.");

const apiBase = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
const api = createGitHubApiClient({
  baseUrl: apiBase,
  token,
  timeoutMs: 15_000,
  maxRetries: 2,
  maxInlineRetryDelayMs: 30_000,
});
const apiGet = async (path) => {
  try {
    return await api.request("/repos/" + repository + path);
  } catch (error) {
    fail("GitHub queue lookup failed: " + (error instanceof Error ? error.message : String(error)), error);
  }
};

const apiGetAllPages = (path, collect = collectGitHubPages) => collect((page) => {
  const separator = path.includes("?") ? "&" : "?";
  return apiGet(path + separator + "page=" + page);
});

const [issues, pulls] = await Promise.all([
  apiGetAllPages("/issues?state=open&per_page=100&sort=created&direction=asc"),
  apiGetAllPages("/pulls?state=all&per_page=100", collectGitHubHistoryPages),
]);
if (!Array.isArray(issues) || !Array.isArray(pulls)) fail("GitHub queue response has an unexpected shape.");

const stateStore = createFactoryStateStore(api, {
  repository,
  issueNumber: process.env.AGENT_FACTORY_STATE_ISSUE_NUMBER,
});
let stored;
try {
  stored = await stateStore.read();
} catch (error) {
  fail("Durable Factory state lookup failed: " + (error instanceof Error ? error.message : String(error)), error);
}
const factoryState = stored.state;
if (factoryState.active_task) {
  appendFileSync(output, "issue_number=\n", "utf8");
  console.log("Queue paused: Issue #" + factoryState.active_task.issue_number +
    " still owns active lease " + factoryState.active_task.lease_id + ".");
  process.exit(0);
}
const owner = repositoryParts[0].toLowerCase();
const taskStateByIssue = factoryState.tasks ?? {};
const skippedIssueNumbers = new Set((process.env.AGENT_FACTORY_SKIPPED_ISSUES ?? "").split(",").map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0));
const mergedTaskIssueNumbers = new Set();
const openTaskPrNumbers = new Set();
const issuesByNumber = new Map(issues.filter((issue) => !issue.pull_request).map((issue) => [issue.number, issue]));
for (const pull of pulls) {
  const issueNumber = trustedTaskPullIssueNumber(pull, repository);
  if (issueNumber && pull.state === "open") openTaskPrNumbers.add(issueNumber);
  if (issueNumber && isMergedTaskPullRequest(pull)) mergedTaskIssueNumbers.add(issueNumber);
}
const ready = issues.filter((issue) =>
  issue.state === "open" && isTrustedTaskIssue(issue, owner) &&
  !isTaskAlreadyPublished(
    issue.number,
    taskStateByIssue[String(issue.number)],
    openTaskPrNumbers,
    mergedTaskIssueNumbers,
  ) &&
  !skippedIssueNumbers.has(issue.number) &&
  (!taskStateByIssue[String(issue.number)] ||
   (taskStateByIssue[String(issue.number)].status === "queued" && !taskStateByIssue[String(issue.number)].quarantined))
);
// Explicit P0-P3 priority first; preserve FIFO order within each priority class.
const orderedTasks = sortTaskIssues(ready);
const openTaskPrs = openTaskPrNumbers.size;
let selected = null;
let blockedByDependencies = 0;
if (orderedTasks.length) {
  try {
    const dependencyResult = await hydrateHighestPriorityTaskDependencies(
      orderedTasks,
      issuesByNumber,
      mergedTaskIssueNumbers,
      async (number) => {
        try {
          return await api.request("/repos/" + repository + "/issues/" + number);
        } catch (error) {
          if (error?.status === 404 && !error.rateLimited) return null;
          throw error;
        }
      },
    );
    if (dependencyResult.resolved) selected = dependencyResult.task;
    else blockedByDependencies = 1;
  } catch (error) {
    if (error?.rateLimited === true) {
      fail("GitHub dependency lookup was rate limited: " + (error instanceof Error ? error.message : String(error)), error);
    }
    // An incomplete dependency read blocks dispatch but is not a system
    // failure: do not trigger the global Factory cooldown or skip to a lower
    // priority task. The next preflight can retry this exact top candidate.
    appendFileSync(output, "queue_inventory_verified=false\nissue_number=\nblocked_by_dependencies=1\nopen_task_prs=" + openTaskPrs + "\n", "utf8");
    console.error("Queue blocked: highest-priority task dependency evidence is incomplete; no task was dispatched.");
    process.exit(0);
  }
}

const selectedTask = selected;
appendFileSync(output, "queue_inventory_verified=true\n", "utf8");
if (!selectedTask) {
  appendFileSync(output, "issue_number=\nblocked_by_dependencies=" + blockedByDependencies + "\nopen_task_prs=" + openTaskPrs + "\n", "utf8");
  console.log(blockedByDependencies > 0
    ? "Queue waiting: " + blockedByDependencies + " task(s) have unresolved dependencies; no dependent task was started."
    : "Queue empty: no eligible open owner-authored [AI Task] issue remains without an open task PR.");
} else {
  appendFileSync(output, "issue_number=" + selectedTask.number + "\nblocked_by_dependencies=" + blockedByDependencies + "\nopen_task_prs=" + openTaskPrs + "\n", "utf8");
  console.log("Selected one queued task: issue #" + selectedTask.number + ". Existing task PRs are excluded; later cycles will pick the next task.");
}
