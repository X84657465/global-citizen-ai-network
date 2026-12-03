import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const marker = "GCAN_FACTORY_AGENT_E2E=PASS";

test("local Ollama agent patch satisfies the independent trusted smoke contract", () => {
  const document = readFileSync("docs/factory-local-agent-e2e-smoke.md", "utf8");
  assert.ok(document.includes(marker), "the generated smoke document must contain the exact marker");

  const generatedTest = readFileSync("tests/factory-local-agent-e2e-generated.test.mjs", "utf8");
  assert.match(generatedTest, /node:test/, "the generated regression must use Node's test runner");
  assert.match(generatedTest, /node:assert\/strict/, "the generated regression must use strict assertions");
  assert.ok(generatedTest.includes(marker), "the generated regression must assert the exact marker");
  assert.ok(generatedTest.includes("new URL(") &&
    generatedTest.includes("../docs/factory-local-agent-e2e-smoke.md") &&
    generatedTest.includes("import.meta.url"),
  "the generated regression must resolve its smoke document relative to import.meta.url");
});
