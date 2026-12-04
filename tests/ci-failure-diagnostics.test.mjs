import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyCiFailure,
  createCiFailureReport,
  redactCiLog,
} from "../lib/ci-failure-diagnostics.mjs";

const sha = "a".repeat(40);
const requiredJobNames = [
  "Resolve exact candidate PR metadata",
  "Windows Runner quality gates — tests, types, lint, audit and production build",
  "Windows Ollama and local execution integration",
  "Supabase migrations, PostgreSQL and RLS integration",
];
const run = (overrides = {}) => ({
  id: 1234,
  run_attempt: 1,
  head_sha: sha,
  workflow_id: 42,
  head_branch: "feat/agent-factory-v2",
  status: "completed",
  conclusion: "failure",
  ...overrides,
});

test("rejects stale SHA evidence", () => {
  assert.throws(
    () => createCiFailureReport({
      run: run({ head_sha: "b".repeat(40) }),
      jobs: [],
      expectedHeadSha: sha,
    }),
    /Stale CI evidence rejected/,
  );
});

test("classifies failure domains", () => {
  assert.equal(classifyCiFailure("HTTP 429"), "quota_rate_limit");
  assert.equal(classifyCiFailure("Docker daemon is not running"), "runner_dependency");
  assert.equal(classifyCiFailure("Supabase migration failed"), "database_migration_rls");
  assert.equal(classifyCiFailure("Cannot find module"), "test_environment");
  assert.equal(classifyCiFailure("AssertionError"), "code_logic");
});

test("extracts failed steps and rejects incomplete CI", () => {
  const report = createCiFailureReport({
    run: run(),
    jobs: [{
      id: 1,
      name: requiredJobNames[1],
      conclusion: "failure",
      steps: [{ name: "unit", conclusion: "failure" }],
    }],
    expectedHeadSha: sha,
    logText: "AssertionError",
  });
  assert.equal(report.complete_ci_pass, false);
  assert.equal(report.failure_category, "code_logic");
  assert.equal(report.failed_steps[0].name, "unit");
  assert.deepEqual(report.required_jobs, requiredJobNames.map((name) => ({
    name,
    conclusion: name === requiredJobNames[1] ? "failure" : "missing_or_not_started",
  })));
});

test("requires all four exact current workflow gates for CI pass", () => {
  const jobs = requiredJobNames.map((name, index) => ({
    id: index + 1,
    name,
    status: "completed",
    conclusion: "success",
    steps: [],
  }));
  const complete = createCiFailureReport({
    run: run({ conclusion: "success" }),
    jobs,
    expectedHeadSha: sha,
  });
  assert.equal(complete.complete_ci_pass, true);
  assert.deepEqual(complete.required_jobs.map((job) => job.conclusion), [
    "success", "success", "success", "success",
  ]);

  const legacyDatabase = { ...jobs[3], name: "Windows Supabase migrations, PostgreSQL and RLS integration" };
  const report = (jobs) => createCiFailureReport({ run: run({ conclusion: "success" }), jobs, expectedHeadSha: sha });
  assert.equal(report([...jobs.slice(0, 3), legacyDatabase]).complete_ci_pass, true);
  assert.equal(report([...jobs, legacyDatabase]).complete_ci_pass, false);
  assert.equal(report([...jobs.slice(0, 3), { ...legacyDatabase, conclusion: "skipped" }]).complete_ci_pass, false);

  const missingResolver = createCiFailureReport({
    run: run({ conclusion: "success" }),
    jobs: jobs.filter((job) => job.name !== requiredJobNames[0]),
    expectedHeadSha: sha,
  });
  assert.equal(missingResolver.complete_ci_pass, false);
  assert.equal(missingResolver.required_jobs[0].conclusion, "missing_or_not_started");

  const skippedQuality = createCiFailureReport({
    run: run({ conclusion: "success" }),
    jobs: jobs.map((job) => job.name === requiredJobNames[1]
      ? { ...job, conclusion: "skipped" }
      : job),
    expectedHeadSha: sha,
  });
  assert.equal(skippedQuality.complete_ci_pass, false);
  assert.equal(skippedQuality.required_jobs[1].conclusion, "skipped");
});

test("detects concurrency wait", () => {
  const pendingRun = run({ status: "pending", conclusion: null });
  const report = createCiFailureReport({
    run: pendingRun,
    jobs: [],
    expectedHeadSha: sha,
    siblingRuns: [{
      id: 99,
      workflow_id: 42,
      head_branch: pendingRun.head_branch,
      status: "pending",
    }],
  });
  assert.equal(report.blocker, "workflow_concurrency_wait");
});

