import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  buildGitHubIssueSourceEnvelope,
  selectEligibleGitHubTask,
  intakeNextGitHubIssue,
} from "../lib/agent-factory-local-issue-intake.mjs";

function taskIssue(overrides = {}) {
  return {
    number: 42,
    title: "[AI Task] Add deterministic queue handoff",
    body: "## Goal\nImplement a safe task handoff with durable identity.\n",
    state: "open",
    html_url: "https://github.com/owner/repo/issues/42",
    updated_at: "2026-11-28T00:00:00Z",
    created_at: "2026-11-27T00:00:00Z",
    user: { login: "owner" },
    ...overrides,
  };
}

test("source envelope binds canonical Issue identity, body digest and durable state version", () => {
  const issue = taskIssue();
  const envelope = buildGitHubIssueSourceEnvelope({
    repository: "owner/repo",
    issue,
    sourceStateVersion: 9,
  });
  assert.equal(envelope.kind, "github-issue-source");
  assert.equal(envelope.issue_number, 42);
  assert.equal(envelope.canonical_url, issue.html_url);
  assert.equal(envelope.updated_at, issue.updated_at);
  assert.equal(envelope.source_state_version, 9);
  assert.match(envelope.stable_dedupe_key, /^[a-f0-9]{64}$/);
  assert.match(envelope.issue_body_sha256, /^[a-f0-9]{64}$/);
  assert.throws(() => buildGitHubIssueSourceEnvelope({
    repository: "owner/repo",
    issue: { ...issue, html_url: "https://attacker.invalid/issue/42" },
    sourceStateVersion: 9,
  }), /source identity or durable state version is invalid/);
});

test("selector chooses only one eligible owner-authored AI Task and honors durable state", () => {
  const first = taskIssue();
  const second = taskIssue({
    number: 43,
    html_url: "https://github.com/owner/repo/issues/43",
    title: "[AI Task] Lower priority later task",
    created_at: "2026-11-28T00:00:00Z",
  });
  const selected = selectEligibleGitHubTask({
    issues: [second, first],
    pulls: [],
    factoryState: { state_version: 4, tasks: {}, active_task: null },
    repository: "owner/repo",
  });
  assert.equal(selected.selected.number, 42);
  assert.equal(selected.reason, "selected");
  assert.equal(selectEligibleGitHubTask({
    issues: [first],
    pulls: [],
    factoryState: { state_version: 5, tasks: {}, active_task: { issue_number: 12, lease_id: "lease" } },
    repository: "owner/repo",
  }).reason, "active_factory_lease");
});

test("selector blocks Issue intake during active system cooldown and resumes after expiry", () => {
  const issue = taskIssue();
  const base = {
    issues: [issue],
    pulls: [],
    repository: "owner/repo",
    factoryState: {
      state_version: 1,
      tasks: {},
      active_task: null,
      system: { cooldown_until: "2026-11-28T01:00:00.000Z" },
    },
  };
  assert.equal(selectEligibleGitHubTask({ ...base, now: Date.parse("2026-11-28T00:59:59.000Z") }).reason,
    "system_cooldown_active");
  assert.equal(selectEligibleGitHubTask({ ...base, now: Date.parse("2026-11-28T01:00:00.000Z") }).selected.number, 42);
  assert.equal(selectEligibleGitHubTask({
    ...base,
    factoryState: { ...base.factoryState, system: { cooldown_until: null } },
    now: Date.parse("2026-11-28T00:00:00.000Z"),
  }).selected.number, 42);
});

test("selector excludes planner lookalikes, closed Issues and tasks with unresolved dependencies", () => {
  const plannerLookalike = taskIssue({
    number: 43,
    html_url: "https://github.com/owner/repo/issues/43",
    user: { login: "someone-else" },
  });
  const dependencyBlocked = taskIssue({
    number: 44,
    html_url: "https://github.com/owner/repo/issues/44",
    body: "## Goal\nImplement the task.\n\n## Dependencies\n- #999\n",
  });
  const closed = taskIssue({
    number: 45,
    html_url: "https://github.com/owner/repo/issues/45",
    state: "closed",
  });
  const selected = selectEligibleGitHubTask({
    issues: [plannerLookalike, dependencyBlocked, closed],
    pulls: [],
    factoryState: { state_version: 0, tasks: {}, active_task: null },
    repository: "owner/repo",
  });
  assert.equal(selected.selected, null);
  assert.equal(selected.reason, "dependencies_blocked");
  assert.equal(selected.blocked_by_dependencies, 1);
});

test("Issue intake fails closed before GitHub reads without the shared coordinator lease", async () => {
  let requests = 0;
  await assert.rejects(() => intakeNextGitHubIssue({
    api: { request: async () => { requests += 1; throw new Error("unexpected GitHub request"); } },
    queue: { addFromSource() { throw new Error("unexpected SQLite write"); } },
    repository: "owner/repo",
    repositoryRoot: "/tmp/repo",
    oracleTestFiles: ["tests/oracle.test.mjs"],
    baseSha: "a".repeat(40),
    baseBranch: "main",
  }), /requires the authenticated shared cross-executor coordinator/);
  assert.equal(requests, 0);
});

test("Issue intake rejects a stale shared lease before GitHub reads or SQLite writes", async () => {
  let requests = 0;
  let writes = 0;
  await assert.rejects(() => intakeNextGitHubIssue({
    api: { request: async () => { requests += 1; throw new Error("unexpected GitHub request"); } },
    queue: { addFromSource() { writes += 1; throw new Error("unexpected SQLite write"); } },
    coordinator: {
      assertLease: async () => false,
      getIssueIntakeIntent: async () => { throw new Error("unexpected reservation lookup"); },
      reserveIssueIntakeIntent: async () => { throw new Error("unexpected reservation"); },
    },
    lease: { acquired: true, scope_key: "repo/owner/repo/factory-worker" },
    repository: "owner/repo",
    repositoryRoot: "/tmp/repo",
    oracleTestFiles: ["tests/oracle.test.mjs"],
    baseSha: "a".repeat(40),
    baseBranch: "main",
  }), /lease is not current/);
  assert.equal(requests, 0);
  assert.equal(writes, 0);
});


