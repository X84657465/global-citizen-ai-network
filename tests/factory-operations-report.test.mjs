import assert from "node:assert/strict";
import test from "node:test";
import { buildFactoryOperationsReport } from "../scripts/report-factory-operations.mjs";
import policy from "../scripts/pr-acceptance-policy.cjs";

const repository = "test-owner/test-repo";
const now = Date.parse("2026-11-28T01:00:00Z");
const main = "a".repeat(40);
const head = "b".repeat(40);
const created = "2026-11-28T00:00:00Z";

function fixture({ rateLimit = false, missingRequiredJob = false, prRunStatus = "completed", jobHeadSha = head, omitJobHeadSha = false, jobAttempt = 2, omitJobAttempt = false, jobRunId = 102, omitJobRunId = false, collision = false, dispatchRun = false, dispatchActor = repository.split("/")[0], dispatchTrigger = repository.split("/")[0], dispatchSteps = true, dispatchTitle = null } = {}) {
  const called = [];
  const api = { async request(suffix) {
    const url = new URL("https://api.github.com" + suffix);
    const path = url.pathname.replace("/repos/" + repository, "");
    const query = url.searchParams;
    called.push({ path, query });
    if (path === "") return { created_at: "2026-11-01T00:00:00Z" };
    if (path === "/branches/main") return { commit: { sha: main, commit: { committer: { date: created } } } };
    if (path === "/actions/workflows/ci.yml/runs") {
      const isMain = query.get("head_sha") === main;
      assert.equal(query.get("event"), isMain ? "push" : "pull_request");
      const run = { id: isMain ? 101 : 102, run_attempt: 2, head_sha: isMain ? main : head,
        head_branch: isMain ? "main" : "factory/work", event: query.get("event"),
        path: isMain ? ".github/workflows/ci.yml" : ".github/workflows/ci.yml@factory/work", status: isMain ? "completed" : prRunStatus, conclusion: isMain || prRunStatus === "completed" ? "success" : null, created_at: created };
      if (!isMain) {
        run.head_repository = { id: 11, full_name: repository };
        run.repository = { id: 22 };
        run.pull_requests = [{ number: 7,
          head: { ref: "factory/work", sha: head, repo: { id: 11 } },
          base: { ref: "main", repo: { id: 22 } } }];
      }
      return { workflow_runs: [
        { ...run, id: 999, head_sha: "c".repeat(40) },
        ...(!isMain ? [
          { ...run, id: 998, display_title: "CI metadata-only — " + head },
          { ...run, id: 997, pull_requests: [{ ...run.pull_requests[0], base: { ref: "other" } }] },
          { ...run, id: 996, pull_requests: [{ ...run.pull_requests[0], number: 8 }] },
          { ...run, id: 995, pull_requests: [] },
        ] : []),
        run,
      ] };
    }
    if (path === "/actions/runs/101/attempts/2/jobs") return { jobs: [] };
    if (path === "/actions/runs/102/attempts/2/jobs") {
      return { jobs: [
        ...policy.REQUIRED_CI_JOBS.slice(0, 3).map((name, index) => ({
          name, status: "completed", conclusion: index === 0 ? (collision ? "failure" : "skipped") : "success",
          steps: index === 1 ? [] : [{ name: "test" }], run_id: 102, head_sha: head,
          ...(index === 0 ? { run_id: omitJobRunId ? undefined : jobRunId } : {}),
          ...(index === 0 ? { id: 7, check_run_url: "https://api.github.com/repos/" + repository + "/check-runs/7",
            ...(omitJobHeadSha ? { head_sha: undefined } : { head_sha: jobHeadSha }),
            ...(omitJobAttempt ? { run_attempt: undefined } : { run_attempt: jobAttempt }) } :
            { run_attempt: index === 2 ? 1 : 2 }),
        })),
        ...(!missingRequiredJob ? [{ name: policy.REQUIRED_CI_JOBS[3], status: "completed", conclusion: "success",
          steps: [{ name: "test" }], run_id: 102, run_attempt: null }] : []),
      ] };
    }
    if (path === "/pulls" && query.get("state") === "open") {
      if (rateLimit) throw Object.assign(new Error("API rate limit"), { rateLimited: true, retryAfter: "120" });
      return [{ number: 7 }];
    }
    if (path === "/pulls/7") return { number: 7, state: "open", draft: true, mergeable: null, changed_files: 1,
      head: { sha: head, ref: "factory/work", repo: { id: 11, full_name: repository } },
      base: { ref: "main", repo: { id: 22 } }, user: { login: "owner" }, created_at: created, updated_at: created };
    if (path === "/pulls/7/files") return [{ filename: "scripts/factory-local.mjs" }];
    if (path === "/pulls/7/reviews") return [
      { state: "APPROVED", user: { login: "OWNER", type: "User" }, commit_id: head, submitted_at: created },
      { state: "APPROVED", user: { login: "reviewer", type: "User" }, commit_id: main, submitted_at: created },
      { state: "APPROVED", user: { login: "bot", type: "Bot" }, commit_id: head, submitted_at: created },
    ];
    if (path === "/actions/workflows/agent-task-preflight.yml/runs") return { workflow_runs: [] };
    if (path === "/actions/workflows/factory-local-loop-windows-validation.yml/runs") {
      if (query.get("event") === "workflow_dispatch") return { workflow_runs: dispatchRun ? [{
        id: 104, run_attempt: 2, head_sha: main, head_branch: "main", event: "workflow_dispatch",
        path: ".github/workflows/factory-local-loop-windows-validation.yml@main",
        display_title: dispatchTitle ?? ("Privileged Factory PR #7 HEAD " + head), actor: { login: dispatchActor }, triggering_actor: { login: dispatchTrigger }, status: "completed", conclusion: "success",
        created_at: created,
      }] : [] };
      return { workflow_runs: [{
      id: 103, run_attempt: 2, head_sha: head, head_branch: "factory/work", head_repository: { id: 11, full_name: repository },
      repository: { id: 22 }, event: "pull_request",
      path: ".github/workflows/factory-local-loop-windows-validation.yml@factory/work",
      status: "queued", conclusion: null, created_at: created,
      pull_requests: [{ number: 7,
        head: { ref: "factory/work", sha: head, repo: { id: 11 } },
        base: { ref: "main", sha: main, repo: { id: 22 } } }],
      }] };
    }
    if (path === "/actions/runs/103/attempts/2/jobs") return { jobs: [
      { id: 77, name: policy.REQUIRED_FACTORY_JOB, status: "queued", conclusion: null,
        run_id: 103, run_attempt: 2, head_sha: head,
        check_run_url: "https://api.github.com/repos/" + repository + "/check-runs/77" },
    ] };
    if (path === "/actions/runs/104/attempts/2/jobs") return { jobs: [
      { id: 78, name: policy.REQUIRED_FACTORY_JOB, status: "completed", conclusion: "success",
        steps: (dispatchSteps ? [...policy.REQUIRED_FACTORY_STEPS,
          "Authorize exact privileged Factory PR", "Confirm checkout of authorized Factory PR"]
          : ["Windows local Factory validation"]).map(name => ({ name, status: "completed", conclusion: "success" })),
        run_id: 104, run_attempt: 2, head_sha: main,
        check_run_url: "https://api.github.com/repos/" + repository + "/check-runs/78" },
    ] };
    if (path === "/commits/" + head + "/check-runs") {
      return { check_runs: [
        { id: 1, head_sha: head, name: "Acceptance Gate", conclusion: "cancelled" },
        { id: 2, head_sha: head, name: "Acceptance Gate", conclusion: "failure" },
        { id: 3, head_sha: main, name: "Acceptance Gate", status: "in_progress" },
        { id: 4, head_sha: head, name: "Persist candidate or system CI failures", conclusion: "cancelled",
          app: { id: 15368, slug: "github-actions" } },
        { id: 5, head_sha: head, name: "Persist candidate or system CI failures", conclusion: "failure",
          app: { id: 99999, slug: "external-quality-app" } },
        { id: 6, head_sha: head, name: "Linux offline scratch fixture validation", conclusion: "failure",
          app: { id: 99999, slug: "external-quality-app" } },
        ...(collision ? [
          { id: 7, head_sha: head, name: policy.REQUIRED_CI_JOBS[0], status: "completed", conclusion: "failure",
            app: { id: 15368, slug: "github-actions" }, check_suite: { id: 21 } },
          { id: 8, head_sha: head, name: policy.REQUIRED_CI_JOBS[0], status: "completed", conclusion: "failure",
            app: { id: 15368, slug: "github-actions" }, check_suite: { id: 22 } },
        ] : []),
      ] };
    }
    if (path === "/commits/" + head + "/status") return { statuses: [{ context: "Preview", state: "pending" }] };
    if (path === "/pulls" && query.get("state") === "closed") return [
      { number: 6, updated_at: created, merged_at: created, merge_commit_sha: main, base: { ref: "main" } },
      { number: 5, updated_at: created, merged_at: null },
    ];
    throw new Error("Unexpected request " + suffix);
  } };
  return { api, called };
}

