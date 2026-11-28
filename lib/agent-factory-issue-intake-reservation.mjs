import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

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
      typeof source.updated_at !== "string" || !Number.isFinite(Date.parse(source.updated_at)) ||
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
