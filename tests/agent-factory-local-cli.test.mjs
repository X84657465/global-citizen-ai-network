import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";
import { summarizePublicationOutcomes, classifyUnclaimedRun, classifyPublicationAttempt, hasIncompletePublicationRecovery, runOnceNeedsRetry } from "../lib/agent-factory-local-run-summary.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const cli = join(repositoryRoot, "scripts", "factory-local.mjs");
const submitCli = join(repositoryRoot, "scripts", "factory-local-submit.mjs");
const queueTest = { schema_version: 1, kind: "local-queue-tests" };

function openFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "gcan-factory-cli-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "factory.sqlite");

  function invoke(args, { cwd = repositoryRoot, exit = 0, env = {} } = {}) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env: { ...process.env, ...env, GCAN_FACTORY_DB: databasePath },
      encoding: "utf8",
      // A batch may run several allowlisted suites sequentially; budget the
      // parent process for the full batch rather than one worker's deadline.
      timeout: 600_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, exit, result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : null;
  }

  return { databasePath, directory, invoke };
}

test("intake-next fails closed before GitHub reads or SQLite writes until V2 cross-executor reservation lifecycle exists", (t) => {
  const { directory } = openFixture(t);
  const dbDirectory = join(directory, "not-created");
  const databasePath = join(dbDirectory, "factory.sqlite");
  for (const args of [["intake-next"], ["intake-next", "--unknown"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: repositoryRoot,
      env: { ...process.env, GCAN_FACTORY_DB: databasePath },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /intake-next is disabled until the V2 state-machine reservation/);
    assert.equal(existsSync(dbDirectory), false, "disabled intake must not initialize SQLite or its parent");
  }
  const help = spawnSync(process.execPath, [cli, "--help"], {
    cwd: repositoryRoot,
    env: { ...process.env, GCAN_FACTORY_DB: databasePath },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.ifError(help.error);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /intake-next\s+\(disabled pending/);
  assert.equal(existsSync(dbDirectory), false);
});

test("publication retry outcomes count only confirmed Draft PR creation as recovered", () => {
  assert.deepEqual(summarizePublicationOutcomes([
    { state: "draft_pr_created" },
    { state: "pending", error: "network unavailable" },
    { state: "failed", error: "invalid contract" },
  ]), { attempts: 3, recovered: 1, pending: 1, failed: 1 });
  assert.deepEqual(summarizePublicationOutcomes([
    { state: "pending" }, { state: "pending" },
  ]), { attempts: 2, recovered: 0, pending: 2, failed: 0 });
});

test("remote publication failures remain pending or failed instead of reporting full delivery", () => {
  assert.deepEqual(classifyPublicationAttempt({ publication_error: "network unavailable" }), {
    status: "failed", publication_state: null,
  });
  for (const state of ["prepared", "branch_created", "draft_pr_created"]) {
    assert.deepEqual(classifyPublicationAttempt({
      publication: { state }, publication_error: "coordinator write was not confirmed",
    }), { status: "pending", publication_state: state });
  }
  assert.deepEqual(classifyPublicationAttempt({ publication: { state: "prepared" } }), {
    status: "pending", publication_state: "prepared",
  });
  assert.deepEqual(classifyPublicationAttempt({ publication: { state: "pending" } }), {
    status: "pending", publication_state: "pending",
  });
  assert.deepEqual(classifyPublicationAttempt({ publication: { state: "failed" } }), {
    status: "failed", publication_state: "failed",
  });
  assert.equal(classifyPublicationAttempt({ publication: { state: "draft_pr_created" } }), null);
  assert.equal(classifyPublicationAttempt({
    publication: { state: "deferred_local_only" },
  }), null);
});

test("coordinator lease contention is not reported as an empty task queue", () => {
  assert.deepEqual(classifyUnclaimedRun({
    claimed: false,
    coordinator_lease: "lease_held_by_other_executor",
  }), {
    stop_reason: "coordinator_lease_unavailable",
    coordinator_lease_reason: "lease_held_by_other_executor",
  });
  assert.deepEqual(classifyUnclaimedRun({ claimed: false }), {
    stop_reason: "no_eligible_task",
  });
  assert.deepEqual(classifyUnclaimedRun({
    claimed: false, queue_wide_system_cooldown: true, cooldown_until: 123, system_failure_count: 2,
  }), {
    stop_reason: "system_cooldown_active", cooldown_until: 123, system_failure_count: 2,
  });
});

test("run-once redacts the local lease token when the coordinator cannot confirm a claim", (t) => {
  const { databasePath, directory, invoke } = openFixture(t);
  const added = invoke(["task", "add", "--title", "Coordinator delivery fixture"]);
  const mockFetchPath = join(directory, "mock-coordinator.mjs");
  writeFileSync(mockFetchPath, `
    import assert from "node:assert/strict";

    globalThis.fetch = async (url, options) => {
      const endpoint = new URL(url);
      if (endpoint.origin === "https://oidc.invalid") {
        const claims = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
        return Response.json({ value: "fixture." + claims + ".fixture" });
      }
      assert.equal(endpoint.origin, "https://coordinator.invalid");
      const { action, args } = JSON.parse(options.body);
      if (action === "acquire") {
        return Response.json({ ok: true, data: [{ acquired: true, lease_token: "fixture-coordinator", fencing_token: 1 }] });
      }
      if (action === "assert" || action === "release") return Response.json({ ok: true, data: true });
      assert.equal(action, "persist_state");
      assert.equal(args.p_state.status, "running");
      return Response.json({ ok: false, error: "fixture_coordinator_unavailable" }, { status: 503 });
    };
  `);

  const result = invoke(["run-once"], {
    exit: 1,
    env: {
      NODE_OPTIONS: "--import=" + pathToFileURL(mockFetchPath).href,
      GCAN_FACTORY_COORDINATOR_URL: "https://coordinator.invalid/",
      GCAN_FACTORY_COORDINATOR_ANON_KEY: "fixture",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.invalid/",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
      GITHUB_RUN_ID: "1",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_REPOSITORY: "X84657465/global-citizen-ai-network",
    },
  });
  assert.equal(result.claimed, true);
  assert.equal(result.completed, false);
  assert.equal(result.task.id, added.task.id);
  assert.equal(result.task.status, "running");
  assert.match(result.coordinator_sync_error, /fixture_coordinator_unavailable/);
  assert.ok(result.task.lease_token === null, "claim failure output must redact the local lease token");

  const queue = createLocalFactoryQueue({ databasePath });
  try {
    assert.equal(queue.get(added.task.id).status, "running");
    const pending = queue.listPendingCoordinatorStates();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].state.status, "running");
    assert.equal(pending[0].state.task_id, added.task.id);
  } finally {
    queue.close();
  }
});

test("run-once reclaims ready work after synchronizing superseded-fence recovery", (t) => {
  const { databasePath, directory, invoke } = openFixture(t);
  const queue = createLocalFactoryQueue({ databasePath, leaseMs: 600_000 });
  let id;
  try {
    ({ id } = queue.add({ title: "Recover a crashed worker", payload: queueTest }));
    const stale = queue.claim("crashed-worker", { coordinatorFencingToken: 1 });
    assert.equal(stale.id, id);
    assert.ok(stale.lease_expires_at > Date.now());
  } finally {
    queue.close();
  }
  const journalPath = join(directory, "journal.jsonl");
  const mock = join(directory, "mock-reclaim.mjs");
  writeFileSync(mock, `
    import assert from "node:assert/strict";
    import { appendFileSync } from "node:fs";
    let version = 0;
    globalThis.fetch = async (url, options) => {
      const origin = new URL(url).origin;
      if (origin === "https://oidc.invalid") {
        const claims = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
        return Response.json({ value: "fixture." + claims + ".fixture" });
      }
      assert.equal(origin, "https://coordinator.invalid");
      const { action, args } = JSON.parse(options.body);
      if (action === "acquire") {
        return Response.json({ ok: true, data: [{ acquired: true, lease_token: "fixture-coordinator", fencing_token: 2 }] });
      }
      if (action === "assert" || action === "release") return Response.json({ ok: true, data: true });
      assert.equal(action, "persist_state");
      appendFileSync(process.env.GCAN_TEST_JOURNAL, JSON.stringify(args.p_state) + "\\n");
      return Response.json({ ok: true, data: [{ persisted: true, version: ++version }] });
    };
  `);
  const result = invoke(["run-once"], {
    env: {
      NODE_OPTIONS: "--import=" + pathToFileURL(mock).href,
      GCAN_TEST_JOURNAL: journalPath,
      GCAN_FACTORY_COORDINATOR_URL: "https://coordinator.invalid/",
      GCAN_FACTORY_COORDINATOR_ANON_KEY: "fixture",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://oidc.invalid/",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture",
      GITHUB_RUN_ID: "1",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_REPOSITORY: "X84657465/global-citizen-ai-network",
    },
  });
  assert.equal(result.claimed, true);
  assert.equal(result.completed, true);
  assert.equal(result.task.id, id);
  const events = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(events.map(event => [event.status, event.attempts]),
    [["running", 1], ["failed", 1], ["running", 2], ["succeeded", 2]]);
  const reopened = createLocalFactoryQueue({ databasePath });
  try {
    assert.equal(reopened.get(id).status, "succeeded");
    assert.deepEqual(reopened.listPendingCoordinatorStates(), []);
  } finally {
    reopened.close();
  }
});

test("a stored local agent task reaches Ollama configuration validation after CLI restart", (t) => {
  const { directory, invoke } = openFixture(t);
  const inputFile = join(directory, "task.json");
  writeFileSync(inputFile, JSON.stringify({
    schema_version: 1,
    title: "Local documentation fixture",
    goal: "Add one short documentation example",
    allowed_paths: ["docs/local-factory-fixture.md"],
    acceptance_criteria: ["Document the example"],
    explicit_exclusions: [],
  }));

  const added = invoke([
    "task", "add-agent", "--file", inputFile,
    "--oracle-file", "tests/agent-factory-local-queue.test.mjs",
    "--repository", "X84657465/global-citizen-ai-network",
    "--base-branch", "main",
  ]);
  assert.equal(added.queued, true);
  assert.equal(added.task.payload.task.mode, "local_only");
  assert.equal(added.task.payload.task_id, added.task.id);
  assert.equal(added.task.payload.trusted_oracle_contract.schema_version, 2);
  assert.equal(added.task.payload.trusted_oracle_contract.task_id, added.task.id);
  assert.match(added.task.payload.trusted_oracle_contract.contract_sha256, /^[a-f0-9]{64}$/);
  assert.equal(added.task.payload.publication_target.repository, "X84657465/global-citizen-ai-network");
  assert.equal(added.task.payload.publication_target.base_branch, "main");
  assert.equal(added.task.payload.publication_target.base_sha, added.task.payload.trusted_oracle_contract.base_sha);
  assert.match(added.task.payload.publication_target.target_sha256, /^[a-f0-9]{64}$/);

  const claimed = invoke(["run-once"], {
    exit: 1,
    env: {
      OLLAMA_BASE_URL: "https://127.0.0.1:11434",
      GCAN_FACTORY_SANDBOX_TESTS: "1",
    },
  });
  assert.equal(claimed.task.id, added.task.id);
  assert.match(claimed.task.last_error, /OLLAMA_BASE_URL must be a plain HTTP loopback origin/);
});

test("one batch runs multiple queued tasks and their evidence survives CLI restart", (t) => {
  const { invoke } = openFixture(t);
  const ids = ["First", "Second", "Third"].map((title) =>
    invoke(["task", "add", "--title", title]).task.id
  );

  assert.deepEqual(invoke(["run-until-idle", "--max-tasks", "101"], { exit: 1 }), null);
  assert.deepEqual(invoke(["run-until-idle", "--max-tasks", "2"]), {
    processed: 2, completed: 2, failed: 0, publication_deferred: 0, publication_delivered: 0, publication_pending: 0, publication_failed: 0, recovered_publications: 0, publication_retry_attempts: 0, publication_retry_pending: 0, publication_retry_failed: 0, stop_reason: "limit_reached",
  });
  assert.deepEqual(invoke(["run-until-idle"]), {
    processed: 1, completed: 1, failed: 0, publication_deferred: 0, publication_delivered: 0, publication_pending: 0, publication_failed: 0, recovered_publications: 0, publication_retry_attempts: 0, publication_retry_pending: 0, publication_retry_failed: 0, stop_reason: "no_eligible_task",
  });

  const tasks = invoke(["status"]);
  assert.equal(tasks.length, ids.length);
  for (const id of ids) {
    const task = tasks.find((entry) => entry.id === id);
    assert.equal(task.status, "succeeded");
    assert.equal(task.attempts, 1);
    assert.equal(task.result.exit_code, 0);
    assert.equal(task.result.command_id, "node-test-local-queue");
    assert.deepEqual(invoke(["logs", id]).map((event) => event.event_type), [
      "task_queued", "task_claimed", "task_succeeded",
    ]);
  }
});

test("a task failure is persisted and does not block the next ready task", (t) => {
  const { databasePath, invoke } = openFixture(t);
  const queue = createLocalFactoryQueue({ databasePath, now: () => Date.now() });
  try {
    queue.add({ title: "Invalid task", payload: { schema_version: 1, kind: "invalid" }, maxFailures: 1 });
  } finally {
    queue.close();
  }
  invoke(["task", "add", "--title", "Next task"]);

  assert.deepEqual(invoke(["run-until-idle"], { exit: 1 }), {
    processed: 2, completed: 1, failed: 1, publication_deferred: 0, publication_delivered: 0, publication_pending: 0, publication_failed: 0, recovered_publications: 0, publication_retry_attempts: 0, publication_retry_pending: 0, publication_retry_failed: 0, stop_reason: "no_eligible_task",
  });
  assert.deepEqual(invoke(["status"]).map((task) => [task.status, task.attempts]), [
    ["quarantined", 1], ["succeeded", 1],
  ]);
});

test("long worker diagnostics persist a bounded failure and release the task lease", (t) => {
  const { directory, invoke } = openFixture(t);
  mkdirSync(join(directory, "lib"), { recursive: true });
  mkdirSync(join(directory, "tests"), { recursive: true });
  for (const filename of [
    "agent-factory-local-queue.mjs",
    "agent-factory-local-adapter.mjs",
    "ollama-generate-stream.mjs",
    "ollama-patch-batches.mjs",
    "agent-plan-validation.mjs",
    "agent-neural-decision.mjs",
    "agent-patch-validation.mjs",
    "agent-path-safety.mjs",
    "agent-factory-policy.mjs",
    "agent-write-policy.mjs",
    "agent-generated-test-contract.mjs",
    "agent-factory-issue-intake-reservation.mjs",
    "agent-factory-trusted-oracle.mjs",
    "agent-factory-local-publication-contract.mjs",
    "agent-factory-local-spool-contract.mjs",
  ]) {
    copyFileSync(join(repositoryRoot, "lib", filename), join(directory, "lib", filename));
  }
  writeFileSync(join(directory, "tests", "agent-factory-local-queue.test.mjs"),
    'import test from "node:test"; test("local queue persists a task with long diagnostic fixture", () => { throw new Error("X".repeat(4000)); });');
  writeFileSync(join(directory, "tests", "agent-factory-local-queue-regression.test.mjs"),
    'import test from "node:test"; test("queue rejects invalid payloads fixture passes", () => {});');
  const env = { GCAN_FACTORY_COORDINATOR_URL: "" };
  const id = invoke(["task", "add", "--title", "Long diagnostic"], { env }).task.id;
  const result = invoke(["run-once"], { cwd: directory, exit: 1, env });
  assert.equal(result.claimed, true);
  assert.equal(result.completed, false);
  assert.equal(result.failure_scope, "task");
  const saved = invoke(["status"], { env }).find((task) => task.id === id);
  assert.equal(saved.status, "retry_wait");
  assert.equal(saved.failures, 1);
  assert.ok(saved.last_error.length <= 1200);
  assert.match(saved.last_error, /Allowlisted local queue tests failed/);
  assert.match(saved.last_error, /\[truncated\]$/);
  assert.equal(saved.lease_owner, null);
  assert.ok(invoke(["logs", id], { env }).some((event) => event.event_type === "task_failure_recorded"));
});

test("a system failure ends the batch and leaves the remaining task queued", (t) => {
  const { databasePath, directory, invoke } = openFixture(t);
  const queue = createLocalFactoryQueue({ databasePath, now: () => 1 });
  try {
    queue.add({ id: "first", title: "First", payload: queueTest });
    queue.add({ id: "second", title: "Second", payload: queueTest });
  } finally {
    queue.close();
  }

  assert.deepEqual(invoke(["run-until-idle"], { cwd: directory, exit: 1 }), {
    processed: 1, completed: 0, failed: 1, publication_deferred: 0, publication_delivered: 0, publication_pending: 0, publication_failed: 0, recovered_publications: 0, publication_retry_attempts: 0, publication_retry_pending: 0, publication_retry_failed: 0, stop_reason: "system_failure",
  });
  assert.deepEqual(invoke(["status"]).map((task) => [task.status, task.attempts, task.system_failures]), [
    ["queued", 1, 1], ["queued", 0, 0],
  ]);
});


test("publish command is wired and refuses a task absent from durable SQLite", (t) => {
  const { invoke } = openFixture(t);
  const result = invoke(["publish", "missing-accepted-task"], { exit: 1 });
  assert.equal(result, null);
});

test("publish command rejects malformed task IDs before any GitHub request", (t) => {
  const { invoke } = openFixture(t);
  const result = invoke(["publish", "../outside"], { exit: 1 });
  assert.equal(result, null);
});

test("local spool submit rejects oversized stdin with a bounded read", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-factory-spool-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const child = spawn(process.execPath, [submitCli, "bounded-input"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, GCAN_FACTORY_SPOOL_DIR: directory },
  });
  let stdout = "";
  let stderr = "";
  let inputError = null;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  // The child intentionally closes stdin after maxManifestBytes + 1.
  // Windows/libuv may report write EOF (-4095) instead of EPIPE.
  // Only these early-close errors are allowed; exit=1 and the bounded-read
  // diagnostic below are still required, so an unrelated crash cannot pass.
  child.stdin.on("error", (error) => {
    const expectedEarlyClose = error.code === "EPIPE" ||
      (process.platform === "win32" && error.code === "EOF" && error.syscall === "write");
    if (!expectedEarlyClose) inputError = error;
  });
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  child.stdin.end(Buffer.alloc(2 * 1024 * 1024, 0x20));
  const result = await closed;
  assert.equal(inputError, null, inputError?.message);
  assert.equal(result.code, 1, stderr || stdout || result.signal);
  assert.match(stderr, /Manifest exceeds 32 KiB/);
});