test("required job not yet reported on queued CI is distinct from missing after completion", async () => {
  const name = policy.REQUIRED_CI_JOBS[3];
  for (const [prRunStatus, expected] of [["queued", "NOT_YET_REPORTED"], ["in_progress", "NOT_YET_REPORTED"], ["completed", "MISSING"]]) {
    const { api } = fixture({ missingRequiredJob: true, prRunStatus });
    const { report } = await buildFactoryOperationsReport({ api, repository, now });
    assert.ok(report.includes(name + " = " + expected), report);
  }
});

test("daily report marks zero, skipped, stale and explicitly null attempts without counting self-review", async () => {
  const { api, called } = fixture();
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.match(report, /0_JOB \(SUCCESS\).*0 Job/);
  assert.match(report, /REQUIRED_JOBS_INCOMPLETE.*SKIPPED.*0_STEPS.*WRONG_IDENTITY.*WRONG_IDENTITY/);
  assert.match(report, /DRAFT · UNKNOWN/);
  assert.match(report, /Factory 路徑分類 FACTORY_CHANGE/);
  assert.match(report, /獨立 GitHub 核准 MISSING/);
  assert.match(report, /Preflight `NO_RUN`/);
  assert.match(report, /Factory E2E `QUEUED`.*1 Job.*Windows local queue, worker and SQLite read-back = QUEUED/);
  assert.match(report, /Acceptance Gate `FAILURE`/);
  assert.doesNotMatch(report, /Acceptance Gate `(?:CANCELLED|IN_PROGRESS)`/);
  assert.match(report, /Persist candidate or system CI failures `FAILURE`/);
  assert.match(report, /Linux offline scratch fixture validation `FAILURE`/);
  assert.match(report, /Preview `PENDING`/);
  assert.match(report, /2026-11-28 09:00:00 台北/);
  assert.match(report, /過去 24 小時交付[\s\S]*\/pull\/6/);
  assert.doesNotMatch(report, /\/pull\/5/);
  assert.ok(called.every(({ path }) => !/99[5-9]/.test(path)));
  const factoryRunsRequest = called.find(({ path, query }) => path === "/actions/workflows/factory-local-loop-windows-validation.yml/runs" && query.get("event") === "pull_request");
  assert.equal(factoryRunsRequest?.query.get("head_sha"), head);
  assert.equal(factoryRunsRequest?.query.get("branch"), "factory/work");
  assert.equal(policy.normalizeWorkflowPath(".github/workflows/ci.yml@factory/work"), ".github/workflows/ci.yml");
  assert.equal(policy.isMetadataOnlyCiRun({
    event: "pull_request", path: ".github/workflows/ci.yml@factory/work",
    head_sha: head, display_title: "CI metadata-only — " + head,
  }, head), true);
});

