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
  process.stdin.destroy();
  process.off("SIGINT", requestStop);
  process.off("SIGTERM", requestStop);
  process.off("SIGBREAK", requestStop);
}

process.on("SIGINT", requestStop);
process.on("SIGTERM", requestStop);
process.on("SIGBREAK", requestStop);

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
