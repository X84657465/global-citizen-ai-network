import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const marker = "GCAN_FACTORY_AGENT_E2E=PASS";

function executeGeneratedTest(documentContents, generatedTest, label) {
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
    writeFileSync(generatedTestPath, generatedTest, "utf8");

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
  assert.match(generatedTest, /node:assert\/strict/, "the generated regression must use strict assertions");
  assert.match(generatedTest, /readFileSync\s*\(/, "the generated regression must read the smoke document");
  assert.match(generatedTest, /node:test/, "the generated regression must use Node's test runner");

  // Bind the negative control to the exact file read and exact marker assertion.
  // Generic assertions, comments, or unrelated failing tests are not Oracle evidence.
  const documentRead = /const\s+([A-Za-z_$][\w$]*)\s*=\s*readFileSync\s*\(\s*new URL\s*\(\s*["']\.\.\/docs\/factory-local-agent-e2e-smoke\.md["']\s*,\s*import\.meta\.url\s*\)\s*,\s*["']utf8["']\s*\)/.exec(generatedTest);
  assert.ok(documentRead, "the generated regression must bind a named document read to the trusted relative URL");
  const documentVariable = documentRead[1];
  const exactMarkerAssertions = [
    new RegExp("assert\\.ok\\s*\\(\\s*" + documentVariable + "\\.includes\\(\\s*(?:marker|[\"']GCAN_FACTORY_AGENT_E2E=PASS[\"'])\\s*\\)\\s*\\)"),
    new RegExp("assert\\.(?:equal|strictEqual)\\s*\\(\\s*" + documentVariable + "\\.includes\\(\\s*(?:marker|[\"']GCAN_FACTORY_AGENT_E2E=PASS[\"'])\\s*\\)\\s*,\\s*true\\s*\\)"),
    new RegExp("assert\\.match\\s*\\(\\s*" + documentVariable + "\\s*,\\s*/[^\\n]*GCAN_FACTORY_AGENT_E2E=PASS[^\\n]*/\\s*\\)"),
  ];
  assert.ok(exactMarkerAssertions.some((pattern) => pattern.test(generatedTest)),
    "the generated regression must directly assert the exact marker against the trusted document contents");

  assert.match(
    generatedTest,
    /new\s+URL\s*\(\s*["']\.\.\/docs\/factory-local-agent-e2e-smoke\.md["']\s*,\s*import\.meta\.url/,
    "the generated regression must resolve its smoke document relative to import.meta.url"
  );

  const positive = executeGeneratedTest(document, generatedTest, "positive");
  assert.equal(positive.error, undefined, positive.error?.message);
  assert.equal(positive.status, 0, positive.stdout + positive.stderr);

  const negativeDocument = document.replaceAll(marker, "GCAN_FACTORY_AGENT_E2E=REMOVED");
  assert.ok(!negativeDocument.includes(marker), "the negative fixture must remove every marker occurrence");
  const negative = executeGeneratedTest(negativeDocument, generatedTest, "negative");
  assert.equal(negative.error, undefined, negative.error?.message);
  assert.notEqual(negative.status, 0, "the generated regression must fail when the document marker is removed");

  // Require exactly one failing Node test and bind its AssertionError to the
  // marker assertion above. Syntax errors, unrelated failures, and extra tests
  // cannot be accepted as negative-control evidence.
  const negativeOutput = String(negative.stdout ?? "") + String(negative.stderr ?? "");
  assert.match(negativeOutput, /code: 'ERR_ASSERTION'/,
    "the negative control must fail through a Node assertion, not an unrelated error");
  assert.match(negativeOutput, /^# tests 1$/m, "the negative control must execute exactly one test");
  assert.match(negativeOutput, /^# pass 0$/m, "the negative control must not pass");
  assert.match(negativeOutput, /^# fail 1$/m, "the negative control must report exactly one failure");
  assert.equal([...negativeOutput.matchAll(/^not ok \d+/gm)].length, 1,
    "the negative control must contain exactly one failing TAP point");

  if (/assert\.match\s*\(/.test(generatedTest)) {
    assert.match(negativeOutput, /operator: 'match'/,
      "assert.match negative control must report the match operator");
    assert.ok(negativeOutput.includes("GCAN_FACTORY_AGENT_E2E=REMOVED"),
      "assert.match negative control must report the mutated document as its actual value");
    assert.match(negativeOutput, /expected: \/[^\r\n]*GCAN_FACTORY_AGENT_E2E=PASS[^\r\n]*\//,
      "assert.match negative control must report a regex expectation containing the exact marker");
  } else {
    assert.match(negativeOutput, /actual: false/,
      "boolean marker assertions must report a false actual value");
    assert.match(negativeOutput, /expected: true/,
      "boolean marker assertions must report the expected true value");
    assert.match(negativeOutput, /operator: '(?:==|strictEqual)'/,
      "boolean marker assertions must report their comparison operator");
  }
});

test("trusted negative control accepts assert.match only when the marker assertion fails", () => {
  const generatedTest = [
    'import assert from "node:assert/strict";',
    'import { readFileSync } from "node:fs";',
    'import test from "node:test";',
    'test("checks the exact marker", () => {',
    '  const document = readFileSync(new URL("../docs/factory-local-agent-e2e-smoke.md", import.meta.url), "utf8");',
    '  assert.match(document, /GCAN_FACTORY_AGENT_E2E=PASS/);',
    '});',
  ].join("\n");
  const positive = executeGeneratedTest(marker, generatedTest, "match-positive");
  assert.equal(positive.error, undefined, positive.error?.message);
  assert.equal(positive.status, 0, positive.stdout + positive.stderr);

  const negative = executeGeneratedTest("GCAN_FACTORY_AGENT_E2E=REMOVED", generatedTest, "match-negative");
  assert.equal(negative.error, undefined, negative.error?.message);
  assert.notEqual(negative.status, 0);
  const output = String(negative.stdout ?? "") + String(negative.stderr ?? "");
  assert.match(output, /code: 'ERR_ASSERTION'/);
  assert.match(output, /operator: 'match'/);
  assert.ok(output.includes("GCAN_FACTORY_AGENT_E2E=REMOVED"));
  assert.match(output, /expected: \/[^\r\n]*GCAN_FACTORY_AGENT_E2E=PASS[^\r\n]*\//);
  assert.match(output, /^# tests 1$/m);
  assert.match(output, /^# fail 1$/m);
});
