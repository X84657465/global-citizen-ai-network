export function splitPatchPathsIntoBatches(paths, maxPathsPerBatch = 4) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new TypeError("Patch paths must be a non-empty array.");
  }
  if (!Number.isSafeInteger(maxPathsPerBatch) || maxPathsPerBatch < 1 || maxPathsPerBatch > 20) {
    throw new TypeError("maxPathsPerBatch must be an integer between 1 and 20.");
  }
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== "string" || path.trim().length === 0) {
      throw new TypeError("Every patch path must be a non-empty string.");
    }
    const normalized = path.toLowerCase();
    if (seen.has(normalized)) throw new TypeError("Patch paths must be unique.");
    seen.add(normalized);
  }
  const batches = [];
  for (let index = 0; index < paths.length; index += maxPathsPerBatch) {
    batches.push(paths.slice(index, index + maxPathsPerBatch));
  }
  return batches;
}

export function selectPatchBatchSourceFiles(fileContext, batchPaths) {
  if (!Array.isArray(fileContext)) throw new TypeError("File context must be an array.");
  if (!Array.isArray(batchPaths) || batchPaths.length === 0) {
    throw new TypeError("Batch paths must be a non-empty array.");
  }

  const contextByPath = new Map();
  for (const file of fileContext) {
    if (!file || typeof file.path !== "string" || file.path.trim().length === 0) {
      throw new TypeError("Every file context entry must have a path.");
    }
    const normalized = file.path.toLowerCase();
    if (contextByPath.has(normalized)) {
      throw new TypeError("File context paths must be unique.");
    }
    contextByPath.set(normalized, file);
  }

  const selected = [];
  for (const path of batchPaths) {
    if (typeof path !== "string" || path.trim().length === 0) {
      throw new TypeError("Every batch path must be a non-empty string.");
    }
    const file = contextByPath.get(path.toLowerCase());
    if (!file) throw new Error("Missing source context for approved patch path: " + path);
    selected.push(file);
  }
  return selected;
}


export const MIN_PATCH_OUTPUT_TOKENS = 16384;
export const MAX_PATCH_OUTPUT_TOKENS = 24576;

export const MIN_NEW_FILE_PATCH_OUTPUT_TOKENS = 1024;
export const MAX_NEW_FILE_PATCH_OUTPUT_TOKENS = 2048;

export const MAX_OLLAMA_CONTEXT_TOKENS = 32768;
export const MIN_OLLAMA_CONTEXT_TOKENS = 4096;
export const OLLAMA_CONTEXT_SAFETY_MARGIN_TOKENS = 512;

