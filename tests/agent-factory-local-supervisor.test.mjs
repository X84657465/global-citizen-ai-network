import assert from "node:assert/strict";
import { fork, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  skip: process.platform === "win32" ? "Windows process shutdown is covered by the cross-platform IPC test" : false,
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

for (const [label, reason, requestStop] of [
  ["an IPC shutdown request", "ipc", (child) => child.send("factory-supervisor:stop")],
  ["a parent IPC disconnect", "ipc_disconnect", (child) => child.disconnect()],
]) {
  test("supervisor forwards " + label + " to its worker and exits gracefully", {
    timeout: 20_000,
  }, async (t) => {
    const fixture = makeFixture();
    t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
    const child = fork(supervisorPath, [], {
      cwd: fixture.directory,
      env: fixture.env,
      execArgv: [],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    const trace = observe(child);
    try {
      await trace.waitFor(({ event }) => event === "supervisor_worker_started");
      requestStop(child);
      const shutdown = await trace.waitFor(({ event }) => event === "supervisor_shutdown_requested");
      assert.equal(shutdown.signal, reason);
      await trace.waitFor(({ event }) => event === "supervisor_stopped");
      assert.deepEqual(await trace.exited, { code: 0, signal: null });
      const workerExit = trace.events.find(({ event }) => event === "supervisor_worker_exited");
      assert.ok(workerExit, "supervisor must observe its worker exit");
      assert.equal(workerExit.code, 0);
      assert.equal(workerExit.signal, null);
      assert.ok(trace.events.some(({ event }) => event === "worker_stopped"),
        "worker must finish its graceful shutdown path");
      assert.equal(trace.events.at(-1).event, "supervisor_stopped");
      assert.ok(!trace.events.some(({ event }) => event === "supervisor_restart_scheduled"));
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await trace.exited;
    }
  });
}

test("supervisor exits without starting a worker when its parent disconnects during database validation", {
  timeout: 15_000,
}, async (t) => {
  const fixture = makeFixture();
  t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
  const barrierPath = join(fixture.directory, "validation-barrier");
  const child = fork(supervisorPath, [], {
    cwd: fixture.directory,
    env: {
      ...fixture.env,
      NODE_ENV: "test",
      GCAN_FACTORY_SUPERVISOR_VALIDATION_BARRIER: barrierPath,
    },
    execArgv: [],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  const trace = observe(child);

  // Wait until the child confirms it is blocked inside async DB validation.
  // Only then disconnect, guaranteeing the race window is actually exercised.
  const deadline = Date.now() + 10_000;
  while (!existsSync(`${barrierPath}.started`) && Date.now() < deadline) {
    await delay(10);
  }
  assert.ok(existsSync(`${barrierPath}.started`), "validation barrier must be reached");
  child.disconnect();
  writeFileSync(`${barrierPath}.release`, "release");

  assert.deepEqual(await trace.exited, { code: 0, signal: null });
  assert.ok(trace.events.some(({ event, signal }) =>
    event === "supervisor_shutdown_requested" && signal === "ipc_disconnect"));
  assert.ok(!trace.events.some(({ event }) => event === "supervisor_worker_started"),
    "a supervisor with no parent must never start a worker");
  assert.equal(trace.events.at(-1).event, "supervisor_stopped");
});

test("Windows startup preserves pending operator stop requests until the launcher consumes them", () => {
  const startupScript = readFileSync(
    join(repositoryRoot, "scripts", "windows", "Start-FactoryWorker.ps1"),
    "utf8"
  );
  assert.match(startupScript, /GCAN_FACTORY_STOP_FILE\s*=\s*\$stopFilePath/);
  assert.doesNotMatch(
    startupScript,
    /Remove-Item\s+-LiteralPath\s+\$stopFilePath/,
    "startup must not erase a stop request that arrived after Task Scheduler reported Running"
  );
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

function assertTaskCompletedOnce(record, queue, trace, taskId, phase) {
  if (record?.status === "succeeded" && record.attempts === 1) return;
  // Output only bounded state labels, not queue payloads, stderr, or lease tokens.
  const stateLabel = value => typeof value === "string" && /^[a-z_]{1,64}$/.test(value)
    ? value : "unknown";
  const persisted = queue.events(taskId).slice(-12).map(event => stateLabel(event.event_type));
  const observed = trace.events.filter(event => event?.task_id === taskId).slice(-12)
    .map(event => ({
      event: stateLabel(event.event),
      ...(event.status === undefined ? {} : { status: stateLabel(event.status) }),
    }));
  assert.deepEqual(record, { status: "succeeded", attempts: 1 },
    "Windows worker " + phase + " must complete exactly once. Evidence: " +
    JSON.stringify({ persisted, observed }));
}

test("restart assertion bounds diagnostics and omits task payloads", () => {
  const events = Array.from({ length: 16 }, () => ({ event_type: "claimed", detail: "private" }));
  const queue = { events(taskId) { assert.equal(taskId, 42); return events; } };
  const trace = { events: [
    { task_id: 7, event: "unrelated" },
    { task_id: 42, event: "task_finished", status: "failed", stderr: "private" },
  ] };
  assert.doesNotThrow(() => assertTaskCompletedOnce({ status: "succeeded", attempts: 1 }, null, null, 42, "after restart"));
  for (const record of [undefined, { status: "failed", attempts: 1 }, { status: "succeeded", attempts: 2 }]) {
    assert.throws(() => assertTaskCompletedOnce(record, queue, trace, 42, "after restart"), error => {
      assert.match(error.message, /after restart must complete exactly once/);
      assert.doesNotMatch(error.message, /private|unrelated/);
      assert.equal(error.message.match(/"claimed"/g)?.length, 12);
      assert.match(error.message, /"event":"task_finished","status":"failed"/);
      return true;
    });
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
      assertTaskCompletedOnce(byId.get(firstTask), queue, trace, firstTask, "before restart");
      assertTaskCompletedOnce(byId.get(secondTask), queue, trace, secondTask, "after restart");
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


test("supervisor IPC shutdown drains the active task and leaves queued work for the next start", {
  timeout: 120_000,
}, async (t) => {
  const fixture = makeFixture();
  t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
  const taskId = addValidQueueTask(fixture.databasePath, "Drain active queue task before IPC shutdown");
  // Run the real launcher path, Worker and SQLite against a bounded,
  // allowlisted task fixture instead of waiting for a second regression suite.
  const marker = join(fixture.directory, "task-running");
  const release = join(fixture.directory, "release-task");
  const scripts = join(fixture.directory, "scripts");
  const fixtures = join(fixture.directory, "tests");
  mkdirSync(scripts);
  mkdirSync(fixtures);
  cpSync(join(repositoryRoot, "lib"), join(fixture.directory, "lib"), { recursive: true });
  for (const name of ["factory-local-supervisor.mjs", "factory-local.mjs"]) {
    cpSync(join(repositoryRoot, "scripts", name), join(scripts, name));
  }
  const queueTest = "agent-factory-local-queue.test.mjs";
  const activationGate = [
    "import { existsSync as gateExists, writeFileSync as gateWrite } from 'node:fs';",
    "import { setTimeout as gateDelay } from 'node:timers/promises';",
    "const gateMarker = " + JSON.stringify(marker) + ";",
    "const gateRelease = " + JSON.stringify(release) + ";",
    "gateWrite(gateMarker, '');",
    "const gateDeadline = Date.now() + 15_000;",
    "while (!gateExists(gateRelease) && Date.now() < gateDeadline) await gateDelay(20);",
    "if (!gateExists(gateRelease)) throw new Error('active task fixture was not released');",
  ].join("\n");
  // Delay loading the real allowlisted tests without changing their required TAP leaf names.
  writeFileSync(join(fixtures, queueTest), activationGate + "\n" +
    readFileSync(join(repositoryRoot, "tests", queueTest), "utf8"));
  const regressionTest = "agent-factory-local-queue-regression.test.mjs";
  cpSync(join(repositoryRoot, "tests", regressionTest), join(fixtures, regressionTest));
  const child = fork(join(scripts, "factory-local-supervisor.mjs"), [], {
    cwd: fixture.directory,
    env: fixture.env,
    execArgv: [],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  const trace = observe(child);
  const queue = createLocalFactoryQueue({ databasePath: fixture.databasePath });
  let queuedId;
  try {
    await trace.waitFor(({ event }) => event === "worker_started", 10_000);
    const deadline = Date.now() + 12_000;
    while (!existsSync(marker) && Date.now() < deadline) await delay(10);
    assert.ok(existsSync(marker), "the allowlisted task must be active before stopping");
    assert.equal(queue.get(taskId)?.status, "running");
    child.send("factory-supervisor:stop");
    await trace.waitFor(({ event }) => event === "supervisor_shutdown_requested", 6_000);
    queuedId = queue.add({
      title: "Remain queued after IPC shutdown",
      payload: { schema_version: 1, kind: "local-queue-tests" },
    }).id;
    writeFileSync(release, "");
    await trace.waitFor(({ event }) => event === "supervisor_stopped", 12_000);
    assert.deepEqual(await trace.exited, { code: 0, signal: null });
    const stopping = trace.events.findIndex(({ event }) => event === "supervisor_shutdown_requested");
    const finished = trace.events.findIndex(({ event, task_id, status }) =>
      event === "task_finished" && task_id === taskId && status === "succeeded");
    assert.ok(stopping >= 0 && finished > stopping, "the running task must finish after shutdown was requested");
    assert.ok(!trace.events.some(({ event }) => event === "supervisor_restart_scheduled"));
  } finally {
    writeFileSync(release, "");
    queue.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await trace.exited;
  }
  const reopened = createLocalFactoryQueue({ databasePath: fixture.databasePath });
  try {
    const { status, attempts } = reopened.get(taskId);
    assert.deepEqual({ status, attempts }, { status: "succeeded", attempts: 1 });
    const pending = reopened.get(queuedId);
    assert.deepEqual({ status: pending.status, attempts: pending.attempts }, { status: "queued", attempts: 0 });
  } finally {
    reopened.close();
  }
});


test("Windows launcher forwards its stdin stop command through supervisor IPC", {
  timeout: 20_000,
}, async (t) => {
  const fixture = makeFixture();
  t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
  const launcherPath = join(repositoryRoot, "scripts", "factory-local-supervisor-launcher.mjs");
  const child = spawn(process.execPath, [launcherPath], {
    cwd: repositoryRoot,
    env: fixture.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const trace = observe(child);
  try {
    await trace.waitFor(({ event }) => event === "supervisor_worker_started", 10_000);
    child.stdin.end("factory-supervisor:stop\n");
    const shutdown = await trace.waitFor(({ event }) => event === "supervisor_shutdown_requested", 6_000);
    assert.equal(shutdown.signal, "ipc");
    await trace.waitFor(({ event }) => event === "worker_stopped", 12_000);
    await trace.waitFor(({ event }) => event === "supervisor_stopped", 12_000);
    assert.deepEqual(await trace.exited, { code: 0, signal: null });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await trace.exited;
  }
});



test("Windows Scheduled Task stop control file requests graceful supervisor shutdown", {
  timeout: 20_000,
}, async (t) => {
  const fixture = makeFixture();
  t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
  const launcherPath = join(repositoryRoot, "scripts", "factory-local-supervisor-launcher.mjs");
  const stopFile = join(fixture.directory, "worker-supervisor.stop");
  const child = spawn(process.execPath, [launcherPath], {
    cwd: repositoryRoot,
    env: { ...fixture.env, GCAN_FACTORY_STOP_FILE: stopFile },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const trace = observe(child);
  try {
    await trace.waitFor(({ event }) => event === "supervisor_worker_started", 10_000);
    writeFileSync(stopFile, "operator-stop\\n");
    const shutdown = await trace.waitFor(({ event }) => event === "supervisor_shutdown_requested", 6_000);
    assert.equal(shutdown.signal, "ipc");
    await trace.waitFor(({ event }) => event === "worker_stopped", 12_000);
    await trace.waitFor(({ event }) => event === "supervisor_stopped", 12_000);
    assert.deepEqual(await trace.exited, { code: 0, signal: null });
    assert.equal(existsSync(stopFile), false, "launcher must consume the stop request");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await trace.exited;
  }
});


test("launcher exits when its supervisor fails even if the caller leaves stdin open", {
  timeout: 12_000,
}, async () => {
  const fixture = makeFixture();
  const launcherPath = join(repositoryRoot, "scripts", "factory-local-supervisor-launcher.mjs");
  const child = spawn(process.execPath, [launcherPath], {
    cwd: repositoryRoot,
    env: { ...fixture.env, GCAN_FACTORY_DB: "intentionally-relative.sqlite" },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const trace = observe(child);
  const timeout = new AbortController();
  try {
    await trace.waitFor(({ event }) => event === "supervisor_failed", 6_000);
    const result = await Promise.race([trace.exited, delay(3_000, null, { signal: timeout.signal })]);
    assert.deepEqual(result, { code: 1, signal: null },
      "launcher must return the supervisor failure without waiting for stdin EOF");
  } finally {
    timeout.abort();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await trace.exited;
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});