test("Issue intake rejects same-timestamp changes to selected task contract before reservation", async () => {
  const selected = taskIssue();
  for (const patch of [
    { body: selected.body + "\n## Dependencies\n- #999\n" },
    { title: "Not an AI task" },
    { user: { login: "another-user" } },
  ]) {
    let reservations = 0;
    let writes = 0;
    await assert.rejects(() => intakeNextGitHubIssue({
      api: { request: async (path) => {
        if (path.includes("/issues?state=all&per_page=100&sort=created")) return [selected];
        if (path.includes("/pulls?")) return [];
        if (path.includes("/issues?state=all&per_page=100&page=")) return [];
        if (path.endsWith("/issues/42")) return { ...selected, ...patch };
        throw new Error("Unexpected API path: " + path);
      } },
      queue: { addFromSource() { writes += 1; throw new Error("Unexpected SQLite write"); } },
      coordinator: {
        assertLease: async () => true,
        getIssueIntakeIntent: async () => { reservations += 1; throw new Error("Unexpected reservation lookup"); },
        reserveIssueIntakeIntent: async () => { reservations += 1; throw new Error("Unexpected reservation"); },
      },
      lease: { acquired: true, scope_key: "repo/owner/repo/factory-worker" },
      repository: "owner/repo",
      repositoryRoot: "/tmp/repo",
      oracleTestFiles: ["tests/oracle.test.mjs"],
      baseSha: "a".repeat(40),
      baseBranch: "main",
    }), /Selected GitHub Issue changed during intake/);
    assert.equal(reservations, 0);
    assert.equal(writes, 0);
  }
});


test("Issue intake stages one validated task through the shared lease and replays idempotently", async () => {
  const repository = "X84657465/global-citizen-ai-network";
  const issue = taskIssue({
    user: { login: "X84657465" },
    html_url: "https://github.com/X84657465/global-citizen-ai-network/issues/42",
    title: "[AI Task] Verify durable Issue intake handoff",
    body: `## Goal
Verify the durable Issue-to-Factory task handoff without bypassing the shared coordinator lease.

## Allowed paths
- tests/agent-factory-local-adapter.test.mjs
- tests/agent-factory-local-queue.test.mjs

## Acceptance criteria
- The exact owner-authored Issue is revalidated before reservation.
- The shared coordinator reservation is persisted before local queue insertion.
- Replaying the same Issue does not create a second reservation.

## Explicit exclusions
- No workflow permission changes.
- No production deployment.
`,
  });
  const lease = {
    acquired: true,
    scope_key: `repo/${repository}/factory-worker`,
    lease_id: "issue-intake-lease-1",
  };
  const requests = [];
  const api = {
    request: async (path, options = {}) => {
      requests.push({ path, method: options.method ?? "GET" });
      if (
        path === `/repos/${repository}/issues?state=all&per_page=100&sort=created&direction=asc&page=1` ||
        path === `/repos/${repository}/issues?state=all&per_page=100&page=1`
      ) {
        return [issue];
      }
      if (path === `/repos/${repository}/pulls?state=all&per_page=100&page=1`) return [];
      if (path === `/repos/${repository}/issues/42`) return issue;
      throw new Error("Unexpected Issue intake API request: " + path);
    },
  };
  let reservedPayload = null;
  let reserveCalls = 0;
  let leaseAssertions = 0;
  const coordinator = {
    assertLease: async (candidate) => {
      leaseAssertions += 1;
      return candidate === lease;
    },
    getIssueIntakeIntent: async (_candidate, issueNumber) => {
      assert.equal(issueNumber, 42);
      return reservedPayload
        ? { reserved: true, replayed: true, payload: reservedPayload }
        : { reserved: false, replayed: false, payload: null };
    },
    reserveIssueIntakeIntent: async (_candidate, issueNumber, payload) => {
      assert.equal(issueNumber, 42);
      reserveCalls += 1;
      reservedPayload = structuredClone(payload);
      return { reserved: true, replayed: false, payload: reservedPayload };
    },
  };
  const queueCalls = [];
  const queue = {
    addFromSource: async (input) => {
      queueCalls.push(input);
      return {
        created: queueCalls.length === 1,
        task: { id: input.id, title: input.title, status: "queued" },
      };
    },
  };
  const input = {
    api,
    queue,
    coordinator,
    lease,
    repository,
    repositoryRoot: process.cwd(),
    oracleTestFiles: ["tests/agent-factory-local-issue-intake.test.mjs"],
    baseSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    baseBranch: "main",
  };

  const first = await intakeNextGitHubIssue(input);
  assert.equal(first.queued, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.reason, "issue_intake_persisted");
  assert.equal(first.task.id, "github-issue-42");
  assert.equal(first.source_envelope.source_state_version, 0);
  assert.equal(reserveCalls, 1);
  assert.equal(queueCalls.length, 1);

  const replay = await intakeNextGitHubIssue(input);
  assert.equal(replay.queued, false);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.reason, "same_issue_already_intaken");
  assert.equal(reserveCalls, 1);
  assert.equal(queueCalls.length, 2);
  assert.deepEqual(queueCalls[0].payload, queueCalls[1].payload);
  assert.ok(leaseAssertions >= 6);
  assert.ok(requests.every((request) => request.method === "GET"));
});
