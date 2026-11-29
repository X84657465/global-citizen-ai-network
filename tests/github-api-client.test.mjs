import test from "node:test";
import assert from "node:assert/strict";
import { createGitHubApiClient, GitHubApiError } from "../lib/github-api-client.mjs";

const response = (status, body = {}, headers = {}) => ({
  ok: status >= 200 && status < 300, status, statusText: "status " + status,
  headers: { get: (key) => headers[key.toLowerCase()] ?? null },
  text: async () => body === null ? "" : typeof body === "string" ? body : JSON.stringify(body),
});

test("retries GET on 5xx with bounded exponential delay", async () => {
  const calls = []; const delays = [];
  const sequence = [response(503, { message: "upstream" }), response(200, { ok: true })];
  const client = createGitHubApiClient({ token: "test", fetchImpl: async () => { calls.push(1); return sequence.shift(); }, sleep: async (ms) => delays.push(ms) });
  assert.deepEqual(await client.request("/repos/example/repo"), { ok: true });
  assert.equal(calls.length, 2); assert.deepEqual(delays, [500]);
});

test("never blindly retries POST after an ambiguous server response", async () => {
  let calls = 0;
  const client = createGitHubApiClient({ fetchImpl: async () => { calls += 1; return response(502, { message: "gateway" }); }, sleep: async () => {} });
  await assert.rejects(client.request("/repos/example/repo/pulls", { method: "POST", body: { title: "draft" } }), GitHubApiError);
  assert.equal(calls, 1);
});

test("honors Retry-After for rate-limited safe requests", async () => {
  const delays = []; let calls = 0;
  const client = createGitHubApiClient({ now: () => 1_000_000, fetchImpl: async () => { calls += 1; return calls === 1 ? response(429, { message: "rate limit" }, { "retry-after": "2" }) : response(200, { ok: true }); }, sleep: async (ms) => delays.push(ms) });
  assert.deepEqual(await client.request("/rate_limit"), { ok: true });
  assert.deepEqual(delays, [2000]);
});

test("does not retry permission errors", async () => {
  let calls = 0;
  const client = createGitHubApiClient({ fetchImpl: async () => { calls += 1; return response(403, { message: "Resource not accessible by integration" }); }, sleep: async () => {} });
  await assert.rejects(client.request("/repos/example/repo/issues"), (error) => error.status === 403 && error.rateLimited === false);
  assert.equal(calls, 1);
});

test("honors the rate-limit reset header for secondary rate limits", async () => {
  const delays = []; let calls = 0;
  const client = createGitHubApiClient({ now: () => 1_000_000, fetchImpl: async () => { calls += 1; return calls === 1 ? response(403, { message: "You have exceeded a secondary rate limit." }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1002" }) : response(200, { ok: true }); }, sleep: async (ms) => delays.push(ms) });
  assert.deepEqual(await client.request("/repos/example/repo/issues"), { ok: true });
  assert.deepEqual(delays, [2000]);
});

test("does not retry 404 or 422 validation errors", async () => {
  for (const status of [404, 422]) {
    let calls = 0;
    const client = createGitHubApiClient({ fetchImpl: async () => { calls += 1; return response(status, { message: "permanent" }); }, sleep: async () => {} });
    await assert.rejects(client.request("/repos/example/repo/issues"), (error) => error.status === status);
    assert.equal(calls, 1);
  }
});

test("rejects invalid JSON success responses without retry", async () => {
  let calls = 0;
  const client = createGitHubApiClient({ fetchImpl: async () => { calls += 1; return response(200, "not-json"); }, sleep: async () => {} });
  await assert.rejects(client.request("/repos/example/repo"), /invalid JSON/);
  assert.equal(calls, 1);
});
test("surfaces long rate-limit waits to the controller instead of sleeping through the worker timeout", async () => {
  let calls = 0; const delays = [];
  const client = createGitHubApiClient({ now: () => 1_000_000, maxInlineRetryDelayMs: 30_000, fetchImpl: async () => { calls += 1; return response(429, { message: "rate limit" }, { "retry-after": "300" }); }, sleep: async (ms) => delays.push(ms) });
  await assert.rejects(client.request("/rate_limit"), (error) => error.status === 429 && error.retryAfterMs === 300_000);
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
});

test("retries an explicitly retry-safe PATCH after a transient server error", async () => {
  let calls = 0;
  const delays = [];
  const client = createGitHubApiClient({
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? response(503, { message: "temporarily unavailable" })
        : response(200, { updated: true });
    },
    sleep: async (ms) => delays.push(ms),
  });

  assert.deepEqual(await client.request("/repos/example/repo/issues/7", {
    method: "PATCH",
    retrySafe: true,
    body: { state: "closed" },
  }), { updated: true });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [500]);
});

test("does not retry PATCH unless the caller explicitly marks it retry-safe", async () => {
  let calls = 0;
  const client = createGitHubApiClient({
    fetchImpl: async () => {
      calls += 1;
      return response(503, { message: "temporarily unavailable" });
    },
    sleep: async () => {},
  });

  await assert.rejects(client.request("/repos/example/repo/issues/7", {
    method: "PATCH",
    body: { state: "closed" },
  }), (error) => error.status === 503);
  assert.equal(calls, 1);
});

test("retries a safe request after a transient network failure", async () => {
  let calls = 0;
  const delays = [];
  const client = createGitHubApiClient({
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new Error("socket reset");
      return response(200, { recovered: true });
    },
    sleep: async (ms) => delays.push(ms),
  });

  assert.deepEqual(await client.request("/repos/example/repo"), { recovered: true });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [500]);
});

