import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createGitHubApiClient } from "../lib/github-api-client.mjs";
import { collectGitHubPages } from "../lib/github-pagination.mjs";
import acceptancePolicy from "./pr-acceptance-policy.cjs";

const { matchesRequiredJobName, REQUIRED_CI_JOBS, REQUIRED_FACTORY_JOB, REQUIRED_FACTORY_AGENT_JOB, isMetadataOnlyCiRun, matchesPullRequestRun, normalizeWorkflowPath, isFactoryE2EApplicable, collectCompleteWorkflowRuns } = acceptancePolicy;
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
  const author = pull.user?.login?.toLowerCase();
  // Match the acceptance gate: an effective non-author objection vetoes approval.
  if ([...latest].some(([reviewer, review]) => reviewer !== author &&
      review.state === "CHANGES_REQUESTED")) return false;
  return [...latest].some(([reviewer, review]) => reviewer !== author &&
    review.state === "APPROVED" && review.commit_id === pull.head.sha && review.user?.type === "User");
}

function jobState(run, name) {
  const matches = run.jobs.filter((job) => matchesRequiredJobName(name, job.name));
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
  const states = names.map((name) => {
    const matches = run.jobs.filter(job => matchesRequiredJobName(name, job.name));
    return [matches.length === 1 ? matches[0].name : name, jobState(run, name)];
  });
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
    const jobs = run.jobs.filter((job) => matchesRequiredJobName(name, job.name));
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
  const latestMatchingRun = async (suffix, field, predicate, earliestCreatedAt) => {
    // The workflow-runs endpoint does not document sort/direction parameters.
    // Scope to exact HEAD and search disjoint created-time windows newest-first.
    // Each window is fully paginated; the shared policy helper splits a window
    // again if GitHub's 1,000-result search cap is reached.
    const url = new URL("https://api.github.com" + suffix);
    const endpoint = url.pathname;
    const query = Object.fromEntries(url.searchParams.entries());
    delete query.page;
    delete query.sort;
    delete query.direction;
    query.per_page = "100";
    const fetchRuns = async (params) => {
      const collected = [];
      for (let page = 1; page <= 10; page += 1) {
        const search = new URLSearchParams();
        for (const [key, value] of Object.entries(params)) {
          if (value !== undefined && value !== null) search.set(key, String(value));
        }
        search.set("page", String(page));
        const data = await request(endpoint + "?" + search.toString());
        const batch = field ? data?.[field] : data;
        if (!Array.isArray(batch)) throw new Error("Workflow run history response is incomplete.");
        collected.push(...batch);
        if (batch.length < 100) return collected;
      }
      return collected;
    };
    const earliest = typeof earliestCreatedAt === "number"
      ? earliestCreatedAt : Date.parse(earliestCreatedAt || "");
    if (!Number.isFinite(earliest) || earliest < 0 || earliest > now) {
      throw new Error("Workflow run search is missing a valid lower creation-time bound.");
    }
    let endAt = now;
    let windowMs = DAY;
    while (endAt >= earliest) {
      const startAt = Math.max(earliest, endAt - windowMs + 1000);
      const runs = await collectCompleteWorkflowRuns({ query, startAt, endAt, fetchRuns });
      const matches = runs.filter(predicate);
      for (const candidate of matches) {
        if (!Number.isSafeInteger(candidate.id) || candidate.id < 1 ||
            !Number.isFinite(Date.parse(candidate.created_at || ""))) {
          throw new Error("Matching workflow run is missing a valid ID or creation timestamp; refusing to infer the latest run.");
        }
      }
      matches.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      if (matches.length > 1 && Date.parse(matches[0].created_at) === Date.parse(matches[1].created_at)) {
        throw new Error("Matching workflow runs share an indistinguishable creation timestamp; refusing to infer the latest run.");
      }
      if (matches.length) return matches[0];
      if (startAt <= earliest) break;
      endAt = startAt - 1000;
      windowMs = Math.min(windowMs * 2, 90 * DAY);
    }
    return null;
  };
  const lines = ["# 工廠每日巡檢", "", "- 採樣時間 " + timestamp(now), ""];

  async function exactRun(file, sha, branch, event, pull = null, createdAfter = null) {
    const query = new URLSearchParams({ event, per_page: "100" });
    if (event === "pull_request_target" && pull) {
      // Both filters are documented: branch narrows the candidate ref and
      // head_sha prevents scanning unrelated PR runs on that same branch.
      query.set("branch", pull.head.ref);
      query.set("head_sha", sha);
    } else {
      query.set("head_sha", sha);
      query.set("branch", branch);
    }
    const run = await latestMatchingRun(
      "/actions/workflows/" + file + "/runs?" + query,
      "workflow_runs",
      (candidate) => candidate.event === event &&
        normalizeWorkflowPath(candidate.path) === ".github/workflows/" + file &&
        !isMetadataOnlyCiRun(candidate, sha) &&
        !(file === "agent-task-preflight.yml" && event === "pull_request" &&
          candidate.head_sha === sha && candidate.display_title === "Preflight metadata-only — " + sha) &&
        (pull ? matchesPullRequestRun(candidate, pull, undefined, event)
          : candidate.head_sha === sha && candidate.head_branch === branch),
      pull ? pull.created_at : createdAfter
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
    // A Git commit date is author-controlled and can postdate an Actions run.
    // GitHub repository creation is a server-side lower bound for its run history.
    const repo = await request("");
    lines.push(renderRun("CI", await exactRun("ci.yml", sha, "main", "push", null, repo?.created_at), REQUIRED_CI_JOBS, repoUrl));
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
      const changedFiles = await pages("/pulls/" + pull.number + "/files");
      const factoryPathMatch = isFactoryE2EApplicable(changedFiles, pull.changed_files);
      lines.push("  - Factory 路徑分類 " + (factoryPathMatch ? "FACTORY_CHANGE" : "OTHER_CHANGE") +
        "（提示；不取代可信驗收授權）");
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
