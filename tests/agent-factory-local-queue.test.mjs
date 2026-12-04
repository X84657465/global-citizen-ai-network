import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";
import { createLocalFactoryPublicationTarget } from "../lib/agent-factory-local-publication-contract.mjs";
import { createHash } from "node:crypto";

function withQueue(run, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), "gcan-local-queue-test-"));
  const queue = createLocalFactoryQueue({
    databasePath: join(directory, "factory.sqlite"),
    retryDelayMs: 0,
    ...options,
  });
  try {
    return run(queue, directory);
  } finally {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function withQueueAsync(run, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), "gcan-local-queue-async-test-"));
  const queue = createLocalFactoryQueue({
    databasePath: join(directory, "factory.sqlite"),
    retryDelayMs: 0,
    ...options,
  });
  try {
    return await run(queue, directory);
  } finally {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function startSQLiteWriteLock(databasePath, durationMs, releaseMarkerPath) {
  // Execute a regular module file so Windows runners do not need to quote a
  // multiline JavaScript snippet through a native process argument.
  const scriptPath = join(dirname(databasePath), "sqlite-lock-holder.mjs");
  writeFileSync(scriptPath, [
    'import { DatabaseSync } from "node:sqlite";',
    'import { writeFileSync } from "node:fs";',
    'const db = new DatabaseSync(process.argv[2]);',
    'db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;");',
    'process.stdout.write("READY\\n");',
    'setTimeout(() => { if (process.argv[4]) writeFileSync(process.argv[4], "released"); db.exec("COMMIT;"); db.close(); }, Number(process.argv[3]));',
  ].join("\n"));
  const child = spawn(process.execPath, [scriptPath, databasePath, String(durationMs), releaseMarkerPath ?? ""], {
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      child.stdout.off("data", onData);
      if (error) reject(error);
      else resolve();
    };
    const onData = (chunk) => {
      output += chunk;
      if (/(?:^|\n)READY\r?\n/.test(output)) finish();
    };
    const deadline = setTimeout(() => {
      child.kill();
      finish(new Error("SQLite lock holder did not report READY within 8 seconds."));
    }, 8_000);
    child.stdout.setEncoding("utf8").on("data", onData);
    child.once("error", finish);
    child.once("close", (code) => finish(new Error("SQLite lock holder closed before READY (code " + code + ").")));
  });
  return child;
}

async function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
}