test("daily report recognizes Linux quality name and rejects simultaneous aliases", async () => {
  const linux = "Linux hosted quality gates — tests, types, lint, audit and production build";
  for (const duplicate of [false, true]) {
    const { api } = fixture();
    const request = api.request.bind(api);
    api.request = async suffix => {
      const data = await request(suffix);
      if (new URL("https://api.github.com" + suffix).pathname === "/repos/" + repository + "/actions/runs/102/attempts/2/jobs") {
        const legacy = data.jobs.find(job => job.name === policy.REQUIRED_CI_JOBS[1]);
        const replacement = { ...legacy, name: linux, steps: [{ name: "test" }] };
        data.jobs = duplicate ? [...data.jobs, replacement] : data.jobs.map(job => job === legacy ? replacement : job);
      }
      return data;
    };
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, true, report);
    assert.ok(report.includes(duplicate ? policy.REQUIRED_CI_JOBS[1] + " = DUPLICATE" : linux + " = SUCCESS"), report);
  }
});

test("daily report does not show independent approval while another reviewer objects", async () => {
  const review = (login, state, submitted_at = created, commit_id = head) => ({
    user: { login, type: "User" }, state, submitted_at, commit_id,
  });
  const approval = review("alice", "APPROVED");
  const objection = review("bob", "CHANGES_REQUESTED");
  for (const [reviews, expected] of [
    [[approval, objection], "MISSING"],
    [[approval, objection, review("bob", "COMMENTED", "2026-11-28T00:01:00Z")], "MISSING"],
    [[approval, objection, review("BOB", "DISMISSED", "2026-11-28T00:02:00Z")], "APPROVED"],
    [[approval, objection, review("bob", "APPROVED", "2026-11-28T00:02:00Z")], "APPROVED"],
    [[approval, review("OWNER", "CHANGES_REQUESTED")], "APPROVED"],
    [[approval, review("bob", "CHANGES_REQUESTED", created, main)], "APPROVED"],
  ]) {
    const { api } = fixture();
    const request = api.request.bind(api);
    api.request = async (suffix) => new URL("https://api.github.com" + suffix).pathname ===
      "/repos/" + repository + "/pulls/7/reviews" ? reviews : request(suffix);
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, true, report);
    assert.ok(report.includes("獨立 GitHub 核准 " + expected), report);
  }
});

