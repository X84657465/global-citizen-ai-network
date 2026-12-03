import { fork } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const workerPath = fileURLToPath(new URL("./factory-local.mjs", import.meta.url));
const initialRestartDelayMs = 1_000;
const maxRestartDelayMs = 30_000;
const stableWorkerUptimeMs = 60_000;

function log(event, fields = {}) {
  console.log(JSON.stringify({ event, ...fields }));
}

async function validateDatabasePath(databasePath) {
  // A test-only barrier makes the early-disconnect race deterministic without
  // exposing a production control surface.
  const barrierPath = process.env.NODE_ENV === "test"
    ? process.env.GCAN_FACTORY_SUPERVISOR_VALIDATION_BARRIER
    : undefined;
  if (barrierPath) {
    await writeFile(`${barrierPath}.started`, "started");
    for (;;) {
      try {
        await access(`${barrierPath}.release`);
        break;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        await delay(10);
      }
    }
  }

  if (!databasePath || !isAbsolute(databasePath)) {
    throw new Error("Set GCAN_FACTORY_DB to an absolute SQLite database path.");
  }

  try {
    const parent = dirname(databasePath);
    await mkdir(parent, { recursive: true });
    await access(parent, constants.W_OK);
    const entry = await stat(databasePath).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (entry) {
      if (!entry.isFile()) throw new Error("Invalid database file type.");
      await access(databasePath, constants.R_OK | constants.W_OK);
    }
  } catch {
    throw new Error("GCAN_FACTORY_DB must be a writable file in a writable directory.");
  }
}

function waitForExit(child) {
  return new Promise((resolve) => {
    let errorCode = null;
    const finish = (code, signal) => resolve({ code, signal, error_code: errorCode });
    child.on("error", (error) => {
      errorCode = error.code ?? "UNKNOWN";
      if (child.pid === undefined) finish(null, null);
    });
    child.once("exit", finish);
  });
}

async function supervise() {
  const shutdown = new AbortController();
  let worker = null;
  let restartDelayMs = initialRestartDelayMs;

  const stop = (signal) => {
    if (shutdown.signal.aborted) return;
    log("supervisor_shutdown_requested", { signal });
    shutdown.abort();
    const activeWorker = worker;
    if (!activeWorker?.connected) return;
    activeWorker.send("factory-supervisor:stop", () => {
      // A worker still loading its modules can observe the disconnect after it starts.
      if (activeWorker.connected) activeWorker.disconnect();
    });
  };

  const stopFromParent = (message) => {
    if (message === "factory-supervisor:stop") stop("ipc");
  };
  const stopOnDisconnect = () => stop("ipc_disconnect");

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("message", stopFromParent);
  process.on("disconnect", stopOnDisconnect);
  // Database-path validation is asynchronous. The parent may disconnect
  // before supervise() installs its listeners, so re-check the IPC state
  // after listener registration before allowing the first Worker spawn.
  if (process.connected === false) stopOnDisconnect();
  log("supervisor_started", { supervisor_pid: process.pid });
  try {
    while (!shutdown.signal.aborted) {
      const startedAt = performance.now();
      worker = fork(workerPath, ["serve"], {
        cwd: repositoryRoot,
        execArgv: [],
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        windowsHide: true,
      });
      const pid = worker.pid ?? null;
      if (pid !== null) log("supervisor_worker_started", { worker_pid: pid });
      const result = await waitForExit(worker);
      worker = null;
      log("supervisor_worker_exited", { worker_pid: pid, ...result });

      if (shutdown.signal.aborted) {
        if (result.code !== 0 || result.error_code !== null) process.exitCode = result.code || 1;
        break;
      }
      if (performance.now() - startedAt >= stableWorkerUptimeMs) restartDelayMs = initialRestartDelayMs;
      log("supervisor_restart_scheduled", { delay_ms: restartDelayMs });
      await delay(restartDelayMs, undefined, { signal: shutdown.signal });
      restartDelayMs = Math.min(maxRestartDelayMs, restartDelayMs * 2);
    }
  } catch (error) {
    if (!shutdown.signal.aborted || error.name !== "AbortError") throw error;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    process.off("message", stopFromParent);
    process.off("disconnect", stopOnDisconnect);
    log("supervisor_stopped");
  }
}

try {
  if (process.argv.length !== 2) throw new Error("The Factory supervisor does not accept command arguments.");
  await validateDatabasePath(process.env.GCAN_FACTORY_DB);
  await supervise();
} catch (error) {
  log("supervisor_failed", { message: error.message });
  process.exitCode = 1;
}