test("claim lease starts after a competing process releases SQLite write lock", async () => {
  let releaseMarkerPath;
  await withQueueAsync(async (queue, directory) => {
    releaseMarkerPath = join(directory, "sqlite-lock-released");
    const task = queue.add({ title: "lock delayed claim", payload: { goal: "lease must start after lock acquisition" } });
    const child = await startSQLiteWriteLock(join(directory, "factory.sqlite"), 1_600, releaseMarkerPath);
    try {
      const claimed = queue.claim("worker-after-lock");
      assert.equal(claimed.id, task.id);
      assert.equal(claimed.lease_expires_at, 1_800_000_002_000,
        "claim must sample the injected clock only after the competing SQLite writer releases its lock");
      assert.equal(queue.get(task.id).status, "running");
      await waitForExit(child);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }, { now: () => existsSync(releaseMarkerPath) ? 1_800_000_001_000 : 1_800_000_000_000, leaseMs: 1_000 });
});

test("expired lease recovery samples time after a competing process releases SQLite write lock", async () => {
  await withQueueAsync(async (queue, directory) => {
    const task = queue.add({ title: "lock delayed recovery", payload: { goal: "recovery must observe expiry after lock wait" } });
    const claim = queue.claim("worker-before-lock");
    assert.equal(claim.id, task.id);
    const child = await startSQLiteWriteLock(join(directory, "factory.sqlite"), 1_600);
    try {
      assert.equal(queue.recoverExpiredLeases(), 1);
      assert.equal(queue.get(task.id).status, "queued");
      await waitForExit(child);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }, { leaseMs: 1_000 });
});

test("local queue persists a task, claim, result and events across database reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-local-queue-reopen-"));
  const databasePath = join(directory, "factory.sqlite");
  const first = createLocalFactoryQueue({ databasePath });
  const task = first.add({ title: "first local task", payload: { goal: "test persistence" } });
  const claimed = first.claim("worker-one");
  assert.equal(claimed.id, task.id);
  assert.equal(claimed.status, "running");
  first.complete(task.id, "worker-one", claimed.lease_token, { test_exit_code: 0, evidence: "unit-test" });
  first.close();

  const reopened = createLocalFactoryQueue({ databasePath });
  try {
    const restored = reopened.get(task.id);
    assert.equal(restored.status, "succeeded");
    assert.deepEqual(restored.result, { test_exit_code: 0, evidence: "unit-test" });
    assert.deepEqual(reopened.events(task.id).map((entry) => entry.event_type), [
      "task_queued", "task_claimed", "task_succeeded",
    ]);
  } finally {
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("only one worker can claim a queued task and lease ownership is enforced", () => {
  withQueue((queue) => {
    const task = queue.add({ title: "single worker", payload: { goal: "exclusive claim" } });
    const claimed = queue.claim("worker-a");
    assert.equal(claimed.id, task.id);
    assert.equal(queue.claim("worker-b"), null);
    assert.throws(
      () => queue.complete(task.id, "worker-b", claimed.lease_token, { ok: true }),
      /lease is not owned/,
    );
    assert.equal(queue.complete(task.id, "worker-a", claimed.lease_token, { ok: true }).status, "succeeded");
  });
});

test("coordinated claim and completion persist matching events without exposing the local lease token", () => {
  withQueue((queue) => {
    const { id } = queue.add({ id: "first", title: "Coordinated task", payload: { source_envelope: { issue_number: 42 } } });
    queue.add({ id: "second", title: "Next task", payload: {} });
    assert.throws(() => queue.claim("worker", { coordinatorFencingToken: 0 }), /positive safe integer/);
    const claimed = queue.claim("worker", { coordinatorFencingToken: 7 });
    const [running] = queue.listPendingCoordinatorStates();
    assert.equal(claimed.id, id);
    assert.notEqual(running.event_id, claimed.lease_token);
    assert.match(running.event_id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    assert.deepEqual(running.state, {
      task_id: id, attempts: 1, worker_id: "worker", status: "running", source_issue_number: 42, started_fencing_token: 7,
    });

    assert.equal(queue.acknowledgeCoordinatorState(running.event_id), true);
    queue.complete(id, "worker", claimed.lease_token, { outcome: "passed" });
    const [succeeded] = queue.listPendingCoordinatorStates();
    assert.deepEqual(succeeded.state, {
      task_id: id, attempts: 1, worker_id: "worker", status: "succeeded", predecessor_event_id: running.event_id,
      acceptance_status: null, outcome: "passed",
    });
    assert.equal(queue.claim("worker"), null);
    assert.equal(queue.acknowledgeCoordinatorState(succeeded.event_id), true);
    assert.equal(queue.claim("worker").id, "second");
    assert.equal(JSON.stringify(queue.events(id)).includes(claimed.lease_token), false);
  });
});

test("a coordinated lease expiry stages failure before any successor can claim work", () => {
  let current = 1_800_000_000_000;
  withQueue((queue, directory) => {
    const { id } = queue.add({ id: "first", title: "Crash during task", payload: {}, maxFailures: 1 });
    queue.add({ id: "second", title: "Successor task", payload: {} });
    const first = queue.claim("first-worker", { coordinatorFencingToken: 7 });
    current += 1_000;
    const reopened = createLocalFactoryQueue({ databasePath: join(directory, "factory.sqlite"), now: () => current, leaseMs: 1_000 });
    try {
      assert.equal(reopened.claim("next-worker", { coordinatorFencingToken: 8 }), null);
      const [running, expired] = reopened.listPendingCoordinatorStates();
      assert.equal(running.state.status, "running");
      assert.deepEqual(expired.state, {
        task_id: id, attempts: 1, worker_id: "first-worker", status: "failed", predecessor_event_id: running.event_id,
        failure_scope: "system", error: "Worker lease expired; recovery is bounded and does not count as a task failure.", next_status: "quarantined",
      });
      assert.equal(reopened.get(id).lease_expiries, 1);
      assert.equal(reopened.get(id).failures, 0);
      assert.equal(reopened.get(id).status, "quarantined");
      assert.throws(() => reopened.complete(id, "first-worker", first.lease_token, {}), /lease is not owned/);
      assert.equal(reopened.recoverExpiredLeases(), 0);
      assert.equal(reopened.acknowledgeCoordinatorState(expired.event_id), false);
      assert.deepEqual(reopened.listPendingCoordinatorStates(), [running, expired]);
      assert.equal(reopened.claim("next-worker", { coordinatorFencingToken: 8 }), null);
      assert.equal(reopened.acknowledgeCoordinatorState(running.event_id), true);
      assert.equal(reopened.acknowledgeCoordinatorState(running.event_id), false);
      assert.equal(reopened.claim("next-worker", { coordinatorFencingToken: 8 }), null);
      assert.equal(reopened.acknowledgeCoordinatorState(expired.event_id), true);
      const second = reopened.claim("next-worker", { coordinatorFencingToken: 8 });
      assert.equal(second.id, "second");
      reopened.fail(second.id, "next-worker", second.lease_token, "fixture failure");
      const [nextRunning, nextFailed] = reopened.listPendingCoordinatorStates();
      assert.equal(nextFailed.state.predecessor_event_id, nextRunning.event_id);
      assert.equal(nextFailed.state.failure_scope, "task");
    } finally {
      reopened.close();
    }
  }, { now: () => current, leaseMs: 1_000 });
});

test("a newer coordinator fence recovers an abandoned SQLite claim before its local deadline", () => {
  const current = 1_800_000_000_000;
  const options = { now: () => current, leaseMs: 600_000 };
  withQueue((queue, directory) => {
    const { id } = queue.add({ title: "Abandoned coordinated work", payload: {} });
    const first = queue.claim("first-worker", { coordinatorFencingToken: 7 });
    const [running] = queue.listPendingCoordinatorStates();
    assert.equal(queue.acknowledgeCoordinatorState(running.event_id), true);
    assert.ok(first.lease_expires_at > current);

    const reopened = createLocalFactoryQueue({ databasePath: join(directory, "factory.sqlite"), ...options });
    try {
      assert.equal(reopened.claim("standalone-worker"), null);
      assert.equal(reopened.claim("stale-worker", { coordinatorFencingToken: 6 }), null);
      assert.equal(reopened.claim("same-fence-worker", { coordinatorFencingToken: 7 }), null);
      assert.equal(reopened.get(id).status, "running");
      assert.deepEqual(reopened.listPendingCoordinatorStates(), []);

      assert.equal(reopened.claim("next-worker", { coordinatorFencingToken: 8 }), null);
      assert.equal(reopened.get(id).status, "queued");
      assert.equal(reopened.get(id).lease_expiries, 1);
      assert.equal(reopened.get(id).failures, 0);
      const [recovered] = reopened.listPendingCoordinatorStates();
      assert.equal(recovered.state.status, "failed");
      assert.equal(recovered.state.failure_scope, "system");
      assert.equal(recovered.state.predecessor_event_id, running.event_id);
      assert.equal(recovered.state.next_status, "queued");
      assert.match(recovered.state.error, /coordinator fence was superseded/i);
      assert.equal(queue.renewLease(id, "first-worker", first.lease_token, { coordinatorFencingToken: 7 }), false);
      assert.throws(() => queue.complete(id, "first-worker", first.lease_token, {}), /lease is not owned/);
      assert.throws(() => queue.fail(id, "first-worker", first.lease_token, "fixture failure"), /lease is not owned/);

      assert.equal(reopened.claim("next-worker", { coordinatorFencingToken: 8 }), null);
      assert.deepEqual(reopened.listPendingCoordinatorStates(), [recovered]);
      assert.equal(reopened.acknowledgeCoordinatorState(recovered.event_id), true);
      const next = reopened.claim("next-worker", { coordinatorFencingToken: 8 });
      assert.equal(next.id, id);
      assert.equal(next.attempts, 2);
      assert.notEqual(next.lease_token, first.lease_token);
    } finally {
      reopened.close();
    }
  }, options);
});

test("crashed coordinator worker preserves undelivered running event before fence recovery", async () => {
  const current = 1_800_000_000_000;
  await withQueueAsync(async (queue, directory) => {
    const { id } = queue.add({ title: "Crash before coordinator delivery", payload: {} });
    const databasePath = join(directory, "factory.sqlite");
    const moduleUrl = new URL("../lib/agent-factory-local-queue.mjs", import.meta.url).href;
    const script = [
      'import { createLocalFactoryQueue } from ' + JSON.stringify(moduleUrl) + ';',
      'const queue = createLocalFactoryQueue({ databasePath: process.argv[1], now: () => 1800000000000, leaseMs: 600000 });',
      'if (!queue.claim("crashed-worker", { coordinatorFencingToken: 7 })) process.exit(2);',
      'process.exit(0);',
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, databasePath], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    assert.equal(exitCode, 0);
    const reopened = createLocalFactoryQueue({ databasePath, now: () => current, leaseMs: 600_000 });
    try {
      const [running] = reopened.listPendingCoordinatorStates();
      assert.equal(running.state.status, "running");
      assert.equal(running.state.task_id, id);
      assert.ok(reopened.get(id).lease_expires_at > current);
      assert.equal(reopened.claim("replacement-worker", { coordinatorFencingToken: 8 }), null);
      const [pendingRunning, recovered] = reopened.listPendingCoordinatorStates();
      assert.deepEqual(pendingRunning, running);
      assert.equal(recovered.state.predecessor_event_id, running.event_id);
      assert.equal(recovered.state.status, "failed");
      assert.equal(recovered.state.failure_scope, "system");
      assert.equal(reopened.get(id).failures, 0);
      assert.equal(reopened.acknowledgeCoordinatorState(recovered.event_id), false);
      assert.equal(reopened.acknowledgeCoordinatorState(running.event_id), true);
      assert.equal(reopened.claim("replacement-worker", { coordinatorFencingToken: 8 }), null);
      assert.equal(reopened.acknowledgeCoordinatorState(recovered.event_id), true);
      const next = reopened.claim("replacement-worker", { coordinatorFencingToken: 8 });
      assert.equal(next.id, id);
      assert.equal(next.attempts, 2);
    } finally {
      reopened.close();
    }
  }, { now: () => current, leaseMs: 600_000 });
});

test("a coordinator claim preserves a live standalone SQLite lease", () => {
  withQueue((queue) => {
    const { id } = queue.add({ title: "Standalone work", payload: {} });
    const standalone = queue.claim("standalone-worker");
    assert.equal(queue.claim("coordinator-worker", { coordinatorFencingToken: 8 }), null);
    assert.equal(queue.get(id).status, "running");
    assert.equal(queue.renewLease(id, "standalone-worker", standalone.lease_token), true);
    assert.deepEqual(queue.listPendingCoordinatorStates(), []);
  });
});

test("coordinator acknowledgement rolls back deletion when delivery journaling fails", () => {
  withQueue((queue, directory) => {
    const { id } = queue.add({ title: "Durable coordinator receipt", payload: {} });
    queue.claim("worker", { coordinatorFencingToken: 7 });
    const pending = queue.listPendingCoordinatorStates();
    assert.equal(pending.length, 1);
    const [running] = pending;
    const eventsBefore = queue.events(id);
    const databasePath = join(directory, "factory.sqlite");
    const sql = new DatabaseSync(databasePath);
    try {
      sql.exec(`
        CREATE TRIGGER fixture_fail_delivery BEFORE INSERT ON factory_local_events
        WHEN NEW.event_type = 'coordinator_state_delivered'
        BEGIN SELECT RAISE(ABORT, 'fixture delivery journal unavailable'); END;
      `);
      assert.throws(() => queue.acknowledgeCoordinatorState(running.event_id), /fixture delivery journal unavailable/);
      const reopened = createLocalFactoryQueue({ databasePath });
      try {
        assert.deepEqual(reopened.listPendingCoordinatorStates(), pending);
        assert.deepEqual(reopened.events(id), eventsBefore);
        sql.exec("DROP TRIGGER fixture_fail_delivery");
        assert.equal(reopened.acknowledgeCoordinatorState(running.event_id), true);
        assert.equal(reopened.acknowledgeCoordinatorState(running.event_id), false);
        assert.deepEqual(reopened.listPendingCoordinatorStates(), []);
        const delivered = reopened.events(id).filter(({ event_type }) => event_type === "coordinator_state_delivered");
        assert.equal(delivered.length, 1);
        assert.equal(delivered[0].detail.coordinator_event_id, running.event_id);
      } finally {
        reopened.close();
      }
    } finally {
      sql.close();
    }
  });
});

test("a legacy queue adds coordinated claims and rolls back a claim if its outbox write fails", () => {
  withQueue((queue, directory) => {
    const { id } = queue.add({ title: "Legacy SQLite record", payload: {} });
    const databasePath = join(directory, "factory.sqlite");
    const sql = new DatabaseSync(databasePath);
    try {
      sql.exec(`
        ALTER TABLE factory_local_tasks DROP COLUMN coordinator_fencing_token;
        CREATE TRIGGER fail_outbox_insert BEFORE INSERT ON factory_local_coordinator_outbox
        BEGIN SELECT RAISE(ABORT, 'fixture outbox unavailable'); END;
      `);
      const migrated = createLocalFactoryQueue({ databasePath });
      try {
        assert.throws(() => migrated.claim("worker", { coordinatorFencingToken: 7 }), /outbox unavailable/);
        assert.equal(migrated.get(id).status, "queued");
        assert.equal(migrated.get(id).attempts, 0);
        assert.equal(migrated.events(id).length, 1);
        assert.deepEqual(migrated.listPendingCoordinatorStates(), []);
        sql.exec("DROP TRIGGER fail_outbox_insert");
        assert.equal(migrated.claim("worker", { coordinatorFencingToken: 7 }).id, id);
      } finally {
        migrated.close();
      }
    } finally {
      sql.close();
    }
  });
});

test("task failures retry and quarantine after the configured third failure", () => {
  withQueue((queue) => {
    const task = queue.add({ title: "bounded retry", payload: { goal: "quarantine" } });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const claimed = queue.claim("worker");
      assert.equal(claimed.id, task.id);
      const failed = queue.fail(task.id, "worker", claimed.lease_token, "deterministic task failure");
      assert.equal(failed.failures, attempt);
      assert.equal(failed.status, attempt === 3 ? "quarantined" : "retry_wait");
    }
    assert.equal(queue.claim("worker"), null);
  });
});

test("system failures use bounded exponential backoff without consuming task failures or hot-looping", () => {
  let current = 1_800_000_000_000;
  withQueue((queue) => {
    const task = queue.add({ title: "system failure", payload: { goal: "do not quarantine" } });
    const firstClaim = queue.claim("worker");
    const firstRelease = queue.fail(task.id, "worker", firstClaim.lease_token, "local Ollama unavailable", { scope: "system" });
    assert.equal(firstRelease.status, "queued");
    assert.equal(firstRelease.failures, 0);
    assert.equal(firstRelease.system_failures, 1);
    assert.equal(firstRelease.available_at, current + 10_000);
    assert.equal(queue.claim("worker"), null);
    assert.equal(firstRelease.last_error, "local Ollama unavailable");

    current += 10_000;
    const secondClaim = queue.claim("worker");
    assert.equal(secondClaim.id, task.id);
    const secondRelease = queue.fail(task.id, "worker", secondClaim.lease_token, "Ollama still unavailable", { scope: "system" });
    assert.equal(secondRelease.status, "queued");
    assert.equal(secondRelease.failures, 0);
    assert.equal(secondRelease.system_failures, 2);
    assert.equal(secondRelease.available_at, current + 20_000);
    assert.equal(queue.claim("worker"), null);
    assert.equal(queue.events(task.id).at(-1).detail.retry_delay_ms, 20_000);
  }, { now: () => current, systemRetryDelayMs: 10_000, maxSystemRetryDelayMs: 40_000 });
});

test("expired worker lease is recovered without inventing a task failure", () => {
  let current = 1_800_000_000_000;
  withQueue((queue) => {
    const task = queue.add({ title: "expired lease", payload: { goal: "recover" } });
    queue.claim("worker");
    current += 2_000;
    assert.equal(queue.recoverExpiredLeases(), 1);
    const recovered = queue.get(task.id);
    assert.equal(recovered.status, "queued");
    assert.equal(recovered.failures, 0);
    assert.equal(recovered.lease_owner, null);
    assert.equal(recovered.lease_token, null);
  }, { now: () => current, leaseMs: 1_000 });
});

test("expired leases are quarantined after the bounded recovery limit", () => {
  let current = 1_800_000_000_000;
  withQueue((queue) => {
    const task = queue.add({ title: "crash loop", payload: { goal: "bounded recovery" } });
    for (let expiry = 1; expiry <= 3; expiry += 1) {
      const claimed = queue.claim("worker");
      assert.equal(claimed.id, task.id);
      current += 2_000;
      assert.equal(queue.recoverExpiredLeases(), 1);
      const recovered = queue.get(task.id);
      assert.equal(recovered.lease_expiries, expiry);
      assert.equal(recovered.failures, 0);
      assert.equal(recovered.status, expiry === 3 ? "quarantined" : "queued");
    }
    assert.equal(queue.claim("worker"), null);
  }, { now: () => current, leaseMs: 1_000 });
});

test("stale lease token is rejected after same worker reclaims an expired task", () => {
  let current = 1_800_000_000_000;
  withQueue((queue) => {
    const task = queue.add({ title: "fencing", payload: { goal: "reject stale worker" } });
    const oldClaim = queue.claim("same-worker");
    current += 2_000;
    assert.equal(queue.recoverExpiredLeases(), 1);
    const newClaim = queue.claim("same-worker");
    assert.equal(newClaim.id, task.id);
    assert.notEqual(newClaim.lease_token, oldClaim.lease_token);
    assert.throws(
      () => queue.complete(task.id, "same-worker", oldClaim.lease_token, { stale: true }),
      /lease is not owned/,
    );
    assert.equal(
      queue.complete(task.id, "same-worker", newClaim.lease_token, { current: true }).status,
      "succeeded",
    );
  }, { now: () => current, leaseMs: 1_000 });
});

test("queue rejects invalid payloads, retry limits and unknown states", () => {
  withQueue((queue) => {
    assert.throws(() => queue.add({ title: "bad payload", payload: [] }), /JSON object/);
    assert.throws(() => queue.add({ title: "bad retry", payload: {}, maxFailures: 4 }), /from 1 to 3/);
    assert.throws(() => queue.list({ status: "pending" }), /Unsupported task status/);
  });
});


function publicationTarget(taskId, contract) {
  return createLocalFactoryPublicationTarget({
    taskId,
    repository: "test-owner/test-repo",
    baseBranch: "main",
    baseSha: contract.base_sha,
    contractSha256: contract.contract_sha256,
  });
}

function acceptedAgentResult(taskId, contract, oracleFiles, generatedFiles) {
  const evidence = (testFiles) => ({
    exit_code: 0,
    passed_tests: testFiles.length,
    test_files: testFiles,
    tap_summary: {
      tests: testFiles.length,
      pass: testFiles.length,
      fail: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
      valid: true,
    },
  });
  const patchFiles = generatedFiles.map((path) => ({
    path, operation: "add", content: "fixture",
  }));
  const patchedFiles = patchFiles.map((file) => ({
    path: file.path,
    operation: file.operation,
    bytes: Buffer.byteLength(file.content, "utf8"),
    sha256: createHash("sha256").update(file.content, "utf8").digest("hex"),
  }));
  return {
    schema_version: 1,
    kind: "local-agent-task",
    outcome: "accepted",
    acceptance_status: "ACCEPTED",
    generated_code_executed: true,
    trusted_oracle: {
      valid: true,
      task_id: taskId,
      base_sha: contract.base_sha,
      contract_sha256: contract.contract_sha256,
    },
    acceptance_evidence: {
      valid: true,
      task_id: taskId,
      base_sha: contract.base_sha,
      contract_sha256: contract.contract_sha256,
      ...evidence(oracleFiles),
    },
    patch_artifact: {
      status: "VALIDATED_PATCH",
      patch: { schema_version: 1, files: patchFiles },
    },
    scratch_evidence: {
      status: "SANDBOX_TESTS_PASSED",
      generated_code_executed: true,
      repository_files_modified: false,
      patched_files: patchedFiles,
      sandbox_evidence: evidence(generatedFiles),
    },
  };
}

test("pending publication selection filters eligible accepted tasks before applying the batch limit", () => {
  withQueue((queue) => {
    for (let index = 0; index < 500; index += 1) {
      const task = queue.add({
        id: "historical-" + String(index).padStart(3, "0"),
        title: "Historical non-agent task " + index,
        payload: { kind: "maintenance-task", index },
      });
      const claim = queue.claim("history-worker");
      assert.equal(claim.id, task.id);
      queue.complete(task.id, "history-worker", claim.lease_token, { outcome: "completed" });
    }

    const id = "later-accepted-publication";
    const contract = {
      schema_version: 2,
      kind: "trusted-acceptance-oracle",
      task_id: id,
      base_sha: "a".repeat(40),
      contract_sha256: "b".repeat(64),
      files: [{ path: "tests/oracle.test.mjs" }],
      worker_allowed_paths: ["docs/result.md", "tests/generated.test.mjs"],
    };
    const task = queue.add({
      id,
      title: "Later accepted agent task",
      payload: {
        schema_version: 1,
        kind: "local-agent-task",
        task_id: id,
        task: { allowed_paths: contract.worker_allowed_paths },
        trusted_oracle_contract: contract,
        publication_target: publicationTarget(id, contract),
      },
    });
    const claim = queue.claim("agent-worker");
    assert.equal(claim.id, task.id);
    const result = acceptedAgentResult(
      id, contract,
      ["tests/oracle.test.mjs"],
      ["tests/generated.test.mjs"],
    );
    assert.equal(queue.complete(id, "agent-worker", claim.lease_token, result).status, "succeeded");

    const oldSelection = queue.list({ status: "succeeded", limit: 500 }).filter((item) =>
      item.payload?.kind === "local-agent-task" &&
      item.result?.acceptance_status === "ACCEPTED" &&
      queue.getPublication(item.id)?.state !== "draft_pr_created"
    );
    assert.deepEqual(oldSelection, []);
    assert.deepEqual(queue.listPendingPublications({ limit: 10 }).map((item) => item.id), [id]);
  }, { databasePath: ":memory:" });
});


test("pending publication retries rotate fairly beyond the 500-task batch limit", () => {
  withQueue((queue) => {
    const acceptedIds = [];
    for (let index = 1; index <= 501; index += 1) {
      const id = "fair-task-" + String(index).padStart(4, "0");
      acceptedIds.push(id);
      const digit = (index % 16).toString(16);
      const contract = {
        schema_version: 2,
        kind: "trusted-acceptance-oracle",
        task_id: id,
        base_sha: digit.repeat(40),
        contract_sha256: digit.repeat(64),
        files: [{ path: "tests/oracle.test.mjs" }],
        worker_allowed_paths: ["docs/result.md", "tests/generated.test.mjs"],
      };
      const target = publicationTarget(id, contract);
      const task = queue.add({
        id,
        title: "Fair publication task " + index,
        payload: {
          schema_version: 1,
          kind: "local-agent-task",
          task_id: id,
          task: { allowed_paths: contract.worker_allowed_paths },
          trusted_oracle_contract: contract,
          publication_target: target,
        },
      });
      const workerId = "fair-worker-" + index;
      const claim = queue.claim(workerId);
      assert.equal(claim.id, task.id);
      const result = acceptedAgentResult(
        id, contract, ["tests/oracle.test.mjs"], ["tests/generated.test.mjs"],
      );
      assert.equal(queue.complete(id, workerId, claim.lease_token, result).status, "succeeded");
      // Simulate a transient coordinator reservation failure before the local
      // publication row is created. Every task remains eligible with no row.
    }

    const first = queue.listPendingPublications({ limit: 500 }).map((item) => item.id);
    assert.equal(first.length, 500);
    assert.ok(!first.includes("fair-task-0501"));
    const second = queue.listPendingPublications({ limit: 500 }).map((item) => item.id);
    assert.equal(second.length, 500);
    assert.ok(second.includes("fair-task-0501"));
    const attempted = new Set([...first, ...second]);
    assert.equal(attempted.size, 501);
    assert.ok(attempted.has("fair-task-0501"));
    assert.deepEqual([...attempted].sort(), acceptedIds.sort());
  }, { databasePath: ":memory:" });
});

test("SQLite refuses to complete a local agent task from proposal or model-only test evidence", () => {
  withQueue((queue) => {
    const id = "agent-acceptance-gate";
    const contract = {
      schema_version: 2,
      kind: "trusted-acceptance-oracle",
      task_id: id,
      base_sha: "b".repeat(40),
      contract_sha256: "a".repeat(64),
      files: [{ path: "tests/oracle.test.mjs" }],
      worker_allowed_paths: ["docs/result.md", "tests/generated.test.mjs"],
    };
    const task = queue.add({
      id,
      title: "Agent task must fail closed",
      payload: {
        schema_version: 1,
        kind: "local-agent-task",
        task_id: id,
        task: { allowed_paths: contract.worker_allowed_paths },
        trusted_oracle_contract: contract,
        publication_target: publicationTarget(id, contract),
      },
    });
    const claimed = queue.claim("worker");
    assert.equal(claimed.id, task.id);
    assert.throws(
      () => queue.complete(id, "worker", claimed.lease_token, {
        schema_version: 1,
        kind: "local-agent-task",
        outcome: "proposal_ready",
        generated_code_executed: true,
      }),
      /SQLite Trusted Acceptance Gate rejected task completion/,
    );
    assert.equal(queue.get(id).status, "running");
    const failed = queue.fail(id, "worker", claimed.lease_token, "missing trusted acceptance evidence");
    assert.equal(failed.status, "retry_wait");
    assert.deepEqual(queue.events(id).map((event) => event.event_type), [
      "task_queued", "task_claimed", "task_failure_recorded",
    ]);
  });
});

test("SQLite classifies missing or null validated patch bodies as task-scoped acceptance failures", () => {
  withQueue((queue) => {
    const id = "agent-malformed-patch";
    queue.add({
      id,
      title: "Reject malformed patch evidence",
      payload: { schema_version: 1, kind: "local-agent-task", task_id: id },
    });
    const claimed = queue.claim("worker");
    for (const patchArtifact of [
      { status: "VALIDATED_PATCH" },
      { status: "VALIDATED_PATCH", patch: null },
    ]) {
      assert.throws(
        () => queue.complete(id, "worker", claimed.lease_token, { patch_artifact: patchArtifact }),
        (error) => error.scope === "task" &&
          /SQLite Trusted Acceptance Gate rejected task completion/.test(error.message),
      );
      assert.equal(queue.get(id).status, "running");
      assert.deepEqual(queue.events(id).map((event) => event.event_type), ["task_queued", "task_claimed"]);
    }
  });
});

test("SQLite accepts an agent task only when the separate generated and trusted TAP evidence match intake", () => {
  withQueue((queue) => {
    const id = "agent-accepted-fixture";
    const contract = {
      schema_version: 2,
      kind: "trusted-acceptance-oracle",
      task_id: id,
      base_sha: "c".repeat(40),
      contract_sha256: "d".repeat(64),
      files: [{ path: "tests/oracle.test.mjs" }],
      worker_allowed_paths: ["docs/result.md", "tests/generated.test.mjs"],
    };
    const task = queue.add({
      id,
      title: "Valid agent task",
      payload: {
        schema_version: 1,
        kind: "local-agent-task",
        task_id: id,
        task: { allowed_paths: contract.worker_allowed_paths },
        trusted_oracle_contract: contract,
        publication_target: publicationTarget(id, contract),
      },
    });
    const claimed = queue.claim("worker");
    const result = acceptedAgentResult(
      id, contract,
      ["tests/oracle.test.mjs"],
      ["tests/generated.test.mjs"],
    );
    const completed = queue.complete(id, "worker", claimed.lease_token, result);
    assert.equal(completed.status, "succeeded");
    assert.equal(completed.result.acceptance_status, "ACCEPTED");
    assert.equal(queue.events(id).at(-1).detail.trusted_oracle_contract_sha256, contract.contract_sha256);
    assert.equal(queue.get(task.id).status, "succeeded");
  });
});

test("SQLite publication stages survive restart and recover idempotently", () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-local-publication-reopen-"));
  const databasePath = join(directory, "factory.sqlite");
  const id = "agent-publication-fixture";
  const contract = {
    schema_version: 2,
    kind: "trusted-acceptance-oracle",
    task_id: id,
    base_sha: "e".repeat(40),
    contract_sha256: "f".repeat(64),
    files: [{ path: "tests/oracle.test.mjs" }],
    worker_allowed_paths: ["docs/result.md", "tests/generated.test.mjs"],
  };
  const target = publicationTarget(id, contract);
  const first = createLocalFactoryQueue({ databasePath, retryDelayMs: 0 });
  let identity;
  try {
    first.add({
      id,
      title: "Publish accepted task",
      payload: {
        schema_version: 1,
        kind: "local-agent-task",
        task_id: id,
        task: { allowed_paths: contract.worker_allowed_paths },
        trusted_oracle_contract: contract,
        publication_target: target,
      },
    });
    const claim = first.claim("worker");
    const result = acceptedAgentResult(
      id, contract,
      ["tests/oracle.test.mjs"],
      ["tests/generated.test.mjs"],
    );
    assert.equal(first.complete(id, "worker", claim.lease_token, result).status, "succeeded");
    const patchSha = createHash("sha256").update(JSON.stringify(["fixture-patch"])).digest("hex");
    const branch = "factory/local-task/" + id + "-" + patchSha.slice(0, 12);
    identity = {
      idempotency_key: createHash("sha256").update([
        "gcan-local-factory-publish-v1", id, contract.base_sha, target.target_sha256, patchSha,
      ].join("\\n")).digest("hex"),
      repository: target.repository,
      base_branch: target.base_branch,
      base_sha: target.base_sha,
      contract_sha256: target.contract_sha256,
      target_sha256: target.target_sha256,
      branch,
      patch_sha256: patchSha,
    };
    const eventsBeforePublication = first.events(id).length;
    const commitSha = "1".repeat(40);
    const pullUrl = "https://github.com/test-owner/test-repo/pull/777";
    for (const invalid of [
      { state: "prepared", commit_sha: commitSha },
      { state: "prepared", pull_request_number: 777 },
      { state: "branch_created", commit_sha: [commitSha] },
      { state: "branch_created", commit_sha: commitSha, pull_request_url: pullUrl },
      { state: "draft_pr_created", commit_sha: commitSha, pull_request_number: 777,
        pull_request_url: "https://github.com/other/repo/pull/777" },
      { state: "draft_pr_created", commit_sha: commitSha, pull_request_number: 777,
        pull_request_url: "https://github.com/test-owner/test-repo/pull/778" },
    ]) {
      assert.throws(() => first.recordPublication(id, { ...identity, ...invalid }), TypeError);
      assert.equal(first.getPublication(id), null);
      assert.equal(first.events(id).length, eventsBeforePublication);
    }
    for (const state of ["constructor", "toString", "__proto__", ["branch_created"]]) {
      assert.throws(
        () => first.recordPublication(id, { ...identity, state, commit_sha: commitSha }),
        /Unsupported local publication state/,
      );
      assert.equal(first.getPublication(id), null);
      assert.equal(first.events(id).length, eventsBeforePublication);
    }
    assert.equal(first.recordPublication(id, { ...identity, state: "prepared" }).state, "prepared");
    assert.equal(first.recordPublication(id, {
      ...identity, state: "branch_created", commit_sha: "1".repeat(40),
    }).state, "branch_created");
    assert.equal(first.recordPublication(id, {
      ...identity, state: "draft_pr_created",
      commit_sha: "1".repeat(40),
      pull_request_number: 777,
      pull_request_url: "https://github.com/test-owner/test-repo/pull/777",
    }).state, "draft_pr_created");
    assert.deepEqual(first.events(id).slice(-3).map((event) => event.event_type), [
      "publication_prepared", "publication_branch_created", "publication_draft_pr_created",
    ]);
  } finally {
    first.close();
  }

  const reopened = createLocalFactoryQueue({ databasePath });
  try {
    const restored = reopened.getPublication(id);
    assert.equal(restored.state, "draft_pr_created");
    assert.equal(restored.pull_request_number, 777);
    assert.equal(restored.commit_sha, "1".repeat(40));
    const before = reopened.events(id).length;
    const replay = reopened.recordPublication(id, { ...identity, state: "prepared" });
    assert.equal(replay.state, "draft_pr_created");
    assert.equal(reopened.events(id).length, before);
    assert.deepEqual(reopened.recordPublication(id, {
      ...identity, state: "branch_created", commit_sha: "1".repeat(40),
    }), restored);
    assert.throws(() => reopened.recordPublication(id, {
      ...identity, state: "branch_created", commit_sha: "2".repeat(40),
    }), /different commit/);
    assert.deepEqual(reopened.getPublication(id), restored);
    assert.equal(reopened.events(id).length, before);
    assert.throws(() => reopened.recordPublication(id, {
      ...identity,
      patch_sha256: "9".repeat(64),
      state: "draft_pr_created",
      commit_sha: "1".repeat(40),
      pull_request_number: 777,
      pull_request_url: "https://github.com/test-owner/test-repo/pull/777",
    }), /immutable task\/base\/patch identity/);
  } finally {
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  }
});


test("GitHub Issue intake is idempotent and rejects a changed source revision", () => {
  withQueue((queue) => {
    const sourceEnvelope = {
      schema_version: 1,
      kind: "github-issue-source",
      repository: "owner/repo",
      issue_number: 42,
      canonical_url: "https://github.com/owner/repo/issues/42",
      updated_at: "2026-11-28T00:00:00Z",
      source_state_version: 7,
      stable_dedupe_key: createHash("sha256").update("owner/repo#42").digest("hex"),
      issue_body_sha256: "b".repeat(64),
    };
    const payload = {
      schema_version: 1,
      kind: "local-agent-task",
      task_id: "github-issue-42",
      source_envelope: sourceEnvelope,
    };
    const arrayDigest = { ...sourceEnvelope, issue_body_sha256: [sourceEnvelope.issue_body_sha256] };
    assert.throws(() => queue.addFromSource({
      id: payload.task_id, title: "Issue 42 task",
      sourceEnvelope: arrayDigest, payload: { ...payload, source_envelope: arrayDigest },
    }), /malformed or detached/);
    assert.equal(queue.get(payload.task_id), null);
    assert.deepEqual(queue.events(payload.task_id), []);
    for (const updated_at of ["2026-11-28","2026-11-28T24:00:00Z","2026-11-28T00:00:60Z","2026-11-28T00:00:00+14:01","2026-11-28T00:00:00-16:00"]) {
      const invalidSource = { ...sourceEnvelope, updated_at };
      assert.throws(() => queue.addFromSource({
        id: "github-issue-42", title: "Issue 42 task",
        sourceEnvelope: invalidSource, payload: { ...payload, source_envelope: invalidSource },
      }), /malformed or detached/);
    }
    const first = queue.addFromSource({
      id: "github-issue-42",
      title: "Issue 42 task",
      payload,
      sourceEnvelope,
    });
    assert.equal(first.created, true);
    assert.equal(first.task.status, "queued");
    const replay = queue.addFromSource({
      id: "github-issue-42",
      title: "Issue 42 task",
      payload,
      sourceEnvelope,
    });
    assert.equal(replay.created, false);
    assert.equal(replay.task.id, first.task.id);
    const laterState = { ...sourceEnvelope, source_state_version: 8 };
    assert.equal(queue.addFromSource({
      id: first.task.id, title: "Issue 42 task",
      sourceEnvelope: laterState, payload: { ...payload, source_envelope: laterState },
    }).created, false);
    assert.equal(queue.get(first.task.id).payload.source_envelope.source_state_version, 7);
    for (const replacement of [
      { payload: { ...payload, trusted_oracle_contract: { contract_sha256: "c".repeat(64) } } },
      { payload: { ...payload, publication_target: { base_sha: "d".repeat(40) } } },
      { title: "Changed title" },
      { maxFailures: 2 },
    ]) {
      assert.throws(() => queue.addFromSource({
        id: first.task.id, title: "Issue 42 task", payload, sourceEnvelope, ...replacement,
      }), /replay changed the immutable task contract/);
    }
    assert.throws(() => queue.addFromSource({
      id: first.task.id, title: "Issue 42 task", sourceEnvelope,
      payload: { ...payload, task_id: "other-task" },
    }), /malformed or detached/);
    assert.deepEqual(queue.get(first.task.id).payload, payload);
    assert.equal(queue.events(first.task.id).filter((entry) => entry.event_type === "task_queued_from_github_issue").length, 1);

    const changedSource = {
      ...sourceEnvelope,
      updated_at: "2026-11-28T00:01:00Z",
      issue_body_sha256: "c".repeat(64),
    };
    assert.throws(() => queue.addFromSource({
      id: "github-issue-42",
      title: "Issue 42 revised task",
      payload: { ...payload, source_envelope: changedSource },
      sourceEnvelope: changedSource,
    }), /source changed after prior intake/);
    assert.equal(queue.get("github-issue-42").payload.source_envelope.updated_at, sourceEnvelope.updated_at);
    // The standalone executor must not bypass the shared coordinator for Issue work.
    assert.equal(queue.claim("standalone-worker"), null);
    assert.equal(queue.get(first.task.id).attempts, 0);
    const fixture = queue.add({ title: "Local-only fixture", payload: { kind: "local-queue-tests" } });
    const local = queue.claim("standalone-worker");
    assert.equal(local.id, fixture.id);
    queue.complete(local.id, "standalone-worker", local.lease_token, { outcome: "passed" });
    const coordinated = queue.claim("coordinated-worker", { coordinatorFencingToken: 7 });
    assert.equal(coordinated.id, first.task.id);
    assert.equal(queue.listPendingCoordinatorStates()[0].state.started_fencing_token, 7);
  });
});

test("publication retry lane reserves capacity under sustained arrivals and SQLite reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-publication-sustained-fairness-"));
  const databasePath = join(directory, "factory.sqlite");
  const makeAccepted = (queue, id, index) => {
    const digit = (index % 16).toString(16);
    const contract = {
      schema_version: 2,
      kind: "trusted-acceptance-oracle",
      task_id: id,
      base_sha: digit.repeat(40),
      contract_sha256: digit.repeat(64),
      files: [{ path: "tests/oracle.test.mjs" }],
      worker_allowed_paths: ["docs/result.md", "tests/generated.test.mjs"],
    };
    const task = queue.add({
      id,
      title: "Sustained arrival task " + index,
      payload: {
        schema_version: 1,
        kind: "local-agent-task",
        task_id: id,
        task: { allowed_paths: contract.worker_allowed_paths },
        trusted_oracle_contract: contract,
        publication_target: publicationTarget(id, contract),
      },
    });
    const workerId = "sustained-worker-" + index;
    const claim = queue.claim(workerId);
    assert.equal(claim.id, id);
    assert.equal(queue.complete(id, workerId, claim.lease_token,
      acceptedAgentResult(id, contract, ["tests/oracle.test.mjs"], ["tests/generated.test.mjs"])).status, "succeeded");
  };

  let queue = createLocalFactoryQueue({ databasePath });
  try {
    makeAccepted(queue, "old-deferred-task", 1);
    assert.deepEqual(queue.listPendingPublications({ limit: 500 }).map((item) => item.id), ["old-deferred-task"]);
    queue.close();

    let sequence = 2;
    for (let round = 0; round < 2; round += 1) {
      queue = createLocalFactoryQueue({ databasePath });
      makeAccepted(queue, "fresh-" + round + "-0", sequence++);
      // One real acceptance per round covers the transition; bulk fixtures only
      // exercise the persisted scheduler. Batch them instead of syncing three
      // SQLite commits per row on Windows.
      const seed = new DatabaseSync(databasePath);
      try {
        const insert = seed.prepare(`
          INSERT INTO factory_local_tasks
            (id,title,payload_json,status,attempts,max_failures,created_at,updated_at,available_at,result_json)
          VALUES (?,?,?,'succeeded',1,3,?,?,?,?)
        `);
        seed.exec("BEGIN IMMEDIATE;");
        for (let index = 1; index < 500; index += 1) {
          const id = "fresh-" + round + "-" + index;
          const now = sequence++;
          const time = new Date(now).toISOString();
          insert.run(id, id, JSON.stringify({ kind: "local-agent-task", task_id: id }), time, time, now,
            JSON.stringify({ acceptance_status: "ACCEPTED", task_id: id }));
        }
        seed.exec("COMMIT;");
      } finally {
        seed.close();
      }
      const selected = queue.listPendingPublications({ limit: 500 }).map((item) => item.id);
      assert.equal(selected.length, 500);
      assert.equal(new Set(selected).size, selected.length);
      assert.ok(selected.includes("old-deferred-task"),
        "reserved retry capacity must select a previously attempted publication in round " + round);
      queue.close();
    }
  } finally {
    try { queue.close(); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});