test("daily report preserves gathered evidence and stops subsequent API reads on rate limit", async () => {
  const { api, called } = fixture({ rateLimit: true });
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, false);
  assert.match(report, /## main/);
  assert.match(report, /RATE_LIMIT/);
  assert.match(report, /Retry-After `120`/);
  assert.equal(called.at(-1).query.get("state"), "open");
});

test("daily report marks an actually absent required job as MISSING", async () => {
  const { api } = fixture({ missingRequiredJob: true });
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.match(report, /REQUIRED_JOBS_INCOMPLETE.*SKIPPED.*0_STEPS.*WRONG_IDENTITY.*MISSING/);
});

test("daily report requires an exact job HEAD SHA and rejects mismatched, null or omitted identity", async () => {
  for (const options of [
    [{ jobHeadSha: main }, "WRONG_IDENTITY"],
    [{ jobHeadSha: null }, "WRONG_IDENTITY"],
    [{ jobHeadSha: head }, "SKIPPED"],
    [{ omitJobHeadSha: true }, "WRONG_IDENTITY"],
  ]) {
    const { api } = fixture(options[0]);
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, true, report);
    assert.ok(report.includes(policy.REQUIRED_CI_JOBS[0] + " = " + options[1]), report);
  }
});

test("daily report requires the exact workflow run ID and rejects mismatched, null or omitted identity", async () => {
  for (const [options, expected] of [
    [{ jobRunId: 101 }, "WRONG_IDENTITY"],
    [{ jobRunId: null }, "WRONG_IDENTITY"],
    [{ jobRunId: 102 }, "SKIPPED"],
    [{ omitJobRunId: true }, "WRONG_IDENTITY"],
  ]) {
    const { api } = fixture(options);
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, true, report);
    assert.ok(report.includes(policy.REQUIRED_CI_JOBS[0] + " = " + expected), report);
  }
});

test("daily report rejects mismatched or explicitly null job attempts but accepts an omitted attempt from the attempt-scoped endpoint", async () => {
  for (const [options, expected] of [
    [{ jobAttempt: 1 }, "WRONG_IDENTITY"],
    [{ jobAttempt: null }, "WRONG_IDENTITY"],
    [{ jobAttempt: 2 }, "SKIPPED"],
    [{ omitJobAttempt: true }, "SKIPPED"],
  ]) {
    const { api } = fixture(options);
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, true, report);
    assert.ok(report.includes(policy.REQUIRED_CI_JOBS[0] + " = " + expected), report);
  }
});

