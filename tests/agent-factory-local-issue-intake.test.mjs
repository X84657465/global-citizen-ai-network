import test from "node:test";
import assert from "node:assert/strict";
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
