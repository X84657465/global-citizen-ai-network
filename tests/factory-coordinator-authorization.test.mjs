import test from "node:test";
import assert from "node:assert/strict";
import { EXPECTED_REPOSITORY, factoryWorkflowRole, factoryActionAuthorized, factoryActionRequiresCurrentMain, factoryActionRequiresUncachedMain, isCurrentFactoryWorkflowRevision, GitHubMainRefRateLimitError } from "../supabase/functions/factory-coordinator/authorization.ts";
import { readFactoryRequestBody } from "../supabase/functions/factory-coordinator/request-body.ts";

const repo = EXPECTED_REPOSITORY;
const workerScope = "repo/" + repo + "/factory-worker";
const smokeScope = "repo/" + repo + "/factory-smoke/123/2";
function claims(workflow, ref, event_name, extra = {}) {
  const workflowRef = repo + "/.github/workflows/" + workflow + "@" + ref;
  return { repository: repo, repository_owner: "X84657465", repository_id: "1460944830", repository_owner_id: "95466521",
    actor: "X84657465", workflow_sha: "a".repeat(40),
    workflow_ref: workflowRef, job_workflow_ref: workflowRef,
    sub: "repo:x84657465@95466521/global-citizen-ai-network@1460944830:ref:refs/heads/main",
    ref, event_name, run_id: "123", run_attempt: "2", ...extra };
}
const smoke = claims("factory-local-loop-windows-validation.yml", "refs/heads/main", "workflow_dispatch");
const worker = claims("agent-task-preflight.yml", "refs/heads/main", "schedule");

test("only lease release and publication recording may finish after main advances", () => {
  for (const action of ["acquire", "renew", "assert", "persist_state", "issue_intake_intent", "reserve_publication"]) {
    assert.equal(factoryActionRequiresCurrentMain(action), true, action + " must require current main");
  }
  for (const action of ["release", "record_publication"]) {
    assert.equal(factoryActionRequiresCurrentMain(action), false, action + " must close out a fenced operation");
  }
  assert.equal(factoryActionRequiresCurrentMain("unknown"), true, "unknown actions fail closed");
});

test("Coordinator passes the action-specific freshness decision into OIDC verification", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../supabase/functions/factory-coordinator/index.ts", import.meta.url), "utf8");
  const auth = source.indexOf("claims = await verifyGitHubActionsToken(tokenMatch[1]);");
  const parse = source.indexOf("const parsed = await readFactoryRequestBody(request);");
  assert.ok(auth >= 0 && parse > auth, "authentication must precede body parsing");
  assert.match(source, /factoryActionRequiresCurrentMain\(action\)\s*&&\s*!\(await isCurrentFactoryWorkflowRevision\(claims, fetch, factoryActionRequiresUncachedMain\(action\), request\.headers\.get\("x-github-api-token"\)\)\)/);
  assert.match(source, /instanceof GitHubMainRefRateLimitError/);
  assert.match(source, /status: 503, headers: \{ "retry-after": retryAfter \}/);
  assert.match(source, /claims\.exp <= Math\.floor\(Date\.now\(\) \/ 1000\)/);
  assert.match(source, /const rpcName = Object\.hasOwn\(RPC_ALLOWLIST, action\) \? RPC_ALLOWLIST\[action\] : undefined/);
});

test("main-ref verification uses the scoped GitHub API token", async () => {
  const sha = "a".repeat(40);
  let requestOptions;
  const fresh = await isCurrentFactoryWorkflowRevision(
    { ...worker, sha, workflow_sha: sha },
    async (_url, options) => { requestOptions = options; return Response.json({ commit: { sha } }); },
    true,
    "ghs_readonly_test",
  );
  assert.equal(fresh, true);
  assert.equal(requestOptions.headers.authorization, "Bearer ghs_readonly_test");
});

test("GitHub main-ref rate limits are retryable, not invalid OIDC", async () => {
  const sha = "a".repeat(40);
  await assert.rejects(
    isCurrentFactoryWorkflowRevision(
      { ...worker, sha, workflow_sha: sha },
      async () => new Response("rate limited", { status: 429, headers: { "retry-after": "120" } }),
      true,
      "ghs_readonly_test",
    ),
    error => error instanceof GitHubMainRefRateLimitError && error.retryAfter === "120",
  );
});

