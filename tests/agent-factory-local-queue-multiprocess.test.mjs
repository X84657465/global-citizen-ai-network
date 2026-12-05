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
  const source = `
    import { createLocalFactoryQueue } from ${JSON.stringify(queueModuleUrl)};
    const queue = createLocalFactoryQueue({ databasePath: process.env.GCAN_FACTORY_DB, leaseMs: 1000, now: () => Number(process.env.GCAN_FACTORY_TEST_NOW_MS) });
    try {
      const task = queue.claim(process.env.GCAN_WORKER_ID);
      process.stdout.write(JSON.stringify(task ? { id: task.id, lease_token: task.lease_token } : null));
    } finally {
      queue.close();
    }
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      cwd: repositoryRoot,
      env: { ...process.env, GCAN_FACTORY_DB: databasePath, GCAN_WORKER_ID: workerId, GCAN_FACTORY_TEST_NOW_MS: String(nowMs) },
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
  // All processes observe the same controlled clock; OS scheduling must not consume the test lease.
  let nowMs = Date.parse("2026-01-01T00:00:00.000Z");
  const queue = createLocalFactoryQueue({ databasePath, leaseMs: 1000, now: () => nowMs });
  t.after(() => {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const firstTask = queue.add({ id: "issue-101", title: "Issue 101", payload: {} });
  queue.add({ id: "issue-102", title: "Issue 102", payload: {} });

  const [workerA, workerB] = await Promise.all([
    runWorker(databasePath, "process-a", nowMs),
    runWorker(databasePath, "process-b", nowMs),
  ]);
  const claims = [workerA, workerB].filter(Boolean);
  assert.equal(claims.length, 1, "only one independent process may claim while the shared lease is active");
  assert.equal(claims[0].id, firstTask.id, "oldest ready task is claimed first");
  assert.equal(queue.list({ status: "running" }).length, 1, "the shared database must never expose two running tasks");

  const oldOwner = workerA ? "process-a" : "process-b";
  // The claiming process exited without completing. Prove both sides of the expiry boundary.
  nowMs += 999;
  assert.equal(await runWorker(databasePath, "early-recovery", nowMs), null, "a live lease cannot be reclaimed early");
  nowMs += 1;
  const recovered = await runWorker(databasePath, "process-c", nowMs);
  assert.equal(recovered?.id, firstTask.id, "a new process must recover and reclaim the expired lease");
  assert.notEqual(recovered.lease_token, claims[0].lease_token, "recovery must issue a fresh fencing token");
  assert.throws(
    () => queue.complete(firstTask.id, oldOwner, claims[0].lease_token, { stale: true }),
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
  const source = `
    import { createLocalFactoryQueue } from ${JSON.stringify(queueModuleUrl)};
    const queue = createLocalFactoryQueue({ databasePath: process.env.GCAN_FACTORY_DB, leaseMs: 1000, now: () => Number(process.env.GCAN_FACTORY_TEST_NOW_MS) });
    const task = queue.claim(process.env.GCAN_WORKER_ID);
    if (!task) process.exit(3);
    process.stdout.write(JSON.stringify({ id: task.id, lease_token: task.lease_token }) + "\\n");
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd: repositoryRoot,
    env: { ...process.env, GCAN_FACTORY_DB: databasePath, GCAN_WORKER_ID: workerId, GCAN_FACTORY_TEST_NOW_MS: String(nowMs) },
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
      try {
        resolve({ child, claim: JSON.parse(stdout.slice(0, newline)) });
      } catch (error) {
        reject(error);
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", (error) => {
      if (!settled) reject(error);
    });
    child.once("close", (code) => {
      if (!settled) reject(new Error(stderr || "Held Worker exited before publishing its lease."));
      else if (code !== null && code !== 0) {
        // The caller intentionally terminates this process after observing its lease.
      }
    });
  });
}

test("force-killed Worker is recovered after SQLite is closed and reopened", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-crash-recovery-"));
  const databasePath = join(directory, "crash-recovery.sqlite");
  let nowMs = Date.parse("2026-01-01T00:00:00.000Z");
  let queue = createLocalFactoryQueue({ databasePath, leaseMs: 1000, now: () => nowMs });
  t.after(() => {
    queue?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const task = queue.add({ id: "crash-recovery-101", title: "Crash recovery", payload: {} });
  queue.close();
  queue = null;

  const { child, claim } = await spawnHeldWorker(databasePath, "worker-that-will-be-killed", nowMs);
  assert.equal(claim.id, task.id);
  const exited = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  assert.equal(child.kill("SIGKILL"), true, "the live Worker process must be force-terminated");
  const termination = await exited;
  assert.ok(termination.code !== 0 || termination.signal !== null,
    "the Worker must not exit through its normal success path");

  nowMs += 1001;

  queue = createLocalFactoryQueue({ databasePath, leaseMs: 1000, now: () => nowMs });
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
