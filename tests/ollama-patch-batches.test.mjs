import test from "node:test";
import assert from "node:assert/strict";
import { calculateNewFilePatchOutputTokenBudget, calculateOllamaContextBudget, calculatePatchOutputTokenBudget, getMinimumPlannedOutputBytesForPath, splitPatchPathsIntoBatches, selectPatchBatchSourceFiles } from "../lib/ollama-patch-batches.mjs";

test("splits large patch plans into one-file batches without reordering paths", () => {
  const paths = ["app/a.tsx", "app/b.tsx", "tests/a.test.ts", "docs/a.md"];
  assert.deepEqual(splitPatchPathsIntoBatches(paths, 1), [
    ["app/a.tsx"], ["app/b.tsx"], ["tests/a.test.ts"], ["docs/a.md"],
  ]);
});

test("rejects duplicate paths regardless of case", () => {
  assert.throws(() => splitPatchPathsIntoBatches(["app/A.tsx", "app/a.tsx"], 1), /unique/);
});

test("selects only the current batch source files in requested order", () => {
  const context = [
    { path: "app/a.tsx", operation: "modify", content: "A" },
    { path: "app/b.tsx", operation: "modify", content: "B" },
  ];
  assert.deepEqual(selectPatchBatchSourceFiles(context, ["app/b.tsx"]), [context[1]]);
});

test("rejects missing source context for an approved path", () => {
  assert.throws(() => selectPatchBatchSourceFiles([], ["app/missing.tsx"]), /Missing source context/);
});


test("scales Ollama patch output tokens above the former truncation-prone floor", () => {
  assert.equal(calculatePatchOutputTokenBudget(0), 16384);
  assert.equal(calculatePatchOutputTokenBudget(17758), 23678);
  assert.equal(calculatePatchOutputTokenBudget(65536), 24576);
});

test("caps new-file generation budgets below the model truncation ceiling", () => {
  assert.equal(calculatePatchOutputTokenBudget(0, 4096), 4096);
  assert.equal(calculatePatchOutputTokenBudget(0, 2048), 2048);
  assert.equal(calculatePatchOutputTokenBudget(17758, 4096), 4096);
});

test("keeps new-file local inference within a bounded token budget derived from the byte ceiling", () => {
  assert.equal(calculateNewFilePatchOutputTokenBudget(8192), 1024);
  assert.equal(calculateNewFilePatchOutputTokenBudget(4096), 1024);
  assert.equal(calculateNewFilePatchOutputTokenBudget(2048), 1024);
  assert.equal(calculateNewFilePatchOutputTokenBudget(1024), 1024);
  assert.equal(calculateNewFilePatchOutputTokenBudget(16384), 2048);
  assert.equal(calculateNewFilePatchOutputTokenBudget(65536), 2048);
  for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => calculateNewFilePatchOutputTokenBudget(value), /positive safe integer/);
  }
});

test("uses the strictest per-file output allowance independent of implementer task order", () => {
  const path = "src/generated.ts";
  const tasks = [
    { allowed_paths: [path], max_output_bytes: 8192 },
    { allowed_paths: [path.toUpperCase()], max_output_bytes: 4096 },
  ];
  assert.equal(getMinimumPlannedOutputBytesForPath(tasks, path), 4096);
  assert.equal(getMinimumPlannedOutputBytesForPath([...tasks].reverse(), path), 4096);
  assert.equal(getMinimumPlannedOutputBytesForPath([{ allowed_paths: ["src/other.ts"], max_output_bytes: 1024 }], path), null);
  assert.equal(getMinimumPlannedOutputBytesForPath(tasks, ""), null);
  assert.throws(() => getMinimumPlannedOutputBytesForPath([{ allowed_paths: [path], max_output_bytes: 0 }], path), /positive safe-integer/);
});

test("rejects invalid Ollama patch output budget inputs", () => {
  for (const value of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => calculatePatchOutputTokenBudget(value), /non-negative safe integer/);
  }
  for (const value of [0, 1023, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 24577]) {
    assert.throws(() => calculatePatchOutputTokenBudget(0, value), /maxOutputTokens/);
  }
});

test("reserves Ollama context for the serialized prompt, generated output, and safety margin", () => {
  const budget = calculateOllamaContextBudget("x".repeat(2048), 16384, { minimumOutputTokens: 16384 });
  assert.equal(budget.num_predict, 16384);
  assert.ok(budget.num_ctx >= 2048 + 16384 + 512);
  assert.ok(budget.num_ctx <= 32768);
});

test("reduces requested output only when the minimum output still fits the context window", () => {
  const budget = calculateOllamaContextBudget("x".repeat(10000), 24576, { minimumOutputTokens: 16384 });
  assert.equal(budget.num_predict, 22256);
  assert.equal(budget.num_ctx, 32768);
});

test("counts UTF-8 bytes and rejects prompts that cannot fit the minimum output budget", () => {
  const budget = calculateOllamaContextBudget("中".repeat(1000), 1024, { minimumOutputTokens: 1024 });
  assert.equal(budget.input_token_upper_bound, 3000);
  assert.ok(budget.num_ctx >= 3000 + 1024 + 512);
  assert.throws(
    () => calculateOllamaContextBudget("x".repeat(16385), 16384, { minimumOutputTokens: 16384 }),
    /cannot fit within the 32768-token context window/,
  );
});

test("rejects invalid Ollama context budget inputs", () => {
  assert.throws(() => calculateOllamaContextBudget("", 1024), /prompt must be a non-empty string/);
  assert.throws(() => calculateOllamaContextBudget("x", 24577), /requestedOutputTokens/);
  assert.throws(() => calculateOllamaContextBudget("x", 2048, { minimumOutputTokens: 4096 }), /minimumOutputTokens/);
});