test("never retries POST even when retrySafe is mistakenly requested", async () => {
  let calls = 0;
  const client = createGitHubApiClient({
    fetchImpl: async () => {
      calls += 1;
      return response(503, { message: "ambiguous gateway failure" });
    },
    sleep: async () => {},
  });

  await assert.rejects(client.request("/repos/example/repo/issues", {
    method: "POST",
    retrySafe: true,
    body: { title: "must not duplicate" },
  }), (error) => error.status === 503);
  assert.equal(calls, 1);
});

test("honors HTTP-date Retry-After values for rate-limited safe requests", async () => {
  const now = 1_000_000;
  const retryAt = new Date(now + 2_000).toUTCString();
  const delays = [];
  let calls = 0;
  const client = createGitHubApiClient({
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? response(429, { message: "rate limit" }, { "retry-after": retryAt })
        : response(200, { ok: true });
    },
    sleep: async (ms) => delays.push(ms),
  });

  assert.deepEqual(await client.request("/rate_limit"), { ok: true });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [2_000]);
});

test("surfaces long HTTP-date Retry-After waits instead of sleeping inside the worker", async () => {
  const now = 1_000_000;
  const retryAt = new Date(now + 300_000).toUTCString();
  const delays = [];
  let calls = 0;
  const client = createGitHubApiClient({
    now: () => now,
    maxInlineRetryDelayMs: 30_000,
    fetchImpl: async () => {
      calls += 1;
      return response(429, { message: "rate limit" }, { "retry-after": retryAt });
    },
    sleep: async (ms) => delays.push(ms),
  });

  await assert.rejects(
    client.request("/rate_limit"),
    (error) => error.status === 429 && error.retryAfterMs === 300_000,
  );
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
});

test("falls back to the rate-limit reset when Retry-After is an invalid date", async () => {
  const delays = [];
  let calls = 0;
  const client = createGitHubApiClient({
    now: () => 1_000_000,
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? response(403, { message: "You have exceeded a secondary rate limit." }, {
            "retry-after": "not-a-valid-http-date",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "1002",
          })
        : response(200, { ok: true });
    },
    sleep: async (ms) => delays.push(ms),
  });

  assert.deepEqual(await client.request("/repos/example/repo/issues"), { ok: true });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [2000]);
});

test("non-JSON HTTP errors preserve retry semantics", async () => {
  for (const [status, headers, delay] of [
    [502, {}, 500],
    [429, {"retry-after": "2"}, 2000],
    [403, {"x-ratelimit-remaining": "0", "x-ratelimit-reset": "1002"}, 2000],
    [403, {"retry-after": "1"}, 1000],
  ]) {
    let calls = 0;
    const delays = [];
    const client = createGitHubApiClient({
      now: () => 1_000_000,
      fetchImpl: async () => ++calls === 1 ? response(status, "<html>gateway</html>", headers) : response(200, {recovered: true}),
      sleep: async ms => delays.push(ms),
    });
    assert.deepEqual(await client.request("/fixture"), {recovered: true});
    assert.equal(calls, 2);
    assert.deepEqual(delays, [delay]);
  }
});

test("403 Retry-After works for JSON, HEAD and unreadable bodies", async () => {
  for (const mode of ["json", "head", "body-error"]) {
    let calls = 0;
    const delays = [];
    const client = createGitHubApiClient({
      fetchImpl: async () => {
        if (++calls !== 1) return response(200, {recovered: true});
        const reply = response(403, {message: "Forbidden"}, {"retry-after": "1"});
        if (mode === "body-error") reply.text = async () => { throw new Error("body read failed"); };
        return reply;
      },
      sleep: async ms => delays.push(ms),
    });
    assert.deepEqual(await client.request("/fixture", {method: mode === "head" ? "HEAD" : "GET"}), mode === "head" ? null : {recovered: true});
    assert.equal(calls, 2);
    assert.deepEqual(delays, [1000]);
  }
});

test("non-JSON POST failures retain HTTP evidence without retrying writes", async () => {
  for (const [status, body, rateLimited] of [
    [429, "<html>limited</html>", true],
    [403, {message: "Forbidden"}, true],
    [502, "<html>gateway</html>", false],
  ]) {
    let calls = 0;
    const delays = [];
    const client = createGitHubApiClient({
      fetchImpl: async () => { calls++; return response(status, body, {"retry-after": "1"}); },
      sleep: async ms => delays.push(ms),
    });
    await assert.rejects(client.request("/fixture", {method: "POST", retrySafe: true}), error =>
      error instanceof GitHubApiError && error.status === status && error.rateLimited === rateLimited && error.retryAfter === "1");
    assert.equal(calls, 1);
    assert.deepEqual(delays, []);
  }
});

test("invalid Retry-After alone does not turn a permission denial into a retry", async () => {
  let calls = 0;
  const client = createGitHubApiClient({
    fetchImpl: async () => { calls++; return response(403, "<html>Forbidden</html>", {"retry-after": "invalid"}); },
    sleep: async () => { throw new Error("unexpected retry"); },
  });
  await assert.rejects(client.request("/fixture"), error => error.status === 403 && !error.rateLimited);
  assert.equal(calls, 1);
});

test("non-JSON rate-limit errors honor the inline delay cap", async () => {
  let calls = 0;
  const client = createGitHubApiClient({
    fetchImpl: async () => { calls++; return response(429, "<html>limited</html>", {"retry-after": "300"}); },
    sleep: async () => { throw new Error("unexpected sleep"); },
  });
  await assert.rejects(client.request("/fixture"), error => error.rateLimited && error.retryAfterMs === 300000);
  assert.equal(calls, 1);
});
