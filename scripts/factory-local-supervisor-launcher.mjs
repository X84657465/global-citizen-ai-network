import { fork } from "node:child_process";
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

function requestStop() {
  if (stopRequested) return;
  stopRequested = true;
  if (supervisor.connected) {
    supervisor.send("factory-supervisor:stop", (error) => {
      if (error && supervisor.connected) supervisor.disconnect();
    });
  } else if (supervisor.exitCode === null && supervisor.signalCode === null) {
    supervisor.kill();
  }
}

function cleanup() {
  process.off("SIGINT", requestStop);
  process.off("SIGTERM", requestStop);
  process.off("SIGBREAK", requestStop);
}

process.on("SIGINT", requestStop);
process.on("SIGTERM", requestStop);
process.on("SIGBREAK", requestStop);

supervisor.once("error", (error) => {
  console.error("Factory supervisor launcher failed:", error.message);
  process.exitCode = 1;
});

supervisor.once("exit", (code, signal) => {
  cleanup();
  process.exitCode = code ?? (signal ? 1 : 0);
});
