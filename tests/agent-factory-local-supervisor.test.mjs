import assert from "node:assert/strict";
import { fork, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const supervisorPath = join(repositoryRoot, "scripts", "factory-local-supervisor.mjs");
const workerPath = join(repositoryRoot, "scripts", "factory-local.mjs");
const payload = { schema_version: 1, kind: "invalid-supervisor-fixture" };

function makeFixture() {
  const directory = mkdtempSync(join(tmpdir(), "gcan-factory-supervisor-"));
  const databasePath = join(directory, "test queue.sqlite");
  const env = {
    ...process.env,
    GCAN_FACTORY_DB: databasePath,
    GCAN_FACTORY_COORDINATOR_URL: "",
    GCAN_FACTORY_SPOOL_DIR: "",
  };
  return { directory, databasePath, env };
}

function observe(child) {
  const events = [];
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    try {
      events.push(JSON.parse(line));
    } catch {
      stderr += `Unexpected child output: ${line}\n`;
    }
  });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const drained = new Promise((resolve) => lines.once("close", resolve));

  return {
    exited: Promise.all([exited, drained]).then(([result]) => result),
    events,
    async waitFor(predicate, timeoutMs = 30_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const event = events.find(predicate);
        if (event) return event;
        if (Date.now() >= deadline || child.exitCode !== null || child.signalCode !== null) {
          assert.fail(`Expected lifecycle event was not observed. Events: ${JSON.stringify(events)}\n${stderr}`);
        }
        await delay(25);
      }
    },
  };
}

function addTask(databasePath, title) {
  const queue = createLocalFactoryQueue({ databasePath });
  try {
    return queue.add({ title, payload, maxFailures: 1 }).id;
  } finally {
    queue.close();
  }
}

