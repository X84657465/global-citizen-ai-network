import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { validateTrustedAcceptanceOracleContract } from "./agent-factory-trusted-oracle.mjs";
import { verifyLocalFactoryPublicationTarget } from "./agent-factory-local-publication-contract.mjs";
import { restoreFactoryExecutionTask } from "./agent-factory-local-adapter.mjs";

// Match the SQL timestamp envelope before creating an immutable reservation.
export function isCanonicalIssueTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]((0[0-9]|1[0-3]):[0-5][0-9]|14:00))$/.exec(value);
  if (!match || match[0] !== value || !Number.isFinite(Date.parse(value))) return false;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

// Stage the immutable intent before touching local SQLite. This is not a
// dispatch claim: cross-host execution recovery must be verified separately.
export async function stageReservedIssueTask({ queue, coordinator, lease, payload }) {
  const source = payload?.source_envelope;
  const number = source?.issue_number;
  const id = "github-issue-" + number;
  if (!Number.isSafeInteger(number) || number < 1 ||
      source?.schema_version !== 1 || source.kind !== "github-issue-source" ||
      typeof source.repository !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source.repository) ||
      source.canonical_url !== "https://github.com/" + source.repository + "/issues/" + number ||
      !isCanonicalIssueTimestamp(source.updated_at) ||
      source.stable_dedupe_key !== createHash("sha256").update(source.repository.toLowerCase() + "#" + number).digest("hex") ||
      typeof source.issue_body_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.issue_body_sha256) ||
      payload?.schema_version !== 1 || payload.task_id !== id ||
      payload.kind !== "local-agent-task" || payload.task?.repository !== source.repository ||
      payload.task?.issue?.number !== number || typeof payload.task.issue.title !== "string" ||
      payload.task.issue.title.trim().length === 0 || payload.task.issue.title.length > 300 ||
      !Number.isSafeInteger(source.source_state_version) || source.source_state_version < 0 ||
      lease?.acquired !== true || lease.scope_key !== "repo/" + source.repository + "/factory-worker" ||
      typeof queue?.addFromSource !== "function" ||
      typeof coordinator?.getIssueIntakeIntent !== "function" ||
      typeof coordinator?.reserveIssueIntakeIntent !== "function" ||
      typeof coordinator?.assertLease !== "function") {
    throw new Error("Issue staging requires a valid task and current shared coordinator lease.");
  }
  // Reject Worker-incompatible contracts before creating an immutable intent.
  restoreFactoryExecutionTask(payload);
  // Reject malformed immutable contracts before any coordinator operation.
  const oracle = validateTrustedAcceptanceOracleContract({ contract: payload.trusted_oracle_contract, taskId: id });
  const target = verifyLocalFactoryPublicationTarget(payload.publication_target, { taskId: id, contract: oracle });
  if (target.repository !== source.repository || !Array.isArray(payload.task.allowed_paths) ||
      !isDeepStrictEqual([...payload.task.allowed_paths].sort(), oracle.worker_allowed_paths)) {
    throw new Error("Issue staging contract is detached from the source repository or worker allowlist.");
  }
  async function assertCurrent() {
    if (await coordinator.assertLease(lease) !== true) throw new Error("Issue intake lease is no longer current.");
  }
  await assertCurrent();
  let receipt = await coordinator.getIssueIntakeIntent(lease, number);
  if (receipt?.reserved === false && receipt.replayed === false && receipt.payload === null) {
    receipt = await coordinator.reserveIssueIntakeIntent(lease, number, payload);
    if (!isDeepStrictEqual(receipt?.payload, payload)) throw new Error("Issue reservation returned a different task contract.");
  }
  const durable = receipt?.payload;
  const version = durable?.source_envelope?.source_state_version;
  if (receipt?.reserved !== true || typeof receipt.replayed !== "boolean" ||
      !Number.isSafeInteger(version) || version < 0 || version > source.source_state_version ||
      !isDeepStrictEqual(durable, { ...payload, source_envelope: { ...source, source_state_version: version } })) {
    throw new Error("Issue reservation is missing or conflicts with the immutable task contract.");
  }
  await assertCurrent();
  return queue.addFromSource({ id, title: durable.task.issue.title, sourceEnvelope: durable.source_envelope, payload: durable });
}
