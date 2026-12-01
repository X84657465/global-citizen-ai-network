import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createGitHubApiClient } from "../lib/github-api-client.mjs";
import { collectGitHubPages } from "../lib/github-pagination.mjs";
import acceptancePolicy from "./pr-acceptance-policy.cjs";

const { REQUIRED_CI_JOBS, REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_AGENT_JOB, isMetadataOnlyCiRun, matchesPullRequestRun, normalizeWorkflowPath } = acceptancePolicy;
const DAY = 24 * 60 * 60 * 1_000;
const REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);
const PREFLIGHT_JOB = "Linux offline scratch fixture validation";
function matchesJobIdentity(run, job) {
  // The attempt-specific jobs endpoint scopes records to this attempt. GitHub
  // may omit run_attempt; an explicitly present value must still match.
  return job.run_id === run.id &&
    (job.run_attempt === undefined || job.run_attempt === run.run_attempt) &&
    job.head_sha === run.head_sha;
}

function markdown(value) {
  return String(value ?? "unknown").replace(/[\r\n]+/g, " ").replace(/[<>|\x60]/g, " ");
}

function timestamp(value) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Taipei", dateStyle: "short", timeStyle: "medium",
  }).format(value) + " 台北";
}

function independentApproval(pull, reviews) {
  const latest = new Map();
  for (const review of reviews.sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at))) {
    const reviewer = review.user?.login?.toLowerCase();
    if (reviewer && REVIEW_STATES.has(review.state)) latest.set(reviewer, review);
  }
  return [...latest].some(([reviewer, review]) => reviewer !== pull.user?.login?.toLowerCase() &&
    review.state === "APPROVED" && review.commit_id === pull.head.sha && review.user?.type === "User");
}

function jobState(run, name) {
  const matches = run.jobs.filter((job) => job.name === name);
  if (matches.length !== 1) return matches.length ? "DUPLICATE" : "MISSING";
  const [job] = matches;
  if (!matchesJobIdentity(run, job)) return "WRONG_IDENTITY";
  if (job.status === "completed") {
    if (job.conclusion === "success" && (!Array.isArray(job.steps) || job.steps.length === 0)) return "0_STEPS";
    return (job.conclusion ?? "unknown").toUpperCase();
  }
  return (job.status ?? "unknown").toUpperCase();
}

function renderRun(label, run, names, repoUrl) {
  if (!run) return "- " + label + " `NO_RUN`";
  const states = names.map((name) => [name, jobState(run, name)]);
  const jobs = states.map(([name, state]) => name + " = " + state).join(" · ");
  const runState = run.status === "completed" ? run.conclusion ?? "unknown" : run.status;
  let state = runState;
  if (run.jobs.length === 0) state = "0_JOB (" + runState + ")";
  else if (runState === "success" && states.some(([, job]) => job !== "SUCCESS")) state = "REQUIRED_JOBS_INCOMPLETE";
  const jobCount = run.jobs.length;
  const jobLabel = jobCount > 1 ? "Jobs" : "Job";
  return "- " + label + " `" + markdown(state).toUpperCase() + "` · attempt " + run.run_attempt +
    " · " + jobCount + " " + jobLabel + " · " + markdown(jobs) + " [執行紀錄](" + repoUrl + "/actions/runs/" + run.id + ")";
}

function presentedJobs(run, names, repository) {
  const linked = new Map();
  if (!run) return linked;
  for (const name of names) {
    const jobs = run.jobs.filter((job) => job.name === name);
    if (jobs.length !== 1) continue;
    const [job] = jobs;
    if (!matchesJobIdentity(run, job) || !Number.isSafeInteger(job.id) || job.id <= 0 ||
        job.check_run_url !== "https://api.github.com/repos/" + repository + "/check-runs/" + job.id) continue;
    linked.set(job.id, job);
  }
  return linked;
}