test("single-slot publication polling alternates retries and fresh arrivals across SQLite reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-publication-single-slot-fairness-"));
  const databasePath = join(directory, "factory.sqlite");
  const makeAccepted = (queue, id, index) => {
    const digit = (index % 16).toString(16);
    const contract = {
      schema_version: 2,
      kind: "trusted-acceptance-oracle",
      task_id: id,
      base_sha: digit.repeat(40),
      contract_sha256: digit.repeat(64),
      files: [{ path: "tests/oracle.test.mjs" }],
      worker_allowed_paths: ["docs/result.md", "tests/generated.test.mjs"],
    };
    queue.add({
      id,
      title: "Single-slot fairness task " + index,
      payload: {
        schema_version: 1,
        kind: "local-agent-task",
        task_id: id,
        task: { allowed_paths: contract.worker_allowed_paths },
        trusted_oracle_contract: contract,
        publication_target: publicationTarget(id, contract),
      },
    });
    const workerId = "single-slot-worker-" + index;
    const claim = queue.claim(workerId);
    assert.equal(claim.id, id);
    assert.equal(queue.complete(id, workerId, claim.lease_token,
      acceptedAgentResult(id, contract, ["tests/oracle.test.mjs"], ["tests/generated.test.mjs"])).status, "succeeded");
  };

  let queue = createLocalFactoryQueue({ databasePath });
  try {
    makeAccepted(queue, "old-retry", 1);
    assert.deepEqual(queue.listPendingPublications({ limit: 1 }).map((item) => item.id), ["old-retry"]);
    queue.close();

    queue = createLocalFactoryQueue({ databasePath });
    makeAccepted(queue, "fresh-1", 2);
    assert.deepEqual(queue.listPendingPublications({ limit: 1 }).map((item) => item.id), ["fresh-1"]);
    queue.close();

    queue = createLocalFactoryQueue({ databasePath });
    makeAccepted(queue, "fresh-2", 3);
    assert.deepEqual(queue.listPendingPublications({ limit: 1 }).map((item) => item.id), ["old-retry"],
      "the durable lane cursor must give a retry its turn under continuing arrivals");
    queue.close();

    queue = createLocalFactoryQueue({ databasePath });
    makeAccepted(queue, "fresh-3", 4);
    assert.deepEqual(queue.listPendingPublications({ limit: 1 }).map((item) => item.id), ["fresh-2"],
      "fresh tasks must also make bounded progress after a retry");
  } finally {
    try { queue.close(); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});

