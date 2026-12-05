import { classifyOllamaHttpError } from "./ollama-generate-stream.mjs";

const SMOKE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: {
    status: { type: "string", enum: ["ok"] },
  },
};

export async function runOllamaSmokeTest(options = {}) {
  const baseUrl = String(options.baseUrl ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 180_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10_000 || timeoutMs > 600_000) {
    throw new TypeError("Ollama smoke timeout must be between 10000 and 600000 milliseconds.");
  }

  // One monotonic deadline covers model discovery, both generation attempts,
  // provider-error classification, retry delay and response validation.
  // Tests may inject a deterministic clock; production always uses performance.now().
  const now = typeof options.now === "function" ? options.now : () => performance.now();
  const deadline = now() + timeoutMs;
  const remainingMs = () => {
    const remaining = Math.floor(deadline - now());
    if (!Number.isSafeInteger(remaining) || remaining < 1) {
      throw new Error("Ollama smoke test exceeded the configured timeout.");
    }
    return remaining;
  };

  let tagsResponse;
  try {
    tagsResponse = await fetchImpl(baseUrl + "/api/tags", {
      signal: AbortSignal.timeout(Math.min(remainingMs(), 10_000)),
    });
  } catch {
    remainingMs();
    throw new Error("Ollama model listing request failed.");
  }
  remainingMs();
  if (!tagsResponse.ok) throw new Error("Ollama model listing returned HTTP " + tagsResponse.status + ".");
  let tags;
  try { tags = await tagsResponse.json(); }
  catch {
    remainingMs();
    throw new Error("Ollama model listing was not valid JSON.");
  }
  remainingMs();

  const models = Array.isArray(tags?.models)
    ? tags.models.filter((model) => typeof model?.name === "string" && model.name.length > 0)
    : [];
  if (models.length === 0) throw new Error("No local Ollama model is installed.");

  const requestedModel = typeof options.modelName === "string" && options.modelName.trim()
    ? options.modelName.trim()
    : null;
  let selectedModel;
  if (requestedModel) {
    selectedModel = models.find((candidate) => candidate.name === requestedModel);
    if (!selectedModel) {
      throw new Error("Requested Ollama model is not installed: " + requestedModel + ".");
    }
  } else {
    models.sort((a, b) => (Number.isFinite(a.size) ? a.size : Number.MAX_SAFE_INTEGER) -
      (Number.isFinite(b.size) ? b.size : Number.MAX_SAFE_INTEGER));
    selectedModel = models[0];
  }
  const model = selectedModel.name;
  if (typeof options.onModelSelected === "function") options.onModelSelected(model);
  remainingMs();

  const generationRequest = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      system: "Return exactly one JSON object matching the supplied schema. Do not use tools.",
      prompt: "Respond with the JSON object whose status is ok.",
      format: SMOKE_SCHEMA,
      think: false,
      stream: false,
      keep_alive: "30s",
      options: { temperature: 0, num_predict: 32 },
    }),
  };
  let response;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetchImpl(baseUrl + "/api/generate", {
        ...generationRequest,
        signal: AbortSignal.timeout(remainingMs()),
      });
    } catch {
      remainingMs();
      throw new Error("Ollama model generation failed or exceeded the smoke-test timeout.");
    }
    remainingMs();
    if (response.ok) break;
    const providerError = await classifyOllamaHttpError(response);
    remainingMs();
    // Ollama can transiently return HTTP 500 while restarting a local model
    // runner. Permit one bounded retry; every attempt must still produce a
    // real schema-valid response before the smoke test can pass.
    if (response.status !== 500 || attempt === 1) {
      throw new Error("Ollama generation returned HTTP " + response.status + " (provider_error=" + providerError + ").");
    }
    if (remainingMs() <= 1_000) {
      throw new Error("Ollama smoke test exceeded the configured timeout.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  remainingMs();
  let result;
  try { result = await response.json(); }
  catch {
    remainingMs();
    throw new Error("Ollama generation response was not valid JSON.");
  }
  remainingMs();
  if (result?.done !== true || typeof result.response !== "string" || result.response.length === 0) {
    throw new Error("Ollama did not complete a non-empty generation response.");
  }

  let generated;
  try { generated = JSON.parse(result.response); }
  catch { throw new Error("Ollama smoke generation did not return valid JSON."); }
  remainingMs();
  if (!generated || typeof generated !== "object" || Array.isArray(generated) ||
      generated.status !== "ok" || Object.keys(generated).length !== 1) {
    throw new Error("Ollama smoke generation did not satisfy the strict JSON response schema.");
  }

  return {
    model,
    response_bytes: Buffer.byteLength(result.response, "utf8"),
    total_duration_ns: Number.isSafeInteger(result.total_duration) ? result.total_duration : null,
    prompt_eval_count: Number.isSafeInteger(result.prompt_eval_count) ? result.prompt_eval_count : null,
    eval_count: Number.isSafeInteger(result.eval_count) ? result.eval_count : null,
  };
}