test("validation can exercise all existing smoke RPCs only in its own run/attempt", () => {
  assert.equal(factoryWorkflowRole(smoke), "smoke");
  for (const action of ["acquire", "renew", "release", "assert", "persist_state", "reserve_publication", "record_publication"]) {
    assert.equal(factoryActionAuthorized(smoke, action, smokeScope), true);
    assert.equal(factoryActionAuthorized(smoke, action, workerScope), false);
  }
});
test("smoke cannot reserve real issues or write another attempt's scope", () => {
  assert.equal(factoryActionAuthorized(smoke, "issue_intake_intent", smokeScope), false);
  assert.equal(factoryActionAuthorized(smoke, "acquire", smokeScope.replace(/2$/, "1")), false);
  assert.equal(factoryActionAuthorized(smoke, "acquire", "repo/" + repo + "/factory-smoke/124/2"), false);
});
test("trusted main preflight can access the worker scope but not smoke or arbitrary RPCs", () => {
  assert.equal(factoryWorkflowRole(worker), "worker");
  assert.equal(factoryActionAuthorized(worker, "issue_intake_intent", workerScope), true);
  assert.equal(factoryActionAuthorized(worker, "persist_state", smokeScope), false);
  assert.equal(factoryActionAuthorized(worker, "constructor", workerScope), false);
});
test("PR preflight cannot obtain production scope", () => {
  const pr = claims("agent-task-preflight.yml", "refs/pull/706/merge", "pull_request");
  assert.equal(factoryWorkflowRole(pr), null);
  assert.equal(factoryActionAuthorized(pr, "acquire", workerScope), false);
});
test("workflow reference must match exact repository, path, ref and event", () => {
  for (const c of [{ ...smoke, repository: "other/repo" }, { ...smoke, workflow_ref: "other/repo/.github/workflows/factory-local-loop-windows-validation.yml@refs/pull/706/merge" }, { ...smoke, ref: "refs/pull/707/merge" }, { ...smoke, event_name: "push" }, { ...worker, ref: "refs/heads/other" }]) assert.equal(factoryWorkflowRole(c), null);
});
test("smoke credentials are bound to the repository owner while worker intake remains event-driven", () => {
  for (const candidate of [
    { ...smoke, actor: "untrusted-contributor" },
    { ...claims("factory-local-loop-windows-validation.yml", "refs/heads/feat/factory-local-loop-v1", "push"), actor: "untrusted-contributor" },
    { ...claims("factory-local-loop-windows-validation.yml", "refs/heads/main", "workflow_dispatch"), actor: "untrusted-contributor" },
  ]) {
    assert.equal(factoryWorkflowRole(candidate), null);
    assert.equal(factoryActionAuthorized(candidate, "acquire", smokeScope), false);
  }
  const issueTriggeredWorker = { ...claims("agent-task-preflight.yml", "refs/heads/main", "issues"), actor: "issue-author" };
  assert.equal(factoryWorkflowRole(issueTriggeredWorker), "worker");
  assert.equal(factoryActionAuthorized(issueTriggeredWorker, "issue_intake_intent", workerScope), true,
    "ordinary issue authors may request intake only through the trusted main preflight workflow");
});