function spoolTask(key = "factory_task-42") {
  const sourceEnvelope = {
    schema_version: 1,
    kind: "local-spool-source",
    key,
    manifest_sha256: "a".repeat(64),
  };
  return {
    id: "local-spool-" + key,
    title: "Factory spool task",
    sourceEnvelope,
    payload: { source_envelope: sourceEnvelope },
  };
}

test("local spool replay across SQLite connections preserves the original task and event", () => {
  withQueue((queue, directory) => {
    const input = spoolTask();
    const first = queue.addFromSpool(input);
    assert.equal(first.created, true);
    assert.equal(first.task.status, "queued");

    const reopened = createLocalFactoryQueue({ databasePath: join(directory, "factory.sqlite") });
    try {
      const { manifest_sha256, key, kind, schema_version } = input.sourceEnvelope;
      const sourceEnvelope = { manifest_sha256, key, kind, schema_version };
      const replay = reopened.addFromSpool({
        ...input,
        title: "A replay cannot rewrite the title",
        sourceEnvelope,
      });
      assert.deepEqual(replay, { created: false, task: first.task });
      assert.deepEqual(reopened.events(input.id).map(({ event_type, detail }) => ({ event_type, detail })), [
        { event_type: "task_queued_from_local_spool", detail: { key, manifest_sha256 } },
      ]);
    } finally {
      reopened.close();
    }
  });
});

