  assert.match(generatedTest, /node:assert\/strict/, "the generated regression must use strict assertions");
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const marker = "GCAN_FACTORY_AGENT_E2E=PASS";

test("local Ollama agent patch satisfies the independent trusted smoke contract", () => {
  const document = readFileSync("docs/factory-local-agent-e2e-smoke.md", "utf8");
  assert.ok(document.includes(marker), "the generated smoke document must contain the exact marker");

  assert.match(generatedTest, /readFileSync\s*\(/, "the generated regression must read the smoke document");
  assert.match(generatedTest, /node:test/, "the generated regression must use Node's test runner");
  assert.match(generatedTest, /node:assert\/strict/, "the generated regression must use strict assertions");
  assert.match(generatedTest, /readFileSync\s*\(/, "the generated regression must read the smoke document");
  assert.match(
    generatedTest,
    /new\s+URL\s*\(\s*["']\.\.\/docs\/factory-local-agent-e2e-smoke\.md["']\s*,\s*import\.meta\.url/,
    "the generated regression must resolve its smoke document relative to import.meta.url"
  );

  // Execute the generated test twice in an isolated fixture. The negative
  // control proves the generated assertion depends on the document contents,
  // rather than merely mentioning the marker in source text or a comment.
  const fixtureRoot = mkdtempSync(join(tmpdir(), "gcan-factory-oracle-"));
  try {
    const docsDir = join(fixtureRoot, "docs");
    const testsDir = join(fixtureRoot, "tests");
    mkdirSync(docsDir, { recursive: true });
    mkdirSync(testsDir, { recursive: true });
    const documentPath = join(docsDir, "factory-local-agent-e2e-smoke.md");
    const generatedTestPath = join(testsDir, "factory-local-agent-e2e-generated.test.mjs");
    writeFileSync(generatedTestPath, generatedTest, "utf8");

    // Node's test runner sets NODE_TEST_CONTEXT. Remove it so the child Node
    // process starts an independent test run instead of skipping recursive tests.
    const generatedTestEnv = { ...process.env };
    delete generatedTestEnv.NODE_TEST_CONTEXT;

    writeFileSync(documentPath, document, "utf8");
    const positive = spawnSync(process.execPath, ["--test", generatedTestPath], {
      cwd: fixtureRoot,
      encoding: "utf8",
      env: generatedTestEnv
    });
    assert.equal(positive.error, undefined, positive.error?.message);
    assert.equal(positive.status, 0, positive.stdout + positive.stderr);

    writeFileSync(documentPath, document.replaceAll(marker, "GCAN_FACTORY_AGENT_E2E=REMOVED"), "utf8");
    const negative = spawnSync(process.execPath, ["--test", generatedTestPath], {
      cwd: fixtureRoot,
      encoding: "utf8",
      env: generatedTestEnv
    });
    assert.equal(negative.error, undefined, negative.error?.message);
    assert.notEqual(
      negative.status,
      0,
      "the generated regression must fail when the document marker is removed"
    );
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});