test("server-side OIDC roles bind the exact subject and reject unexpected reusable workflows", () => {
  for (const candidate of [smoke, worker]) {
    assert.equal(factoryWorkflowRole(candidate), candidate === smoke ? "smoke" : "worker");
    assert.equal(factoryWorkflowRole({ ...candidate, sub: undefined }), null, "missing subject must fail closed");
    assert.equal(factoryWorkflowRole({ ...candidate, sub: "repo:other-owner/other-repo:ref:refs/heads/main" }), null,
      "subject from another repository must be rejected");
    assert.equal(factoryWorkflowRole({ ...candidate, sub: "repo:" + repo.toLowerCase() + ":pull_request" }), null,
      "pull-request subject must not authorize a main-branch worker");
    assert.equal(factoryWorkflowRole({ ...candidate, job_workflow_ref: "other/repo/.github/workflows/reusable.yml@refs/heads/main" }), null,
      "unexpected reusable workflow identity must be rejected");
    const differentCasePath = candidate.workflow_ref.replace("/.github/workflows/", "/.github/Workflows/");
    assert.equal(factoryWorkflowRole({ ...candidate, workflow_ref: differentCasePath, job_workflow_ref: differentCasePath }), null,
      "case-distinct workflow files must not inherit trusted identity");
    assert.equal(factoryWorkflowRole({ ...candidate, job_workflow_ref: differentCasePath }), null,
      "reusable workflow identity must also preserve path case");
    const differentCaseRef = candidate.workflow_ref.replace("@refs/heads/main", "@refs/heads/Main");
    assert.equal(factoryWorkflowRole({ ...candidate, workflow_ref: differentCaseRef, job_workflow_ref: differentCaseRef }), null,
      "case-distinct Git refs must not inherit trusted identity");
    assert.equal(factoryWorkflowRole({ ...candidate, job_workflow_ref: differentCaseRef }), null);
    const lowerRepoRef = candidate.workflow_ref.replace(repo, repo.toLowerCase());
    assert.equal(factoryWorkflowRole({ ...candidate, workflow_ref: lowerRepoRef, job_workflow_ref: lowerRepoRef }), candidate === smoke ? "smoke" : "worker",
      "repository login casing alone remains compatible");
  }
  assert.equal(factoryWorkflowRole({ ...smoke, job_workflow_ref: undefined }), "smoke",
    "standard workflows may omit job_workflow_ref");
});

test("repository owner and trusted workflow SHA claims are mandatory", () => {
  for (const candidate of [
    { ...smoke, repository_owner: "other-owner" },
    { ...smoke, repository_id: "999" },
    { ...smoke, repository_owner_id: "999" },
    { ...smoke, workflow_sha: "invalid" },
    { ...worker, repository_owner: "other-owner" },
    { ...worker, workflow_sha: "invalid" },
  ]) {
    assert.equal(factoryWorkflowRole(candidate), null);
  }
});

test("legacy pull_request, feature push, and non-main dispatch smoke roles are rejected", () => {
  for (const candidate of [
    claims("factory-local-loop-windows-validation.yml", "refs/pull/706/merge", "pull_request"),
    claims("factory-local-loop-windows-validation.yml", "refs/heads/feat/factory-local-loop-v1", "push"),
    claims("factory-local-loop-windows-validation.yml", "refs/heads/feat/factory-local-loop-v1", "workflow_dispatch"),
    claims("factory-local-loop-windows-validation.yml", "refs/heads/codex/factory-p0-local-loop-682", "workflow_dispatch"),
  ]) {
    assert.equal(factoryWorkflowRole(candidate), null);
    assert.equal(factoryActionAuthorized(candidate, "acquire", smokeScope), false);
  }
});

test("target-event claims cannot authorize coordinator access without a verified candidate binding", () => {
  const target = claims("factory-local-loop-windows-validation.yml", "refs/heads/main", "pull_request_target", {
    base_ref: "main",
    head_ref: "codex/factory-global-system-breaker-v1",
    sha: "a".repeat(40),
    aud: "gcan-factory-control-plane",
  });
  for (const c of [
    target,
    { ...target, sha: "d7e4827d02bf39731bbb7b7f43e9724fd5811332" },
    { ...target, pull_request_number: 789, candidate_sha: "d7e4827d02bf39731bbb7b7f43e9724fd5811332" },
    { ...target, head_ref: "other-branch" },
    { ...target, repository: "other/repo" },
    { ...target, workflow_ref: worker.workflow_ref },
  ]) {
    assert.equal(factoryWorkflowRole(c), null);
    for (const action of ["acquire", "renew", "release", "assert", "persist_state", "reserve_publication", "record_publication", "issue_intake_intent"]) {
      assert.equal(factoryActionAuthorized(c, action, smokeScope), false);
      assert.equal(factoryActionAuthorized(c, action, workerScope), false);
    }
  }
});