test("detects self-hosted runner queue", () => {
  const report = createCiFailureReport({
    run: run({ status: "in_progress", conclusion: null }),
    jobs: [{
      id: 1,
      status: "queued",
      runner_name: null,
      labels: ["self-hosted", "Windows"],
      steps: [],
    }],
    expectedHeadSha: sha,
  });
  assert.equal(report.blocker, "self_hosted_runner_queue");
});

test("redacts credentials", () => {
  const value = redactCiLog(
    "ghp_abcdefghijklmnopqrstuvwxyz1234567890\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz123456",
  );
  assert.doesNotMatch(value, /ghp_abcdefghijklmnopqrstuvwxyz|Bearer abcdefghijklmnopqrstuvwxyz/);
  assert.match(value, /REDACTED/);
});


test("records each diagnostics source independently when APIs and logs are unavailable", () => {
  const capture = {
    run_metadata: { status: "UNAVAILABLE", error_class: "HttpRequestError", http_status: 503 },
    jobs: { status: "UNAVAILABLE", error_class: "HttpRequestError", http_status: 503 },
    sibling_runs: { status: "UNAVAILABLE", error_class: "HttpRequestError", http_status: 503 },
    logs: { status: "UNAVAILABLE", error_class: "BlobNotFound", http_status: 404 },
  };
  const report = createCiFailureReport({
    run: run({ status: "unknown", conclusion: null }),
    jobs: [],
    siblingRuns: [],
    expectedHeadSha: sha,
    capture,
  });
  assert.equal(report.complete_ci_pass, false);
  assert.equal(report.failure_category, null);
  assert.deepEqual(report.capture_sources, capture);
  assert.equal(report.required_jobs.every((job) => job.conclusion === "missing_or_not_started"), true);
  assert.equal(report.blocker, "run_metadata_unavailable");
});

test("keeps missing job payloads unknown instead of fabricating successful jobs", () => {
  const report = createCiFailureReport({
    run: run({ conclusion: "success" }),
    jobs: [],
    expectedHeadSha: sha,
    capture: {
      run_metadata: { status: "SUCCESS" },
      jobs: { status: "UNAVAILABLE", error_class: "MalformedPayload" },
      sibling_runs: { status: "SUCCESS" },
      logs: { status: "UNAVAILABLE", error_class: "BlobNotFound" },
    },
  });
  assert.equal(report.complete_ci_pass, false);
  assert.equal(report.blocker, "jobs_metadata_unavailable");
  assert.equal(report.capture_sources.logs.status, "UNAVAILABLE");
  assert.equal(report.required_jobs.every((job) => job.conclusion === "missing_or_not_started"), true);
});


test("preserves independent unavailable status for each diagnostics source", () => {
  for (const source of ["run_metadata", "jobs", "sibling_runs", "logs"]) {
    const capture = {
      run_metadata: { status: "SUCCESS" },
      jobs: { status: "SUCCESS" },
      sibling_runs: { status: "SUCCESS" },
      logs: { status: "SUCCESS" },
    };
    capture[source] = { status: "UNAVAILABLE", error_class: "InjectedFailure", http_status: 503 };
    const report = createCiFailureReport({
      run: run({ status: "completed", conclusion: "failure" }),
      jobs: [],
      expectedHeadSha: sha,
      capture,
    });
    assert.equal(report.complete_ci_pass, false, source);
    assert.equal(report.capture_sources[source].status, "UNAVAILABLE", source);
  }
});

test("workflow retains fallback evidence and uploads diagnostics even after failure", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(workflow, /Initialize fallback CI evidence before checkout/);
  assert.ok(workflow.includes("CI_CAPTURE_STATUS_JSON: ${{ runner.temp }}/ci-capture-status.json"));
  assert.match(workflow, /- name: Upload redacted CI failure evidence\s+if: always\(\)/);
  assert.match(workflow, /if-no-files-found: error/);
});

test("classifier ignores quota-like timestamps and passing TAP text around a module failure", () => {
  const log = [
    "2026-12-02T23:11:07.4290000Z # Subtest: handles API rate limits and Supabase migrations",
    "2026-12-02T23:11:07.4290000Z ok 1 - handles API rate limits and Supabase migrations",
    "2026-12-02T23:11:19.1778021Z # Error [ERR_MODULE_NOT_FOUND]: Cannot find module project-api-handlers.ts",
    "2026-12-02T23:11:19.1781060Z not ok 54 - tests/b-project-api-owner-scope.test.mjs",
  ].join("\n");
  assert.equal(classifyCiFailure(log), "test_environment");
  assert.equal(classifyCiFailure("2026-12-02T23:11:07.4290000Z # pass 429"), "unknown");
  assert.equal(classifyCiFailure("2026-12-02T23:11:07.1110000Z Error: HTTP 429 Too Many Requests"), "quota_rate_limit");
  assert.equal(classifyCiFailure("Error: HTTP 403 GitHub API rate limit exceeded"), "quota_rate_limit");
});

