import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";

const cli = fileURLToPath(new URL("../scripts/factory-local.mjs", import.meta.url));
const oracleFile = "tests/spool-oracle.test.mjs";

function manifest(title) {
  return {
    schema_version: 1,
    task: {
      schema_version: 1,
      title,
      goal: "Add a short documentation example.",
      allowed_paths: ["docs/spool-fixture.md"],
      acceptance_criteria: ["Document the example."],
      explicit_exclusions: [],
    },
    oracle_files: [oracleFile],
  };
}

function events(output) {
  return output.split("\n").slice(0, -1)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

function startWorker(cwd, env) {
  const child = spawn(process.execPath, [cli, "serve"], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  let spawnError;
  let exit;
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.once("error", (error) => { spawnError = error; });
  const closed = new Promise((resolve) => {
    child.once("close", (code, signal) => {
      exit = { code, signal };
      resolve();
    });
  });

  return {
    get stdoutEvents() { return events(stdout); },
    async waitFor(eventName, { error = false, matches = () => true } = {}) {
      const deadline = Date.now() + 10_000;
      do {
        assert.ifError(spawnError);
        assert.equal(exit, undefined, "Worker exited early\n" + stdout + stderr);
        const match = events(error ? stderr : stdout)
          .find((event) => event.event === eventName && matches(event));
        if (match) return match;
        await delay(25);
      } while (Date.now() < deadline);
      assert.fail("Worker did not emit " + eventName + "\n" + stdout + stderr);
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    },
  };
}

test("serve keeps spool intake durable across process restart and rejects bad or changed files", { timeout: 30_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-factory-spool-"));
  const repository = join(directory, "repo");
  const spool = join(directory, "spool");
  const databasePath = join(directory, "factory.sqlite");
  let worker;
  t.after(async () => {
    await worker?.stop();
    rmSync(directory, { recursive: true, force: true });
  });

  mkdirSync(join(repository, "tests"), { recursive: true });
  mkdirSync(spool);
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE)$/i.test(name)
  ));
  gitEnv.GIT_CONFIG_NOSYSTEM = "1";
  gitEnv.GIT_CONFIG_GLOBAL = join(directory, "gitconfig");
  const git = (...args) => execFileSync("git", args, {
    cwd: repository, env: gitEnv, encoding: "utf8", windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git("init", "--quiet", "--initial-branch=main", "--object-format=sha1");
  writeFileSync(join(repository, oracleFile), 'import test from "node:test";\ntest("fixture", () => {});\n');
  git("add", "--", oracleFile);
  git("-c", "user.name=Factory Test", "-c", "user.email=factory@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "Factory spool fixture");
  const baseSha = git("rev-parse", "HEAD");
  const env = {
    ...gitEnv,
    GCAN_FACTORY_DB: databasePath,
    GCAN_FACTORY_SPOOL_DIR: spool,
    GCAN_FACTORY_REPOSITORY: "X84657465/global-citizen-ai-network",
    GCAN_FACTORY_BASE_BRANCH: "main",
    GCAN_FACTORY_SANDBOX_TESTS: "1",
    OLLAMA_BASE_URL: "https://127.0.0.1:11434",
  };

  function put(key, content) {
    const path = join(spool, key + ".json");
    writeFileSync(path + ".tmp", content);
    renameSync(path + ".tmp", path);
    return path;
  }

  worker = startWorker(repository, env);
  await worker.waitFor("worker_started");
  const invalid = put("a-invalid", "{malformed");
  const original = JSON.stringify(manifest("First spool task"));
  const retained = put("b-retained", original);
  const malformed = await worker.waitFor("spool_task_rejected", {
    error: true, matches: (event) => event.key === "a-invalid",
  });
  assert.match(malformed.error, /JSON/);
  const first = await worker.waitFor("spool_task_queued");
  assert.equal(first.key, "b-retained");
  await worker.waitFor("task_finished", { matches: (event) => event.task_id === first.task_id });
  assert.equal(readFileSync(retained, "utf8"), original);
  assert.ok(existsSync(invalid));
  await worker.stop();

  worker = startWorker(repository, env);
  await worker.waitFor("worker_started");
  put("c-new", JSON.stringify(manifest("Second spool task")));
  const second = await worker.waitFor("spool_task_queued");
  assert.equal(second.key, "c-new");
  assert.notEqual(second.task_id, first.task_id, "Restart replay must not enqueue the retained manifest");
  put("b-retained", JSON.stringify(manifest("Changed spool task")));
  const changed = await worker.waitFor("spool_task_rejected", {
    error: true, matches: (event) => event.key === "b-retained",
  });
  assert.match(changed.error, /different manifest/);
  await worker.stop();
  assert.deepEqual(worker.stdoutEvents.filter((event) => event.event === "spool_task_queued")
    .map((event) => event.task_id), [second.task_id]);

  const queue = createLocalFactoryQueue({ databasePath });
  try {
    const tasks = queue.list({ limit: 10 });
    assert.equal(tasks.length, 2);
    assert.equal(queue.get(first.task_id).title, "First spool task");
    assert.match(queue.get(first.task_id).last_error, /OLLAMA_BASE_URL must be a plain HTTP loopback origin/);
    assert.equal(queue.get(first.task_id).payload.source_envelope.manifest_sha256,
      createHash("sha256").update(original).digest("hex"));
    assert.equal(queue.get(second.task_id).title, "Second spool task");
    for (const task of tasks) {
      assert.equal(task.payload.task_id, task.id);
      assert.equal(task.payload.trusted_oracle_contract.task_id, task.id);
      assert.equal(task.payload.trusted_oracle_contract.base_sha, baseSha);
      assert.equal(task.payload.publication_target.base_branch, "main");
      assert.equal(task.payload.publication_target.repository, env.GCAN_FACTORY_REPOSITORY);
      const intakeEvents = queue.events(task.id)
        .filter((event) => event.event_type === "task_queued_from_local_spool");
      assert.deepEqual(intakeEvents.map(({ detail }) => detail), [{
        key: task.payload.source_envelope.key,
        manifest_sha256: task.payload.source_envelope.manifest_sha256,
      }]);
    }
  } finally {
    queue.close();
  }
});