test("accepts only the current main run and workflow SHA for smoke authorization", async () => {
  const currentSha = "c".repeat(40);
  const currentSmoke = { ...smoke, sha: currentSha, workflow_sha: currentSha };
  const currentMainFetch = async (input, init) => {
    assert.equal(String(input), "https://api.github.com/repos/" + repo + "/branches/main");
    assert.equal(init?.cache, "no-store");
    return new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentSmoke, currentMainFetch), true);
  assert.equal(await isCurrentFactoryWorkflowRevision({ ...currentSmoke, workflow_sha: "d".repeat(40) }, currentMainFetch), false);
  assert.equal(await isCurrentFactoryWorkflowRevision({ ...currentSmoke, sha: "e".repeat(40) }, currentMainFetch), false);
});

test("checks the current main SHA for the trusted preflight worker role too", async () => {
  const currentSha = "f".repeat(40);
  const currentWorker = { ...worker, sha: currentSha, workflow_sha: currentSha };
  const currentMainFetch = async () => new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  assert.equal(await isCurrentFactoryWorkflowRevision(currentWorker, currentMainFetch), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(currentWorker, async () =>
    new Response(JSON.stringify({ commit: { sha: "e".repeat(40) } }), { status: 200 })), false);
});

test("fails closed when GitHub cannot provide current main provenance", async () => {
  const currentSmoke = { ...smoke, sha: "f".repeat(40), workflow_sha: "f".repeat(40) };
  let unavailableCalls = 0;
  const unavailable = async () => { unavailableCalls += 1; return new Response("unavailable", { status: 503 }); };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentSmoke, unavailable), false);
  assert.equal(unavailableCalls, 1, "valid claims must reach the unavailable GitHub response");
  let malformedCalls = 0;
  const malformed = async () => {
    malformedCalls += 1;
    return new Response(JSON.stringify({ commit: { sha: "not-a-sha" } }), { status: 200 });
  };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentSmoke, malformed), false);
  assert.equal(malformedCalls, 1, "valid claims must reach the malformed GitHub response");
});


test("caches freshness only within the same OIDC run attempt and rechecks a GitHub re-run", async () => {
  const currentSha = "f".repeat(40);
  const currentRun = {
    ...smoke,
    sha: currentSha,
    workflow_sha: currentSha,
    run_id: "991827",
    run_attempt: "1",
    exp: Math.floor(Date.now() / 1000) + 300,
  };
  let fetchCalls = 0;
  const currentMainFetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, currentMainFetch), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, async () => {
    throw new Error("same run attempt should use its successful freshness cache");
  }), true);
  assert.equal(fetchCalls, 1, "repeated Coordinator RPCs in one run attempt must not spend one GitHub API request each");

  const rerun = { ...currentRun, run_attempt: "2" };
  assert.equal(await isCurrentFactoryWorkflowRevision(rerun, async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ commit: { sha: "e".repeat(40) } }), { status: 200 });
  }), false, "a GitHub re-run has a new attempt and must revalidate against current main");
  assert.equal(fetchCalls, 2);
});

test("critical actions recheck main within a run attempt and invalidate a stale positive cache", async () => {
  const currentSha = "a".repeat(40);
  const movedSha = "b".repeat(40);
  const response = (sha) => async () => new Response(JSON.stringify({ commit: { sha } }), { status: 200 });
  for (const [index, action] of ["acquire", "renew", "assert", "persist_state", "reserve_publication", "issue_intake_intent"].entries()) {
    const currentRun = { ...worker, sha: currentSha, workflow_sha: currentSha,
      run_id: String(991900 + index), exp: Math.floor(Date.now() / 1000) + 300 };
    assert.equal(factoryActionRequiresUncachedMain(action), true, action);
    assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, response(currentSha)), true);
    assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, response(movedSha), factoryActionRequiresUncachedMain(action)), false, action);
    assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, response(movedSha)), false, "stale positive cache must be evicted");
  }
});

