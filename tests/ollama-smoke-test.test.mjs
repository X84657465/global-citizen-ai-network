import test from "node:test";
import assert from "node:assert/strict";
import { runOllamaSmokeTest } from "../lib/ollama-smoke-test.mjs";

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

test("selects the smallest installed model and validates a real structured generation", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/tags")) {
      return response({ models: [{ name: "large", size: 900 }, { name: "small", size: 100 }] });
    }
    return response({
      done: true,
      response: '{"status":"ok"}',
      eval_count: 4,
      prompt_eval_count: 8,
      total_duration: 123,
    });
  };
  const result = await runOllamaSmokeTest({ fetchImpl });
  assert.equal(result.model, "small");
  assert.equal(result.eval_count, 4);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.method, "POST");
  const request = JSON.parse(calls[1].options.body);
  assert.equal(request.model, "small");
  assert.equal(request.stream, false);
  assert.equal(request.options.num_predict, 32);
});

test("uses an explicitly requested installed model instead of selecting by size", async () => {
  const calls = [];
  const selected = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/api/tags")) {
      return response({
        models: [
          { name: "small", size: 100 },
          { name: "qwen3:8b", size: 900 },
        ],
      });
    }
    return response({ done: true, response: '{"status":"ok"}' });
  };

  const result = await runOllamaSmokeTest({
    modelName: "qwen3:8b",
    onModelSelected: (model) => selected.push(model),
    fetchImpl,
  });

  assert.equal(result.model, "qwen3:8b");
  assert.deepEqual(selected, ["qwen3:8b"]);
  assert.equal(JSON.parse(calls[1].options.body).model, "qwen3:8b");
});

test("fails closed when the explicitly requested model is not installed", async () => {
  let calls = 0;
  await assert.rejects(
    runOllamaSmokeTest({
      modelName: "qwen3:8b",
      fetchImpl: async () => {
        calls += 1;
        return response({ models: [{ name: "other-model", size: 100 }] });
      },
    }),
    /Requested Ollama model is not installed: qwen3:8b/,
  );
  assert.equal(calls, 1, "generation must not run when the requested model is unavailable");
});

test("normalizes a trailing slash from the Ollama base URL", async () => {
  const urls = [];
  await runOllamaSmokeTest({
    baseUrl: "http://127.0.0.1:11434/",
    fetchImpl: async (url) => {
      urls.push(url);
      return urls.length === 1
        ? response({ models: [{ name: "small", size: 1 }] })
        : response({ done: true, response: '{"status":"ok"}' });
    },
  });
  assert.deepEqual(urls, [
    "http://127.0.0.1:11434/api/tags",
    "http://127.0.0.1:11434/api/generate",
  ]);
});

test("fails when no Ollama model is installed", async () => {
  await assert.rejects(
    runOllamaSmokeTest({ fetchImpl: async () => response({ models: [] }) }),
    /No local Ollama model/,
  );
});

test("retries one transient HTTP 500 and still requires a valid generation", async () => {
  let generationCalls = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) return response({ models: [{ name: "small", size: 1 }] });
    generationCalls += 1;
    return generationCalls === 1
      ? response({}, 500)
      : response({ done: true, response: '{"status":"ok"}' });
  };
  const result = await runOllamaSmokeTest({ fetchImpl });
  assert.equal(result.model, "small");
  assert.equal(generationCalls, 2);
});

test("fails on HTTP errors from the Ollama generation endpoint", async () => {
  let calls = 0;
  await assert.rejects(
    runOllamaSmokeTest({
      fetchImpl: async () => (++calls === 1
        ? response({ models: [{ name: "small", size: 1 }] })
        : response({}, 500)),
    }),
    /generation returned HTTP 500/,
  );
});

test("fails closed when generated output is malformed or violates the schema", async () => {
  for (const generated of ["not-json", '{"status":"not-ok"}', '{"status":"ok","extra":true}']) {
    let calls = 0;
    await assert.rejects(
      runOllamaSmokeTest({
        fetchImpl: async () => (++calls === 1
          ? response({ models: [{ name: "small", size: 1 }] })
          : response({ done: true, response: generated })),
      }),
      /valid JSON|strict JSON response schema/,
    );
  }
});

test("rejects incomplete generation and invalid timeout configuration", async () => {
  let calls = 0;
  await assert.rejects(
    runOllamaSmokeTest({
      fetchImpl: async () => (++calls === 1
        ? response({ models: [{ name: "small", size: 1 }] })
        : response({ done: false, response: '{"status":"ok"}' })),
    }),
    /did not complete/,
  );
  await assert.rejects(
    runOllamaSmokeTest({ fetchImpl: async () => response({ models: [] }), timeoutMs: 1 }),
    /between 10000 and 600000/,
  );
});

test("smoke HTTP failure reports only a bounded allowlisted category", async () => {
  const marker = "private-provider-detail-do-not-log";
  const failures = [
    ["model runner unexpectedly stopped " + marker, "model_runner_failure"],
    ["unrecognized provider detail " + marker, "provider_internal_error"],
    ["model runner unexpectedly stopped " + marker.repeat(150), "unclassified"],
  ];
  for (const [error, category] of failures) {
    const fetchImpl = async (url) => url.endsWith("/api/tags")
      ? response({ models: [{ name: "small", size: 1 }] })
      : new Response(JSON.stringify({ error }), { status: 500 });
    await assert.rejects(runOllamaSmokeTest({ fetchImpl }), (failure) => {
      assert.equal(failure.message, "Ollama generation returned HTTP 500 (provider_error=" + category + ").");
      assert.ok(!failure.message.includes(marker));
      return true;
    });
  }
});

test("one deadline covers model listing, provider classification and the single retry", async () => {
  let now = 0;
  let generationCalls = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) return response({ models: [{ name: "small", size: 1 }] });
    generationCalls += 1;
    now = 9_500;
    return response({}, 500);
  };

  await assert.rejects(
    runOllamaSmokeTest({ fetchImpl, timeoutMs: 10_000, now: () => now }),
    /Ollama smoke test exceeded the configured timeout/,
  );
  assert.equal(generationCalls, 1, "retry must not start when less than its bounded delay remains");
});