test("daily report suppresses only the linked check and retains another Actions suite's same-name failure", async () => {
  const { api } = fixture({ collision: true, jobHeadSha: head });
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  const line = "  - " + policy.REQUIRED_CI_JOBS[0] + " `FAILURE`";
  assert.equal(report.split("\n").filter((value) => value === line).length, 1, report);
});

test("malformed CI inventories do not stop the report or suppress visible check failures", async () => {
  for (const malformed of [null, false, {}, { name: " " }]) {
    const { api } = fixture({ collision: true });
    const request = api.request.bind(api);
    api.request = async suffix => {
      const result = await request(suffix);
      return suffix.includes("/actions/runs/102/attempts/2/jobs")
        ? { jobs: [...result.jobs, malformed] }
        : result;
    };
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, false, report);
    assert.match(report, /CI `INVALID_JOB_INVENTORY`/);
    assert.match(report, /Factory E2E `QUEUED`/);
    assert.match(report, /過去 24 小時交付/);
    const check = "  - " + policy.REQUIRED_CI_JOBS[0] + " `FAILURE`";
    assert.equal(report.split("\n").filter(line => line === check).length, 2, report);
  }
});

test("daily report prefers trusted-main privileged dispatch bound to the exact PR and candidate HEAD", async () => {
  const { api, called } = fixture({ dispatchRun: true });
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.match(report, /Factory E2E `SUCCESS`.*actions\/runs\/104/);
  const request = called.find(({ path, query }) =>
    path === "/actions/workflows/factory-local-loop-windows-validation.yml/runs" &&
    query.get("event") === "workflow_dispatch");
  assert.equal(request?.query.get("head_sha"), main);
  assert.equal(request?.query.get("branch"), "main");
  assert.ok(request?.query.get("created"), "dispatch search must be bounded by PR creation time");
  assert.ok(!called.some(({ path, query }) =>
    path === "/actions/workflows/factory-local-loop-windows-validation.yml/runs" &&
    query.get("event") === "pull_request"), "trusted dispatch must take precedence over skipped PR-event evidence");
});