function currentChecks(checks, head, linkedJobs) {
  const latest = new Map();
  for (const check of checks) {
    if (check.head_sha !== head || !Number.isSafeInteger(check.id)) continue;
    const actions = check.app?.slug === "github-actions" || String(check.app?.id ?? "") === "15368";
    const linked = linkedJobs.get(check.id);
    if (actions && linked && check.name === linked.name && check.status === linked.status &&
        (check.conclusion ?? null) === (linked.conclusion ?? null)) continue;
    const app = String(check.app?.id ?? check.app?.slug ?? "");
    const suite = check.check_suite?.id;
    // A name alone cannot establish identity across Actions workflows.
    const identity = actions
      ? JSON.stringify([app, suite ?? ("unlinked/" + check.id), check.name])
      : JSON.stringify([app, check.name]);
    if (check.id > (latest.get(identity)?.id ?? 0)) latest.set(identity, check);
  }
  return [...latest.values()];
}

export async function buildFactoryOperationsReport({ api, repository, now = Date.now() }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? "") ||
      repository.split("/").some((part) => part === "." || part === "..")) {
    throw new Error("GITHUB_REPOSITORY must be a GitHub owner/name.");
  }
  const repoUrl = "https://github.com/" + repository;
  const path = "/repos/" + repository;
  const request = (suffix) => api.request(path + suffix);
  const pages = (suffix, field) => collectGitHubPages(async (page) => {
    const separator = suffix.includes("?") ? "&" : "?";
    const data = await request(suffix + separator + "per_page=100&page=" + page);
    return field ? data?.[field] : data;
  });
  const firstMatchingRun = async (suffix, field, predicate) => {
    for (let page = 1; page <= 10; page += 1) {
      const separator = suffix.includes('?') ? '&' : '?';
      const data = await request(suffix + separator + 'page=' + page);
      const batch = field ? data?.[field] : data;
      if (!Array.isArray(batch)) throw new Error('Workflow runs response is incomplete.');
      const matches = batch.filter(predicate)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
      if (matches.length) return matches[0];
      if (batch.length < 100) return null;
    }
    throw new Error('Workflow run search exceeded the 10-page safety limit without a matching candidate; refusing incomplete history.');
  };
  const lines = ["# 工廠每日巡檢", "", "- 採樣時間 " + timestamp(now), ""];

  async function exactRun(file, sha, branch, event, pull = null) {
    const query = new URLSearchParams({ event, per_page: "100" });
    if (event === "pull_request_target" && pull) {
      // pull_request_target runs are attached to the trusted base ref/SHA.
      // The immutable run-name and PR association bind the candidate HEAD.
      query.set("branch", pull.base.ref);
    } else {
      query.set("head_sha", sha);
      query.set("branch", branch);
    }
    query.set("sort", "created");
    query.set("direction", "desc");
    const run = await firstMatchingRun(
      "/actions/workflows/" + file + "/runs?" + query,
      "workflow_runs",
      (candidate) => candidate.event === event &&
        normalizeWorkflowPath(candidate.path) === ".github/workflows/" + file &&
        !isMetadataOnlyCiRun(candidate, sha) &&
        (pull ? matchesPullRequestRun(candidate, pull, undefined, event)
          : candidate.head_sha === sha && candidate.head_branch === branch)
    );
    if (!run) return null;
    if (!Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) {
      throw new Error("Exact workflow run is missing an attempt identity.");
    }
    const jobs = await pages("/actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs", "jobs");
    return { ...run, jobs };
  }

  try {
    const main = await request("/branches/main");
    const sha = main?.commit?.sha;
    if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("main does not have a verified SHA.");
    lines.push("## main", "", "- SHA `" + sha + "` [提交](" + repoUrl + "/commit/" + sha + ")");
    lines.push(renderRun("CI", await exactRun("ci.yml", sha, "main", "push"), REQUIRED_CI_JOBS, repoUrl));
    const open = await pages("/pulls?state=open");
    lines.push("", "## 開放 PR 與阻塞", "");
    if (!open.length) lines.push("- 無開放中的 PR");
    for (const entry of open) {
      const pull = await request("/pulls/" + entry.number);
      const head = pull?.head?.sha;
      if (!/^[a-f0-9]{40}$/.test(head ?? "") || pull.state !== "open" || pull.number !== entry.number) {
        throw new Error("PR #" + entry.number + " changed during inspection.");
      }
      const flag = Date.parse(pull.updated_at) >= now - DAY ? " · 24 小時內更新" : "";
      const mergeability = pull.mergeable === true ? "MERGEABLE" : pull.mergeable === false ? "CONFLICTING" : "UNKNOWN";
      lines.push("- [#" + pull.number + "](" + repoUrl + "/pull/" + pull.number + ") · `" + head + "` → `" +
        markdown(pull.base?.ref) + "` · " + (pull.draft ? "DRAFT" : "READY") + " · " + mergeability +
        " · " + markdown(pull.mergeable_state) + flag);
      const reviews = await pages("/pulls/" + pull.number + "/reviews");
      lines.push("  - 目前 SHA 的獨立 GitHub 核准 " + (independentApproval(pull, reviews) ? "APPROVED" : "MISSING"));
      const ci = await exactRun("ci.yml", head, pull.head.ref, "pull_request", pull);
      lines.push("  " + renderRun("CI", ci, REQUIRED_CI_JOBS, repoUrl));
      const preflight = await exactRun("agent-task-preflight.yml", head, pull.head.ref, "pull_request", pull);
      lines.push("  " + renderRun("Preflight", preflight, [PREFLIGHT_JOB], repoUrl));
      const factory = await exactRun("factory-local-loop-windows-validation.yml", head, pull.head.ref, "pull_request_target", pull);
      const factoryJobNames = [REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_AGENT_JOB];
      lines.push("  " + renderRun("Factory E2E", factory, factoryJobNames, repoUrl));
      const checks = await pages("/commits/" + head + "/check-runs?filter=latest", "check_runs");
      const external = await pages("/commits/" + head + "/status", "statuses");
      const linkedJobs = new Map([
        ...presentedJobs(ci, REQUIRED_CI_JOBS, repository),
        ...presentedJobs(preflight, [PREFLIGHT_JOB], repository),
        ...presentedJobs(factory, factoryJobNames, repository),
      ]);
      const blockers = [...currentChecks(checks, head, linkedJobs), ...external].filter((entry) =>
        /^(action_required|cancelled|error|failure|timed_out|stale|startup_failure|queued|requested|pending|in_progress|waiting)$/
          .test(entry.conclusion ?? entry.status ?? entry.state ?? "")
      );
      for (const blocker of blockers) {
        lines.push("  - " + markdown(blocker.name ?? blocker.context) + " `" +
          markdown(blocker.conclusion ?? blocker.status ?? blocker.state).toUpperCase() + "`");
      }
    }

    const closed = await collectGitHubPages(async (page) => {
      const result = await request("/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=" + page);
      return result.filter((pull) => Date.parse(pull.updated_at) >= now - DAY);
    });
    lines.push("", "## 過去 24 小時交付", "");
    const delivered = closed.filter((pull) => Date.parse(pull.merged_at) >= now - DAY && Date.parse(pull.merged_at) <= now);
    if (!delivered.length) lines.push("- 無合併紀錄");
    for (const pull of delivered) {
      lines.push("- `" + markdown(pull.merge_commit_sha) + "` → `" + markdown(pull.base?.ref) + "`，" +
        timestamp(Date.parse(pull.merged_at)) + " [#" + pull.number + "](" + repoUrl + "/pull/" + pull.number + ")");
    }
    return { report: lines.join("\n") + "\n", complete: true };
  } catch (error) {
    const status = error?.rateLimited ? "RATE_LIMIT" : "INCOMPLETE";
    lines.push("", "## 資料收集未完成", "", "- `" + status + "` · " + markdown(error?.message));
    if (error?.retryAfter) lines.push("- GitHub Retry-After `" + markdown(error.retryAfter) + "`");
    if (error?.rateLimitReset) lines.push("- GitHub rate-limit reset `" + markdown(error.rateLimitReset) + "`");
    return { report: lines.join("\n") + "\n", complete: false };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const api = createGitHubApiClient({ token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN, maxRetries: 1 });
  const result = await buildFactoryOperationsReport({ api, repository: process.env.GITHUB_REPOSITORY });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.report);
  process.stdout.write(result.report);
  if (!result.complete) process.exitCode = 1;
}
