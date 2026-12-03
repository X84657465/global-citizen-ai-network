import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const queueModuleUrl = pathToFileURL(join(repositoryRoot, "lib", "agent-factory-local-queue.mjs")).href;

function runWorker(databasePath, workerId, nowMs) {
  const source = [
    "import { createLocalFactoryQueue } from " + JSON.stringify(queueModuleUrl) + ";",
    "const queue = createLocalFactoryQueue({ databasePath: process.env.GCAN_FACTORY_DB, leaseMs: 1000, now: () => Number(process.env.GCAN_NOW_MS) });",
    "try {",
    "  const task = queue.claim(process.env.GCAN_WORKER_ID);",
    "  process.stdout.write(JSON.stringify(task ? { id: task.id, lease_token: task.lease_token } : null));",
    "} finally { queue.close(); }",
  ].join("\n");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        GCAN_FACTORY_DB: databasePath,
        GCAN_WORKER_ID: workerId,
        GCAN_NOW_MS: String(nowMs),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error(stderr || "Worker subprocess failed."));
      try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
}

test("independent Node processes share SQLite claim fencing and recover a crashed worker lease", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-multiprocess-queue-"));
  const databasePath = join(directory, "shared-factory.sqlite");
  let current = Date.now();
  const queue = createLocalFactoryQueue({ databasePath, leaseMs: 1000, now: () => current });
  t.after(() => {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const firstTask = queue.add({ id: "issue-101", title: "Issue 101", payload: {} });
  queue.add({ id: "issue-102", title: "Issue 102", payload: {} });

  // Every process uses the same injected clock. Process startup and SQLite
  // contention therefore cannot consume a real-time one-second lease.
  const [workerA, workerB] = await Promise.all([
    runWorker(databasePath, "process-a", current),
    runWorker(databasePath, "process-b", current),
  ]);
  const claims = [workerA, workerB].filter(Boolean);
  assert.equal(claims.length, 1, "only one independent process may claim while the shared lease is active");
  assert.equal(claims[0].id, firstTask.id, "oldest ready task is claimed first");
  assert.equal(queue.list({ status: "running" }).length, 1, "the shared database must never expose two running tasks");

  // The claiming process has exited without completing the task: model a crashed Worker.
  current += 1100;
  const recovered = await runWorker(databasePath, "process-c", current);
  assert.equal(recovered?.id, firstTask.id, "a new process must recover and reclaim the expired lease");
  assert.notEqual(recovered.lease_token, claims[0].lease_token, "recovery must issue a fresh fencing token");
  assert.throws(
    () => queue.complete(firstTask.id, "process-a", claims[0].lease_token, { stale: true }),
    /lease is not owned/,
    "the old process token must not complete a recovered task",
  );
  assert.equal(
    queue.complete(firstTask.id, "process-c", recovered.lease_token, { recovered: true }).status,
    "succeeded",
  );
  assert.equal(queue.claim("verification-worker")?.id, "issue-102", "the next Issue becomes claimable only after the first lease is completed");
});

function spawnHeldWorker(databasePath, workerId, nowMs) {
  const source = [
    "import { createLocalFactoryQueue } from " + JSON.stringify(queueModuleUrl) + ";",
    "const queue = createLocalFactoryQueue({ databasePath: process.env.GCAN_FACTORY_DB, leaseMs: 1000, now: () => Number(process.env.GCAN_NOW_MS) });",
    "const task = queue.claim(process.env.GCAN_WORKER_ID);",
    "if (!task) process.exit(3);",
    "process.stdout.write(JSON.stringify({ id: task.id, lease_token: task.lease_token }) + " + JSON.stringify("\n") + ");",
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd: repositoryRoot,
    env: { ...process.env, GCAN_FACTORY_DB: databasePath, GCAN_WORKER_ID: workerId, GCAN_NOW_MS: String(nowMs) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      const newline = stdout.indexOf("\n");
      if (newline < 0 || settled) return;
      settled = true;
      try { resolve({ child, claim: JSON.parse(stdout.slice(0, newline)) }); }
      catch (error) { reject(error); }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", (error) => { if (!settled) reject(error); });
    child.once("close", (code) => {
      if (!settled) reject(new Error(stderr || "Held Worker exited before publishing its lease."));
    });
  });
}

test("force-killed Worker is recovered after SQLite is closed and reopened", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-crash-recovery-"));
  const databasePath = join(directory, "crash-recovery.sqlite");
  let clock = Date.now();
  let queue = createLocalFactoryQueue({ databasePath, leaseMs: 1000, now: () => clock });
  t.after(() => {
    queue?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const task = queue.add({ id: "crash-recovery-101", title: "Crash recovery", payload: {} });
  queue.close();
  queue = null;

  const { child, claim } = await spawnHeldWorker(databasePath, "worker-that-will-be-killed", clock);
  assert.equal(claim.id, task.id);
  const exited = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  assert.equal(child.kill("SIGKILL"), true, "the live Worker process must be force-terminated");
  const termination = await exited;
  assert.ok(termination.code !== 0 || termination.signal !== null,
    "the Worker must not exit through its normal success path");

  clock += 1100;

  queue = createLocalFactoryQueue({ databasePath, leaseMs: 1000, now: () => clock });
  const recovered = queue.claim("worker-after-process-restart");
  assert.equal(recovered?.id, task.id, "a fresh SQLite connection must recover and reclaim the abandoned task");
  assert.equal(recovered.lease_expiries, 1, "the expired lease recovery must be persisted");
  assert.notEqual(recovered.lease_token, claim.lease_token, "restart recovery must issue a new fencing token");
  assert.throws(
    () => queue.complete(task.id, "worker-that-will-be-killed", claim.lease_token, { stale: true }),
    /lease is not owned/,
    "a terminated Worker must not complete work after restart",
  );

  assert.equal(queue.complete(task.id, "worker-after-process-restart", recovered.lease_token, {
    recovered_after_process_kill: true,
  }).status, "succeeded");
  const events = queue.events(task.id);
  assert.ok(events.some((event) => event.event_type === "task_lease_recovered"));
  assert.ok(events.some((event) => event.event_type === "task_succeeded"));
});