test("daily report scopes Factory E2E history to exact candidate SHA before paging", async () => {
  const { api } = fixture();
  const request = api.request.bind(api);
  let targetPages = 0;
  api.request = async (suffix) => {
    const url = new URL("https://api.github.com" + suffix);
    if (url.searchParams.get("event") === "pull_request" &&
        url.pathname === "/repos/" + repository + "/actions/workflows/factory-local-loop-windows-validation.yml/runs") {
      targetPages += 1;
      assert.equal(url.searchParams.get("head_sha"), head);
      assert.equal(url.searchParams.get("branch"), "factory/work");
      assert.equal(url.searchParams.get("event"), "pull_request");
      assert.ok(url.searchParams.get("created"), "workflow history must be bounded by a documented created range");
      assert.equal(url.searchParams.get("sort"), null, "do not rely on undocumented sort parameters");
      assert.equal(url.searchParams.get("direction"), null, "do not rely on undocumented direction parameters");
      const response = await request(suffix);
      return { workflow_runs: [response.workflow_runs[0]] };
    }
    return request(suffix);
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.equal(targetPages, 1, "exact-HEAD filtering should avoid scanning unrelated base-branch runs");
  assert.match(report, /Factory E2E.*actions\/runs\/103/);
});

test("daily report searches newer created windows first and stops at the newest matching window", async () => {
  const { api } = fixture();
  const request = api.request.bind(api);
  let targetWindows = [];
  api.request = async (suffix) => {
    const url = new URL("https://api.github.com" + suffix);
    if (url.pathname === "/repos/" + repository + "/pulls/7") {
      const pull = await request(suffix);
      return { ...pull, created_at: "2026-11-20T00:00:00Z" };
    }
    if (url.searchParams.get("event") === "pull_request" &&
        url.pathname === "/repos/" + repository + "/actions/workflows/factory-local-loop-windows-validation.yml/runs") {
      const createdRange = url.searchParams.get("created");
      targetWindows.push(createdRange);
      const response = await request(suffix);
      if (targetWindows.length === 1) return { workflow_runs: [] };
      if (targetWindows.length === 2) {
        return { workflow_runs: [{ ...response.workflow_runs[0], id: 103, created_at: "2026-11-26T12:00:00Z" }] };
      }
      throw new Error("unexpected older Factory E2E search window");
    }
    return request(suffix);
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.equal(targetWindows.length, 2);
  const [newerStart] = targetWindows[0].split("..");
  const [, olderEnd] = targetWindows[1].split("..");
  assert.equal(Date.parse(olderEnd) + 1000, Date.parse(newerStart), "search windows must be disjoint and contiguous");
  assert.match(report, /Factory E2E.*actions\/runs\/103/);
});


test("daily report fails closed when equal-time exact candidates straddle a page boundary", async () => {
  const { api } = fixture();
  const request = api.request.bind(api);
  let targetPages = 0;
  api.request = async (suffix) => {
    const url = new URL("https://api.github.com" + suffix);
    if (url.searchParams.get("event") === "pull_request" &&
        url.pathname === "/repos/" + repository + "/actions/workflows/factory-local-loop-windows-validation.yml/runs") {
      targetPages += 1;
      assert.equal(url.searchParams.get("head_sha"), head);
      assert.ok(url.searchParams.get("created"));
      const response = await request(suffix);
      const match = response.workflow_runs[0];
      if (url.searchParams.get("page") === "1") {
        const unrelated = Array.from({ length: 99 }, (_, index) => ({
          ...match, id: 3000 + index,
          created_at: new Date(Date.parse("2026-11-28T00:59:00Z") - index * 35_000).toISOString(),
          pull_requests: [{ number: 999, head: match.pull_requests[0].head, base: match.pull_requests[0].base }],
        }));
        return { workflow_runs: [...unrelated, { ...match, id: 103, created_at: "2026-11-28T00:00:00Z" }] };
      }
      if (url.searchParams.get("page") === "2") {
        return { workflow_runs: [{ ...match, id: 104, created_at: "2026-11-28T00:00:00Z" }] };
      }
      throw new Error("unexpected third target-run page");
    }
    return request(suffix);
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, false, report);
  assert.equal(targetPages, 2);
  assert.match(report, /indistinguishable creation timestamp/);
});

test("daily report fails closed when matching runs have indistinguishable creation timestamps", async () => {
  const { api } = fixture();
  const request = api.request.bind(api);
  api.request = async (suffix) => {
    const url = new URL("https://api.github.com" + suffix);
    if (url.searchParams.get("event") === "pull_request" &&
        url.pathname === "/repos/" + repository + "/actions/workflows/factory-local-loop-windows-validation.yml/runs") {
      const response = await request(suffix);
      const match = response.workflow_runs[0];
      return { workflow_runs: [match, { ...match, id: 104 }] };
    }
    return request(suffix);
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, false);
  assert.match(report, /indistinguishable creation timestamp/);
});
test("daily report deduplicates the exact Factory job but preserves another Actions suite failure", async () => {
  const { api } = fixture();
  const request = api.request.bind(api);
  api.request = async (suffix) => {
    const response = await request(suffix);
    if (suffix.includes("/check-runs?")) {
      const linked = {
        id: 77, head_sha: head, name: policy.REQUIRED_FACTORY_JOB,
        status: "queued", conclusion: null,
        app: { id: 15368, slug: "github-actions" }, check_suite: { id: 21 },
      };
      response.check_runs.push(linked, {
        ...linked, id: 78, check_suite: { id: 22 }, status: "completed", conclusion: "failure",
      });
    }
    return response;
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.match(report, /Factory E2E `QUEUED`/);
  const prefix = "  - " + policy.REQUIRED_FACTORY_JOB;
  assert.ok(!report.split("\n").includes(prefix + " `QUEUED`"), report);
  assert.equal(report.split("\n").filter(line => line === prefix + " `FAILURE`").length, 1, report);
});

test("daily report classifies ordinary PR paths without changing E2E authorization", async () => {
  const { api } = fixture();
  const request = api.request.bind(api);
  api.request = async (suffix) => {
    if (suffix.includes("/pulls/7/files?")) return [{ filename: "docs/new.md" }];
    return request(suffix);
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.match(report, /Factory 路徑分類 OTHER_CHANGE/);
  assert.match(report, /Factory E2E `QUEUED`/);
});

test("daily report fails closed when changed-file metadata is incomplete", async () => {
  for (const count of [undefined, null, 2]) {
    const { api } = fixture();
    const request = api.request.bind(api);
    api.request = async (suffix) => {
      const response = await request(suffix);
      if (new URL("https://api.github.com" + suffix).pathname === "/repos/" + repository + "/pulls/7") {
        return { ...response, changed_files: count };
      }
      return response;
    };
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, false, report);
    assert.match(report, /requires complete changed-file metadata/);
    assert.doesNotMatch(report, /Factory 路徑分類 OTHER_CHANGE/);
  }
});


test("daily report locates an exact main run before the Git commit timestamp", async () => {
  const { api, called } = fixture();
  const request = api.request.bind(api);
  api.request = async (suffix) => {
    const url = new URL("https://api.github.com" + suffix);
    if (url.pathname.endsWith("/branches/main")) {
      return { commit: { sha: main, commit: { committer: { date: "2026-11-28T02:00:00Z" } } } };
    }
    const response = await request(suffix);
    if (url.pathname.endsWith("/ci.yml/runs") && url.searchParams.get("head_sha") === main) {
      const [from, to] = url.searchParams.get("created").split("..").map(Date.parse);
      return { workflow_runs: response.workflow_runs.filter(run => {
        const at = Date.parse(run.created_at);
        return from <= at && at <= to;
      }) };
    }
    return response;
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.match(report, /CI .*actions\/runs\/101/);
  assert.ok(called.some(({ path }) => path === "/pulls/7"));
});

test("daily report retains the latest exact-head Preflight result even when an earlier run succeeded", async () => {
  const { api, called } = fixture();
  const request = api.request.bind(api);
  const newer = {
    id: 107, run_attempt: 2, head_sha: head, head_branch: "factory/work",
    event: "pull_request", path: ".github/workflows/agent-task-preflight.yml@factory/work",
    status: "completed", conclusion: "failure", created_at: "2026-11-28T00:30:00Z",
    pull_requests: [{ number: 7,
      head: { ref: "factory/work", repo: { id: 11 } },
      base: { ref: "main", repo: { id: 22 } } }],
  };
  const older = { ...newer, id: 106, conclusion: "success", created_at: "2026-11-28T00:15:00Z" };
  api.request = async (suffix) => {
    const path = new URL("https://api.github.com" + suffix).pathname;
    if (path.endsWith("/actions/workflows/agent-task-preflight.yml/runs")) {
      return { workflow_runs: [older, newer] };
    }
    if (path.endsWith("/actions/runs/107/attempts/2/jobs")) {
      return { jobs: [{ name: "Linux offline scratch fixture validation", run_id: 107, run_attempt: 2,
        head_sha: head, status: "completed", conclusion: "failure", steps: [{ name: "test" }] }] };
    }
    return request(suffix);
  };
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true, report);
  assert.match(report, /Preflight `FAILURE`.*actions\/runs\/107/);
  assert.ok(called.every(({ path }) => !path.includes("/actions/runs/106/")));
});

test("daily report rejects privileged dispatch evidence for a different PR number or candidate HEAD", async () => {
  for (const dispatchTitle of [
    "Privileged Factory PR #8 HEAD " + head,
    "Privileged Factory PR #7 HEAD " + "c".repeat(40),
  ]) {
    const { api } = fixture({ dispatchRun: true, dispatchTitle });
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, true, report);
    assert.match(report, /Factory E2E `QUEUED`.*actions\/runs\/103/);
    assert.doesNotMatch(report, /actions\/runs\/104/);
  }
});

test("report does not mark unverified privileged Factory dispatch evidence successful", async () => {
  for (const options of [
    { dispatchActor: null }, { dispatchTrigger: null }, { dispatchActor: "other" },
    { dispatchTrigger: "other" }, { dispatchSteps: false },
  ]) {
    const { api } = fixture({ dispatchRun: true, ...options });
    const { report } = await buildFactoryOperationsReport({ api, repository, now });
    assert.match(report, /Factory E2E `REQUIRED_JOBS_INCOMPLETE`.*actions\/runs\/104/);
    assert.doesNotMatch(report, /Factory E2E `SUCCESS`/);
  }
});