test("critical API failure clears the positive cache while ordinary renewal remains bounded", async () => {
  const currentSha = "a".repeat(40);
  const currentRun = { ...worker, sha: currentSha, workflow_sha: currentSha,
    run_id: "991999", exp: Math.floor(Date.now() / 1000) + 300 };
  const current = async () => new Response(JSON.stringify({ commit: { sha: currentSha } }), { status: 200 });
  const unavailable = async () => { throw new Error("GitHub unavailable"); };
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, current), true);
  for (const action of ["acquire", "renew", "assert", "persist_state", "reserve_publication", "issue_intake_intent"]) {
    assert.equal(factoryActionRequiresUncachedMain(action), true, action);
  }
  for (const action of ["release", "record_publication"]) {
    assert.equal(factoryActionRequiresUncachedMain(action), false, action);
  }
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, unavailable, factoryActionRequiresUncachedMain("renew")), false,
    "renew must fail closed when the uncached current-main check is unavailable");
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, unavailable, factoryActionRequiresUncachedMain("persist_state")), false,
    "persist_state must fail closed when the uncached current-main check is unavailable");
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, unavailable, factoryActionRequiresUncachedMain("reserve_publication")), false);
  assert.equal(await isCurrentFactoryWorkflowRevision(currentRun, unavailable), false);
});

const makeRequest = (body, headers) => new Request("https://example.invalid", { method: "POST", body, headers, duplex: "half" });
const tooLarge = { ok: false, status: 413, error: "request_too_large" };
const invalid = { ok: false, status: 400, error: "invalid_json_body" };
test("Coordinator rejects declared oversize without consuming the request", async () => {
  const request = makeRequest('{}', { "content-length": "100" });
  assert.deepEqual(await readFactoryRequestBody(request, 16), tooLarge);
  assert.equal(request.bodyUsed, false);
});
test("Coordinator cancels an oversized chunked stream without waiting for EOF", { timeout: 2000 }, async () => {
  let cancelled = false;
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(9)); c.enqueue(new Uint8Array(9)); }, cancel() { cancelled = true; } });
  assert.deepEqual(await readFactoryRequestBody(makeRequest(stream), 16), tooLarge);
  assert.equal(cancelled, true);
});
test("Coordinator cancels a stalled body even when its prefix is valid JSON", { timeout: 2000 }, async () => {
  for (const prefix of ["{", "{}"]) {
    let cancelled = false;
    const stream = new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode(prefix)); },
      cancel() { cancelled = true; },
    });
    assert.deepEqual(await readFactoryRequestBody(makeRequest(stream), 16, 30), invalid);
    assert.equal(cancelled, true);
  }
});
test("Coordinator counts UTF-8 bytes and decodes split multibyte characters at the limit", async () => {
  const payload = JSON.stringify({ x: "漢" });
  const bytes = new TextEncoder().encode(payload);
  assert.deepEqual(await readFactoryRequestBody(makeRequest(payload), bytes.length - 1), tooLarge);
  const split = new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 7)); c.enqueue(bytes.slice(7)); c.close(); } });
  assert.deepEqual(await readFactoryRequestBody(makeRequest(split), bytes.length), { ok: true, body: { x: "漢" } });
});
test("Coordinator rejects malformed JSON, non-object bodies and invalid UTF-8", async () => {
  for (const body of ["{", "[]", "null", new Uint8Array([123, 34, 120, 34, 58, 34, 255, 34, 125])]) {
    assert.deepEqual(await readFactoryRequestBody(makeRequest(body)), invalid);
  }
});
test("Coordinator rejects an invalid bearer without consuming even an oversized body", { timeout: 2000 }, async () => {
  let handler;
  const previous = globalThis.Deno;
  try {
    globalThis.Deno = { serve: callback => { handler = callback; } };
    await import("../supabase/functions/factory-coordinator/index.ts");
    assert.equal(typeof handler, "function");
    const request = makeRequest(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1_048_577)); } }), { authorization: "Bearer invalid" });
    const response = await handler(request);
    assert.equal(response.status, 401);
    assert.equal(request.bodyUsed, false);
    await request.body.cancel();
  } finally {
    if (previous === undefined) delete globalThis.Deno;
    else globalThis.Deno = previous;
  }
});

