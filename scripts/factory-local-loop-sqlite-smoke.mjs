import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const databasePath = process.env.GCAN_FACTORY_DB || join(tmpdir(), `factory-local-e2e-${randomUUID()}.sqlite`);
const env = { ...process.env, GCAN_FACTORY_DB: databasePath };

function runFactoryCli(args, label) {
  const result = spawnSync(process.execPath, ["scripts/factory-local.mjs", ...args], {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`${label} could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} exited ${result.status}: ${(result.stderr || result.stdout || "").trim()}`);
  }
  try {
    return JSON.parse(result.stdout.trim());
  } catch (error) {
    throw new Error(`${label} did not return valid JSON: ${(result.stdout || "").slice(0, 500)}; ${error.message}`);
  }
}

const added = runFactoryCli(["task", "add", "--title", "Linux hosted local Factory E2E"], "Factory task intake");
if (!added?.accepted || !added.task?.id) {
  throw new Error("Factory task intake evidence is invalid.");
}
const taskId = String(added.task.id);
console.log(`FACTORY_TASK_ID=${taskId}`);

const execution = runFactoryCli(["run-once"], "Factory run-once");
if (!execution?.claimed || !execution.completed || String(execution.task?.id) !== taskId ||
    execution.task?.status !== "succeeded" || execution.task?.result?.exit_code !== 0) {
  throw new Error("Factory worker did not persist a successful task result.");
}

const rows = runFactoryCli(["status"], "Factory status read-back");
if (!Array.isArray(rows)) {
  throw new Error("Factory status did not return a task array.");
}
const matches = rows.filter(row => String(row.id) === taskId);
if (matches.length !== 1 || matches[0].status !== "succeeded" || matches[0].result?.exit_code !== 0) {
  throw new Error("SQLite close/reopen read-back did not preserve exactly one successful task.");
}

const events = runFactoryCli(["logs", taskId], "Factory event read-back");
if (!Array.isArray(events)) {
  throw new Error("Factory logs did not return an event array.");
}
const successEvents = events.filter(event =>
  String(event.task_id) === taskId && event.event_type === "task_succeeded"
);
if (successEvents.length !== 1) {
  throw new Error("Persisted task_succeeded event is missing or ambiguous.");
}

console.log("FACTORY_SQLITE_REOPEN_READBACK_PASSED");
console.log("FACTORY_LOCAL_LOOP_SQLITE_SMOKE_PASSED");
