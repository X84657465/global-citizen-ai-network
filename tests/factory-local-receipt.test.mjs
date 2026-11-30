import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";

const script = fileURLToPath(new URL("../scripts/factory-local-receipt.mjs", import.meta.url));

test("receipt reads one task and keeps local acceptance separate from pending coordinator events", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-receipt-"));
  t.after(() => rmSync(directory, { force: true, recursive: true }));
  const databasePath = join(directory, "queue.sqlite");
  function read(id, exit = 0) {
    const result = spawnSync(process.execPath, [script, id], {
      encoding: "utf8",
      env: { ...process.env, GCAN_FACTORY_DB: databasePath },
      timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, exit, result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : null;
  }
  const queue = createLocalFactoryQueue({ databasePath });
  try {
    const id = queue.add({ title: "Read receipt", payload: { kind: "local-queue-tests", private: "unshared" } }).id;
    queue.claim("private-worker", { coordinatorFencingToken: 1 });
    const receipt = read(id);
    assert.equal(receipt.task_id, id);
    assert.equal(receipt.status, "running");
    assert.equal(receipt.attempts, 1);
    assert.equal(receipt.acceptance_status, null);
    assert.deepEqual(receipt.coordinator, { pending_events: 1, delivered_events: 0 });
    assert.deepEqual(receipt.publication, { state: "unrecorded" });
    assert.doesNotMatch(JSON.stringify(receipt), /unshared|private-worker|lease_token/);
    assert.deepEqual(read("missing", 1), { schema_version: 1, task_id: "missing", status: "not_found" });
  } finally {
    queue.close();
  }
  const db = new DatabaseSync(databasePath);
  const task = db.prepare("SELECT id FROM factory_local_tasks").get();
  db.exec("DROP TABLE factory_local_coordinator_outbox");
  db.close();
  assert.deepEqual(read(task.id).coordinator, { pending_events: null, delivered_events: 0 });
});