test("run-once and run-until-idle expose the durable queue-wide cooldown deadline", (t) => {
  const { databasePath, invoke } = openFixture(t);
  const queue = createLocalFactoryQueue({
    databasePath, systemRetryDelayMs: 120_000, maxSystemRetryDelayMs: 120_000,
  });
  try {
    queue.add({ id: "cooldown-a", title: "Cooldown source failure", payload: queueTest });
    queue.add({ id: "cooldown-b", title: "Waiting task", payload: queueTest });
    const a = queue.claim("cooldown-worker");
    assert.equal(a.id, "cooldown-a");
    queue.fail(a.id, "cooldown-worker", a.lease_token, "shared dependency unavailable", { scope: "system" });
    assert.equal(queue.getSystemBreaker().cooldown_active, true);
  } finally {
    queue.close();
  }

  const once = invoke(["run-once"], { exit: 1 });
  assert.equal(once.queue_wide_system_cooldown, true);
  assert.ok(Number.isSafeInteger(once.cooldown_until) && once.cooldown_until > Date.now());
  assert.equal(once.system_failure_count, 1);
  assert.equal(runOnceNeedsRetry(once), true);

  const batch = invoke(["run-until-idle"], { exit: 1 });
  assert.equal(batch.stop_reason, "system_cooldown_active");
  assert.equal(batch.cooldown_until, once.cooldown_until);
});