test("Docker port allocation failures are not reported as migration or RLS failures", () => {
  const steps = [{ name: "Start isolated Supabase and apply migrations" }];
  const bind = 'failed to start docker container "supabase_kong_fixture": Error response from daemon: failed to set up container networking: failed to bind host port 0.0.0.0:38162/tcp: address already in use';
  const registry = "error from registry: Rate exceeded";
  const summary = "##[error]Supabase CLI, Docker startup, migration bootstrap, or Runner infrastructure failed.";
  assert.equal(classifyCiFailure([registry, bind, summary].join("\n"), steps), "runner_dependency");
  assert.equal(classifyCiFailure([registry, summary].join("\n"), steps), "quota_rate_limit");
  assert.equal(classifyCiFailure([bind, "Error [ERR_MODULE_NOT_FOUND]: Cannot find module project-api-handlers.ts", summary].join("\n"), steps), "test_environment");\n  assert.equal(classifyCiFailure([bind, "bash: generated-helper: command not found", summary].join("\n"), steps), "test_environment");
  assert.equal(classifyCiFailure([bind, "ERROR: migration failed (SQLSTATE 42P01)", summary].join("\n"), steps), "database_migration_rls");
  assert.equal(classifyCiFailure([bind, "pgTAP tests failed: expected row count 2, received 1", summary].join("\n"), steps), "database_migration_rls");
  assert.equal(classifyCiFailure(['Write-Host "' + bind + '"', summary].join("\n"), steps), "database_migration_rls");
});

test("diagnostics CLI preserves minimal evidence for null captures and rejects a stale run", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ci-diagnostic-fixture-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const files = Object.fromEntries(["RUN", "JOBS", "SIBLING_RUNS", "CAPTURE_STATUS"].map(key => {
    const name = join(dir, key + ".json");
    writeFileSync(name, "null");
    return ["CI_" + key + "_JSON", name];
  }));
  const output = join(dir, "report.json");
  const script = fileURLToPath(new URL("../scripts/ci-failure-diagnostics.mjs", import.meta.url));
  const execute = () => spawnSync(process.execPath, [script], {
    encoding: "utf8", env: {
      ...process.env, ...files, CI_EXPECTED_HEAD_SHA: sha,
      GITHUB_RUN_ID: "202", GITHUB_RUN_ATTEMPT: "2", GITHUB_REF_NAME: "main",
      CI_FAILED_LOG: join(dir, "log-missing"), CI_DIAGNOSTICS_OUTPUT: output,
      GITHUB_STEP_SUMMARY: "",
    },
  });
  const result = execute();
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(report.head_sha, sha);
  assert.equal(report.run_id, 202);
  assert.equal(report.run_attempt, 2);
  assert.equal(report.complete_ci_pass, false);
  assert.equal(report.blocker, "run_metadata_unavailable");
  assert.equal(report.exact_sha_match, false, "expected context is not observed metadata");
  writeFileSync(files.CI_JOBS_JSON, JSON.stringify({ jobs: [{ name: "bad labels", labels: ["self-hosted", 7] }] }));
  rmSync(output);
  const malformedLabels = execute();
  assert.equal(malformedLabels.status, 0, malformedLabels.stderr);
  const malformedLabelsReport = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(malformedLabelsReport.capture_sources.jobs.error_class, "MalformedPayload");
  assert.equal(malformedLabelsReport.complete_ci_pass, false);
  writeFileSync(files.CI_JOBS_JSON, "null");
  rmSync(output);
  for (const key of ["run_metadata", "jobs", "sibling_runs", "logs"]) {
    assert.equal(report.capture_sources[key].status, "UNAVAILABLE", key);
  }
  assert.deepEqual(report.failed_steps, []);
  rmSync(output);
  writeFileSync(files.CI_RUN_JSON, JSON.stringify(run({ id: 202, run_attempt: 2, head_sha: [sha] })));
  const malformed = execute();
  assert.equal(malformed.status, 0, malformed.stderr);
  const malformedReport = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(malformedReport.capture_sources.run_metadata.error_class, "MalformedPayload");
  assert.equal(malformedReport.exact_sha_match, false);
  assert.equal(malformedReport.complete_ci_pass, false);
  rmSync(output);
  writeFileSync(files.CI_RUN_JSON, JSON.stringify(run({ id: 202, run_attempt: 1, status: null })));
  const wrongAttempt = execute();
  assert.notEqual(wrongAttempt.status, 0);
  assert.match(wrongAttempt.stderr, /run ID or attempt differs/);
  assert.equal(existsSync(output), false, "must not publish a report for an explicitly wrong attempt");
  writeFileSync(files.CI_RUN_JSON, JSON.stringify(run({ head_sha: "b".repeat(40) })));
  assert.notEqual(execute().status, 0);
  assert.equal(existsSync(output), false, "must not publish a report for a stale run");
});
