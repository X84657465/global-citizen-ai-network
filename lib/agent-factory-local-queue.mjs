import { randomUUID, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { isCanonicalIssueTimestamp } from "./agent-factory-issue-intake-reservation.mjs";
import { verifyLocalFactoryPublicationTarget, validateLocalPublicationCheckpointShape } from "./agent-factory-local-publication-contract.mjs";
import { isLocalSpoolSourceEnvelope } from "./agent-factory-local-spool-contract.mjs";

const TASK_STATUSES = new Set(["queued", "running", "retry_wait", "succeeded", "failed", "quarantined"]);
const leaseExpiryError = "Worker lease expired; recovery is bounded and does not count as a task failure.";
const supersededFenceError = "Worker coordinator fence was superseded; recovery is bounded and does not count as a task failure.";

function coordinatorRunningEventId(leaseToken) {
  const hex = createHash("sha256").update("factory-coordinator-running:" + leaseToken).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function requiredString(value, label, maxLength = 500) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new TypeError(label + " must be a non-empty string no longer than " + maxLength + " characters.");
  }
  return value.trim();
}

function parseJson(value, label) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Stored " + label + " is invalid JSON.");
  }
}

function rejectAcceptance(message) {
  const error = new Error("SQLite Trusted Acceptance Gate rejected task completion: " + message);
  error.scope = "task";
  throw error;
}

function validTapEvidence(evidence) {
  const summary = evidence?.tap_summary;
  return evidence?.exit_code === 0 &&
    Number.isSafeInteger(evidence?.passed_tests) && evidence.passed_tests > 0 &&
    summary?.valid === true &&
    summary.tests === evidence.passed_tests &&
    summary.pass === summary.tests &&
    summary.fail === 0 && summary.cancelled === 0 &&
    summary.skipped === 0 && summary.todo === 0 &&
    Array.isArray(evidence.test_files) && evidence.test_files.length > 0;
}

