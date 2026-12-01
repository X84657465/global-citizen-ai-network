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
