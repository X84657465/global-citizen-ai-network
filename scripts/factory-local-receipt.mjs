import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [taskId, ...extra] = process.argv.slice(2);
if (!/^[A-Za-z0-9_-]{1,128}$/.test(taskId ?? "") || extra.length) {
  console.error("Usage: node scripts/factory-local-receipt.mjs <task-id>");
  process.exitCode = 1;
} else {
  let db;
  try {
    db = new DatabaseSync(resolve(process.env.GCAN_FACTORY_DB ?? ".factory/factory-local.sqlite"), { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000; BEGIN");
    const task = db.prepare("SELECT status,attempts,result_json,updated_at FROM factory_local_tasks WHERE id=?").get(taskId);
    if (!task) {
      console.log(JSON.stringify({ schema_version: 1, task_id: taskId, status: "not_found" }));
      process.exitCode = 1;
    } else {
      const result = task.result_json ? JSON.parse(task.result_json) : null;
      const oracle = result?.acceptance_evidence;
      const generated = result?.scratch_evidence?.sandbox_evidence;
      const publication = db.prepare("SELECT state,pull_request_number,pull_request_url FROM factory_local_publications WHERE task_id=?").get(taskId);
      const outbox = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='factory_local_coordinator_outbox'").get();
      const pending = outbox
        ? db.prepare("SELECT count(*) AS total FROM factory_local_coordinator_outbox WHERE task_id=?").get(taskId).total
        : null;
      const delivered = db.prepare("SELECT count(*) AS total FROM factory_local_events WHERE task_id=? AND event_type='coordinator_state_delivered'")
        .get(taskId).total;
      console.log(JSON.stringify({
        schema_version: 1,
        task_id: taskId,
        status: task.status,
        attempts: task.attempts,
        updated_at: task.updated_at,
        acceptance_status: result?.acceptance_status ?? null,
        base_sha: oracle?.base_sha ?? null,
        generated_tests: generated ? { exit_code: generated.exit_code, passed: generated.passed_tests } : null,
        trusted_oracle: oracle ? { exit_code: oracle.exit_code, passed: oracle.passed_tests } : null,
        coordinator: { pending_events: pending, delivered_events: delivered },
        publication: publication ?? { state: "unrecorded" },
      }));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unable to read the Factory receipt.");
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