test("local spool rejects changed digests and identity conflicts without modifying stored state", () => {
  withQueue((queue) => {
    const input = spoolTask();
    const first = queue.addFromSpool(input);
    const changedSource = { ...input.sourceEnvelope, manifest_sha256: "b".repeat(64) };
    assert.throws(() => queue.addFromSpool({
      ...input,
      sourceEnvelope: changedSource,
      payload: { source_envelope: changedSource },
    }), /conflicts with an existing task/);
    assert.deepEqual(queue.get(input.id), first.task);
    assert.equal(queue.events(input.id).length, 1);

    const occupied = spoolTask("already-used");
    const manualTask = queue.add({ id: occupied.id, title: "Manual task", payload: {} });
    assert.throws(() => queue.addFromSpool(occupied), /conflicts with an existing task/);
    assert.deepEqual(queue.get(occupied.id), manualTask);
    assert.deepEqual(queue.events(occupied.id).map((entry) => entry.event_type), ["task_queued"]);
  });
});

test("local spool requires a valid source envelope bound to the exact task ID and payload", () => {
  withQueue((queue) => {
    const input = spoolTask();
    assert.throws(() => queue.addFromSpool(spoolTask("Invalid")), /source envelope is malformed/);
    assert.throws(() => queue.addFromSpool({ ...input, id: input.id + " " }), /source envelope is malformed/);
    assert.throws(() => queue.addFromSpool({ ...input, payload: {} }), /source envelope is malformed/);
    const invalidDigest = { ...input.sourceEnvelope, manifest_sha256: "A".repeat(64) };
    assert.throws(() => queue.addFromSpool({
      ...input,
      sourceEnvelope: invalidDigest,
      payload: { source_envelope: invalidDigest },
    }), /source envelope is malformed/);
    assert.deepEqual(queue.list(), []);
    assert.deepEqual(queue.events(input.id), []);
  });
});

