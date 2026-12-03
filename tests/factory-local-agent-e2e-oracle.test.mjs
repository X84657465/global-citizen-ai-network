import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const marker = "GCAN_FACTORY_AGENT_E2E=PASS";
const markerAssertionMessage = "the generated smoke document must contain the exact marker";

function executeGeneratedTest(documentContents, label) {
  // Each control receives a fresh fixture root so writes made by the positive
  // child cannot influence the negative child (or vice versa).
  const fixtureRoot = mkdtempSync(join(tmpdir(), "gcan-factory-oracle-" + label + "-"));
  try {
    const docsDir = join(fixtureRoot, "docs");
    const testsDir = join(fixtureRoot, "tests");
    mkdirSync(docsDir, { recursive: true });
    mkdirSync(testsDir, { recursive: true });
    const documentPath = join(docsDir, "factory-local-agent-e2e-smoke.md");
    const generatedTestPath = join(testsDir, "factory-local-agent-e2e-generated.test.mjs");
    writeFileSync(documentPath, documentContents, "utf8");
    writeFileSync(generatedTestPath, executeGeneratedTest.generatedTest, "utf8");

    // Node's test runner sets NODE_TEST_CONTEXT. Remove it so the child Node
    // process starts an independent test run instead of skipping recursive tests.
    const generatedTestEnv = { ...process.env };
    delete generatedTestEnv.NODE_TEST_CONTEXT;

    return spawnSync(process.execPath, ["--test", "--test-reporter=tap", generatedTestPath], {
      cwd: fixtureRoot,
      encoding: "utf8",
      env: generatedTestEnv
    });
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

test("local Ollama agent patch satisfies the independent trusted smoke contract", () => {
  const document = readFileSync("docs/factory-local-agent-e2e-smoke.md", "utf8");
  const generatedTest = readFileSync("tests/factory-local-agent-e2e-generated.test.mjs", "utf8");

  assert.ok(document.includes(marker), "the generated smoke document must contain the exact marker");
  assert.match(generatedTest, /node:assert\\/strict/, "the generated regression must use strict assertions");
  assert.match(generatedTest, /readFileSync\\s*\\(/, "the generated regression must read the smoke document");
  assert.match(generatedTest, /node:test/, "the generated regression must use Node's test runner");
  assert.ok(generatedTest.includes(marker), "the generated regression must check the exact marker");
  assert.match(generatedTest, /assert\\.(?:ok|equal|strictEqual|match)\\s*\\(/,
    "the generated regression must contain an executable assertion");
  assert.match(
    generatedTest,
    /new\\s+URL\\s*\\(\\s*["']\\.\\.\\/docs\\/factory-local-agent-e2e-smoke\\.md["']\\s*,\\s*import\\.meta\\.url/,
    "the generated regression must resolve its smoke document relative to import.meta.url"
  );

  executeGeneratedTest.generatedTest = generatedTest;
  const positive = executeGeneratedTest(document, "positive");
  assert.equal(positive.error, undefined, positive.error?.message);
  assert.equal(positive.status, 0, positive.stdout + positive.stderr);

  const negativeDocument = document.replaceAll(marker, "GCAN_FACTORY_AGENT_E2E=REMOVED");
  assert.ok(!negativeDocument.includes(marker), "the negative fixture must remove every marker occurrence");
  const negative = executeGeneratedTest(negativeDocument, "negative");
  assert.equal(negative.error, undefined, negative.error?.message);
  assert.notEqual(negative.status, 0, "the generated regression must fail when the document marker is removed");

  // A generic nonzero exit (syntax error, missing module, timeout, etc.) is
  // not proof that the marker assertion works. Require Node's actual
  // AssertionError payload for the false marker condition.
  const negativeOutput = String(negative.stdout ?? "") + String(negative.stderr ?? "");
  assert.match(negativeOutput, /code: 'ERR_ASSERTION'/,
    "the negative control must fail through a Node assertion, not an unrelated error");
  assert.match(negativeOutput, /actual: false/,
    "the negative control must report a false marker condition");
  assert.match(negativeOutput, /expected: true/,
    "the negative control must report the expected true marker condition");
  assert.match(negativeOutput, /operator: '=='/,
    "the negative control must report the marker assertion operator");
});
