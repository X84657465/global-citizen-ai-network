import { fork } from "node:child_process";
import { access, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const supervisorPath = fileURLToPath(new URL("./factory-local-supervisor.mjs", import.meta.url));
const supervisor = fork(supervisorPath, [], {
  cwd: repositoryRoot,
  execArgv: [],
  stdio: ["inherit", "inherit", "inherit", "ipc"],
  windowsHide: true,
});

let stopRequested = false;
let stopFilePollBusy = false;
const stopFilePath = process.env.GCAN_FACTORY_STOP_FILE;

async function pollStopFile() {
  if (!stopFilePath || stopRequested || stopFilePollBusy) return;
  stopFilePollBusy = true;
  try {
    await access(stopFilePath);
    await unlink(stopFilePath);
    requestStop();
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Factory stop control file failed:", error.message);
  } finally {
    stopFilePollBusy = false;
  }
}

function requestStop() {
  if (stopRequested) return;
  stopRequested = true;
  process.stdin.destroy();
  if (supervisor.connected) {
    supervisor.send("factory-supervisor:stop", (error) => {
      if (error && supervisor.connected) supervisor.disconnect();
    });
  } else if (supervisor.exitCode === null && supervisor.signalCode === null) {
    supervisor.kill();
  }
}

function cleanup() {
  if (stopFilePoll) clearInterval(stopFilePoll);
  process.stdin.destroy();
  process.off("SIGINT", requestStop);
  process.off("SIGTERM", requestStop);
  process.off("SIGBREAK", requestStop);
}

process.on("SIGINT", requestStop);
process.on("SIGTERM", requestStop);
process.on("SIGBREAK", requestStop);

// Scheduled Tasks have no interactive stdin. Poll a per-user control file so
// Stop-FactoryWorker.ps1 can request the same graceful IPC shutdown path.
const stopFilePoll = stopFilePath ? setInterval(pollStopFile, 250) : null;
stopFilePoll?.unref();

// A line-oriented stdin command gives Windows wrappers a deterministic stop path.
process.stdin.setEncoding("utf8");
let stdinBuffer = "";
process.stdin.on("data", (chunk) => {
  stdinBuffer += chunk;
  let newline;
  while ((newline = stdinBuffer.indexOf("\n")) !== -1) {
    const command = stdinBuffer.slice(0, newline).trim();
    stdinBuffer = stdinBuffer.slice(newline + 1);
    if (command === "factory-supervisor:stop") requestStop();
  }
});

supervisor.once("error", (error) => {
  cleanup();
  console.error("Factory supervisor launcher failed:", error.message);
  process.exitCode = 1;
});

supervisor.once("exit", (code, signal) => {
  cleanup();
  process.exitCode = code ?? (signal ? 1 : 0);
});