test("supervisor requires an absolute queue path and rejects a directory as its database", () => {
  const fixture = makeFixture();
  try {
    for (const [databasePath, expected] of [
      ["relative.sqlite", /absolute SQLite database path/],
      [fixture.directory, /writable file in a writable directory/],
    ]) {
      const result = spawnSync(process.execPath, [supervisorPath], {
        cwd: fixture.directory,
        encoding: "utf8",
        env: { ...fixture.env, GCAN_FACTORY_DB: databasePath },
        timeout: 10_000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stderr);
      const event = JSON.parse(result.stdout);
      assert.equal(event.event, "supervisor_failed");
      assert.match(event.message, expected);
    }
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test("serve handles a supervisor shutdown message or a lost IPC connection", { timeout: 15_000 }, async () => {
  const fixture = makeFixture();
  try {
    for (const [waitForStartup, stop] of [
      [true, (child) => child.send("factory-supervisor:stop")],
      [true, (child) => child.disconnect()],
      [false, (child) => child.disconnect()],
    ]) {
      const child = fork(workerPath, ["serve"], {
        cwd: repositoryRoot,
        env: fixture.env,
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
      });
      const trace = observe(child);
      try {
        if (waitForStartup) await trace.waitFor(({ event }) => event === "worker_started");
        stop(child);
        assert.deepEqual(await trace.exited, { code: 0, signal: null });
        assert.ok(trace.events.some(({ event }) => event === "worker_stopped"));
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await trace.exited;
      }
    }
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test("supervisor restarts a crashed worker with the same queue and stops it gracefully", {
  skip: process.platform === "win32" ? "Windows signals cannot exercise the supervisor's POSIX shutdown path" : false,
  timeout: 20_000,
}, async () => {
  const fixture = makeFixture();
  const firstTask = addTask(fixture.databasePath, "Before worker restart");
  const child = spawn(process.execPath, [supervisorPath], {
    cwd: fixture.directory,
    env: fixture.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const trace = observe(child);
  try {
    const firstWorker = await trace.waitFor(({ event }) => event === "supervisor_worker_started");
    await trace.waitFor(({ event, task_id }) => event === "task_finished" && task_id === firstTask);
    process.kill(firstWorker.worker_pid, "SIGKILL");
    const exited = await trace.waitFor(({ event }) => event === "supervisor_worker_exited");
    assert.equal(exited.signal, "SIGKILL");
    const restart = await trace.waitFor(({ event }) => event === "supervisor_restart_scheduled");
    assert.equal(restart.delay_ms, 1_000);

    const secondTask = addTask(fixture.databasePath, "After worker restart");
    const secondWorker = await trace.waitFor(({ event, worker_pid }) =>
      event === "supervisor_worker_started" && worker_pid !== firstWorker.worker_pid
    );
    await trace.waitFor(({ event, task_id }) => event === "task_finished" && task_id === secondTask);

    assert.equal(child.kill("SIGTERM"), true);
    assert.deepEqual(await trace.exited, { code: 0, signal: null });
    assert.deepEqual(trace.events.filter(({ event }) => event === "supervisor_worker_exited").map(({ worker_pid, code }) =>
      [worker_pid, code]
    ), [[firstWorker.worker_pid, null], [secondWorker.worker_pid, 0]]);
    assert.equal(trace.events.at(-1).event, "supervisor_stopped");
    const queue = createLocalFactoryQueue({ databasePath: fixture.databasePath });
    try {
      assert.deepEqual(queue.list().map(({ status, attempts }) => [status, attempts]),
        [["quarantined", 1], ["quarantined", 1]]);
    } finally {
      queue.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await trace.exited;
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});


function addValidQueueTask(databasePath, title) {
  const queue = createLocalFactoryQueue({ databasePath });
  try {
    return queue.add({
      title,
      payload: { schema_version: 1, kind: "local-queue-tests" },
    }).id;
  } finally {
    queue.close();
  }
}

function killWindowsProcessTree(pid) {
  const result = spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test("Windows supervisor recovers a terminated worker and preserves quarantine records", {
  skip: process.platform !== "win32" ? "Windows-only process-tree recovery test" : false,
  timeout: 45_000,
}, async () => {
  const fixture = makeFixture();
  const firstTask = addTask(fixture.databasePath, "Before Windows process-tree termination");
  const child = spawn(process.execPath, [supervisorPath], {
    cwd: repositoryRoot,
    env: fixture.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const trace = observe(child);
  try {
    const firstWorker = await trace.waitFor(({ event }) => event === "supervisor_worker_started", 10_000);
    await trace.waitFor(({ event, task_id }) => event === "task_finished" && task_id === firstTask, 10_000);
    killWindowsProcessTree(firstWorker.worker_pid);
    await trace.waitFor(({ event, worker_pid }) =>
      event === "supervisor_worker_exited" && worker_pid === firstWorker.worker_pid, 10_000);
    const restart = await trace.waitFor(({ event }) => event === "supervisor_restart_scheduled", 10_000);
    assert.equal(restart.delay_ms, 1_000);
    const secondTask = addTask(fixture.databasePath, "After Windows process-tree termination");
    const secondWorker = await trace.waitFor(({ event, worker_pid }) =>
      event === "supervisor_worker_started" && worker_pid !== firstWorker.worker_pid, 10_000);
    assert.notEqual(secondWorker.worker_pid, firstWorker.worker_pid);
    await trace.waitFor(({ event, task_id }) => event === "task_finished" && task_id === secondTask, 10_000);
    killWindowsProcessTree(child.pid);
    await trace.exited;
    const queue = createLocalFactoryQueue({ databasePath: fixture.databasePath });
    try {
      const records = new Map(queue.list().map(({ id, status, attempts }) => [id, { status, attempts }]));
      assert.deepEqual(records.get(firstTask), { status: "quarantined", attempts: 1 });
      assert.deepEqual(records.get(secondTask), { status: "quarantined", attempts: 1 });
    } finally {
      queue.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try { killWindowsProcessTree(child.pid); } catch { /* supervisor may already have exited */ }
    }
    await trace.exited;
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});

test("Windows supervisor restarts a crashed worker and preserves completed SQLite tasks", {
  skip: process.platform !== "win32" ? "Windows-only process-tree recovery test" : false,
  // Each real allowlisted queue task has a 300-second execution budget.
  // Preserve a bounded end-to-end deadline for two tasks plus restart and teardown.
  timeout: 720_000,
}, async () => {
  const fixture = makeFixture();
  const firstTask = addValidQueueTask(fixture.databasePath, "Before Windows worker crash");
  const child = spawn(process.execPath, [supervisorPath], {
    cwd: repositoryRoot,
    env: fixture.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const trace = observe(child);
  let firstWorker = null;
  let secondWorker = null;
  let secondTask = null;
  try {
    firstWorker = await trace.waitFor(({ event }) => event === "supervisor_worker_started");
    await trace.waitFor(({ event, task_id, status }) =>
      event === "task_finished" && task_id === firstTask && status === "succeeded",
      330_000
    );

    killWindowsProcessTree(firstWorker.worker_pid);
    await trace.waitFor(({ event, worker_pid }) =>
      event === "supervisor_worker_exited" && worker_pid === firstWorker.worker_pid
    );
    await trace.waitFor(({ event }) => event === "supervisor_restart_scheduled");
    secondWorker = await trace.waitFor(({ event, worker_pid }) =>
      event === "supervisor_worker_started" && worker_pid !== firstWorker.worker_pid
    );

    secondTask = addValidQueueTask(fixture.databasePath, "After Windows worker restart");
    await trace.waitFor(({ event, task_id, status }) =>
      event === "task_finished" && task_id === secondTask && status === "succeeded",
      330_000
    );

    killWindowsProcessTree(child.pid);
    await trace.exited;

    const queue = createLocalFactoryQueue({ databasePath: fixture.databasePath });
    try {
      const restored = queue.list().filter(({ id }) => [firstTask, secondTask].includes(id));
      const byId = new Map(restored.map(({ id, status, attempts }) => [id, { status, attempts }]));
      assert.deepEqual(byId.get(firstTask), { status: "succeeded", attempts: 1 });
      assert.deepEqual(byId.get(secondTask), { status: "succeeded", attempts: 1 });
    } finally {
      queue.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try { killWindowsProcessTree(child.pid); } catch { /* the supervisor may already have exited */ }
    }
    await trace.exited;
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});