test("Coordinator rejects a token expiring during main freshness before privileged RPC", async () => {
  // All credentials are synthetic and all network requests are intercepted.
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["sign", "verify"]);
  const publicJwk = await crypto.subtle.exportKey("jwk", publicKey);
  const exp = 2_000_000_001;
  const currentSha = "a".repeat(40);
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = encode({ alg: "RS256", kid: "test-key" }) + "." + encode({
    ...worker, sha: currentSha, workflow_sha: currentSha, iss: "https://token.actions.githubusercontent.com",
    aud: "gcan-factory-control-plane", exp,
  });
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(unsigned));
  const token = unsigned + "." + Buffer.from(signature).toString("base64url");
  const previous = { deno: globalThis.Deno, fetch: globalThis.fetch, now: Date.now };
  let handler;
  let now = exp - 1;
  let advanceDuringFreshness = false;
  let rateLimitFreshness = false;
  let rpcCalls = 0;
  let freshnessCalls = 0;
  try {
    globalThis.Deno = {
      serve: callback => { handler = callback; },
      env: { get: key => ({ SUPABASE_URL: "https://coordinator.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-test-key" })[key] },
    };
    Date.now = () => now * 1000;
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input);
      if (url === "https://token.actions.githubusercontent.com/.well-known/jwks") {
        return Response.json({ keys: [{ ...publicJwk, kid: "test-key" }] });
      }
      if (url === "https://api.github.com/repos/" + repo + "/branches/main") {
        freshnessCalls++;
        assert.equal(init.headers?.authorization, "Bearer ghs_test_readonly");
        if (rateLimitFreshness) return new Response("rate limited", { status: 429, headers: { "retry-after": "120" } });
        if (advanceDuringFreshness) now = exp;
        return Response.json({ commit: { sha: currentSha } });
      }
      if (url === "https://coordinator.invalid/rest/v1/rpc/factory_acquire_lease") {
        rpcCalls++;
        return Response.json({ acquired: true });
      }
      throw new Error("Unexpected test fetch: " + url);
    };
    await import("../supabase/functions/factory-coordinator/index.ts?expiry-boundary");
    assert.equal(typeof handler, "function");
    const request = () => makeRequest(JSON.stringify({
      action: "acquire", args: { p_owner_id: "github-actions:123:2", p_scope_key: workerScope },
    }), { authorization: "Bearer " + token, "x-github-api-token": "ghs_test_readonly" });
    const valid = await handler(request());
    assert.equal(valid.status, 200, "positive control must dispatch an unexpired authenticated request");
    assert.equal(rpcCalls, 1);
    assert.equal(freshnessCalls, 1);
    for (const invalidBody of [{}, { action: "unknown", args: {} }, { action: "acquire", args: [] }]) {
      const rejected = await handler(makeRequest(JSON.stringify(invalidBody), { authorization: "Bearer " + token }));
      assert.equal(rejected.status, 400);
      assert.deepEqual(await rejected.json(), { error: "unsupported_factory_action" });
      assert.equal(freshnessCalls, 1, "invalid action or args must not perform main lookup");
      assert.equal(rpcCalls, 1);
    }
    advanceDuringFreshness = true;
    const expired = await handler(request());
    assert.equal(freshnessCalls, 2, "critical operation must recheck main");
    assert.equal(expired.status, 401);
    assert.equal(rpcCalls, 1, "expired token must not dispatch a second privileged RPC");
    now = exp - 1;
    advanceDuringFreshness = false;
    rateLimitFreshness = true;
    const rateLimited = await handler(request());
    assert.equal(rateLimited.status, 503);
    assert.equal(rateLimited.headers.get("retry-after"), "120");
    assert.deepEqual(await rateLimited.json(), { error: "github_api_rate_limited" });
    assert.equal(rpcCalls, 1, "rate-limited freshness must not dispatch a privileged RPC");
  } finally {
    Date.now = previous.now;
    globalThis.fetch = previous.fetch;
    if (previous.deno === undefined) delete globalThis.Deno;
    else globalThis.Deno = previous.deno;
  }
});

