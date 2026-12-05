import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createFactoryStateStore, FACTORY_STATE_ISSUE_TITLE, MAX_STATE_ISSUE_BODY_CHARS, inspectFactoryStateCapacity } from "../lib/agent-factory-state-store.mjs";
import { createInitialFactoryState, recordSystemFailure, recordSystemSuccess } from "../lib/agent-factory-state-machine.mjs";
import { GitHubApiError } from "../lib/github-api-client.mjs";

function fakeApi(initialIssues = []) {
  const issues = structuredClone(initialIssues); let nextNumber = 100;
  return {
    issues,
    client: { request: async (path, options = {}) => {
      const parsed = new URL(path, "https://api.github.com");
      if (parsed.pathname.endsWith("/issues") && (options.method ?? "GET") === "GET") {
        const page = Number(parsed.searchParams.get("page") ?? 1);
        return page === 1 ? structuredClone(issues) : [];
      }
      if (parsed.pathname.endsWith("/issues") && options.method === "POST") {
        const created = { number: nextNumber++, title: options.body.title, body: options.body.body }; issues.push(created); return created;
      }
      const match = /\/issues\/(\d+)$/.exec(path);
      if (match && (options.method ?? "GET") === "GET") {
        const issue = issues.find((item) => item.number === Number(match[1]));
        if (!issue) throw new Error("not found");
        return structuredClone(issue);
      }
      if (match && options.method === "PATCH") {
        const issue = issues.find((item) => item.number === Number(match[1]));
        if (!issue) throw new Error("not found"); issue.body = options.body.body; return issue;
      }
      throw new Error("unexpected fake API call: " + path);
    } },
  };
}

test("reports state capacity warning, critical, and blocked thresholds without mutating state", () => {
  const state = createInitialFactoryState(1000);
  assert.equal(inspectFactoryStateCapacity(state).status, "healthy");

  state.processed_events = Array.from({ length: 400 }, (_, index) => "capacity-event-" + String(index).padStart(4, "0"));
  const warning = inspectFactoryStateCapacity(state);
  assert.equal(warning.status, "warning");
  assert.equal(warning.processed_events.count, 400);
  assert.equal(warning.processed_events.limit, 500);

  state.processed_events = Array.from({ length: 475 }, (_, index) => "capacity-event-" + String(index).padStart(4, "0"));
  assert.equal(inspectFactoryStateCapacity(state).status, "critical");

  state.processed_events = Array.from({ length: 500 }, (_, index) => "capacity-event-" + String(index).padStart(4, "0"));
  const blocked = inspectFactoryStateCapacity(state);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.processed_events.count, 500);
  assert.equal(state.processed_events.length, 500);
});

test("reports encoded Issue body utilization without exposing state payload contents", () => {
  const state = createInitialFactoryState(1000);
  state.system.last_error = "x".repeat(36_000);
  const capacity = inspectFactoryStateCapacity(state);
  assert.equal(capacity.status, "warning");
  assert.ok(capacity.issue_body.characters >= 48_000);
  assert.equal(capacity.issue_body.limit, MAX_STATE_ISSUE_BODY_CHARS);
  assert.equal(JSON.stringify(capacity).includes("x".repeat(100)), false);
});

test("classifies near-limit and oversized encoded Issue bodies", () => {
  const criticalState = createInitialFactoryState(1000);
  criticalState.system.last_error = "x".repeat(43_000);
  const critical = inspectFactoryStateCapacity(criticalState);
  assert.equal(critical.status, "critical");
  assert.ok(critical.issue_body.utilization >= 0.95);

  const blockedState = createInitialFactoryState(1000);
  blockedState.system.last_error = "x".repeat(46_000);
  const blocked = inspectFactoryStateCapacity(blockedState);
  assert.equal(blocked.status, "blocked");
  assert.ok(blocked.issue_body.characters > MAX_STATE_ISSUE_BODY_CHARS);
});


test("blocks capacity telemetry when the decompressed state exceeds the gzip safety bound", () => {
  const state = createInitialFactoryState(1000);
  state.system.last_error = "x".repeat(256 * 1024);
  const capacity = inspectFactoryStateCapacity(state);
  assert.equal(capacity.status, "blocked");
  assert.ok(capacity.issue_body.decompressed_bytes > capacity.issue_body.decompressed_limit);
  assert.ok(capacity.issue_body.decompressed_utilization > 1);
});

test("rejects malformed and dot-segment repository names", () => {
  const fake = fakeApi();
  for (const repository of ["owner/..", "./repo", ".owner/repo", "owner/.repo", "..owner/repo", "owner./repo", "owner/repo.", "owner/repo..archive", "owner/repo/extra", "/repo", "owner/", "owner\\repo", "owner/%2e%2e", "owner/%2Fadmin", "owner/repo?query", "owner/repo#fragment", "owner/" + "r".repeat(101), "o".repeat(40) + "/repo", "owner.with.dot/repo", "_owner/repo"]) {
    assert.throws(
      () => createFactoryStateStore(fake.client, { repository }),
      /A valid repository name is required/,
      repository,
    );
  }
});

test("accepts valid dotted names and rejects consecutive dots", () => {
  const fake = fakeApi();
  assert.doesNotThrow(() => createFactoryStateStore(fake.client, { repository: "owner/repo.v2" }));
  assert.throws(
    () => createFactoryStateStore(fake.client, { repository: "owner/repo..archive" }),
    /A valid repository name is required/,
  );
});

test("initializes a versioned state when no state Issue exists", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const read = await store.read();
  assert.equal(read.issue, null); assert.equal(read.state.state_version, 0);
});

