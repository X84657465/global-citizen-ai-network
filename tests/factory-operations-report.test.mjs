import assert from "node:assert/strict";
import test from "node:test";
import { buildFactoryOperationsReport } from "../scripts/report-factory-operations.mjs";
import policy from "../scripts/pr-acceptance-policy.cjs";

const repository = "test-owner/test-repo";
const now = Date.parse("2026-11-28T01:00:00Z");
const main = "a".repeat(40);
const head = "b".repeat(40);
const created = "2026-11-28T00:00:00Z";

function fixture({ rateLimit = false, missingRequiredJob = false, jobHeadSha = head, omitJobHeadSha = false, jobAttempt = 2, omitJobAttempt = false, jobRunId = 102, omitJobRunId = false, collision = false, prCiStatus = "completed" } = {}) {
  const called = [];
  const api = { async request(suffix) {
    const url = new URL("https://api.github.com" + suffix);
    const path = url.pathname.replace("/repos/" + repository, "");
    const query = url.searchParams;
    called.push({ path, query });
    if (path === "/branches/main") return { commit: { sha: main } };
    if (path === "/actions/workflows/ci.yml/runs") {
      const isMain = query.get("head_sha") === main;
      assert.equal(query.get("event"), isMain ? "push" : "pull_request");
      const run = { id: isMain ? 101 : 102, run_attempt: 2, head_sha: isMain ? main : head,
        head_branch: isMain ? "main" : "factory/work", event: query.get("event"),
        path: isMain ? ".github/workflows/ci.yml" : ".github/workflows/ci.yml@factory/work", status: "completed", conclusion: "success", created_at: created };
      if (!isMain) {
        run.status = prCiStatus;
        run.conclusion = prCiStatus === "completed" ? "success" : null;
        run.pull_requests = [{ number: 7, head: { ref: "factory/work", sha: head }, base: { ref: "main" } }];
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
    if (path === "/pulls/7") return { number: 7, state: "open", draft: true, mergeable: null,
      head: { sha: head, ref: "factory/work" }, base: { ref: "main" }, user: { login: "owner" }, updated_at: created };
    if (path === "/pulls/7/reviews") return [
      { state: "APPROVED", user: { login: "OWNER", type: "User" }, commit_id: head, submitted_at: created },
      { state: "APPROVED", user: { login: "reviewer", type: "User" }, commit_id: main, submitted_at: created },
      { state: "APPROVED", user: { login: "bot", type: "Bot" }, commit_id: head, submitted_at: created },
    ];
    if (path === "/actions/workflows/agent-task-preflight.yml/runs") return { workflow_runs: [] };
    if (path === "/actions/workflows/factory-local-loop-windows-validation.yml/runs") return { workflow_runs: [{
      id: 103, run_attempt: 2, head_sha: head, head_branch: "factory/work", event: "pull_request",
      path: ".github/workflows/factory-local-loop-windows-validation.yml@factory/work",
      status: "queued", conclusion: null, created_at: created,
      pull_requests: [{ number: 7, head: { ref: "factory/work", sha: head }, base: { ref: "main" } }],
    }] };
    if (path === "/actions/runs/103/attempts/2/jobs") return { jobs: [{
      id: 77, name: policy.REQUIRED_FACTORY_JOB, status: "queued", conclusion: null,
      run_id: 103, run_attempt: 2, head_sha: head,
      check_run_url: "https://api.github.com/repos/" + repository + "/check-runs/77",
    }] };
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
          { id: 9, head_sha: head, name: policy.REQUIRED_CI_JOBS[0], status: "completed", conclusion: "success",
            app: { id: 15368, slug: "github-actions" }, check_suite: { id: 23 } },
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

test("daily report marks zero, skipped, stale and explicitly null attempts without counting self-review", async () => {
  const { api, called } = fixture();
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true);
  assert.match(report, /0_JOB \(SUCCESS\).*0 Job/);
  assert.match(report, /REQUIRED_JOBS_INCOMPLETE.*SKIPPED.*0_STEPS.*WRONG_IDENTITY.*WRONG_IDENTITY/);
  assert.match(report, /DRAFT · UNKNOWN/);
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
  assert.equal(policy.normalizeWorkflowPath(".github/workflows/ci.yml@factory/work"), ".github/workflows/ci.yml");
  assert.equal(policy.isMetadataOnlyCiRun({
    event: "pull_request", path: ".github/workflows/ci.yml@factory/work",
    head_sha: head, display_title: "CI metadata-only — " + head,
  }, head), true);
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
  assert.equal(complete, true);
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
    assert.equal(complete, true);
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
    assert.equal(complete, true);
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
    assert.equal(complete, true);
    assert.ok(report.includes(policy.REQUIRED_CI_JOBS[0] + " = " + expected), report);
  }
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

test("daily report suppresses only the linked check and retains another Actions suite's same-name failure", async () => {
  const { api } = fixture({ collision: true, jobHeadSha: head });
  const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
  assert.equal(complete, true);
  const line = "  - " + policy.REQUIRED_CI_JOBS[0] + " `FAILURE`";
  assert.equal(report.split("\n").filter((value) => value === line).length, 1, report);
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
  assert.equal(complete, true);
  assert.match(report, /Factory E2E `QUEUED`/);
  const prefix = "  - " + policy.REQUIRED_FACTORY_JOB;
  assert.ok(!report.split("\n").includes(prefix + " `QUEUED`"), report);
  assert.equal(report.split("\n").filter(line => line === prefix + " `FAILURE`").length, 1, report);
});

test("daily report shares exact Linux quality alias and rejects duplicate logical quality jobs", async () => {
  const windows = policy.REQUIRED_CI_JOBS[1];
  const linux = "Linux hosted quality gates — tests, types, lint, audit and production build";
  for (const [names, expected] of [[[linux], "SUCCESS"], [[linux, windows], "DUPLICATE"], [["Linux untrusted quality"], "MISSING"]]) {
    const {api} = fixture();
    const original = api.request.bind(api);
    api.request = async suffix => {
      const result = await original(suffix);
      if (new URL("https://api.github.com" + suffix).pathname.endsWith("/actions/runs/102/attempts/2/jobs")) {
        const jobs = result.jobs.filter(job => job.name !== windows);
        jobs.push(...names.map(name => ({name, status:"completed", conclusion:"success",
          steps:[{name:"test"}], run_id:102, run_attempt:2, head_sha:head})));
        return {jobs};
      }
      return result;
    };
    const {report,complete} = await buildFactoryOperationsReport({api,repository,now});
    assert.equal(complete,true);
    assert.ok(report.includes(windows + " = " + expected), report);
  }
});


test("daily report distinguishes unpublished in-flight jobs from terminal missing jobs", async () => {
  for (const status of ["queued", "pending", "in_progress", "waiting", "requested", "completed", "unknown"]) {
    const { api } = fixture({ missingRequiredJob: true, prCiStatus: status });
    const { report, complete } = await buildFactoryOperationsReport({ api, repository, now });
    assert.equal(complete, true);
    const line = report.split("\n").find(value => value.includes("/actions/runs/102)"));
    const state = status === "completed" || status === "unknown" ? "MISSING" : "NOT_YET_REPORTED";
    assert.ok(line?.includes(policy.REQUIRED_CI_JOBS[3] + " = " + state), line);
    assert.ok(!line?.startsWith("- CI `SUCCESS`"), line);
  }
});