export function createLocalFactoryQueue({
  databasePath,
  now = () => Date.now(),
  leaseMs = 10 * 60 * 1000,
  retryDelayMs = 5_000,
  systemRetryDelayMs = 30_000,
  maxSystemRetryDelayMs = 5 * 60 * 1000,
} = {}) {
  if (typeof databasePath !== "string" || databasePath.trim().length === 0) {
    throw new TypeError("A local SQLite database path is required.");
  }
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1_000) {
    throw new TypeError("leaseMs must be an integer of at least 1000 milliseconds.");
  }
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0) {
    throw new TypeError("retryDelayMs must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(systemRetryDelayMs) || systemRetryDelayMs < 1_000) {
    throw new TypeError("systemRetryDelayMs must be an integer of at least 1000 milliseconds.");
  }
  if (!Number.isSafeInteger(maxSystemRetryDelayMs) || maxSystemRetryDelayMs < systemRetryDelayMs) {
    throw new TypeError("maxSystemRetryDelayMs must be at least systemRetryDelayMs.");
  }

  // Date.now() must fit the ECMAScript Date range. Reserve enough headroom
  // for any valid clock value so absolute deadlines remain safe SQLite numbers.
  const maxSafeDelayMs = Number.MAX_SAFE_INTEGER - 8_640_000_000_000_000;
  for (const [name, delay] of Object.entries({ leaseMs, retryDelayMs, maxSystemRetryDelayMs })) {
    if (delay > maxSafeDelayMs) {
      throw new RangeError(name + " exceeds the safe absolute timestamp range.");
    }
  }

  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS factory_local_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued','running','retry_wait','succeeded','failed','quarantined')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      failures INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
      system_failures INTEGER NOT NULL DEFAULT 0 CHECK (system_failures >= 0),
      max_failures INTEGER NOT NULL CHECK (max_failures BETWEEN 1 AND 3),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      available_at INTEGER NOT NULL,
      lease_owner TEXT,
      lease_token TEXT,
      lease_expires_at INTEGER,
      coordinator_fencing_token INTEGER CHECK (coordinator_fencing_token > 0),
      lease_expiries INTEGER NOT NULL DEFAULT 0 CHECK (lease_expiries >= 0),
      publication_attempts INTEGER NOT NULL DEFAULT 0 CHECK (publication_attempts >= 0),
      publication_last_attempted_at TEXT,
      result_json TEXT,
      last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS factory_local_tasks_ready
      ON factory_local_tasks(status, available_at, created_at);
    CREATE TABLE IF NOT EXISTS factory_local_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES factory_local_tasks(id),
      event_type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      detail_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS factory_local_events_task
      ON factory_local_events(task_id, event_id);
    CREATE TABLE IF NOT EXISTS factory_local_coordinator_outbox (
      sequence INTEGER PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL REFERENCES factory_local_tasks(id),
      state_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS factory_local_publications (
      task_id TEXT PRIMARY KEY REFERENCES factory_local_tasks(id),
      idempotency_key TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK (state IN ('prepared','branch_created','draft_pr_created')),
      repository TEXT NOT NULL,
      base_branch TEXT NOT NULL,
      base_sha TEXT NOT NULL,
      contract_sha256 TEXT NOT NULL,
      target_sha256 TEXT NOT NULL,
      branch TEXT NOT NULL,
      patch_sha256 TEXT NOT NULL,
      commit_sha TEXT,
      pull_request_number INTEGER,
      pull_request_url TEXT,
      last_attempted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS factory_local_publication_scheduler (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      next_lane TEXT NOT NULL CHECK (next_lane IN ('retry','fresh'))
    );
    INSERT OR IGNORE INTO factory_local_publication_scheduler(id,next_lane) VALUES(1,'fresh');
  `);

  transaction(() => {
    const createBreakerTable = `
      CREATE TABLE IF NOT EXISTS factory_local_system_breaker (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
        cooldown_until INTEGER DEFAULT NULL CHECK (
          cooldown_until IS NULL OR typeof(cooldown_until) = 'integer'
        ),
        last_error TEXT,
        updated_at TEXT NOT NULL
      );
    `;
    const cooldownColumn = db.prepare("PRAGMA table_info(factory_local_system_breaker)").all()
      .find((column) => column.name === "cooldown_until");
    const breakerSchema = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='factory_local_system_breaker'"
    ).get()?.sql ?? "";
    if (cooldownColumn?.notnull || /cooldown_until\s*>=\s*0/i.test(breakerSchema)) {
      // The old zero sentinel is idle only after initialization or a reset.
      db.exec("ALTER TABLE factory_local_system_breaker RENAME TO factory_local_system_breaker_legacy");
      db.exec(createBreakerTable);
      db.exec(`
        INSERT INTO factory_local_system_breaker (id, failure_count, cooldown_until, last_error, updated_at)
        SELECT id, failure_count,
          CASE WHEN failure_count = 0 AND cooldown_until = 0 THEN NULL ELSE cooldown_until END,
          last_error, updated_at
        FROM factory_local_system_breaker_legacy;
        DROP TABLE factory_local_system_breaker_legacy;
      `);
    } else if (!cooldownColumn) {
      db.exec(createBreakerTable);
    }
    db.exec(`
      INSERT OR IGNORE INTO factory_local_system_breaker (id, failure_count, cooldown_until, last_error, updated_at)
      VALUES (1, 0, NULL, NULL, CURRENT_TIMESTAMP)
    `);

    const publicationColumns = new Set(db.prepare("PRAGMA table_info(factory_local_publications)").all().map((column) => column.name));
    if (!publicationColumns.has("last_attempted_at")) {
      db.exec("ALTER TABLE factory_local_publications ADD COLUMN last_attempted_at TEXT");
    }

    const existingColumns = new Set(db.prepare("PRAGMA table_info(factory_local_tasks)").all().map((column) => column.name));
    if (!existingColumns.has("system_failures")) db.exec("ALTER TABLE factory_local_tasks ADD COLUMN system_failures INTEGER NOT NULL DEFAULT 0");
    if (!existingColumns.has("lease_token")) db.exec("ALTER TABLE factory_local_tasks ADD COLUMN lease_token TEXT");
    if (!existingColumns.has("lease_expiries")) db.exec("ALTER TABLE factory_local_tasks ADD COLUMN lease_expiries INTEGER NOT NULL DEFAULT 0");
    if (!existingColumns.has("coordinator_fencing_token")) db.exec("ALTER TABLE factory_local_tasks ADD COLUMN coordinator_fencing_token INTEGER CHECK (coordinator_fencing_token > 0)");
    if (!existingColumns.has("publication_attempts")) db.exec("ALTER TABLE factory_local_tasks ADD COLUMN publication_attempts INTEGER NOT NULL DEFAULT 0 CHECK (publication_attempts >= 0)");
    if (!existingColumns.has("publication_last_attempted_at")) db.exec("ALTER TABLE factory_local_tasks ADD COLUMN publication_last_attempted_at TEXT");
  });

  const timestamp = () => new Date(now()).toISOString();
  const recordEvent = db.prepare(
    "INSERT INTO factory_local_events(task_id,event_type,occurred_at,detail_json) VALUES(?,?,?,?)",
  );

  function event(taskId, type, detail = {}) {
    recordEvent.run(taskId, type, timestamp(), JSON.stringify(detail));
  }

  function mapTask(row, { includeLeaseToken = false } = {}) {
    if (!row) return null;
    if (!TASK_STATUSES.has(row.status)) throw new Error("SQLite contains an unsupported task status.");
    return {
      id: row.id,
      title: row.title,
      payload: parseJson(row.payload_json, "task payload"),
      status: row.status,
      attempts: row.attempts,
      failures: row.failures,
      system_failures: row.system_failures,
      max_failures: row.max_failures,
      created_at: row.created_at,
      updated_at: row.updated_at,
      available_at: row.available_at,
      lease_owner: row.lease_owner,
      lease_token: includeLeaseToken ? row.lease_token : null,
      lease_expires_at: row.lease_expires_at,
      lease_expiries: row.lease_expiries,
      result: row.result_json === null ? null : parseJson(row.result_json, "task result"),
      last_error: row.last_error,
    };
  }

  function transaction(operation) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* preserve the original failure */ }
      throw error;
    }
  }

  function insertQueuedTask(taskId, taskTitle, payload, maxFailures, created) {
    db.prepare(`
      INSERT INTO factory_local_tasks
        (id,title,payload_json,status,attempts,failures,max_failures,created_at,updated_at,available_at)
      VALUES(?,?,?,'queued',0,0,?,?,?,?)
    `).run(taskId, taskTitle, JSON.stringify(payload), maxFailures, created, created, now());
  }

  function add({ id = randomUUID(), title, payload, maxFailures = 3 } = {}) {
    const taskId = requiredString(id, "Task id", 128);
    const taskTitle = requiredString(title, "Task title", 300);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new TypeError("Task payload must be a JSON object.");
    }
    if (!Number.isSafeInteger(maxFailures) || maxFailures < 1 || maxFailures > 3) {
      throw new TypeError("maxFailures must be an integer from 1 to 3.");
    }
    const created = timestamp();
    transaction(() => {
      insertQueuedTask(taskId, taskTitle, payload, maxFailures, created);
      event(taskId, "task_queued", {
        title: taskTitle,
        trusted_oracle_contract_sha256: payload.trusted_oracle_contract?.contract_sha256 ?? null,
      });
    });
    return get(taskId);
  }

  function addFromSource({ id, title, payload, sourceEnvelope, maxFailures = 3 } = {}) {
    const taskId = requiredString(id, "Task id", 128);
    const taskTitle = requiredString(title, "Task title", 300);
    if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
        !sourceEnvelope || typeof sourceEnvelope !== "object" || Array.isArray(sourceEnvelope)) {
      throw new TypeError("A task payload and trusted source envelope are required.");
    }
    if (sourceEnvelope.schema_version !== 1 ||
        sourceEnvelope.kind !== "github-issue-source" ||
        typeof sourceEnvelope.repository !== "string" ||
        !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(sourceEnvelope.repository) ||
        !Number.isSafeInteger(sourceEnvelope.issue_number) || sourceEnvelope.issue_number < 1 ||
        taskId !== "github-issue-" + sourceEnvelope.issue_number ||
        sourceEnvelope.canonical_url !== "https://github.com/" + sourceEnvelope.repository + "/issues/" + sourceEnvelope.issue_number ||
        !isCanonicalIssueTimestamp(sourceEnvelope.updated_at) ||
        !Number.isSafeInteger(sourceEnvelope.source_state_version) || sourceEnvelope.source_state_version < 0 ||
        !/^[a-f0-9]{64}$/.test(sourceEnvelope.stable_dedupe_key ?? "") ||
        sourceEnvelope.stable_dedupe_key !== createHash("sha256")
          .update(sourceEnvelope.repository.toLowerCase() + "#" + sourceEnvelope.issue_number).digest("hex") ||
        typeof sourceEnvelope.issue_body_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sourceEnvelope.issue_body_sha256) ||
        payload.schema_version !== 1 || payload.kind !== "local-agent-task" || payload.task_id !== taskId ||
        !isDeepStrictEqual(payload.source_envelope, sourceEnvelope)) {
      throw new TypeError("GitHub source envelope is malformed or detached from the queued payload.");
    }
    if (!Number.isSafeInteger(maxFailures) || maxFailures < 1 || maxFailures > 3) {
      throw new TypeError("maxFailures must be an integer from 1 to 3.");
    }
    const created = timestamp();
    return transaction(() => {
      const existing = db.prepare("SELECT * FROM factory_local_tasks WHERE id=?").get(taskId);
      if (existing) {
        const previous = parseJson(existing.payload_json, "task payload");
        const priorSource = previous?.source_envelope;
        if (priorSource?.stable_dedupe_key !== sourceEnvelope.stable_dedupe_key ||
            priorSource?.updated_at !== sourceEnvelope.updated_at ||
            priorSource?.issue_body_sha256 !== sourceEnvelope.issue_body_sha256) {
          throw new Error("GitHub Issue source changed after prior intake; explicit reconciliation is required before re-intake.");
        }
        // A later shared state observation is not a new task revision. All other
        // fields, including the Oracle and publication target, must stay immutable.
        const comparablePayload = { ...payload, source_envelope: { ...sourceEnvelope,
          source_state_version: priorSource.source_state_version } };
        if (existing.title !== taskTitle || existing.max_failures !== maxFailures ||
            !isDeepStrictEqual(previous, comparablePayload)) {
          throw new Error("GitHub Issue replay changed the immutable task contract; explicit reconciliation is required.");
        }
        return { created: false, task: mapTask(existing) };
      }
      insertQueuedTask(taskId, taskTitle, payload, maxFailures, created);
      event(taskId, "task_queued_from_github_issue", {
        source_dedupe_key: sourceEnvelope.stable_dedupe_key,
        issue_number: sourceEnvelope.issue_number,
        source_state_version: sourceEnvelope.source_state_version,
        issue_updated_at: sourceEnvelope.updated_at,
      });
      return { created: true, task: get(taskId) };
    });
  }

  function addFromSpool({ id, title, payload, sourceEnvelope, maxFailures = 3 } = {}) {
    const taskId = requiredString(id, "Task id", 128);
    const taskTitle = requiredString(title, "Task title", 300);
    if (!isLocalSpoolSourceEnvelope(sourceEnvelope, id) ||
        !payload || typeof payload !== "object" || Array.isArray(payload) ||
        !isDeepStrictEqual(payload.source_envelope, sourceEnvelope)) {
      throw new TypeError("Local spool source envelope is malformed or detached from the queued payload.");
    }
    if (!Number.isSafeInteger(maxFailures) || maxFailures < 1 || maxFailures > 3) {
      throw new TypeError("maxFailures must be an integer from 1 to 3.");
    }
    const created = timestamp();
    return transaction(() => {
      const existing = get(taskId);
      if (existing) {
        if (!isDeepStrictEqual(existing.payload?.source_envelope, sourceEnvelope)) {
          throw new Error("Local spool source conflicts with an existing task; explicit reconciliation is required before re-intake.");
        }
        return { created: false, task: existing };
      }
      insertQueuedTask(taskId, taskTitle, payload, maxFailures, created);
      event(taskId, "task_queued_from_local_spool", {
        key: sourceEnvelope.key,
        manifest_sha256: sourceEnvelope.manifest_sha256,
      });
      return { created: true, task: get(taskId) };
    });
  }

  function recoverStaleRows(current, coordinatorFencingToken = null) {
    const stale = db.prepare(`
      SELECT id, attempts, failures, max_failures, lease_expiries, lease_owner, lease_token,
             lease_expires_at, coordinator_fencing_token
      FROM factory_local_tasks
      WHERE status='running' AND (lease_expires_at <= ? OR coordinator_fencing_token < ?)
    `).all(current, coordinatorFencingToken);
    for (const row of stale) {
      const leaseExpiries = row.lease_expiries + 1;
      const quarantined = leaseExpiries >= row.max_failures;
      const expired = row.lease_expires_at !== null && row.lease_expires_at <= current;
      const recoveryError = expired ? leaseExpiryError : supersededFenceError;
      db.prepare(`
        UPDATE factory_local_tasks
        SET status=?, lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL,
            coordinator_fencing_token=NULL, lease_expiries=?, available_at=?, updated_at=?, last_error=?
        WHERE id=?
      `).run(
        quarantined ? "quarantined" : "queued",
        leaseExpiries,
        current,
        timestamp(),
        recoveryError,
        row.id,
      );
      event(row.id, quarantined ? "task_quarantined_after_expired_lease" : "task_lease_recovered", {
        failure_count: row.failures,
        lease_expiries: leaseExpiries,
        max_lease_expiries: row.max_failures,
      });
      if (row.coordinator_fencing_token !== null) {
        stageCoordinatorState(row, row.lease_owner, "failed", {
          failure_scope: "system",
          error: recoveryError,
          next_status: quarantined ? "quarantined" : "queued",
        }, { predecessor: coordinatorRunningEventId(row.lease_token) });
      }
    }
    return stale.length;
  }

  function recoverExpiredLeases() {
    return transaction(() => {
      // Sample time only after BEGIN IMMEDIATE succeeds. Sampling before lock
      // acquisition can miss leases that expire while this connection waits.
      const current = now();
      return recoverStaleRows(current);
    });
  }

  function renewLease(taskId, workerId, leaseToken, { coordinatorFencingToken = null } = {}) {
    const id = requiredString(taskId, "Task id", 128);
    const owner = requiredString(workerId, "Worker id", 128);
    const token = requiredString(leaseToken, "Lease token", 128);
    if (coordinatorFencingToken !== null &&
        (!Number.isSafeInteger(coordinatorFencingToken) || coordinatorFencingToken < 1)) {
      throw new TypeError("coordinatorFencingToken must be a positive safe integer.");
    }
    return transaction(() => {
      const current = now();
      const result = db.prepare(`
        UPDATE factory_local_tasks SET lease_expires_at=MAX(lease_expires_at, ?), updated_at=?
        WHERE id=? AND status='running' AND lease_owner=? AND lease_token=?
          AND lease_expires_at > ? AND coordinator_fencing_token IS ?
      `).run(current + leaseMs, timestamp(), id, owner, token, current, coordinatorFencingToken);
      return Number(result.changes) === 1;
    });
  }

  function claim(workerId, { excludeTaskIds = [], coordinatorFencingToken = null } = {}) {
    const owner = requiredString(workerId, "Worker id", 128);
    if (!Array.isArray(excludeTaskIds) || excludeTaskIds.length > 100 ||
        excludeTaskIds.some((id) => typeof id !== "string" || id.length === 0 || id.length > 128)) {
      throw new TypeError("excludeTaskIds must be an array of at most 100 valid task IDs.");
    }
    if (coordinatorFencingToken !== null && (!Number.isSafeInteger(coordinatorFencingToken) || coordinatorFencingToken < 1)) {
      throw new TypeError("coordinatorFencingToken must be a positive safe integer.");
    }
    const excludedIds = [...new Set(excludeTaskIds)];
    const exclusionSql = excludedIds.length > 0
      ? " AND id NOT IN (" + excludedIds.map(() => "?").join(",") + ")"
      : "";
    return transaction(() => {
      // A write-lock wait must not consume the newly granted worker lease.
      const current = now();
      // A verified coordinator lease supersedes any lower fence from that scope.
      recoverStaleRows(current, coordinatorFencingToken);
      const breaker = db.prepare(
        "SELECT cooldown_until FROM factory_local_system_breaker WHERE id=1"
      ).get();
      // The queue-wide breaker is checked inside the same BEGIN IMMEDIATE
      // transaction as lease recovery and task selection. Every process sees
      // the same durable cooldown and cannot claim around it.
      if (breaker && breaker.cooldown_until !== null && breaker.cooldown_until > current) return null;
      const row = db.prepare(`
        SELECT id FROM factory_local_tasks
        WHERE status IN ('queued','retry_wait') AND available_at <= ?
          AND NOT EXISTS (SELECT 1 FROM factory_local_coordinator_outbox)
          AND NOT EXISTS (SELECT 1 FROM factory_local_tasks WHERE status='running')
          AND (? IS NOT NULL OR (
            id NOT GLOB 'github-issue-*'
            AND COALESCE(json_extract(payload_json, '$.source_envelope.kind'), '') <> 'github-issue-source'
          ))${exclusionSql}
        ORDER BY created_at ASC, id ASC LIMIT 1
      `).get(current, coordinatorFencingToken, ...excludedIds);
      if (!row) return null;
      const expires = current + leaseMs;
      const leaseToken = randomUUID();
      const update = db.prepare(`
        UPDATE factory_local_tasks SET status='running', attempts=attempts+1,
          lease_owner=?, lease_token=?, lease_expires_at=?, coordinator_fencing_token=?, updated_at=?
        WHERE id=? AND status IN ('queued','retry_wait') AND available_at <= ?
      `).run(owner, leaseToken, expires, coordinatorFencingToken, timestamp(), row.id, current);
      if (Number(update.changes) !== 1) return null;
      event(row.id, "task_claimed", { worker_id: owner, lease_expires_at: expires });
      const task = mapTask(db.prepare("SELECT * FROM factory_local_tasks WHERE id=?").get(row.id), { includeLeaseToken: true });
      if (coordinatorFencingToken !== null) {
        stageCoordinatorState(task, owner, "running", {
          source_issue_number: task.payload?.source_envelope?.issue_number ?? null,
          started_fencing_token: coordinatorFencingToken,
        }, { eventId: coordinatorRunningEventId(leaseToken) });
      }
      return task;
    });
  }

  function stageCoordinatorState(task, workerId, status, detail, { eventId = randomUUID(), predecessor } = {}) {
    const state = { task_id: task.id, status, attempts: task.attempts, worker_id: workerId, ...detail };
    if (predecessor !== undefined) state.predecessor_event_id = predecessor;
    db.prepare("INSERT INTO factory_local_coordinator_outbox(event_id,task_id,state_json) VALUES(?,?,?)")
      .run(eventId, task.id, JSON.stringify(state));
  }

  function listPendingCoordinatorStates({ limit = 25 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("Coordinator outbox limit must be from 1 to 100.");
    }
    return db.prepare("SELECT event_id,state_json FROM factory_local_coordinator_outbox ORDER BY sequence LIMIT ?")
      .all(limit).map((row) => ({ event_id: row.event_id, state: parseJson(row.state_json, "coordinator state") }));
  }

  function acknowledgeCoordinatorState(eventId) {
    return transaction(() => {
      // Never discard a successor while its predecessor remains durable.
      const pending = db.prepare(`DELETE FROM factory_local_coordinator_outbox
        WHERE event_id=? AND sequence=(SELECT MIN(sequence) FROM factory_local_coordinator_outbox)
        RETURNING task_id`)
        .get(eventId);
      if (pending) event(pending.task_id, "coordinator_state_delivered", { coordinator_event_id: eventId });
      return Boolean(pending);
    });
  }

  function complete(taskId, workerId, leaseToken, result) {
    const id = requiredString(taskId, "Task id", 128);
    const owner = requiredString(workerId, "Worker id", 128);
    const token = requiredString(leaseToken, "Lease token", 128);
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new TypeError("Task result must be a JSON object.");
    }
    return transaction(() => {
      const current = db.prepare(`
        SELECT payload_json, coordinator_fencing_token FROM factory_local_tasks
        WHERE id=? AND status='running' AND lease_owner=? AND lease_token=? AND lease_expires_at > ?
      `).get(id, owner, token, now());
      if (!current) throw new Error("Task lease is not owned by this worker.");
      const payload = parseJson(current.payload_json, "task payload");
      let acceptanceDigest = null;
      if (payload.kind === "local-agent-task") {
        const contract = payload.trusted_oracle_contract;
        const oracleEvidence = result.acceptance_evidence;
        const trusted = result.trusted_oracle;
        const generatedEvidence = result.scratch_evidence?.sandbox_evidence;
        const expectedOracleFiles = Array.isArray(contract?.files)
          ? contract.files.map((file) => file.path).sort()
          : [];
        const actualOracleFiles = Array.isArray(oracleEvidence?.test_files)
          ? [...oracleEvidence.test_files].sort()
          : [];
        const patchArtifact = result.patch_artifact;
        const patchFiles = Array.isArray(patchArtifact?.patch?.files) ? patchArtifact.patch.files : [];
        const patchedEvidence = Array.isArray(result.scratch_evidence?.patched_files)
          ? result.scratch_evidence.patched_files
          : [];
        const allowedPaths = new Set(Array.isArray(payload.task?.allowed_paths) ? payload.task.allowed_paths : []);
        const seenPaths = new Set();
        const canonicalPatchEvidence = [];
        let patchBytes = 0;
        let patchIntegrityValid = patchArtifact?.status === "VALIDATED_PATCH" &&
          patchArtifact.patch?.schema_version === 1 && patchFiles.length > 0 &&
          patchFiles.length === patchedEvidence.length;
        for (const file of patchFiles) {
          if (!file || typeof file.path !== "string" || !allowedPaths.has(file.path) ||
              !["add", "modify"].includes(file.operation) || typeof file.content !== "string" ||
              seenPaths.has(file.path.toLowerCase())) {
            patchIntegrityValid = false;
            break;
          }
          seenPaths.add(file.path.toLowerCase());
          const bytes = Buffer.byteLength(file.content, "utf8");
          const sha256 = createHash("sha256").update(file.content, "utf8").digest("hex");
          patchBytes += bytes;
          canonicalPatchEvidence.push({ path: file.path, operation: file.operation, bytes, sha256 });
        }
        const suppliedPatchEvidence = patchedEvidence
          .map((file) => ({
            path: file?.path,
            operation: file?.operation,
            bytes: file?.bytes,
            sha256: file?.sha256,
          }))
          .sort((a, b) => String(a.path).localeCompare(String(b.path)));
        const expectedPatchEvidence = [...canonicalPatchEvidence]
          .sort((a, b) => a.path.localeCompare(b.path));
        if (patchBytes > 256 * 1024 ||
            JSON.stringify(suppliedPatchEvidence) !== JSON.stringify(expectedPatchEvidence)) {
          patchIntegrityValid = false;
        }
        const expectedGeneratedFiles = patchFiles
          .filter((file) => typeof file?.path === "string" &&
            file.path.startsWith("tests/") && file.path.endsWith(".test.mjs"))
          .map((file) => file.path).sort();
        const actualGeneratedFiles = Array.isArray(generatedEvidence?.test_files)
          ? [...generatedEvidence.test_files].sort()
          : [];
        const generatedFilesMatch = expectedGeneratedFiles.length > 0 &&
          JSON.stringify(expectedGeneratedFiles) === JSON.stringify(actualGeneratedFiles);
        const oracleFilesMatch = expectedOracleFiles.length > 0 &&
          JSON.stringify(expectedOracleFiles) === JSON.stringify(actualOracleFiles);
        let publicationTargetValid = false;
        try {
          verifyLocalFactoryPublicationTarget(payload.publication_target, { taskId: id, contract });
          publicationTargetValid = true;
        } catch {
          publicationTargetValid = false;
        }
        if (payload.task_id !== id || contract?.task_id !== id ||
            typeof contract.contract_sha256 !== "string" ||
            result.outcome !== "accepted" || result.acceptance_status !== "ACCEPTED" ||
            result.generated_code_executed !== true ||
            result.scratch_evidence?.generated_code_executed !== true ||
            result.scratch_evidence?.repository_files_modified !== false ||
            result.scratch_evidence?.status !== "SANDBOX_TESTS_PASSED" ||
            trusted?.valid !== true || trusted.task_id !== id ||
            trusted.base_sha !== contract.base_sha ||
            trusted.contract_sha256 !== contract.contract_sha256 ||
            oracleEvidence?.valid !== true || oracleEvidence.task_id !== id ||
            oracleEvidence.base_sha !== contract.base_sha ||
            oracleEvidence.contract_sha256 !== contract.contract_sha256 ||
            !validTapEvidence(oracleEvidence) || !oracleFilesMatch ||
            !validTapEvidence(generatedEvidence) || !generatedFilesMatch ||
            !patchIntegrityValid || !publicationTargetValid) {
          rejectAcceptance("the task ID, exact patch/scratch digests, publication target, separate generated-test evidence, and independent Oracle evidence must all match and pass.");
        }
        acceptanceDigest = contract.contract_sha256;
      }
      const update = db.prepare(`
        UPDATE factory_local_tasks SET status='succeeded', result_json=?, updated_at=?,
          lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL, coordinator_fencing_token=NULL, last_error=NULL
        WHERE id=? AND status='running' AND lease_owner=? AND lease_token=? AND lease_expires_at > ?
      `).run(JSON.stringify(result), timestamp(), id, owner, token, now());
      if (Number(update.changes) !== 1) throw new Error("Task lease is not owned by this worker.");
      // A successfully completed task is the recovery signal that resets the
      // queue-wide system breaker. Keep the reset in the task transaction.
      db.prepare(`
        UPDATE factory_local_system_breaker
        SET failure_count=0, cooldown_until=NULL, last_error=NULL, updated_at=?
        WHERE id=1 AND (cooldown_until IS NULL OR cooldown_until <= ?)
      `).run(timestamp(), now());
      event(id, "task_succeeded", {
        result_keys: Object.keys(result).sort(),
        acceptance_status: result.acceptance_status ?? null,
        trusted_oracle_contract_sha256: acceptanceDigest,
      });
      const completed = get(id);
      if (current.coordinator_fencing_token !== null) {
        stageCoordinatorState(completed, owner, "succeeded", {
          acceptance_status: result.acceptance_status ?? null,
          outcome: result.outcome ?? null,
        }, { predecessor: coordinatorRunningEventId(token) });
      }
      return completed;
    });
  }

  function fail(taskId, workerId, leaseToken, error, { scope = "task" } = {}) {
    const id = requiredString(taskId, "Task id", 128);
    const owner = requiredString(workerId, "Worker id", 128);
    const token = requiredString(leaseToken, "Lease token", 128);
    const summary = requiredString(String(error ?? "Unspecified failure"), "Failure summary", 1200);
    if (scope !== "task" && scope !== "system") throw new TypeError("Failure scope must be task or system.");
    return transaction(() => {
      const current = db.prepare(
        "SELECT failures,system_failures,max_failures,coordinator_fencing_token FROM factory_local_tasks WHERE id=? AND status='running' AND lease_owner=? AND lease_token=? AND lease_expires_at > ?",
      ).get(id, owner, token, now());
      if (!current) throw new Error("Task lease is not owned by this worker.");
      const failures = current.failures + (scope === "task" ? 1 : 0);
      const systemFailures = current.system_failures + (scope === "system" ? 1 : 0);
      const status = scope === "system" ? "queued" :
        failures >= current.max_failures ? "quarantined" : "retry_wait";
      const failureAt = now();
      const breaker = scope === "system"
        ? db.prepare("SELECT failure_count FROM factory_local_system_breaker WHERE id=1").get()
        : null;
      const globalSystemFailures = scope === "system" ? (breaker?.failure_count ?? 0) + 1 : 0;
      const systemDelayMs = scope === "system"
        ? Math.min(
          maxSystemRetryDelayMs,
          systemRetryDelayMs * (2 ** Math.min(globalSystemFailures - 1, 53)),
        )
        : 0;
      const nextAvailableAt = failureAt + (scope === "system"
        ? systemDelayMs
        : status === "retry_wait" ? retryDelayMs : 0);
      const update = db.prepare(`
        UPDATE factory_local_tasks SET status=?, failures=?, system_failures=?, available_at=?, updated_at=?,
          lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL, coordinator_fencing_token=NULL, last_error=?
        WHERE id=? AND status='running' AND lease_owner=? AND lease_token=? AND lease_expires_at > ?
      `).run(
        status,
        failures,
        systemFailures,
        nextAvailableAt,
        timestamp(),
        summary,
        id,
        owner,
        token,
        now(),
      );
      if (Number(update.changes) !== 1) throw new Error("Task lease is not owned by this worker.");
      if (scope === "system") {
        db.prepare(`
          UPDATE factory_local_system_breaker
          SET failure_count=?, cooldown_until=?, last_error=?, updated_at=?
          WHERE id=1
        `).run(globalSystemFailures, nextAvailableAt, summary, timestamp());
      }
      event(id, scope === "system" ? "system_failure_released" : "task_failure_recorded", {
        scope, failures, system_failures: systemFailures,
        retry_delay_ms: scope === "system" ? systemDelayMs : status === "retry_wait" ? retryDelayMs : 0,
        next_status: status, error: summary,
      });
      const failed = get(id);
      if (current.coordinator_fencing_token !== null) {
        stageCoordinatorState(failed, owner, "failed", { failure_scope: scope, error: summary, next_status: failed.status }, {
          predecessor: coordinatorRunningEventId(token),
        });
      }
      return failed;
    });
  }

  function get(taskId) {
    const id = requiredString(taskId, "Task id", 128);
    return mapTask(db.prepare("SELECT * FROM factory_local_tasks WHERE id=?").get(id));
  }

  function listPendingPublications({ limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError("Pending publication limit must be from 1 to 500.");
    }
    return transaction(() => {
      // Sort only task identities and the ordering columns SQLite needs. Full
      // accepted patch/evidence rows can force a disk-backed sort on Windows.
      const eligible = `
        SELECT t.id
        FROM factory_local_tasks AS t
        LEFT JOIN factory_local_publications AS p ON p.task_id = t.id
        WHERE t.status = 'succeeded'
          AND json_extract(t.payload_json, '$.kind') = 'local-agent-task'
          AND json_extract(t.result_json, '$.acceptance_status') = 'ACCEPTED'
          AND (p.state IS NULL OR p.state <> 'draft_pr_created')
      `;
      let rows;
      if (limit === 1) {
        // A one-slot batch cannot reserve capacity for both lanes. Persist a
        // lane cursor so retries and fresh arrivals alternate when both exist.
        // BEGIN IMMEDIATE makes cursor selection/update atomic across processes.
        const retryRow = db.prepare(eligible + `
          AND t.publication_attempts > 0
          ORDER BY COALESCE(t.publication_last_attempted_at, ''), t.created_at, t.id
          LIMIT 1
        `).get();
        const freshRow = db.prepare(eligible + `
          AND t.publication_attempts = 0
          ORDER BY t.created_at, t.id
          LIMIT 1
        `).get();
        let selectedLane = null;
        if (retryRow && freshRow) {
          selectedLane = db.prepare(
            "SELECT next_lane FROM factory_local_publication_scheduler WHERE id=1"
          ).get().next_lane;
          db.prepare(
            "UPDATE factory_local_publication_scheduler SET next_lane=? WHERE id=1"
          ).run(selectedLane === "retry" ? "fresh" : "retry");
        } else if (retryRow) {
          selectedLane = "retry";
        } else if (freshRow) {
          selectedLane = "fresh";
        }
        const selectedRow = selectedLane === "retry" ? retryRow : freshRow;
        rows = selectedRow ? [selectedRow] : [];
      } else {
        // Reserve 20% of multi-item batches for retries while preserving fresh
        // capacity; the single-item boundary is handled by the durable cursor.
        const retryLimit = Math.max(1, Math.floor(limit / 5));
        const retryRows = db.prepare(eligible + `
          AND t.publication_attempts > 0
          ORDER BY COALESCE(t.publication_last_attempted_at, ''), t.created_at, t.id
          LIMIT ?
        `).all(retryLimit);
        const freshRows = db.prepare(eligible + `
          AND t.publication_attempts = 0
          ORDER BY t.created_at, t.id
          LIMIT ?
        `).all(Math.max(0, limit - retryRows.length));
        rows = [...retryRows, ...freshRows];
      }
      if (rows.length < limit) {
        const selectedIds = new Set(rows.map((row) => row.id));
        const fillRows = db.prepare(eligible + `
          ORDER BY t.publication_attempts ASC,
            COALESCE(t.publication_last_attempted_at, ''), t.created_at, t.id
          LIMIT ?
        `).all(limit);
        for (const row of fillRows) {
          if (selectedIds.has(row.id)) continue;
          rows.push(row);
          selectedIds.add(row.id);
          if (rows.length >= limit) break;
        }
      }
      // Snapshot the chosen records before attempt counters are incremented.
      const readSelected = db.prepare("SELECT * FROM factory_local_tasks WHERE id=?");
      const selectedTasks = rows.map(({ id }) => mapTask(readSelected.get(id)));
      let attemptAt = Date.now();
      const markTaskAttempted = db.prepare(
        "UPDATE factory_local_tasks SET publication_attempts=publication_attempts+1, publication_last_attempted_at=? WHERE id=?"
      );
      const markPublicationAttempted = db.prepare(
        "UPDATE factory_local_publications SET last_attempted_at=? WHERE task_id=?"
      );
      for (const row of rows) {
        const attemptedAt = new Date(attemptAt++).toISOString();
        markTaskAttempted.run(attemptedAt, row.id);
        markPublicationAttempted.run(new Date(attemptAt++).toISOString(), row.id);
      }
      return selectedTasks;
    });
  }

  function getSystemBreaker() {
    const row = db.prepare(
      "SELECT failure_count,cooldown_until,last_error,updated_at FROM factory_local_system_breaker WHERE id=1"
    ).get();
    if (!row) return null;
    const current = now();
    return {
      failure_count: row.failure_count,
      cooldown_until: row.cooldown_until,
      cooldown_active: row.cooldown_until !== null && row.cooldown_until > current,
      last_error: row.last_error,
      updated_at: row.updated_at,
    };
  }

  function list({ status, limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError("Task list limit must be from 1 to 500.");
    }
    if (status !== undefined && !TASK_STATUSES.has(status)) throw new TypeError("Unsupported task status.");
    const rows = status
      ? db.prepare("SELECT * FROM factory_local_tasks WHERE status=? ORDER BY created_at,id LIMIT ?").all(status, limit)
      : db.prepare("SELECT * FROM factory_local_tasks ORDER BY created_at,id LIMIT ?").all(limit);
    return rows.map(mapTask);
  }

  function events(taskId) {
    const id = requiredString(taskId, "Task id", 128);
    return db.prepare(
      "SELECT event_id,task_id,event_type,occurred_at,detail_json FROM factory_local_events WHERE task_id=? ORDER BY event_id",
    ).all(id).map((row) => ({
      event_id: row.event_id,
      task_id: row.task_id,
      event_type: row.event_type,
      occurred_at: row.occurred_at,
      detail: parseJson(row.detail_json, "event detail"),
    }));
  }

  function mapPublication(row) {
    if (!row) return null;
    return {
      task_id: row.task_id,
      idempotency_key: row.idempotency_key,
      state: row.state,
      repository: row.repository,
      base_branch: row.base_branch,
      base_sha: row.base_sha,
      contract_sha256: row.contract_sha256,
      target_sha256: row.target_sha256,
      branch: row.branch,
      patch_sha256: row.patch_sha256,
      commit_sha: row.commit_sha,
      pull_request_number: row.pull_request_number,
      pull_request_url: row.pull_request_url,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  function getPublication(taskId) {
    const id = requiredString(taskId, "Task id", 128);
    return mapPublication(db.prepare("SELECT * FROM factory_local_publications WHERE task_id=?").get(id));
  }

  function recordPublication(taskId, input) {
    const id = requiredString(taskId, "Task id", 128);
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("Publication state must be an object.");
    }
    const idempotencyKey = requiredString(input.idempotency_key, "Publication idempotency key", 128);
    const repository = requiredString(input.repository, "Publication repository", 200);
    const baseBranch = requiredString(input.base_branch, "Publication base branch", 200);
    const baseSha = requiredString(input.base_sha, "Publication base SHA", 40);
    const contractSha = requiredString(input.contract_sha256, "Publication contract SHA-256", 64);
    const targetSha = requiredString(input.target_sha256, "Publication target SHA-256", 64);
    const branch = requiredString(input.branch, "Publication branch", 240);
    const patchSha = requiredString(input.patch_sha256, "Publication patch SHA-256", 64);
    const state = input.state;
    const rank = { prepared: 1, branch_created: 2, draft_pr_created: 3 };
    if (typeof state !== "string" || !Object.hasOwn(rank, state)) throw new TypeError("Unsupported local publication state.");
    if (!/^[a-f0-9]{64}$/.test(idempotencyKey) ||
        !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
        !/^[a-f0-9]{40}$/i.test(baseSha) ||
        !/^[a-f0-9]{64}$/.test(contractSha) ||
        !/^[a-f0-9]{64}$/.test(targetSha) ||
        !/^[a-f0-9]{64}$/.test(patchSha) ||
        !/^[A-Za-z0-9_.\/-]+$/.test(branch) || branch.includes("..") || branch.includes("//")) {
      throw new TypeError("Local publication identity fields are invalid.");
    }
    const { commitSha, pullNumber, pullUrl } = validateLocalPublicationCheckpointShape(input, repository);
    return transaction(() => {
      const task = db.prepare("SELECT status,payload_json,result_json FROM factory_local_tasks WHERE id=?").get(id);
      if (!task || task.status !== "succeeded" || !task.result_json) {
        throw new Error("Only a succeeded task can be published.");
      }
      const payload = parseJson(task.payload_json, "task payload");
      const result = parseJson(task.result_json, "task result");
      const target = payload.publication_target;
      const contract = payload.trusted_oracle_contract;
      verifyLocalFactoryPublicationTarget(target, { taskId: id, contract });
      if (result.acceptance_status !== "ACCEPTED" ||
          repository !== target.repository || baseBranch !== target.base_branch ||
          baseSha !== target.base_sha || contractSha !== target.contract_sha256 ||
          targetSha !== target.target_sha256) {
        throw new Error("Publication identity does not match the accepted task's immutable intake target.");
      }

      const existing = db.prepare("SELECT * FROM factory_local_publications WHERE task_id=?").get(id);
      if (existing) {
        const immutableMatches =
          existing.idempotency_key === idempotencyKey &&
          existing.repository === repository &&
          existing.base_branch === baseBranch &&
          existing.base_sha === baseSha &&
          existing.contract_sha256 === contractSha &&
          existing.target_sha256 === targetSha &&
          existing.branch === branch &&
          existing.patch_sha256 === patchSha;
        if (!immutableMatches) throw new Error("Publication replay changed its immutable task/base/patch identity.");
        if (existing.commit_sha && commitSha && existing.commit_sha !== commitSha) {
          throw new Error("Publication replay returned a different commit for the same deterministic branch.");
        }
        if (existing.pull_request_number && pullNumber && existing.pull_request_number !== pullNumber) {
          throw new Error("Publication replay returned a different pull request for the same task.");
        }
        if (existing.pull_request_url && pullUrl && existing.pull_request_url !== pullUrl) {
          throw new Error("Publication replay returned a different pull request URL for the same task.");
        }
        if (rank[state] <= rank[existing.state]) return mapPublication(existing);
      }

      const createdAt = existing?.created_at ?? timestamp();
      const updatedAt = timestamp();
      db.prepare(`
        INSERT INTO factory_local_publications
          (task_id,idempotency_key,state,repository,base_branch,base_sha,contract_sha256,target_sha256,
           branch,patch_sha256,commit_sha,pull_request_number,pull_request_url,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(task_id) DO UPDATE SET
          state=excluded.state,commit_sha=COALESCE(excluded.commit_sha,factory_local_publications.commit_sha),
          pull_request_number=COALESCE(excluded.pull_request_number,factory_local_publications.pull_request_number),
          pull_request_url=COALESCE(excluded.pull_request_url,factory_local_publications.pull_request_url),
          updated_at=excluded.updated_at
      `).run(
        id,idempotencyKey,state,repository,baseBranch,baseSha,contractSha,targetSha,
        branch,patchSha,commitSha,pullNumber,pullUrl,createdAt,updatedAt,
      );
      event(id, "publication_" + state, {
        idempotency_key: idempotencyKey,
        branch,
        commit_sha: commitSha,
        pull_request_number: pullNumber,
        pull_request_url: pullUrl,
      });
      return getPublication(id);
    });
  }

  return Object.freeze({
    add,
    addFromSource,
    addFromSpool,
    claim,
    renewLease,
    complete,
    fail,
    get,
    list,
    listPendingPublications,
    getSystemBreaker,
    listPendingCoordinatorStates,
    acknowledgeCoordinatorState,
    events,
    getPublication,
    recordPublication,
    recoverExpiredLeases,
    close: () => db.close(),
  });
}
