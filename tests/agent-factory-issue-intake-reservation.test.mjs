import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stageReservedIssueTask } from "../lib/agent-factory-issue-intake-reservation.mjs";
import { createLocalFactoryPublicationTarget } from "../lib/agent-factory-local-publication-contract.mjs";

const digest = (s) => createHash("sha256").update(s).digest("hex");
function contracts(taskId, baseSha = "c".repeat(40)) {
  const files = [{ path: "tests/oracle.test.mjs", git_blob_sha: "d".repeat(40), sha256: "e".repeat(64) }];
  const contract = { schema_version: 2, kind: "trusted-acceptance-oracle", task_id: taskId, base_sha: baseSha,
    files, worker_allowed_paths: ["docs/result.md"],
    oracle_sha256: digest(files.map(file => file.path + "\\0" + file.git_blob_sha + "\\0" + file.sha256).join("\\n")) };
  contract.contract_sha256 = digest(JSON.stringify(contract));
  return { trusted_oracle_contract: contract, publication_target: createLocalFactoryPublicationTarget({
    taskId, repository: "owner/repo", baseBranch: "main", baseSha, contractSha256: contract.contract_sha256,
  }) };
}

function fixture() {
  const payload = { schema_version: 1, kind: "local-agent-task", task_id: "github-issue-42", task: { schema_version: 1, mode: "preflight_only", ai_execution_enabled: false, repository: "owner/repo",
      issue: { number: 42, title: "fixture", url: "https://github.com/owner/repo/issues/42" },
      goal: "Produce a bounded local fixture result.", allowed_paths: ["docs/result.md"],
      acceptance_criteria: ["The fixture result is verified."], explicit_exclusions: [], required_patch_paths: [],
      forbidden_content: [], additional_context: {}, control_plane_authorized: false, supabase_auth_path_authorized: false },
    source_envelope: { schema_version: 1, kind: "github-issue-source", issue_number: 42, repository: "owner/repo", source_state_version: 7,
      canonical_url: "https://github.com/owner/repo/issues/42", updated_at: "2026-11-28T00:00:00Z",
      stable_dedupe_key: createHash("sha256").update("owner/repo#42").digest("hex"), issue_body_sha256: "b".repeat(64) },
    ...contracts("github-issue-42") };
  const lease = { acquired: true, scope_key: "repo/owner/repo/factory-worker" };
  const calls = [];
  let durable = null;
  const coordinator = {
    async assertLease() { calls.push("assert"); return true; },
    async getIssueIntakeIntent() { calls.push("get"); return { reserved: durable !== null, replayed: durable !== null, payload: durable }; },
    async reserveIssueIntakeIntent(_lease, _number, value) { calls.push("reserve"); durable = structuredClone(value); return { reserved: true, replayed: false, payload: durable }; },
  };
  const queue = { addFromSource(value) { calls.push("sqlite"); return value; } };
  return { payload, lease, calls, coordinator, queue };
}

test("reserve before SQLite; replay recovers the original state version without reserving again", async () => {
  const f = fixture();
  const staged = await stageReservedIssueTask(f);
  assert.deepEqual(staged.payload, f.payload);
  assert.equal(staged.title, f.payload.task.issue.title);
  assert.deepEqual(f.calls, ["assert", "get", "reserve", "assert", "sqlite"]);
  f.calls.length = 0;
  const later = { ...f.payload, source_envelope: { ...f.payload.source_envelope, source_state_version: 8 } };
  assert.deepEqual((await stageReservedIssueTask({ ...f, payload: later })).payload, f.payload);
  assert.deepEqual(f.calls, ["assert", "get", "assert", "sqlite"]);
});

test("lost reservation response is recovered on retry without a second reservation", async () => {
  const f = fixture();
  const reserve = f.coordinator.reserveIssueIntakeIntent;
  f.coordinator.reserveIssueIntakeIntent = async (...args) => { await reserve(...args); throw new Error("lost response"); };
  await assert.rejects(stageReservedIssueTask(f), /lost response/);
  assert.equal(f.calls.includes("sqlite"), false);
  assert.deepEqual((await stageReservedIssueTask(f)).payload, f.payload);
  assert.equal(f.calls.filter(x => x === "reserve").length, 1);
});

test("changed Oracle cannot replace a previously reserved contract", async () => {
  const f = fixture();
  await stageReservedIssueTask(f);
  f.calls.length = 0;
  await assert.rejects(stageReservedIssueTask({ ...f, payload: { ...f.payload, ...contracts("github-issue-42", "b".repeat(40)) } }), /conflicts/);
  assert.equal(f.calls.includes("sqlite"), false);
});

test("lease loss after reservation blocks the local write", async () => {
  const f = fixture();
  let checks = 0;
  f.coordinator.assertLease = async () => ++checks === 1;
  await assert.rejects(stageReservedIssueTask(f), /no longer current/);
  assert.equal(f.calls.includes("sqlite"), false);
});