test("run-once reports recovery and coordinator failures even without a newly claimed task", () => {
  assert.equal(runOnceNeedsRetry({ claimed: false, recovered_publications: [{ state: "pending" }] }), true);
  assert.equal(runOnceNeedsRetry({ claimed: false, recovered_publications: [{ state: "failed" }] }), true);
  assert.equal(runOnceNeedsRetry({ claimed: false, coordinator_lease: "lease_held" }), true);
  assert.equal(runOnceNeedsRetry({ claimed: false, recovered_publications: [{ state: "draft_pr_created" }] }), false);
  assert.equal(runOnceNeedsRetry({ claimed: false }), false);
  assert.equal(runOnceNeedsRetry({ claimed: false, queue_wide_system_cooldown: true }), true);
  assert.equal(runOnceNeedsRetry({ claimed: true, completed: true, publication: { state: "deferred_local_only" } }), false);
});

test("run-once returns nonzero for an accepted task whose required publication is pending or failed", () => {
  assert.equal(runOnceNeedsRetry({
    claimed: true, completed: true, publication: { state: "prepared" },
  }), true);
  assert.equal(runOnceNeedsRetry({
    claimed: true, completed: true, publication: { state: "branch_created" },
  }), true);
  assert.equal(runOnceNeedsRetry({
    claimed: true, completed: true, publication: { state: "pending" },
  }), true);
  assert.equal(runOnceNeedsRetry({
    claimed: true, completed: true, publication: { state: "failed" },
  }), true);
  assert.equal(runOnceNeedsRetry({
    claimed: true, completed: true, publication: { state: "draft_pr_created" },
    publication_error: "required post-publication recovery is incomplete",
  }), true);
  assert.equal(runOnceNeedsRetry({
    claimed: true, completed: true, publication: { state: "draft_pr_created" },
  }), false);
  assert.equal(runOnceNeedsRetry({
    claimed: true, completed: true, publication: { state: "deferred_local_only" },
  }), false);
});

test("blocked or unknown recovery outcomes cannot masquerade as completed", () => {
  const outcomes = [{ state: "blocked" }, { state: "unexpected" }, null, { state: "draft_pr_created" }];
  assert.deepEqual(summarizePublicationOutcomes(outcomes), { attempts: 4, recovered: 1, pending: 0, failed: 3 });
  assert.equal(hasIncompletePublicationRecovery(outcomes), true);
  assert.equal(hasIncompletePublicationRecovery([]), false);
});
