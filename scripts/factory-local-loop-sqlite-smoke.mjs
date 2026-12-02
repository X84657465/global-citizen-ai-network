import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const cli = resolve(repositoryRoot, "scripts/factory-local.mjs");
const databasePath = process.env.GCAN_FACTORY_DB;
if (!databasePath) throw new Error("GCAN_FACTORY_DB must point to this run's isolated SQLite database.");

function invoke(args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: repositoryRoot,
    env: { ...process.env, GCAN_FACTORY_DB: databasePath, GCAN_FACTORY_COORDINATOR_URL: "" },
    encoding: "utf8",
    timeout: 600_000,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error("Factory CLI failed (" + args.join(" ") + "): " + (result.stderr || result.stdout || "unknown error"));
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error("Factory CLI returned invalid JSON for " + args.join(" ") + ".");
  }
}

const added = invoke(["task", "add", "--title", "Linux Factory SQLite close/reopen smoke"]);
assert.equal(added.accepted, true);
assert.ok(added.task?.id, "task add must persist and return a task ID");
const taskId = added.task.id;

const execution = invoke(["run-once"]);
assert.equal(execution.claimed, true, "run-once must claim the queued task");
assert.equal(execution.completed, true, "run-once must complete the queued task");
assert.equal(execution.task?.id, taskId, "run-once must return the exact queued task");
assert.equal(execution.task?.status, "succeeded");
if (execution.task?.result?.exit_code !== 0) {
  throw new Error("SQLite-backed local queue worker did not return exit_code 0.");
}

const status = invoke(["status"]);
const restored = status.filter((task) => task.id === taskId);
assert.equal(restored.length, 1, "exactly one task must survive CLI restart");
assert.equal(restored[0].status, "succeeded");
assert.equal(restored[0].result?.exit_code, 0);

const events = invoke(["logs", taskId]);
assert.equal(events.filter((event) => event.event_type === "task_succeeded").length, 1,
  "exactly one persisted task_succeeded event must survive CLI restart");

console.log("FACTORY_SQLITE_REOPEN_READBACK_PASSED");