test("local heartbeat extends only the live owner, token and coordinator fence", () => {
  let current = 1000;
  withQueue((queue) => {
    const id = queue.add({ title: "Heartbeat fixture", payload: { kind: "local-queue-tests" } }).id;
    const task = queue.claim("worker", { coordinatorFencingToken: 7 });
    assert.equal(task.lease_expires_at, 2000);
    current = 1500;
    assert.equal(queue.renewLease(id, "other", task.lease_token, { coordinatorFencingToken: 7 }), false);
    assert.equal(queue.renewLease(id, "worker", "wrong", { coordinatorFencingToken: 7 }), false);
    assert.equal(queue.renewLease(id, "worker", task.lease_token, { coordinatorFencingToken: 6 }), false);
    assert.equal(queue.renewLease(id, "worker", task.lease_token), false);
    assert.equal(queue.renewLease(id, "worker", task.lease_token, { coordinatorFencingToken: 7 }), true);
    assert.equal(queue.get(id).lease_expires_at, 2500);
    current = 2000;
    assert.equal(queue.recoverExpiredLeases(), 0);
    current = 2500;
    assert.equal(queue.renewLease(id, "worker", task.lease_token, { coordinatorFencingToken: 7 }), false);
    assert.equal(queue.recoverExpiredLeases(), 1);
  }, { now: () => current, leaseMs: 1000 });
});

test("standalone heartbeat survives the original deadline and cannot revive completed work", () => {
  let current = 1000;
  withQueue((queue) => {
    const id = queue.add({ title: "Standalone heartbeat", payload: { kind: "local-queue-tests" } }).id;
    const task = queue.claim("worker");
    current = 1500;
    assert.equal(queue.renewLease(id, "worker", task.lease_token), true);
    current = 1400;
    assert.equal(queue.renewLease(id, "worker", task.lease_token), true);
    assert.equal(queue.get(id).lease_expires_at, 2500);
    current = 2100;
    assert.equal(queue.complete(id, "worker", task.lease_token, { outcome: "passed" }).status, "succeeded");
    assert.equal(queue.renewLease(id, "worker", task.lease_token), false);
  }, { now: () => current, leaseMs: 1000 });
});