test("malformed lookup and mismatched scope cannot write or reserve", async () => {
  const f = fixture();
  f.coordinator.getIssueIntakeIntent = async () => ({ reserved: false });
  await assert.rejects(stageReservedIssueTask(f), /missing or conflicts/);
  await assert.rejects(stageReservedIssueTask({ ...f, lease: { ...f.lease, scope_key: "other" } }), /shared coordinator lease/);
  assert.equal(f.calls.includes("sqlite"), false);
  assert.equal(f.calls.includes("reserve"), false);
});

test("detached or missing validated Issue identity is rejected before reservation", async () => {
  for (const task of [
    { title: "legacy flat title" },
    { repository: "other/repo", issue: { number: 42, title: "fixture" } },
    { repository: "owner/repo", issue: { number: 43, title: "fixture" } },
    { repository: "owner/repo", issue: { number: 42, title: " " } },
  ]) {
    const f = fixture();
    await assert.rejects(stageReservedIssueTask({ ...f, payload: { ...f.payload, task } }), /valid task/);
    assert.deepEqual(f.calls, []);
  }
});

test("SQLite-invalid source fields are rejected before any durable reservation", async () => {
  for (const patch of [
    { schema_version: undefined }, { updated_at: undefined }, { updated_at: "invalid" },
    { canonical_url: "https://github.com/owner/repo/issues/43" }, { stable_dedupe_key: "a".repeat(64) },
    { issue_body_sha256: undefined }, { issue_body_sha256: 123 },
  ]) {
    const f = fixture();
    await assert.rejects(stageReservedIssueTask({ ...f, payload: { ...f.payload, source_envelope: { ...f.payload.source_envelope, ...patch } } }), /valid task/);
    assert.deepEqual(f.calls, []);
    assert.deepEqual((await stageReservedIssueTask(f)).payload, f.payload);
    assert.equal(f.calls.filter(x => x === "reserve").length, 1);
  }
});

test("missing payload schema and oversized SQLite title cannot poison reservation", async () => {
  const f = fixture();
  await assert.rejects(stageReservedIssueTask({ ...f, payload: { ...f.payload, schema_version: undefined } }), /valid task/);
  await assert.rejects(stageReservedIssueTask({ ...f, payload: { ...f.payload, task: { ...f.payload.task, issue: { ...f.payload.task.issue, title: "x".repeat(301) } } } }), /valid task/);
  assert.deepEqual(f.calls, []);
});

test("noncanonical or impossible Issue timestamps cannot poison a durable reservation", async () => {
  for (const updated_at of ["2026-11-28", "2026-11-28T00:00:00", "2026-11-28T00:00:00Zjunk", "2026-02-30T00:00:00Z", "2025-02-29T00:00:00Z", "0000-01-01T00:00:00Z", "2026-11-28T24:00:00Z", "2026-11-28T00:00:60Z", "2026-11-28T00:00:00+14:01", "2026-11-28T00:00:00-16:00", null]) {
    const f = fixture();
    await assert.rejects(stageReservedIssueTask({ ...f, payload: { ...f.payload, source_envelope: { ...f.payload.source_envelope, updated_at } } }), /valid task/);
    assert.deepEqual(f.calls, []);
  }
});

test("valid full Issue timestamps remain accepted before reservation", async () => {
  for (const updated_at of ["2026-11-28T00:00:00Z", "2026-11-28T00:00:00.123Z", "2026-11-28T08:00:00+08:00", "2024-02-29T00:00:00Z", "2026-11-28T12:00:00+14:00"]) {
    const f = fixture();
    const payload = { ...f.payload, source_envelope: { ...f.payload.source_envelope, updated_at } };
    assert.deepEqual((await stageReservedIssueTask({ ...f, payload })).payload, payload);
    assert.deepEqual(f.calls, ["assert", "get", "reserve", "assert", "sqlite"]);
  }
});

test("invalid immutable Oracle or publication identity never reaches the coordinator", async () => {
  for (const mutate of [
    p => { p.trusted_oracle_contract = {}; },
    p => { p.publication_target = {}; },
    p => { p.trusted_oracle_contract.files[0].sha256 = "a".repeat(64); },
    p => { p.publication_target.target_sha256 = "a".repeat(64); },
    p => { p.task.allowed_paths = ["docs/other.md"]; },
    p => { p.publication_target = createLocalFactoryPublicationTarget({
      taskId: p.task_id, repository: "other/repo", baseBranch: "main",
      baseSha: p.trusted_oracle_contract.base_sha, contractSha256: p.trusted_oracle_contract.contract_sha256,
    }); },
  ]) {
    const f = fixture();
    const invalid = structuredClone(f.payload);
    mutate(invalid);
    await assert.rejects(stageReservedIssueTask({ ...f, payload: invalid }));
    assert.deepEqual(f.calls, []);
    assert.deepEqual((await stageReservedIssueTask(f)).payload, f.payload);
  }
});

