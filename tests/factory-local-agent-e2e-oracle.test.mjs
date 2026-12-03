import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { pathToFileURL } from "node:url";

const marker = "GCAN_FACTORY_AGENT_E2E=PASS";

function failGeneratedTest(message) {
  const error = new Error(message);
  error.name = "TrustedAcceptanceOracleError";
  error.code = "TRUSTED_ORACLE_INVALID";
  throw error;
}

function trustedGeneratedAssertionKind(source) {
  if (typeof source !== "string" || source.length > 16_384) {
    failGeneratedTest("Generated Oracle test source is invalid.");
  }
  const lines = source.split(/\r?\n/);
  const imports = lines.filter((line) => /^\s*import\b/.test(line));
  const approvedImports = [
    /^import\s+assert\s+from\s+["']node:assert\/strict["'];?$/,
    /^import\s*\{\s*readFileSync\s*\}\s*from\s+["']node:fs["'];?$/,
    /^import\s+test\s+from\s+["']node:test["'];?$/,
  ];
  if (imports.length !== approvedImports.length ||
      approvedImports.some((pattern) => imports.filter((line) => pattern.test(line.trim())).length !== 1)) {
    failGeneratedTest("Generated Oracle test must use exactly the three approved Node built-in imports.");
  }

  const body = lines.filter((line) => !/^\s*import\b/.test(line)).join("\n").trim();
  const bodyMatch = /^test\(\s*(["'])[^"'\r\n]{1,100}\1\s*,\s*\(\s*\)\s*=>\s*\{\s*const\s+([A-Za-z_$][\w$]*)\s*=\s*readFileSync\s*\(\s*new URL\s*\(\s*(["'])\.\.\/docs\/factory-local-agent-e2e-smoke\.md\3\s*,\s*import\.meta\.url\s*\)\s*,\s*(["'])utf8\4\s*\)\s*;\s*([\s\S]*)\s*\}\s*\)\s*;?$/.exec(body);
  if (!bodyMatch) {
    failGeneratedTest("Generated Oracle test must contain exactly one test and one trusted document read.");
  }

  const documentVariable = bodyMatch[2].replaceAll("$", "\\$");
  const assertion = bodyMatch[5].trim();
  const markerLiteral = "[\"']" + marker + "[\"']";
  const assertionPatterns = [
    new RegExp("^assert\\.ok\\s*\\(\\s*" + documentVariable + "\\.includes\\s*\\(\\s*" + markerLiteral + "\\s*\\)\\s*\\)\\s*;?$"),
    new RegExp("^assert\\.(?:equal|strictEqual)\\s*\\(\\s*" + documentVariable + "\\.includes\\s*\\(\\s*" + markerLiteral + "\\s*\\)\\s*,\\s*true\\s*\\)\\s*;?$"),
    new RegExp("^assert\\.match\\s*\\(\\s*" + documentVariable + "\\s*,\\s*/" + marker + "/[dgimsuvy]*\\s*\\)\\s*;?$"),
  ];
  const assertionIndex = assertionPatterns.findIndex((pattern) => pattern.test(assertion));
  if (assertionIndex === -1) {
    failGeneratedTest("Generated Oracle test must contain exactly one direct assertion for the exact trusted marker.");
  }
  return assertionIndex === 2 ? "match" : "boolean";
}

export function assertTrustedGeneratedTestSource(source) {
  trustedGeneratedAssertionKind(source);
  return true;
}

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

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  test("local Ollama agent patch satisfies the independent trusted smoke contract", () => {
    const document = readFileSync("docs/factory-local-agent-e2e-smoke.md", "utf8");
    const generatedTest = readFileSync("tests/factory-local-agent-e2e-generated.test.mjs", "utf8");

    assert.ok(document.includes(marker), "the generated smoke document must contain the exact marker");
    const assertionKind = trustedGeneratedAssertionKind(generatedTest);

    const positive = executeGeneratedTest(document, generatedTest, "positive");
    assert.equal(positive.error, undefined, positive.error?.message);
    assert.equal(positive.status, 0, positive.stdout + positive.stderr);

    const negativeDocument = document.replaceAll(marker, "GCAN_FACTORY_AGENT_E2E=REMOVED");
    assert.ok(!negativeDocument.includes(marker), "the negative fixture must remove every marker occurrence");
    const negative = executeGeneratedTest(negativeDocument, generatedTest, "negative");
    assert.equal(negative.error, undefined, negative.error?.message);
    assert.equal(negative.status, 1, "the only permitted negative-control exit is a Node assertion failure");
    assert.equal(negative.signal, null, "the negative control must not be terminated by a signal");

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

    if (assertionKind === "match") {
      assert.match(negativeOutput, /operator: 'match'/,
        "assert.match negative control must report the match operator");
      assert.ok(negativeOutput.includes("GCAN_FACTORY_AGENT_E2E=REMOVED"),
        "assert.match negative control must report the mutated document as its actual value");
      assert.match(negativeOutput, /(?:expected: |The input did not match the regular expression )\/GCAN_FACTORY_AGENT_E2E=PASS\/[dgimsuvy]*(?:\. Input:|\r?$)/m,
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
    assertTrustedGeneratedTestSource(generatedTest);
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
    assert.match(output, /(?:expected: |The input did not match the regular expression )\/GCAN_FACTORY_AGENT_E2E=PASS\/[dgimsuvy]*(?:\. Input:|\r?$)/m);
    assert.match(output, /^# tests 1$/m);
    assert.match(output, /^# fail 1$/m);
  });

  test("trusted Oracle selects diagnostics from the validated assertion, never the test title", () => {
    const fixture = (name, assertion) => [
      'import assert from "node:assert/strict";',
      'import { readFileSync } from "node:fs";',
      'import test from "node:test";',
      'test("' + name + '", () => {',
      '  const document = readFileSync(new URL("../docs/factory-local-agent-e2e-smoke.md", import.meta.url), "utf8");',
      assertion,
      '});',
    ].join("\n");
    for (const [name, assertion, kind] of [
      ["mentions assert.match(", "assert.ok(document.includes('" + marker + "'));", "boolean"],
      ["mentions assert.ok(", "assert.match(document, /" + marker + "/);", "match"],
      ["mentions assert.match(", "assert.strictEqual(document.includes('" + marker + "'), true);", "boolean"],
    ]) {
      const generated = fixture(name, assertion);
      assert.equal(assertTrustedGeneratedTestSource(generated), true);
      assert.equal(trustedGeneratedAssertionKind(generated), kind);
      const result = executeGeneratedTest("GCAN_FACTORY_AGENT_E2E=REMOVED", generated, "diagnostic-kind");
      assert.equal(result.status, 1);
      const output = String(result.stdout ?? "") + String(result.stderr ?? "");
      assert.match(output, /code: 'ERR_ASSERTION'/);
      assert.match(output, kind === "match" ? /operator: 'match'/ : /operator: '(?:==|strictEqual)'/);
    }
    assert.throws(() => trustedGeneratedAssertionKind(fixture("assert.match(", "assert.ok(true);")),
      { code: "TRUSTED_ORACLE_INVALID" });
  });
}