test("creates and then updates one machine-managed Issue", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  let state = createInitialFactoryState(1000);
  state = recordSystemFailure(state, "run-123456-attempt-1", "DOCKER_DOWN", "offline", 2000).state;
  const created = await store.write(0, state);
  assert.equal(created.issue.title, FACTORY_STATE_ISSUE_TITLE);
  const read = await store.read();
  assert.equal(read.state.state_version, 1);
  const next = recordSystemFailure(read.state, "run-123457-attempt-1", "DOCKER_DOWN", "offline", 3000).state;
  await store.write(1, next);
  assert.equal((await store.read()).state.state_version, 2);
});

test("rejects stale state writers instead of overwriting a newer version", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const state = recordSystemFailure(createInitialFactoryState(1000), "run-123456-attempt-1", "ERR", "fail", 2000).state;
  await store.write(0, state);
  const stale = recordSystemFailure(createInitialFactoryState(1000), "run-999999-attempt-1", "ERR", "stale", 3000).state;
  await assert.rejects(store.write(0, stale), /version conflict/);
});

test("serializes concurrent writes from one store instance and prevents duplicate state Issues", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const initial = createInitialFactoryState(1000);
  const first = recordSystemFailure(initial, "run-concurrent-first-1", "ERR_FIRST", "first", 2000).state;
  const second = recordSystemFailure(initial, "run-concurrent-second-1", "ERR_SECOND", "second", 3000).state;

  const results = await Promise.allSettled([
    store.write(0, first),
    store.write(0, second),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected" && /version conflict/.test(result.reason.message)).length, 1);
  assert.equal(fake.issues.length, 1);
  const persisted = await store.read();
  assert.equal(persisted.state.state_version, 1);
  assert.ok(["ERR_FIRST", "ERR_SECOND"].includes(persisted.state.system.last_error_code));
});

test("serializes concurrent writes across separate store instances for the same repository", async () => {
  const fake = fakeApi();
  const firstStore = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  // GitHub repository identifiers are case-insensitive; lock keys must be too.
  const secondStore = createFactoryStateStore(fake.client, { repository: "OWNER/REPO" });
  const initial = createInitialFactoryState(1000);
  const first = recordSystemFailure(initial, "run-instance-first-1", "ERR_FIRST", "first", 2000).state;
  const second = recordSystemFailure(initial, "run-instance-second-1", "ERR_SECOND", "second", 3000).state;

  const results = await Promise.allSettled([
    firstStore.write(0, first),
    secondStore.write(0, second),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected" && /version conflict/.test(result.reason.message)).length, 1);
  assert.equal(fake.issues.length, 1);
  const persisted = await firstStore.read();
  assert.equal(persisted.state.state_version, 1);
  assert.ok(["ERR_FIRST", "ERR_SECOND"].includes(persisted.state.system.last_error_code));
});

test("fails closed when multiple state Issues are present", async () => {
  const body = "Machine-managed V2 factory state. <!-- agent-factory-state:" + Buffer.from(JSON.stringify(createInitialFactoryState())).toString("base64") + " -->";
  const fake = fakeApi([{ number: 1, title: FACTORY_STATE_ISSUE_TITLE, body }, { number: 2, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  await assert.rejects(store.read(), /Multiple machine-managed/);
});
test("rejects unknown future state schemas instead of downgrading them as V1", async () => {
  const future = {
    schema_version: 4,
    task_failures: { "81": 1 },
    skipped_issue_numbers: [],
    future_scheduler_metadata: { partition: "north" },
  };
  const body = "Machine-managed state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(future)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });

  await assert.rejects(store.read(), /Unsupported factory state schema version; refusing downgrade/);
  assert.equal(fake.issues[0].body, body);
});

test("migrates the existing Issue #100 V1 payload without losing failure and quarantine counters", async () => {
  const legacy = { consecutive_failures: 2, cooldown_until: null, task_failures: { "81": 1, "95": 3 }, skipped_issue_numbers: [95], last_error: "old failure", updated_at: "2026-11-19T05:00:00.000Z" };
  const body = "Machine-managed scheduler state. <!-- agent-factory-state:" + Buffer.from(JSON.stringify(legacy)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const migrated = await store.read();
  assert.equal(migrated.state.schema_version, 3);
  assert.equal(migrated.state.system.consecutive_failures, 2);
  assert.equal(migrated.state.tasks["81"].failures, 1);
  assert.equal(migrated.state.tasks["95"].quarantined, true);
  assert.equal(migrated.state.tasks["95"].status, "quarantined");
});
test("persists a V1-to-V3 migration on the existing state Issue", async () => {
  const legacy = { consecutive_failures: 1, cooldown_until: null, task_failures: { "81": 1 }, skipped_issue_numbers: [], last_error: "old", updated_at: "2026-11-19T05:00:00.000Z" };
  const body = "Machine-managed scheduler state. <!-- agent-factory-state:" + Buffer.from(JSON.stringify(legacy)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  assert.equal((await store.read()).migrated, true);
  const result = await store.migrate();
  assert.equal(result.migrated, true);
  assert.equal(result.state.schema_version, 3);
  assert.equal(result.state.state_version, 1);
  assert.equal((await store.read()).migrated, false);
});

test("serializes concurrent V1 migrations across separate store instances", async () => {
  const legacy = {
    consecutive_failures: 1,
    cooldown_until: null,
    task_failures: { "81": 1 },
    skipped_issue_numbers: [],
    last_error: "legacy failure",
    updated_at: "2026-11-19T05:00:00.000Z",
  };
  const body = "Machine-managed scheduler state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(legacy)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const firstStore = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const secondStore = createFactoryStateStore(fake.client, { repository: "OWNER/REPO" });

  const results = await Promise.all([firstStore.migrate(), secondStore.migrate()]);

  assert.equal(results.every((result) => result.state.schema_version === 3), true);
  assert.equal(results.every((result) => result.state.state_version === 1), true);
  assert.equal(results.filter((result) => result.migrated === true).length, 1);
  assert.equal(results.filter((result) => result.migrated === false).length, 1);
  assert.equal(fake.issues.length, 1);
  assert.equal((await firstStore.read()).migrated, false);
  assert.equal((await secondStore.read()).state.tasks["81"].failures, 1);
});

test("uses a supplied state Issue number without scanning the full issue list", async () => {
  const body = "Machine-managed V2 factory state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(createInitialFactoryState())).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const requests = [];
  const request = fake.client.request;
  fake.client.request = async (path, options) => {
    requests.push(path);
    return request(path, options);
  };
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo", issueNumber: 100 });
  const result = await store.read();
  assert.equal(result.issue.number, 100);
  assert.equal(store.getStateIssueNumber(), 100);
  assert.deepEqual(requests, ["/repos/owner/repo/issues/100"]);
});


test("recovers an ambiguous state Issue creation after GitHub persisted the Issue but lost the response", async () => {
  const fake = fakeApi();
  const originalRequest = fake.client.request;
  let losePostResponse = true;
  fake.client.request = async (path, options = {}) => {
    const result = await originalRequest(path, options);
    if (path.endsWith("/issues") && options.method === "POST" && losePostResponse) {
      losePostResponse = false;
      throw new Error("simulated connection reset after GitHub created the Issue");
    }
    return result;
  };
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const next = recordSystemFailure(
    createInitialFactoryState(1000),
    "run-create-ambiguous-1",
    "API_TIMEOUT",
    "response lost after persistence",
    2000,
  ).state;
  const result = await store.write(0, next);
  assert.equal(result.recovered, true);
  assert.equal(result.issue.number, 100);
  assert.equal(fake.issues.length, 1);
  assert.equal((await store.read()).state.state_version, 1);
});

test("recovers an ambiguous state Issue update after GitHub persisted the PATCH but lost the response", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const initial = recordSystemFailure(
    createInitialFactoryState(1000),
    "run-patch-initial-1",
    "API_TIMEOUT",
    "initial",
    2000,
  ).state;
  await store.write(0, initial);
  const originalRequest = fake.client.request;
  let losePatchResponse = true;
  fake.client.request = async (path, options = {}) => {
    const result = await originalRequest(path, options);
    if (/\/issues\/\d+$/.test(path) && options.method === "PATCH" && losePatchResponse) {
      losePatchResponse = false;
      throw new Error("simulated connection reset after GitHub persisted the PATCH");
    }
    return result;
  };
  const next = recordSystemFailure(
    initial,
    "run-patch-ambiguous-2",
    "API_TIMEOUT",
    "response lost after update",
    3000,
  ).state;
  const result = await store.write(1, next);
  assert.equal(result.recovered, true);
  assert.equal(result.state.state_version, 2);
  assert.equal((await store.read()).state.state_version, 2);
  assert.equal(fake.issues.length, 1);
});


test("preserves attempted gzip encoding when ambiguous PATCH recovery read temporarily fails", async () => {
  const initial = createInitialFactoryState(1000);
  const initialBody = "Machine-managed V3 factory state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(initial)).toString("base64") + " -->";
  const fake = fakeApi([{
    number: 100, title: FACTORY_STATE_ISSUE_TITLE, body: initialBody,
  }]);
  const store = createFactoryStateStore(fake.client, {
    repository: "owner/repo", issueNumber: 100, allowCompressedWrites: true,
  });
  const processedEvents = Array.from({ length: 299 }, (_, index) =>
    "event-" + String(index).padStart(4, "0") + "-" + "x".repeat(189));
  const next = {
    ...initial,
    state_version: 1,
    updated_at: new Date(2000).toISOString(),
    processed_events: processedEvents,
  };
  const originalRequest = fake.client.request;
  let losePatchResponse = true;
  let failRecoveryRead = false;
  fake.client.request = async (requestPath, options = {}) => {
    if (requestPath === "/repos/owner/repo/issues/100" && !options.method && failRecoveryRead) {
      failRecoveryRead = false;
      throw new Error("simulated transient read-back failure after committed gzip PATCH");
    }
    const result = await originalRequest(requestPath, options);
    if (/\/issues\/\d+$/.test(requestPath) && options.method === "PATCH" && losePatchResponse) {
      losePatchResponse = false;
      failRecoveryRead = true;
      throw new Error("simulated connection reset after GitHub persisted the gzip PATCH");
    }
    return result;
  };

  await assert.rejects(
    store.write(0, next),
    error => error.expectedCompressed === true &&
      /simulated connection reset after GitHub persisted the gzip PATCH/.test(error.message),
  );
  const recovered = await store.read();
  assert.equal(recovered.compressed, true);
  assert.equal(recovered.state.state_version, 1);
  assert.deepEqual(recovered.state, next);
  assert.equal(fake.issues.length, 1);
});

test("does not read the state Issue again after a rate-limited legacy migration write", async () => {
  const legacy = {
    consecutive_failures: 0,
    cooldown_until: null,
    task_failures: {},
    skipped_issue_numbers: [],
    updated_at: "2026-11-19T05:00:00.000Z",
  };
  const fake = fakeApi([{
    number: 100,
    title: FACTORY_STATE_ISSUE_TITLE,
    body: "Machine-managed V1 factory state. <!-- agent-factory-state:" +
      Buffer.from(JSON.stringify(legacy)).toString("base64") + " -->",
  }]);
  const rateLimit = new GitHubApiError("migration write rate limited", {
    status: 429, rateLimited: true, retryAfter: "60",
  });
  const calls = [];
  const request = fake.client.request;
  fake.client.request = async (path, options = {}) => {
    const methodUsed = options.method ?? "GET";
    calls.push({ path, method: methodUsed });
    if (methodUsed === "PATCH") throw rateLimit;
    return request(path, options);
  };
  const store = createFactoryStateStore(fake.client, {
    repository: "owner/repo", issueNumber: 100,
  });
  await assert.rejects(store.migrate(), error => error === rateLimit);
  assert.deepEqual(calls.map(call => call.method), ["GET", "GET", "PATCH"]);
});

for (const method of ["POST", "PATCH"]) {
  test(`does not issue another GitHub request when the ${method} write itself is rate-limited`, async () => {
    const initial = createInitialFactoryState(1000);
    const initialIssues = method === "PATCH" ? [{
      number: 100,
      title: FACTORY_STATE_ISSUE_TITLE,
      body: "Machine-managed V3 factory state. <!-- agent-factory-state:" +
        Buffer.from(JSON.stringify(initial)).toString("base64") + " -->",
    }] : [];
    const fake = fakeApi(initialIssues);
    const rateLimit = new GitHubApiError("write rate limited", {
      status: 429, rateLimited: true, retryAfter: "60",
    });
    const calls = [];
    const request = fake.client.request;
    fake.client.request = async (path, options = {}) => {
      const methodUsed = options.method ?? "GET";
      calls.push({ path, method: methodUsed });
      if (methodUsed === method) throw rateLimit;
      return request(path, options);
    };
    const store = createFactoryStateStore(fake.client, {
      repository: "owner/repo", issueNumber: method === "PATCH" ? 100 : undefined,
      allowCompressedWrites: true,
    });
    await assert.rejects(
      store.write(0, { ...initial, state_version: 1 }),
      error => error === rateLimit && error.retryAfter === "60" && error.expectedCompressed === false,
    );
    assert.equal(calls.at(-1).method, method);
    assert.equal(calls.length, 2, "only the initial read and rate-limited write are allowed");
  });
}

for (const method of ["POST", "PATCH"]) {
  test(`preserves the rate limit and attempted encoding when ${method} read-back fails`, async () => {
    const fake = fakeApi();
    const initial = createInitialFactoryState(1000);
    const compressed = method === "PATCH";
    if (compressed) {
      const payload = gzipSync(Buffer.from(JSON.stringify(initial))).toString("base64");
      fake.issues.push({ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body: "<!-- agent-factory-state-gzip:" + payload + " -->" });
    }
    const rateLimit = new GitHubApiError("read-back rate limited", {
      status: 429, rateLimited: true, retryAfter: "60",
    });
    const request = fake.client.request;
    let writeAttempted = false;
    fake.client.request = async (path, options = {}) => {
      if (options.method === method) {
        writeAttempted = true;
        throw new Error("write response lost");
      }
      if (writeAttempted) throw rateLimit;
      return request(path, options);
    };
    const store = createFactoryStateStore(fake.client, { repository: "owner/repo", allowCompressedWrites: true });

    await assert.rejects(
      store.write(0, { ...initial, state_version: 1 }),
      error => error === rateLimit && error.retryAfter === "60" && error.expectedCompressed === compressed,
    );
  });
}

test("rejects non-canonical base64 state payloads instead of accepting Buffer's permissive decoding", async () => {
  const nonCanonicalPayload = Buffer.from(JSON.stringify(createInitialFactoryState())).toString("base64") + "===";
  const body = "Machine-managed V2 factory state. <!-- agent-factory-state:" + nonCanonicalPayload + " -->";
  const fake = fakeApi([{ number: 104, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  await assert.rejects(store.read(), /invalid base64 JSON/);
});

test("fails closed when the state Issue marker is missing or its payload is malformed", async () => {
  const fake = fakeApi([
    { number: 101, title: FACTORY_STATE_ISSUE_TITLE, body: "machine-managed but marker missing" },
  ]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  await assert.rejects(store.read(), /state marker is missing/);

  const invalidJsonBody = "Machine-managed V2 factory state. <!-- agent-factory-state:" +
    Buffer.from("{not-json").toString("base64") + " -->";
  const malformed = fakeApi([
    { number: 102, title: FACTORY_STATE_ISSUE_TITLE, body: invalidJsonBody },
  ]);
  const malformedStore = createFactoryStateStore(malformed.client, { repository: "owner/repo" });
  await assert.rejects(malformedStore.read(), /invalid base64 JSON/);
});

test("fails closed when a configured state Issue number points to an unrelated Issue", async () => {
  const fake = fakeApi([{ number: 103, title: "Unrelated issue", body: "not factory state" }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo", issueNumber: 103 });
  await assert.rejects(store.read(), /does not identify the machine-managed state Issue/);
});

test("fails closed rather than silently truncating state Issue discovery after 100 full pages", async () => {
  const validBody = "Machine-managed V2 factory state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(createInitialFactoryState())).toString("base64") + " -->";
  let pageCalls = 0;
  const client = {
    request: async (path) => {
      if (!path.includes("/issues?")) throw new Error("unexpected request");
      pageCalls += 1;
      return Array.from({ length: 100 }, (_, index) => ({
        number: (pageCalls - 1) * 100 + index + 1,
        title: "Unrelated issue " + index,
        body: validBody,
      }));
    },
  };
  const store = createFactoryStateStore(client, { repository: "owner/repo" });
  await assert.rejects(store.read(), /100-page safety limit/);
  assert.equal(pageCalls, 100);
});

test("rejects state writes that do not advance exactly one version", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const state = createInitialFactoryState(1000);
  await assert.rejects(store.write(0, state), /advance exactly one version/);
});

test("refuses to write an oversized durable state Issue before issuing POST or PATCH", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const state = recordSystemFailure(
    createInitialFactoryState(1000), "run-oversized-state-1", "TEST", "oversized fixture", 2000,
  ).state;
  state.processed_events = Array.from(
    { length: 500 },
    (_, index) => "oversized-event-" + String(index).padStart(4, "0") + "-" + "x".repeat(160),
  );
  const before = fake.issues.length;
  await assert.rejects(
    store.write(0, state),
    /exceeds the 60,000-character safety limit; refusing to write/,
  );
  assert.equal(fake.issues.length, before);
  assert.equal(MAX_STATE_ISSUE_BODY_CHARS, 60_000);
});


test("a rejected repository write does not poison the serialized write queue", async () => {
  const fake = fakeApi();
  const originalRequest = fake.client.request;
  let failNextRead = true;
  fake.client.request = async (path, options = {}) => {
    if (failNextRead && (options.method ?? "GET") === "GET" && path.includes("/issues?")) {
      failNextRead = false;
      throw new Error("simulated transient GitHub read failure");
    }
    return originalRequest(path, options);
  };

  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const first = recordSystemFailure(
    createInitialFactoryState(1000), "run-queue-first-1", "API_TIMEOUT", "first attempt", 2000,
  ).state;
  await assert.rejects(store.write(0, first), /transient GitHub read failure/);

  const second = recordSystemFailure(
    createInitialFactoryState(1000), "run-queue-second-1", "API_TIMEOUT", "second attempt", 3000,
  ).state;
  const result = await store.write(0, second);
  assert.equal(result.state.state_version, 1);
  assert.equal((await store.read()).state.system.last_error, "second attempt");
  assert.equal(fake.issues.length, 1);
});


test("rejects invalid UTF-8 bytes in an otherwise canonical base64 state payload", async () => {
  const invalidUtf8 = Buffer.concat([
    Buffer.from("{\"schema_version\":2,\"broken\":\""),
    Buffer.from([0xc3, 0x28]),
    Buffer.from("\"}"),
  ]).toString("base64");
  const body = "Machine-managed V2 factory state. <!-- agent-factory-state:" + invalidUtf8 + " -->";
  const fake = fakeApi([{ number: 105, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  await assert.rejects(store.read(), /invalid base64 JSON/);
});

test("migrates the configured production state-Issue path without creating a replacement Issue", async () => {
  const legacy = {
    consecutive_failures: 1,
    cooldown_until: null,
    task_failures: { "81": 1, "94": 1, "95": 3, "97": 2 },
    skipped_issue_numbers: [95],
    last_error: "previous worker failure",
    last_task_success_at: "2026-11-19T16:43:26.594Z",
    updated_at: "2026-11-20T04:09:57.622Z",
  };
  const body = "Machine-managed scheduler state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(legacy)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, {
    repository: "owner/repo",
    issueNumber: 100,
  });

  const migrated = await store.migrate();

  assert.equal(migrated.migrated, true);
  assert.equal(migrated.issue.number, 100);
  assert.equal(migrated.state.schema_version, 3);
  assert.equal(migrated.state.state_version, 1);
  assert.equal(migrated.state.system.consecutive_failures, 1);
  assert.equal(migrated.state.tasks["81"].failures, 1);
  assert.equal(migrated.state.tasks["94"].failures, 1);
  assert.equal(migrated.state.tasks["95"].status, "quarantined");
  assert.equal(migrated.state.tasks["97"].failures, 2);
  assert.equal(migrated.state.system.last_success_at, legacy.last_task_success_at);
  assert.equal(fake.issues.length, 1, "migration must update the existing state Issue, not create another");
  assert.equal((await store.read()).migrated, false);
});

test("rejects a successful-looking PATCH response that does not contain the requested durable state", async () => {
  const fake = fakeApi();
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const initial = recordSystemFailure(createInitialFactoryState(1000), "run-confirm-initial-1", "ERR_INITIAL", "initial", 2000).state;
  await store.write(0, initial);
  const currentBody = fake.issues[0].body;
  const next = recordSystemFailure(initial, "run-confirm-next-1", "ERR_NEXT", "next", 3000).state;
  const originalRequest = fake.client.request;
  fake.client.request = async (path, options = {}) => {
    if (/\/issues\/\d+$/.test(path) && options.method === "PATCH") {
      // Simulate a stale/misleading API response: HTTP succeeded but the
      // returned Issue still carries the previous durable payload.
      return { ...fake.issues[0], body: currentBody };
    }
    return originalRequest(path, options);
  };

  await assert.rejects(store.write(1, next), /does not confirm the requested state/);
  const persisted = await store.read();
  assert.equal(persisted.state.state_version, 1);
  assert.equal(persisted.state.system.last_error_code, "ERR_INITIAL");
});


test("repository write queue recovers across store instances after a rejected stale write", async () => {
  const fake = fakeApi();
  const firstStore = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const secondStore = createFactoryStateStore(fake.client, { repository: "OWNER/REPO" });
  const initial = createInitialFactoryState(1000);
  const first = recordSystemFailure(
    initial,
    "run-queue-recovery-first-1",
    "API_TIMEOUT",
    "first accepted write",
    2000,
  ).state;
  await firstStore.write(0, first);

  const stale = recordSystemFailure(
    initial,
    "run-queue-recovery-stale-1",
    "API_TIMEOUT",
    "stale write must fail",
    2500,
  ).state;
  await assert.rejects(secondStore.write(0, stale), /version conflict/);

  const next = recordSystemFailure(
    first,
    "run-queue-recovery-next-1",
    "API_TIMEOUT",
    "queue must continue after rejection",
    3000,
  ).state;
  const result = await firstStore.write(1, next);

  assert.equal(result.state.state_version, 2);
  assert.equal((await secondStore.read()).state.state_version, 2);
  assert.equal(fake.issues.length, 1);
});


test("preserves skipped-only V1 Issue numbers as quarantined tasks during migration", async () => {
  const legacy = {
    consecutive_failures: 0,
    cooldown_until: null,
    task_failures: { "81": 1 },
    skipped_issue_numbers: [95, "96"],
    updated_at: "2026-11-20T04:09:57.622Z",
  };
  const body = "Machine-managed scheduler state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(legacy)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const migrated = await store.read();
  assert.equal(migrated.state.tasks["81"].status, "retry_wait");
  for (const issueNumber of ["95", "96"]) {
    assert.equal(migrated.state.tasks[issueNumber].status, "quarantined");
    assert.equal(migrated.state.tasks[issueNumber].quarantined, true);
    assert.equal(migrated.state.tasks[issueNumber].failures, 0);
  }
});

test("fails closed on malformed V1 skipped Issue history", async () => {
  const legacy = { task_failures: { "81": 1 }, skipped_issue_numbers: [0, "not-an-issue"] };
  const body = "Machine-managed scheduler state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(legacy)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  await assert.rejects(store.read(), /invalid Issue number/);
  assert.equal(fake.issues[0].body, body, "invalid legacy state must not be rewritten");
});

test("migrates V2 active breakers conservatively and rejects pre-boundary success evidence", async () => {
  const legacyV2 = createInitialFactoryState(1000);
  legacyV2.schema_version = 2;
  legacyV2.state_version = 7;
  legacyV2.updated_at = "2026-11-24T18:00:00.000Z";
  legacyV2.system.consecutive_failures = 2;
  legacyV2.system.last_error_code = "RUNNER_UNAVAILABLE";
  delete legacyV2.system.last_failure_at;
  const body = "Machine-managed V2 factory state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(legacyV2)).toString("base64") + " -->";
  const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo" });
  const read = await store.read();
  assert.equal(read.migrated, true);
  assert.equal(read.state.schema_version, 3);
  assert.equal(read.state.state_version, 7);
  assert.equal(read.state.system.last_failure_at, legacyV2.updated_at);
  const stale = recordSystemSuccess(read.state, "pre-migration-success-123",
    Date.parse("2026-11-24T18:01:00.000Z"), Date.parse("2026-11-24T17:59:00.000Z"));
  assert.equal(stale.stale, true);
  assert.equal(stale.state.system.consecutive_failures, 2);
  const migrated = await store.migrate();
  assert.equal(migrated.state.schema_version, 3);
  assert.equal(migrated.state.state_version, 8);
  assert.equal((await store.read()).migrated, false);
  const fresh = recordSystemSuccess(migrated.state, "post-migration-success-123",
    Date.parse("2026-11-24T18:03:00.000Z"), Date.parse("2026-11-24T18:02:00.000Z"));
  assert.equal(fresh.stale, undefined);
  assert.equal(fresh.state.system.consecutive_failures, 0);
});

test("reads compressed state without unlocking or downgrading its encoding", async () => {
  let initial = createInitialFactoryState(1000);
  initial = recordSystemFailure(initial, "existing-event-0001", "TEST", "離線", 2000).state;
  const issue = {
    number: 100, title: FACTORY_STATE_ISSUE_TITLE,
    body: "<!-- agent-factory-state-gzip:" + gzipSync(JSON.stringify(initial)).toString("base64") + " -->",
  };
  const fake = fakeApi([issue]);
  const store = createFactoryStateStore(fake.client, { repository: "owner/repo", issueNumber: 100 });
  const read = await store.read();
  assert.deepEqual(read.state, initial);
  assert.equal(read.migrated, false);
  const next = recordSystemSuccess(read.state, "synthetic-event-0002", 3000).state;
  await assert.rejects(store.write(initial.state_version, next), /compressed factory state is read-only/i);
  assert.equal(fake.issues[0].body, issue.body);
  const optedIn = createFactoryStateStore(fake.client, { repository: "owner/repo", issueNumber: 100, allowCompressedWrites: true });
  await optedIn.write(initial.state_version, next);
  assert.deepEqual((await store.read()).state, next);
  assert.equal(fake.issues[0].body.includes("<!-- agent-factory-state-gzip:"), true);
});

test("rejects malformed, oversized, and ambiguous compressed state without fallback", async () => {
  const raw = Buffer.from(JSON.stringify(createInitialFactoryState(1000))).toString("base64");
  const gzipMarker = payload => "<!-- agent-factory-state-gzip:" + payload + " -->";
  const oversized = createInitialFactoryState(1000);
  oversized.system.last_error = "x".repeat(262145); // Valid state, but too large to decompress.
  const bodies = [
    [gzipMarker(gzipSync(JSON.stringify({ schema_version: 4 })).toString("base64")), /must use schema version 3/i],
    [gzipMarker(Buffer.from("not gzip").toString("base64")), /invalid compressed/i],
    [gzipMarker(gzipSync(JSON.stringify(oversized)).toString("base64")), /invalid compressed/i],
    [gzipMarker("!!!!"), /marker is missing/i],
    [gzipMarker(raw) + "<!-- agent-factory-state:" + raw + " -->", /multiple state markers/i],
    [gzipMarker("!!!!") + "<!-- agent-factory-state:" + raw + " -->", /multiple state markers/i],
  ];
  for (const [body, error] of bodies) {
    const fake = fakeApi([{ number: 100, title: FACTORY_STATE_ISSUE_TITLE, body }]);
    const store = createFactoryStateStore(fake.client, { repository: "owner/repo", issueNumber: 100 });
    await assert.rejects(store.read(), error);
    assert.equal(fake.issues[0].body, body);
  }
});

test("legacy CLI refuses both modern state formats before any mutation", t => {
  const dir = mkdtempSync(join(tmpdir(), "factory-legacy-state-fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, "fake-fetch.mjs");
  writeFileSync(preload, `
    globalThis.fetch = async (url, options = {}) => {
      if ((options.method ?? "GET") !== "GET" || !String(url).includes("/issues?state=all")) {
        process.stderr.write("UNEXPECTED_REQUEST");
        throw new Error("unexpected fixture request");
      }
      return new Response(JSON.stringify([{ number: 100, title: process.env.FACTORY_FIXTURE_TITLE,
        body: process.env.FACTORY_FIXTURE_BODY }]));
    };
  `);
  const cli = fileURLToPath(new URL("../scripts/agent-factory-controller.mjs", import.meta.url));
  const state = JSON.stringify(createInitialFactoryState(1000));
  for (const [encoding, body] of [["", Buffer.from(state)], ["-gzip", gzipSync(state)]]) {
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, cli], {
      encoding: "utf8", timeout: 10000, env: {
        ...process.env, HOME: dir, USERPROFILE: dir, GITHUB_OUTPUT: "",
        GITHUB_REPOSITORY: "owner/repo", GITHUB_TOKEN: "fake-token",
        AGENT_FACTORY_MODE: "success", FACTORY_FIXTURE_TITLE: FACTORY_STATE_ISSUE_TITLE,
        FACTORY_FIXTURE_BODY: "<!-- agent-factory-state" + encoding + ":" + body.toString("base64") + " -->",
      },
    });
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /legacy factory controller cannot use modern durable state/i);
    assert.doesNotMatch(result.stderr, /UNEXPECTED_REQUEST/);
    assert.equal(existsSync(join(dir, ".global-citizen-ai-network")), false);
  }
});


test("writes compressed state losslessly once the durable Issue body approaches its size limit", async () => {
  const initial = createInitialFactoryState(1000);
  const initialBody = "Machine-managed V3 factory state. <!-- agent-factory-state:" +
    Buffer.from(JSON.stringify(initial)).toString("base64") + " -->";
  const fake = fakeApi([{
    number: 100, title: FACTORY_STATE_ISSUE_TITLE, body: initialBody,
  }]);
  const config = { repository: "owner/repo", issueNumber: 100 };
  const defaultStore = createFactoryStateStore(fake.client, config);
  const store = createFactoryStateStore(fake.client, { ...config, allowCompressedWrites: true });
  const processedEvents = Array.from({ length: 299 }, (_, index) =>
    "event-" + String(index).padStart(4, "0") + "-" + "x".repeat(189));
  const next = {
    ...initial,
    state_version: 1,
    updated_at: new Date(2000).toISOString(),
    processed_events: processedEvents,
  };

  await assert.rejects(defaultStore.write(0, next), /60,000-character safety limit/);
  assert.equal(fake.issues[0].body, initialBody);
  const result = await store.write(0, next);
  assert.equal(result.state.state_version, 1);
  assert.ok(fake.issues[0].body.includes("<!-- agent-factory-state-gzip:"));
  assert.ok(fake.issues[0].body.length < MAX_STATE_ISSUE_BODY_CHARS);
  const capacity = store.inspectCapacity(result.state);
  assert.equal(capacity.status, "healthy");
  assert.equal(capacity.issue_body.source, "persisted");
  assert.equal(capacity.issue_body.characters, fake.issues[0].body.length);
  assert.ok(capacity.issue_body.raw_projection_characters > MAX_STATE_ISSUE_BODY_CHARS);
  assert.equal(capacity.issue_body.decompressed_bytes, Buffer.byteLength(JSON.stringify(next), "utf8"));
  assert.equal(capacity.issue_body.decompressed_limit, 256 * 1024);
  assert.ok(capacity.issue_body.decompressed_utilization > 0);
  assert.equal(capacity.status, "healthy");
  assert.equal(store.inspectCapacity({ ...next }).issue_body.source, "raw_projection");
  const reloaded = await defaultStore.read();
  assert.deepEqual(reloaded.state, next);
  assert.equal(defaultStore.inspectCapacity(reloaded.state).issue_body.characters, fake.issues[0].body.length);

  const nextAgain = {
    ...next,
    state_version: 2,
    updated_at: new Date(3000).toISOString(),
    processed_events: [...processedEvents, "event-0300-" + "y".repeat(189)],
  };
  await store.write(1, nextAgain);
  assert.deepEqual((await store.read()).state, nextAgain);
  assert.equal(fake.issues.length, 1, "compressed writes must update the existing machine-managed Issue");
});

test("queue selection and candidate resolution agree for raw and gzip without network writes", t => {
  const dir = mkdtempSync(join(tmpdir(), "factory-readers-fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, "read-only-fetch.mjs");
  writeFileSync(preload, `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    const { issue, task, pull } = JSON.parse(readFileSync(process.env.FACTORY_READER_FIXTURE, "utf8"));
    globalThis.fetch = async (url, options = {}) => {
      const requestUrl = new URL(url);
      assert.equal(requestUrl.origin, "https://fixture.invalid");
      assert.equal(options.method ?? "GET", "GET", "reader must not mutate GitHub state");
      const fixtures = {
        "/repos/owner/repo/issues/100": issue,
        "/repos/owner/repo/issues/42": task,
        "/repos/owner/repo/pulls/88": pull,
        "/repos/owner/repo/issues": [task],
        "/repos/owner/repo/pulls": [],
      };
      assert.ok(Object.hasOwn(fixtures, requestUrl.pathname), "unexpected API path");
      return new Response(JSON.stringify(fixtures[requestUrl.pathname]), {
        headers: { "content-type": "application/json" },
      });
    };
  `);
  const repo = { full_name: "owner/repo" };
  const sha = "a".repeat(40);
  const ref = "ai-task/issue-42-abcdef123456";
  const task = { number: 42, state: "open", title: "[AI Task] Reader fixture", body: "", user: { login: "owner" } };
  const pull = { state: "open", body: "<!-- ai-task:42 -->", user: { login: "owner" },
    base: { ref: "main", repo }, head: { sha, ref, repo } };
  const raw = Buffer.from(JSON.stringify(createInitialFactoryState(1000)));
  const oversizedState = createInitialFactoryState(1000);
  oversizedState.system.last_error = "x".repeat(262145);
  const oversized = gzipSync(JSON.stringify(oversizedState));
  for (const entry of ["select-agent-task", "resolve-agent-task-pr"]) {
    const cli = fileURLToPath(new URL("../scripts/" + entry + ".mjs", import.meta.url));
    const outputs = [];
    for (const [kind, marker, payload] of [
      ["raw", "", raw], ["gzip", "-gzip", gzipSync(raw)], ["oversized", "-gzip", oversized],
    ]) {
      const fixture = join(dir, "fixture.json");
      const output = join(dir, entry + "-" + kind + ".txt");
      const existingOutput = "existing_output=preserve\n";
      if (kind === "oversized") writeFileSync(output, existingOutput);
      writeFileSync(fixture, JSON.stringify({ task, pull,
        issue: { number: 100, state: "open", title: FACTORY_STATE_ISSUE_TITLE,
          body: "<!-- agent-factory-state" + marker + ":" + payload.toString("base64") + " -->" },
      }));
      const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, cli], {
        encoding: "utf8", timeout: 15000, env: {
          ...process.env, NODE_OPTIONS: "", FACTORY_READER_FIXTURE: fixture, GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: repo.full_name, GITHUB_TOKEN: "fixture-not-a-token", GITHUB_API_URL: "https://fixture.invalid",
          AGENT_FACTORY_STATE_ISSUE_NUMBER: "100", AGENT_FACTORY_SKIPPED_ISSUES: "", RESOLVER_DIAGNOSTICS_OUTPUT: "",
          PULL_REQUEST_NUMBER: "88", EXPECTED_HEAD_SHA: sha, EXPECTED_HEAD_REF: ref,
        },
      });
      if (kind === "oversized") {
        assert.equal(result.error, undefined);
        assert.equal(result.signal, null);
        assert.equal(result.status, 1, result.stdout || result.stderr);
        assert.match(result.stderr, entry === "select-agent-task"
          ? /invalid compressed state/i
          : /Candidate PR metadata resolution failed: stage=read_factory_state\b/);
        assert.equal(readFileSync(output, "utf8"), existingOutput);
      } else {
        assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error ?? result.signal));
        outputs.push(readFileSync(output, "utf8"));
      }
    }
    assert.equal(outputs[0], outputs[1]);
    assert.match(outputs[1], /^issue_number=42$/m);
    if (entry === "resolve-agent-task-pr") {
      assert.match(outputs[1], /^state_issue_number=100$/m);
      assert.match(outputs[1], /^is_task_pr=true$/m);
      assert.match(outputs[1], /^is_current_head=true$/m);
    }
  }
});

test("production compressed V2 writes remain behind the shared serialized Runner queue", () => {
  const controller = readFileSync(new URL("../scripts/agent-factory-v2-controller.mjs", import.meta.url), "utf8");
  assert.match(controller, /allowCompressedWrites:\s*process\.env\.AGENT_FACTORY_ALLOW_COMPRESSED_WRITES\s*===\s*"true"/,
    "the V2 production controller must require an explicit compressed-writer rollout flag");
  assert.doesNotMatch(controller, /allowCompressedWrites:\s*true\s*[,}]/,
    "the production controller must not enable compressed writes unconditionally");

  const workflowDirectory = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
  const workflowFiles = readdirSync(workflowDirectory).filter(name => name.endsWith(".yml"));
  const sharedGroup = "global-citizen-ai-network-self-hosted-runner";
  const candidateBuildGroup = "${{ needs.resolve-candidate.outputs.is_task_pr == 'true' && 'global-citizen-ai-network-self-hosted-runner' || format('global-citizen-ai-network-readonly-build-{0}', github.run_id) }}";
  const hasSharedRunnerQueue = (block, indent, expectedGroup = sharedGroup) => {
    const lines = block.split(/\r?\n/);
    const prefix = " ".repeat(indent);
    const start = lines.findIndex(line => line === prefix + "concurrency:");
    if (start < 0) return false;
    const settings = [];
    for (const line of lines.slice(start + 1)) {
      const indentation = line.match(/^ */)[0].length;
      if (line.trim() && indentation <= indent) break;
      if (line.trim()) settings.push(line.trim());
    }
    return settings.includes("group: " + expectedGroup) &&
      settings.includes("queue: max") && settings.includes("cancel-in-progress: false");
  };

  let writerJobs = 0;
  for (const filename of workflowFiles) {
    const source = readFileSync(new URL("../.github/workflows/" + filename, import.meta.url), "utf8");
    const lines = source.split(/\r?\n/);
    const starts = [];
    for (let index = 0; index < lines.length; index += 1) {
      if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[index])) starts.push(index);
    }
    const workflowQueue = hasSharedRunnerQueue(source, 0);
    for (let index = 0; index < starts.length; index += 1) {
      const section = lines.slice(starts[index], starts[index + 1] ?? lines.length).join("\n");
      if (!section.includes("node scripts/agent-factory-v2-controller.mjs")) continue;
      writerJobs += 1;
      const isCandidateBuild = filename === "ci.yml" && lines[starts[index]].trim() === "build:";
      if (isCandidateBuild) {
        assert.ok(hasSharedRunnerQueue(section, 4, candidateBuildGroup),
          "ci.yml build must send task PR writers to the shared queue");
      } else {
        assert.ok(hasSharedRunnerQueue(section, 4) || workflowQueue,
          filename + ": every V2 state writer must use the shared serialized Runner queue");
      }
    }
  }
  assert.ok(writerJobs > 0, "the regression must discover production V2 state writers");
});