test("Worker-incompatible Issue contracts never reach immutable reservation", async () => {
  for (const mutate of [
    p => { delete p.task.goal; },
    p => { p.task.issue.url = "https://github.com/owner/repo/issues/43"; },
    p => { p.task.mode = "local_only"; },
    p => { p.task.control_plane_authorized = true; },
    p => { p.task.required_patch_paths = ["docs/result.md"]; },
    p => { p.task.forbidden_content = ["reserved"]; },
    p => { p.task.additional_context = { Scope: "unsupported" }; },
    p => { p.task.issue.title = "x".repeat(121); },
  ]) {
    const f = fixture();
    const invalid = structuredClone(f.payload);
    mutate(invalid);
    await assert.rejects(stageReservedIssueTask({ ...f, payload: invalid }));
    assert.deepEqual(f.calls, []);
    assert.deepEqual((await stageReservedIssueTask(f)).payload, f.payload);
    assert.equal(f.calls.filter(x => x === "reserve").length, 1);
  }
});

test("publication target branch validation rejects dotted path components like PostgreSQL", () => {
  for (const baseBranch of ["release./main", "feature/segment.", "feature/.hidden"]) {
    assert.throws(() => createLocalFactoryPublicationTarget({
      taskId: "github-issue-42", repository: "owner/repo", baseBranch,
      baseSha: "c".repeat(40), contractSha256: "d".repeat(64),
    }), /valid task, repository, base branch/);
  }
  const valid = createLocalFactoryPublicationTarget({
    taskId: "github-issue-42", repository: "owner/repo", baseBranch: "release/v2",
    baseSha: "c".repeat(40), contractSha256: "d".repeat(64),
  });
  assert.equal(valid.base_branch, "release/v2");
});
test("reserved Issue survives a crash before SQLite write and reopens with one immutable queue event", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createLocalFactoryQueue } = await import("../lib/agent-factory-local-queue.mjs");
  const directory = mkdtempSync(join(tmpdir(), "factory-intake-replay-"));
  const databasePath = join(directory, "factory.sqlite");
  const f = fixture();
  let queue = createLocalFactoryQueue({ databasePath });
  try {
    await assert.rejects(stageReservedIssueTask({ ...f, queue: {
      addFromSource() { throw new Error("simulated crash before SQLite write"); },
    } }), /simulated crash/);
    assert.equal(queue.get(f.payload.task_id), null);
    queue.close();
    queue = createLocalFactoryQueue({ databasePath });
    const recovered = await stageReservedIssueTask({ ...f, queue });
    assert.equal(recovered.created, true);
    assert.deepEqual(recovered.task.payload, f.payload);
    assert.equal(f.calls.filter(x => x === "reserve").length, 1);
    assert.equal(queue.events(f.payload.task_id).filter(x => x.event_type === "task_queued_from_github_issue").length, 1);
    assert.equal(queue.claim("unfenced-worker"), null);
  } finally {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("lost SQLite acknowledgement replays the original reservation after reopening without duplicate dispatch", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createLocalFactoryQueue } = await import("../lib/agent-factory-local-queue.mjs");
  const directory = mkdtempSync(join(tmpdir(), "factory-intake-ack-"));
  const databasePath = join(directory, "factory.sqlite");
  const f = fixture();
  let queue = createLocalFactoryQueue({ databasePath });
  try {
    await assert.rejects(stageReservedIssueTask({ ...f, queue: {
      addFromSource(value) {
        queue.addFromSource(value);
        throw new Error("simulated lost SQLite acknowledgement");
      },
    } }), /lost SQLite acknowledgement/);
    queue.close();
    queue = createLocalFactoryQueue({ databasePath });
    const payload = { ...f.payload, source_envelope: { ...f.payload.source_envelope, source_state_version: 8 } };
    const recovered = await stageReservedIssueTask({ ...f, queue, payload });
    assert.equal(recovered.created, false);
    assert.deepEqual(recovered.task.payload, f.payload);
    assert.equal(f.calls.filter(x => x === "reserve").length, 1);
    assert.equal(queue.events(f.payload.task_id).filter(x => x.event_type === "task_queued_from_github_issue").length, 1);
    assert.equal(queue.claim("unfenced-worker"), null);
    const claimed = queue.claim("fenced-worker", { coordinatorFencingToken: 8 });
    assert.equal(claimed.id, f.payload.task_id);
    assert.equal(queue.claim("second-worker", { coordinatorFencingToken: 8 }), null);
    const pending = queue.listPendingCoordinatorStates();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].state.started_fencing_token, 8);
  } finally {
    queue.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