export function calculateOllamaContextBudget(prompt, requestedOutputTokens, {
  maxContextTokens = MAX_OLLAMA_CONTEXT_TOKENS,
  minContextTokens = MIN_OLLAMA_CONTEXT_TOKENS,
  minimumOutputTokens = 1024,
  safetyMarginTokens = OLLAMA_CONTEXT_SAFETY_MARGIN_TOKENS,
} = {}) {
  if (typeof prompt !== "string" || prompt.length === 0) {
    throw new TypeError("prompt must be a non-empty string.");
  }
  if (!Number.isSafeInteger(requestedOutputTokens) || requestedOutputTokens < 1 ||
      requestedOutputTokens > MAX_PATCH_OUTPUT_TOKENS) {
    throw new TypeError("requestedOutputTokens must be an integer between 1 and MAX_PATCH_OUTPUT_TOKENS.");
  }
  if (!Number.isSafeInteger(maxContextTokens) || maxContextTokens < MIN_OLLAMA_CONTEXT_TOKENS ||
      maxContextTokens > MAX_OLLAMA_CONTEXT_TOKENS) {
    throw new TypeError("maxContextTokens must be an integer between MIN_OLLAMA_CONTEXT_TOKENS and MAX_OLLAMA_CONTEXT_TOKENS.");
  }
  if (!Number.isSafeInteger(minContextTokens) || minContextTokens < MIN_OLLAMA_CONTEXT_TOKENS ||
      minContextTokens > maxContextTokens) {
    throw new TypeError("minContextTokens must be an integer between MIN_OLLAMA_CONTEXT_TOKENS and maxContextTokens.");
  }
  if (!Number.isSafeInteger(minimumOutputTokens) || minimumOutputTokens < 1 ||
      minimumOutputTokens > requestedOutputTokens) {
    throw new TypeError("minimumOutputTokens must be a positive integer no greater than requestedOutputTokens.");
  }
  if (!Number.isSafeInteger(safetyMarginTokens) || safetyMarginTokens < 0 ||
      safetyMarginTokens >= maxContextTokens) {
    throw new TypeError("safetyMarginTokens must be a non-negative integer below maxContextTokens.");
  }

  // The UTF-8 byte count is a conservative upper bound for byte-level model tokenizers.
  // Ollama's num_ctx must accommodate both prompt and generated output tokens.
  const inputTokenUpperBound = new TextEncoder().encode(prompt).byteLength;
  const availableOutputTokens = maxContextTokens - inputTokenUpperBound - safetyMarginTokens;
  if (availableOutputTokens < minimumOutputTokens) {
    throw new RangeError(
      "Ollama prompt cannot fit within the " + maxContextTokens + "-token context window: input upper bound " +
      inputTokenUpperBound + " + minimum output " + minimumOutputTokens + " + safety margin " +
      safetyMarginTokens + " exceeds the context limit. Reduce the task/source scope.",
    );
  }
  const numPredict = Math.min(requestedOutputTokens, availableOutputTokens);
  const requiredContextTokens = inputTokenUpperBound + numPredict + safetyMarginTokens;
  const numCtx = Math.max(minContextTokens, Math.ceil(requiredContextTokens / 1024) * 1024);
  if (numCtx > maxContextTokens) {
    throw new RangeError("Ollama prompt and output budget exceed the configured context window.");
  }
  return {
    num_ctx: numCtx,
    num_predict: numPredict,
    input_token_upper_bound: inputTokenUpperBound,
    safety_margin_tokens: safetyMarginTokens,
  };
}

export function calculateNewFilePatchOutputTokenBudget(plannedOutputBytes) {
  if (!Number.isSafeInteger(plannedOutputBytes) || plannedOutputBytes < 1) {
    throw new TypeError("plannedOutputBytes must be a positive safe integer.");
  }
  // Keep local CPU inference bounded: new-file output is one isolated batch,
  // and the plan's byte allowance is a ceiling, not a request to emit that many
  // bytes. Allow roughly one token per eight planned bytes, with a hard 2,048
  // token ceiling; oversized files must be decomposed into smaller tasks.
  return Math.min(
    MAX_NEW_FILE_PATCH_OUTPUT_TOKENS,
    Math.max(MIN_NEW_FILE_PATCH_OUTPUT_TOKENS, Math.ceil(plannedOutputBytes / 8)),
  );
}

export function calculatePatchOutputTokenBudget(sourceBytes, maxOutputTokens = MAX_PATCH_OUTPUT_TOKENS) {
  if (!Number.isSafeInteger(sourceBytes) || sourceBytes < 0) {
    throw new TypeError("sourceBytes must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1024 || maxOutputTokens > MAX_PATCH_OUTPUT_TOKENS) {
    throw new TypeError("maxOutputTokens must be an integer between 1024 and MAX_PATCH_OUTPUT_TOKENS.");
  }
  return Math.min(
    maxOutputTokens,
    MAX_PATCH_OUTPUT_TOKENS,
    Math.max(MIN_PATCH_OUTPUT_TOKENS, Math.ceil(sourceBytes / 0.75)),
  );
}


export function getMinimumPlannedOutputBytesForPath(implementationPlan, path) {
  if (!Array.isArray(implementationPlan)) {
    throw new TypeError("A plan task array is required.");
  }
  if (typeof path !== "string" || path.trim().length === 0) return null;
  const normalizedPath = path.toLowerCase();
  const limits = implementationPlan
    .filter((item) => Array.isArray(item?.allowed_paths) &&
      item.allowed_paths.some((allowedPath) =>
        typeof allowedPath === "string" && allowedPath.toLowerCase() === normalizedPath))
    .map((item) => item.max_output_bytes);
  if (limits.length === 0) return null;
  if (limits.some((limit) => !Number.isSafeInteger(limit) || limit < 1)) {
    throw new TypeError("Matching plan tasks must have positive safe-integer max_output_bytes.");
  }
  return Math.min(...limits);
}