test("queue-wide system breaker blocks unrelated tasks across restart and processes, then resets on success", async () => {
  let current = 1_800_000_000_000;
  const directory = mkdtempSync(join(tmpdir(), "gcan-local-queue-breaker-"));
  const databasePath = join(directory, "factory.sqlite");
  const options = {
    databasePath,
    now: () => current,
    retryDelayMs: 0,
    systemRetryDelayMs: 10_000,
    maxSystemRetryDelayMs: 40_000,
  };
  let queue = createLocalFactoryQueue(options);
  try {
    for (const id of ["A", "B", "C", "D"]) {
      queue.add({ id, title: "system breaker " + id, payload: { goal: "global cooldown" } });
    }

    const a = queue.claim("worker-a");
    assert.equal(a.id, "A");
    const failedA = queue.fail("A", "worker-a", a.lease_token, "shared dependency unavailable", { scope: "system" });
    assert.equal(failedA.failures, 0);
    assert.equal(failedA.system_failures, 1);
    assert.equal(failedA.available_at, current + 10_000);
    assert.equal(queue.claim("worker-b", { excludeTaskIds: ["A"] }), null);

    current += 10_000;
    const b = queue.claim("worker-b", { excludeTaskIds: ["A"] });
    assert.equal(b.id, "B");
    const failedB = queue.fail("B", "worker-b", b.lease_token, "shared dependency still unavailable", { scope: "system" });
    assert.equal(failedB.failures, 0);
    assert.equal(failedB.available_at, current + 20_000);
    assert.equal(queue.claim("worker-c", { excludeTaskIds: ["A", "B"] }), null);

    current += 20_000;
    const c = queue.claim("worker-c", { excludeTaskIds: ["A", "B"] });
    assert.equal(c.id, "C");
    const failedC = queue.fail("C", "worker-c", c.lease_token, "shared dependency remains unavailable", { scope: "system" });
    assert.equal(failedC.failures, 0);
    assert.equal(failedC.available_at, current + 40_000);
    assert.equal(queue.claim("worker-d", { excludeTaskIds: ["A", "B", "C"] }), null);
    queue.close();

    // Reopening the same SQLite file must not clear the active global cooldown.
    queue = createLocalFactoryQueue(options);
    assert.equal(queue.claim("worker-after-restart", { excludeTaskIds: ["A", "B", "C"] }), null);

    // A separate Node process must observe the same persisted breaker state.
    const moduleUrl = new URL("../lib/agent-factory-local-queue.mjs", import.meta.url).href;
    const childScript = [
      `import { createLocalFactoryQueue } from ${JSON.stringify(moduleUrl)};`,
      `const queue = createLocalFactoryQueue({ databasePath: process.argv[1], now: () => Number(process.argv[2]) });`,
      `const claimed = queue.claim("worker-child", { excludeTaskIds: ["A", "B", "C"] });`,
      `process.stdout.write(JSON.stringify(claimed));`,
      `queue.close();`,
    ].join(String.fromCharCode(10));
    const child = spawn(process.execPath, ["--input-type=module", "-e", childScript, databasePath, String(current)], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const childOutput = await new Promise((resolve, reject) => {
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { output += chunk; });
      child.once("error", reject);
      child.once("close", (code) => code === 0
        ? resolve(output)
        : reject(new Error("Breaker child process closed with code " + code + ".")));
    });
    assert.equal(childOutput, "null");

    current += 40_000;
    const d = queue.claim("worker-d", { excludeTaskIds: ["A", "B", "C"] });
    assert.equal(d.id, "D");
    assert.equal(queue.complete("D", "worker-d", d.lease_token, { ok: true }).status, "succeeded");

    const sql = new DatabaseSync(databasePath);
    try {
      const breaker = sql.prepare("SELECT failure_count,cooldown_until,last_error FROM factory_local_system_breaker WHERE id=1").get();
      assert.deepEqual({ ...breaker }, { failure_count: 0, cooldown_until: null, last_error: null });
    } finally {
      sql.close();
    }
  } finally {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("task-scoped failures do not trip the queue-wide system breaker", () => {
  withQueue((queue, directory) => {
    const a = queue.add({ id: "task-a", title: "task-only failure", payload: {} });
    queue.add({ id: "task-b", title: "unrelated task", payload: {} });
    const claimed = queue.claim("worker-a");
    assert.equal(claimed.id, a.id);
    queue.fail(a.id, "worker-a", claimed.lease_token, "invalid task input", { scope: "task" });
    const sql = new DatabaseSync(join(directory, "factory.sqlite"));
    try {
      const breaker = sql.prepare("SELECT failure_count,cooldown_until FROM factory_local_system_breaker WHERE id=1").get();
      assert.deepEqual({ ...breaker }, { failure_count: 0, cooldown_until: null });
    } finally {
      sql.close();
    }
    assert.equal(queue.claim("worker-b", { excludeTaskIds: [a.id] }).id, "task-b");
  });
});


test("existing queue databases acquire the global breaker table without losing queued work", () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-local-queue-breaker-migration-"));
  const databasePath = join(directory, "factory.sqlite");
  let queue = null;
  try {
    queue = createLocalFactoryQueue({ databasePath });
    const original = queue.add({
      id: "legacy-queued-task",
      title: "Preserve pre-breaker queued work",
      payload: { source: "legacy-database" },
    });
    queue.close();
    queue = null;

    // Simulate a database created by a queue version before the breaker table existed.
    const legacyDatabase = new DatabaseSync(databasePath);
    try {
      legacyDatabase.exec("DROP TABLE factory_local_system_breaker");
    } finally {
      legacyDatabase.close();
    }

    queue = createLocalFactoryQueue({ databasePath });
    assert.deepEqual(queue.get("legacy-queued-task"), original);

    const migratedDatabase = new DatabaseSync(databasePath);
    try {
      const breaker = migratedDatabase.prepare(
        "SELECT id,failure_count,cooldown_until,last_error FROM factory_local_system_breaker WHERE id=1"
      ).get();
      assert.deepEqual({ ...breaker }, {
        id: 1,
        failure_count: 0,
        cooldown_until: null,
        last_error: null,
      });
    } finally {
      migratedDatabase.close();
    }
  } finally {
    queue?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
test("legacy breaker schema migrates zero to NULL and preserves active deadlines", () => {
  for (const [failureCount, legacyCooldown] of [[0, 0], [2, 0], [2, 12_345]]) {
    const directory = mkdtempSync(join(tmpdir(), "gcan-breaker-legacy-schema-"));
    const databasePath = join(directory, "factory.sqlite");
    let queue = null;
    try {
      queue = createLocalFactoryQueue({ databasePath });
      queue.close();
      queue = null;
      const legacy = new DatabaseSync(databasePath);
      try {
        legacy.exec("DROP TABLE factory_local_system_breaker");
        legacy.exec(`
          CREATE TABLE factory_local_system_breaker (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
            cooldown_until INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_until >= 0),
            last_error TEXT,
            updated_at TEXT NOT NULL
          );
        `);
        legacy.prepare(
          "INSERT INTO factory_local_system_breaker(id,failure_count,cooldown_until,last_error,updated_at) VALUES(1,?,?,?,?)"
        ).run(failureCount, legacyCooldown, failureCount ? "legacy failure" : null, "2026-12-01T00:00:00.000Z");
      } finally {
        legacy.close();
      }
      let current = -1;
      queue = createLocalFactoryQueue({ databasePath, now: () => current });
      const migrated = new DatabaseSync(databasePath);
      try {
        const breaker = migrated.prepare(
          "SELECT failure_count,cooldown_until,last_error FROM factory_local_system_breaker WHERE id=1"
        ).get();
        assert.equal(breaker.failure_count, failureCount);
        assert.equal(breaker.cooldown_until, failureCount === 0 ? null : legacyCooldown);
        assert.equal(breaker.last_error, failureCount ? "legacy failure" : null);
      } finally {
        migrated.close();
      }
      queue.add({ id: "A", title: "Legacy breaker probe", payload: {} });
      if (failureCount) {
        assert.equal(queue.claim("worker"), null);
        current = legacyCooldown;
      }
      assert.equal(queue.claim("worker").id, "A");
    } finally {
      queue?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("global breaker supports negative Unix timestamps and opens at the exact cooldown boundary", () => {
  let current = -100_000;
  withQueue((queue, directory) => {
    queue.add({ id: "A", title: "negative clock first task", payload: {} });
    queue.add({ id: "B", title: "negative clock second task", payload: {} });
    const first = queue.claim("worker-before-cooldown");
    assert.equal(first.id, "A");
    queue.fail(first.id, "worker-before-cooldown", first.lease_token, "shared dependency unavailable", { scope: "system" });
    const sql = new DatabaseSync(join(directory, "factory.sqlite"));
    try {
      const breaker = sql.prepare("SELECT cooldown_until FROM factory_local_system_breaker WHERE id=1").get();
      assert.equal(breaker.cooldown_until, -70_000);
    } finally {
      sql.close();
    }
    current = -70_001;
    assert.equal(queue.claim("worker-before-expiry", { excludeTaskIds: ["A"] }), null);
    current = -70_000;
    const second = queue.claim("worker-at-expiry", { excludeTaskIds: ["A"] });
    assert.equal(second.id, "B");
    queue.complete("B", "worker-at-expiry", second.lease_token, { ok: true });
    assert.equal(queue.claim("worker-after-reset").id, "A");
  }, { now: () => current, systemRetryDelayMs: 30_000, maxSystemRetryDelayMs: 30_000 });
});

test("global breaker expiry admits exactly one of eight competing processes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-breaker-expiry-"));
  const databasePath = join(directory, "factory.sqlite");
  const current = 1_800_000_000_000;
  const delay = 10_000;
  const queue = createLocalFactoryQueue({
    databasePath, now: () => current, systemRetryDelayMs: delay,
    maxSystemRetryDelayMs: delay,
  });
  const moduleUrl = new URL("../lib/agent-factory-local-queue.mjs", import.meta.url).href;
  const script = [
    `import { createLocalFactoryQueue } from ${JSON.stringify(moduleUrl)};`,
    'const q = createLocalFactoryQueue({ databasePath: process.argv[1], now: () => Number(process.argv[2]) });',
    String.raw`process.stdout.write("READY\n");`,
    'process.stdin.once("data", () => {',
    '  try { process.stdout.write(JSON.stringify(q.claim(process.argv[3], { excludeTaskIds: ["A"] })?.id ?? null)); }',
    '  finally { q.close(); }',
    '});',
  ].join("\n");
  const race = async (clock) => {
    const racers = Array.from({ length: 8 }, (_, i) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, databasePath, String(clock), "racer-" + i], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "", stderr = "", readySeen = false;
      let resolveReady, rejectReady, resolveClosed, rejectClosed;
      const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
      const closed = new Promise((resolve, reject) => { resolveClosed = resolve; rejectClosed = reject; });
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        stdout += chunk;
        if (!readySeen && stdout.startsWith("READY\n")) {
          readySeen = true;
          resolveReady();
        }
      });
      child.stderr.on("data", chunk => { stderr += chunk; });
      const drained = new Promise((resolve) => child.once("close", resolve));
      child.once("error", error => { rejectReady(error); rejectClosed(error); });
      child.stdin.on("error", rejectClosed);
      child.once("close", code => {
        if (!readySeen) rejectReady(new Error("Breaker racer exited before READY."));
        if (code !== 0) {
          rejectClosed(new Error("Breaker racer closed with code " + code + ": " + stderr));
          return;
        }
        const resultLine = stdout.trim().split(/\r?\n/).at(-1);
        try { resolveClosed(JSON.parse(resultLine)); } catch (error) { rejectClosed(error); }
      });
      return { child, ready, closed, drained };
    });
    const wait = (promise, message) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), 15_000);
      promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
    });
    const results = Promise.all(racers.map(racer => racer.closed));
    results.catch(() => {}); // A child can fail while the parent still waits for readiness.
    try {
      await wait(Promise.all(racers.map(racer => racer.ready)), "Eight breaker racers did not become ready in time.");
      for (const racer of racers) racer.child.stdin.end("GO\n");
      return await wait(results, "Eight breaker racers did not close in time.");
    } finally {
      for (const racer of racers) {
        if (racer.child.exitCode === null && racer.child.signalCode === null) racer.child.kill("SIGKILL");
      }
      await Promise.all(racers.map(racer => racer.drained));
    }
  };
  try {
    for (const id of ["A", "B", "C"]) queue.add({ id, title: "breaker " + id, payload: {} });
    const task = queue.claim("initial");
    assert.equal(task.id, "A");
    queue.fail("A", "initial", task.lease_token, "system unavailable", { scope: "system" });
    assert.deepEqual(await race(current + delay - 1), Array(8).fill(null));
    const results = await race(current + delay);
    assert.deepEqual(results.filter(id => id !== null), ["B"]);
    assert.equal(results.filter(id => id === null).length, 7);
  } finally {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("committed system cooldown survives abrupt worker termination and replacement", async () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-breaker-crash-"));
  const databasePath = join(directory, "factory.sqlite");
  let current = 1_800_000_000_000;
  const delay = 10_000;
  const options = { databasePath, now: () => current, systemRetryDelayMs: delay, maxSystemRetryDelayMs: delay };
  let queue = createLocalFactoryQueue(options);
  try {
    for (const id of ["A", "B"]) queue.add({ id, title: "crash " + id, payload: {} });
    queue.close();
    queue = null;
    const moduleUrl = new URL("../lib/agent-factory-local-queue.mjs", import.meta.url).href;
    const script = [
      `import { createLocalFactoryQueue } from ${JSON.stringify(moduleUrl)};`,
      'import { writeSync } from "node:fs";',
      'const q = createLocalFactoryQueue({ databasePath: process.argv[1], now: () => Number(process.argv[2]), systemRetryDelayMs: 10000, maxSystemRetryDelayMs: 10000 });',
      'const a = q.claim("crashing-worker");',
      'if (a?.id !== "A") throw new Error("Unexpected claim");',
      'q.fail("A", "crashing-worker", a.lease_token, "dependency unavailable", { scope: "system" });',
      'writeSync(1, "COMMITTED");',
      'process.kill(process.pid, "SIGKILL");',
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, databasePath, String(current)], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outcome = await new Promise((resolve, reject) => {
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Crash fixture timed out")); }, 30000);
      child.stdout.on("data", chunk => { stdout += chunk; });
      child.stderr.on("data", chunk => { stderr += chunk; });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
    });
    assert.equal(outcome.stdout, "COMMITTED", outcome.stderr);
    assert.ok(outcome.signal === "SIGKILL" || (outcome.code !== null && outcome.code !== 0), JSON.stringify(outcome));
    queue = createLocalFactoryQueue(options);
    assert.equal(queue.get("A").failures, 0);
    assert.equal(queue.get("A").system_failures, 1);
    assert.equal(queue.get("A").available_at, current + delay);
    current += delay - 1;
    assert.equal(queue.claim("replacement", { excludeTaskIds: ["A"] }), null);
    current += 1;
    const b = queue.claim("replacement", { excludeTaskIds: ["A"] });
    assert.equal(b.id, "B");
    assert.equal(queue.complete("B", "replacement", b.lease_token, { ok: true }).status, "succeeded");
    const sql = new DatabaseSync(databasePath);
    try {
      assert.deepEqual({ ...sql.prepare("SELECT failure_count,cooldown_until,last_error FROM factory_local_system_breaker WHERE id=1").get() }, {
        failure_count: 0, cooldown_until: null, last_error: null,
      });
    } finally { sql.close(); }
  } finally {
    queue?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("breaker transitions roll back atomically when coordinator outbox insertion fails", () => {
  let current = 1_800_000_000_000;
  const delay = 10_000;
  withQueue((queue, directory) => {
    const databasePath = join(directory, "factory.sqlite");
    const sql = new DatabaseSync(databasePath);
    try {
      for (const id of ["A", "B"]) queue.add({ id, title: "atomic " + id, payload: {} });
      const breaker = () => ({ ...sql.prepare("SELECT * FROM factory_local_system_breaker WHERE id=1").get() });
      const snapshot = (id) => ({
        task: queue.get(id), events: queue.events(id),
        pending: queue.listPendingCoordinatorStates(), breaker: breaker(),
      });
      const blockOutbox = () => sql.exec(`
        CREATE TRIGGER fixture_abort_breaker_outbox BEFORE INSERT ON factory_local_coordinator_outbox
        BEGIN SELECT RAISE(ABORT, 'fixture breaker outbox unavailable'); END;
      `);
      const unblockOutbox = () => sql.exec("DROP TRIGGER fixture_abort_breaker_outbox");
      const a = queue.claim("worker-a", { coordinatorFencingToken: 7 });
      assert.equal(a.id, "A");
      const beforeFail = snapshot("A");
      blockOutbox();
      assert.throws(() => queue.fail("A", "worker-a", a.lease_token, "shared dependency unavailable", { scope: "system" }), /fixture breaker outbox unavailable/);
      assert.deepEqual(snapshot("A"), beforeFail);
      unblockOutbox();
      const failed = queue.fail("A", "worker-a", a.lease_token, "shared dependency unavailable", { scope: "system" });
      assert.equal(failed.failures, 0);
      assert.equal(failed.system_failures, 1);
      assert.equal(breaker().failure_count, 1);
      assert.equal(breaker().cooldown_until, current + delay);
      const [running, failure] = queue.listPendingCoordinatorStates();
      assert.equal(failure.state.predecessor_event_id, running.event_id);
      assert.equal(failure.state.failure_scope, "system");
      assert.equal(queue.acknowledgeCoordinatorState(failure.event_id), false);
      assert.equal(queue.acknowledgeCoordinatorState(running.event_id), true);
      assert.equal(queue.acknowledgeCoordinatorState(failure.event_id), true);
      assert.equal(queue.claim("worker-b", { coordinatorFencingToken: 8, excludeTaskIds: ["A"] }), null);
      current += delay;
      const b = queue.claim("worker-b", { coordinatorFencingToken: 8, excludeTaskIds: ["A"] });
      assert.equal(b.id, "B");
      const beforeComplete = snapshot("B");
      blockOutbox();
      assert.throws(() => queue.complete("B", "worker-b", b.lease_token, { ok: true }), /fixture breaker outbox unavailable/);
      assert.deepEqual(snapshot("B"), beforeComplete);
      unblockOutbox();
      assert.equal(queue.complete("B", "worker-b", b.lease_token, { ok: true }).status, "succeeded");
      assert.equal(breaker().failure_count, 0);
      assert.equal(breaker().cooldown_until, null);
      const [nextRunning, succeeded] = queue.listPendingCoordinatorStates();
      assert.equal(succeeded.state.predecessor_event_id, nextRunning.event_id);
      assert.equal(succeeded.state.status, "succeeded");
    } finally {
      sql.close();
    }
  }, { now: () => current, systemRetryDelayMs: delay, maxSystemRetryDelayMs: delay });
});

test("queue rejects configured delays that can overflow an absolute SQLite timestamp", () => {
  const directory = mkdtempSync(join(tmpdir(), "gcan-safe-delay-"));
  try {
    for (const options of [
      { leaseMs: Number.MAX_SAFE_INTEGER },
      { retryDelayMs: Number.MAX_SAFE_INTEGER },
      { systemRetryDelayMs: Number.MAX_SAFE_INTEGER, maxSystemRetryDelayMs: Number.MAX_SAFE_INTEGER },
      { maxSystemRetryDelayMs: Number.MAX_SAFE_INTEGER },
    ]) {
      assert.throws(() => createLocalFactoryQueue({
        databasePath: join(directory, "queue.sqlite"),
        now: () => 1_800_000_000_000,
        ...options,
      }), /safe absolute timestamp range/);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("queue-wide backoff reaches the configured cap beyond eleven system failures", () => {
  let current = 1_800_000_000_000;
  withQueue((queue) => {
    queue.add({ id: "backoff-cap", title: "backoff cap", payload: {} });
    for (let count = 1; count <= 14; count++) {
      const claimed = queue.claim("worker");
      assert.equal(claimed.id, "backoff-cap");
      const failed = queue.fail(claimed.id, "worker", claimed.lease_token, "system unavailable", { scope: "system" });
      const delay = Math.min(4_000_000, 1000 * 2 ** (count - 1));
      assert.equal(failed.available_at, current + delay, "failure " + count);
      assert.equal(failed.failures, 0);
      current = failed.available_at;
    }
  }, { now: () => current, systemRetryDelayMs: 1000, maxSystemRetryDelayMs: 4_000_000 });
});


test("a previously-running unrelated task cannot clear an active queue-wide system cooldown", () => {
  let current = 1_800_000_000_000;
  const delay = 10_000;
  withQueue((queue, directory) => {
    for (const id of ["a-system-failure", "b-already-running", "c-waiting"]) {
      queue.add({ id, title: id, payload: {} });
    }

    // The public claim API intentionally allows only one running task. Seed a
    // second valid persisted lease to cover an in-flight/legacy state that can
    // still be completed after a shared dependency has tripped the breaker.
    const inFlightTask = queue.claim("worker-b", { excludeTaskIds: ["a-system-failure"] });
    assert.equal(inFlightTask.id, "b-already-running");
    const legacyDb = new DatabaseSync(join(directory, "factory.sqlite"));
    try {
      const seeded = legacyDb.prepare(`
        UPDATE factory_local_tasks
        SET status='running', attempts=1, lease_owner=?, lease_token=?,
          lease_expires_at=?, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='queued'
      `).run("worker-a", "legacy-system-failure-lease", current + 60_000, "a-system-failure");
      assert.equal(Number(seeded.changes), 1);
    } finally {
      legacyDb.close();
    }

    const failure = queue.fail(
      "a-system-failure", "worker-a", "legacy-system-failure-lease",
      "shared dependency unavailable", { scope: "system" },
    );
    assert.equal(failure.available_at, current + delay);

    // This unrelated task was already running when the global cooldown began.
    assert.equal(
      queue.complete(inFlightTask.id, "worker-b", inFlightTask.lease_token, { ok: true }).status,
      "succeeded",
    );
    assert.equal(
      queue.claim("worker-c", { excludeTaskIds: ["a-system-failure", "b-already-running"] }),
      null,
      "an unrelated in-flight success must not bypass the active global cooldown",
    );

    current += delay;
    const waiting = queue.claim("worker-c", { excludeTaskIds: ["a-system-failure", "b-already-running"] });
    assert.equal(waiting.id, "c-waiting");
  }, { now: () => current, systemRetryDelayMs: delay, maxSystemRetryDelayMs: delay });
});