{
const currentSha = "a".repeat(40);
const movedSha = "b".repeat(40);
const response = sha => new Response(JSON.stringify({ commit: { sha } }), { status: 200 });
function workerClaims(runId) {
  return { repository: EXPECTED_REPOSITORY, repository_owner: "X84657465", repository_id: "1460944830", repository_owner_id: "95466521", actor: "X84657465", ref: "refs/heads/main", event_name: "schedule", workflow_ref: EXPECTED_REPOSITORY + "/.github/workflows/agent-task-preflight.yml@refs/heads/main", sub: "repo:x84657465@95466521/global-citizen-ai-network@1460944830:ref:refs/heads/main", sha: currentSha, workflow_sha: currentSha, run_id: runId, run_attempt: "1", exp: Math.floor(Date.now() / 1000) + 300 };
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
test("a delayed positive freshness response cannot restore the cache after a concurrent negative check", async () => {
  const claims = workerClaims("990001");
  const slow = deferred();
  const older = isCurrentFactoryWorkflowRevision(claims, () => slow.promise, true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(movedSha), true), false);
  slow.resolve(response(currentSha));
  assert.equal(await older, false, "overlapping response must fail closed after a negative check");
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(movedSha)), false);
});
test("a late negative response clears a positive cache established while it was pending", async () => {
  const claims = workerClaims("990002");
  const slow = deferred();
  const older = isCurrentFactoryWorkflowRevision(claims, () => slow.promise, true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(currentSha), true), true);
  slow.resolve(response(movedSha));
  assert.equal(await older, false);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(movedSha)), false);
});
test("concurrent positive checks preserve normal cache behavior", async () => {
  const claims = workerClaims("990003");
  const slow = deferred();
  const older = isCurrentFactoryWorkflowRevision(claims, () => slow.promise, true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(currentSha), true), true);
  slow.resolve(response(currentSha));
  assert.equal(await older, true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => { throw new Error("cache expected"); }), true);
});
test("a concurrent HTTP failure invalidates a delayed positive response; a later fresh check can recover", async () => {
  const claims = workerClaims("990004");
  const slow = deferred();
  const older = isCurrentFactoryWorkflowRevision(claims, () => slow.promise, true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => new Response("unavailable", { status: 503 }), true), false);
  slow.resolve(response(currentSha));
  assert.equal(await older, false);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(currentSha)), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => { throw new Error("cache expected"); }), true);
});
test("a thrown concurrent check clears a positive cache without affecting another run attempt", async () => {
  const claims = workerClaims("990005");
  const other = { ...claims, run_attempt: "2" };
  const slow = deferred();
  const older = isCurrentFactoryWorkflowRevision(claims, () => slow.promise, true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(currentSha), true), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(other, async () => response(currentSha), true), true);
  slow.resolve(Promise.reject(new Error("network error")));
  assert.equal(await older, false);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(movedSha)), false);
  assert.equal(await isCurrentFactoryWorkflowRevision(other, async () => { throw new Error("cache expected"); }), true);
});
test("cache cannot bypass an outstanding same-attempt freshness check", async () => {
  const claims = workerClaims("990006");
  const slow = deferred();
  const older = isCurrentFactoryWorkflowRevision(claims, () => slow.promise, true);
  try {
    assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(currentSha), true), true);
    let fetches = 0;
    const third = await isCurrentFactoryWorkflowRevision(claims, async () => {
      fetches++;
      return response(movedSha);
    });
    assert.equal(third, false, "must not reuse provisional cache while another check is outstanding");
    assert.equal(fetches, 1);
  } finally {
    slow.resolve(response(movedSha));
    await older;
  }
});
test("settled successful cache remains usable", async () => {
  const claims = workerClaims("990007");
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => response(currentSha), true), true);
  assert.equal(await isCurrentFactoryWorkflowRevision(claims, async () => { throw new Error("cache expected"); }), true);
});
}
