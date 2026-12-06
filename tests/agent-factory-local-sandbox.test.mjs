import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, toNamespacedPath } from "node:path";
import {
  buildSandboxFailureSummary,
  classifyTapFailureCause,
  parseStrictTapSummary,
  reconcileStaleFactorySandboxContainers,
  runLocalFactorySandboxTests,
} from "../lib/agent-factory-local-sandbox.mjs";

function tap(rootPoint = "ok 1 - accepted", plan = "1..1") {
  return [
    "TAP version 13",
    rootPoint,
    plan,
    "# tests 1",
    "# pass 1",
    "# fail 0",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "",
  ].join("\n");
}

test("stale sandbox reconciliation removes only aged Factory-owned containers", () => {
  const now = Date.UTC(2026, 11, 3, 12, 0, 0);
  const records = {
    aaaaaaaaaaaa: {
      Name: "/gcan-factory-test-stale-1",
      Created: new Date(now - 72 * 60 * 60 * 1000).toISOString(),
      Config: { Labels: { "gcan.factory.run_id": "47100000000", "gcan.factory.run_attempt": "1" } },
    },
    bbbbbbbbbbbb: {
      Name: "/gcan-factory-test-fresh-1",
      Created: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      Config: { Labels: { "gcan.factory.run_id": "47100000001", "gcan.factory.run_attempt": "1" } },
    },
    cccccccccccc: {
      Name: "/unrelated-container",
      Created: new Date(now - 72 * 60 * 60 * 1000).toISOString(),
      Config: { Labels: { "gcan.factory.run_id": "47100000002", "gcan.factory.run_attempt": "1" } },
    },
    dddddddddddd: {
      Name: "/gcan-factory-test-local-stale",
      Created: new Date(now - 72 * 60 * 60 * 1000).toISOString(),
      Config: { Labels: { "gcan.factory.run_id": "local", "gcan.factory.run_attempt": "local" } },
    },
  };
  const removed = [];
  const result = reconcileStaleFactorySandboxContainers({
    runId: "47100000000",
    runAttempt: "1",
    now,
    listContainers: () => ({ status: 0, stdout: Object.keys(records).join("\n") }),
    inspectContainer: (id) => ({ status: 0, stdout: JSON.stringify(records[id]) }),
    removeContainer: (id) => removed.push(id),
  });
  assert.deepEqual(removed, ["aaaaaaaaaaaa"]);
  assert.deepEqual(result, { scanned: 4, removed });
});

function assertScopedSandboxExecution(scratchPath) {
  const scratchRoot = mkdtempSync(join(tmpdir(), "gcan-sandbox-run-scoped-"));
  writeFileSync(join(scratchRoot, "example.test.mjs"), "export {};", "utf8");
  const commands = [];
  const dockerRunner = (args) => {
    commands.push([...args]);
    if (args[0] === "create") return { status: 0, stdout: "", stderr: "" };
    if (args[0] === "start") return { status: 0, stdout: tap(), stderr: "" };
    if (args[0] === "inspect" && args[2] === "{{json .State}}") {
      return { status: 0, stdout: JSON.stringify({ Status: "exited", ExitCode: 0, OOMKilled: false, Dead: false, Error: "" }), stderr: "" };
    }
    if (args[0] === "rm") return { status: 0, stdout: "", stderr: "" };
    assert.fail("Unexpected Docker command: " + args[0]);
  };
  try {
    const result = runLocalFactorySandboxTests({
      scratchRoot: scratchPath(scratchRoot),
      testFiles: ["tests/example.test.mjs"],
      dockerRunner,
    });
    assert.equal(result.exit_code, 0);
    assert.ok(commands[0].includes("type=bind,src=" + scratchRoot + ",dst=/workspace,readonly"));
    assert.deepEqual(commands.map(args => args[0]), ["create", "start", "inspect", "rm"]);
    assert.equal(commands.some(args => args[0] === "ps"), false);
    const createdName = commands[0][commands[0].indexOf("--name") + 1];
    assert.match(createdName, /^gcan-factory-test-[0-9a-f-]{36}$/);
    assert.equal(commands.at(-1)[2], createdName);
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}

test("sandbox execution only touches the unique container it creates", () => {
  assertScopedSandboxExecution((scratchRoot) => scratchRoot);
});

test("sandbox uses a drive path for an extended Windows bind source", {
  skip: process.platform !== "win32",
}, () => {
  assertScopedSandboxExecution(toNamespacedPath);
});

test("sandbox rejects ambiguous Windows bind sources before touching Docker", {
  skip: process.platform !== "win32",
}, () => {
  for (const scratchRoot of [
    "\\\\?\\UNC\\server\\share",
    "\\\\server\\share",
    "//?/C:/scratch",
    "\\\\.\\C:\\scratch",
    "\\\\?\\C:scratch",
    "\\\\?\\C:\\scratch\\..\\other",
    "\\\\?\\C:\\scratch\\.",
    "\\\\?\\C:\\scratch\\other. ",
    "\\\\?\\C:\\scratch:stream",
    "\\\\?\\C:\\scratch\\NUL.txt",
    "\\\\?\\C:\\",
  ]) {
    assert.throws(() => runLocalFactorySandboxTests({
      scratchRoot,
      testFiles: ["tests/example.test.mjs"],
      dockerRunner: () => assert.fail("Invalid bind source reached Docker"),
    }), /Invalid Factory sandbox workspace/, scratchRoot);
  }
});

test("stale sandbox reconciliation refuses a TTL shorter than the runner safety window", () => {
  let enumerations = 0;
  assert.throws(() => reconcileStaleFactorySandboxContainers({
    runId: "47100000000",
    runAttempt: "1",
    staleAfterMs: 60 * 60 * 1000,
    listContainers: () => { enumerations += 1; return { status: 0, stdout: "" }; },
  }), /options are invalid/);
  assert.equal(enumerations, 0);
});

test("strict TAP parser accepts one complete root result with nested subtest records", () => {
  const output = [
    "TAP version 13",
    "# Subtest: nested",
    "    1..1",
    "    ok 1 - nested assertion",
    "ok 1 - nested",
    "1..1",
    "# tests 1",
    "# pass 1",
    "# fail 0",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
  ].join("\n");
  assert.equal(parseStrictTapSummary(output).valid, true);
});

test("strict TAP parser rejects duplicate or contradictory summary keys", () => {
  assert.equal(parseStrictTapSummary(tap() + "# tests 999\n").valid, false);
  assert.equal(parseStrictTapSummary(tap() + "# pass 0\n").valid, false);
});

test("strict TAP parser rejects root point numbering that disagrees with the plan", () => {
  assert.equal(parseStrictTapSummary(tap("ok 999 - forged", "1..1")).valid, false);
  assert.equal(parseStrictTapSummary(tap("ok 1 - first\nok 2 - extra", "1..1")).valid, false);
  assert.equal(parseStrictTapSummary(tap("not ok 1 - failed", "1..1")).valid, false);
});

test("strict TAP parser rejects duplicate plans and incomplete root output", () => {
  assert.equal(parseStrictTapSummary(tap() + "1..1\n").valid, false);
  assert.equal(parseStrictTapSummary(tap("", "1..2")).valid, false);
  assert.equal(parseStrictTapSummary(tap().replace("# todo 0", "")).valid, false);
});

test("classifies leading Node loader errors without echoing untrusted details", () => {
  const stack = "#     at ModuleJob._instantiate".repeat(80);
  assert.equal(classifyTapFailureCause("# SyntaxError: module does not provide an export named private_value\n" + stack), "SyntaxError (missing named export)");
  assert.equal(classifyTapFailureCause("# Error [ERR_MODULE_NOT_FOUND]: /private/path"), "ERR_MODULE_NOT_FOUND");
  assert.equal(classifyTapFailureCause("# ReferenceError: private_value"), "ReferenceError");
  assert.equal(classifyTapFailureCause("# at ModuleJob.run"), "");
});

test("does not expose sandbox-controlled module paths or symbols", () => {
  assert.equal(classifyTapFailureCause("# SyntaxError: The requested module '/workspace/private-path' does not provide an export named 'private_symbol'"), "SyntaxError (missing named export: unknown export from unknown module)");
});

test("sandbox failure summaries never echo generated TAP text or stack paths", () => {
  const untrusted = [
    "# ReferenceError: PRIVATE_GENERATED_SYMBOL",
    "not ok 1 - injected test output",
    "#     at C:\\private\\workspace\\generated.test.mjs:9:1",
    "PRIVATE_TOKEN_SHAPED_VALUE",
  ].join("\n");
  const summary = buildSandboxFailureSummary(untrusted, {
    tests: 1,
    pass: 0,
    fail: 1,
    cancelled: 0,
    skipped: 0,
    todo: 0,
    valid: false,
  });
  assert.match(summary, /^First failure: ReferenceError\./);
  assert.match(summary, /TAP summary: tests=1, pass=0, fail=1, cancelled=0, skipped=0, todo=0\.$/);
  assert.doesNotMatch(summary, /PRIVATE_GENERATED_SYMBOL|injected test output|private\\workspace|PRIVATE_TOKEN_SHAPED_VALUE|not ok|at C:/);
});

test("classifies nested Node TAP failure metadata without exposing generated diagnostics", () => {
  const output = [
    "TAP version 13",
    "not ok 1 - generated test",
    "  ---",
    "  duration_ms: 1",
    "  type: 'test'",
    "  failureType: 'testCodeFailure'",
    "  error: 'PRIVATE_GENERATED_ASSERTION_MESSAGE'",
    "  code: 'ERR_ASSERTION'",
    "  name: 'AssertionError'",
    "  actual: false",
    "  expected: true",
    "  operator: '=='",
    "  stack: 'C:\\\\private\\\\workspace\\\\generated.test.mjs:9:1'",
    "  ...",
    "1..1",
    "# tests 1",
    "# pass 0",
    "# fail 1",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
  ].join("\n");
  assert.equal(classifyTapFailureCause(output), "ERR_ASSERTION");
  const summary = buildSandboxFailureSummary(output, {
    tests: 1, pass: 0, fail: 1, cancelled: 0, skipped: 0, todo: 0, valid: false,
  });
  assert.match(summary, /^First failure: ERR_ASSERTION\./);
  assert.ok(summary.includes("Assertion details: actual=false, expected=true, operator:==."));
  for (const privateValue of ["PRIVATE_GENERATED_ASSERTION_MESSAGE", "private", "generated.test.mjs"]) {
    assert.equal(summary.includes(privateValue), false);
  }
});


test("sandbox diagnostics classify string and RegExp assertion metadata without exposing values", () => {
  const output = [
    "not ok 1 - generated marker assertion",
    "  ---",
    "  code: 'ERR_ASSERTION'",
    "  actual: 'GCAN_FACTORY_AGENT_E2E=REMOVED'",
    "  expected: /GCAN_FACTORY_AGENT_E2E=PASS/",
    "  operator: 'match'",
    "  error: 'PRIVATE_GENERATED_ASSERTION_MESSAGE'",
    "  ...",
  ].join("\n");
  const summary = buildSandboxFailureSummary(output, {
    tests: 1, pass: 0, fail: 1, cancelled: 0, skipped: 0, todo: 0, valid: false,
  });
  assert.ok(summary.includes("Assertion details: actual=string, expected=regexp, operator:match."));
  assert.doesNotMatch(summary, /GCAN_FACTORY_AGENT_E2E|PRIVATE_GENERATED_ASSERTION_MESSAGE/);
});

test("sandbox diagnostics redact arbitrary numerical assertion values", () => {
  const summary = buildSandboxFailureSummary([
    "not ok 1 - generated", "  ---", "  code: 'ERR_ASSERTION'",
    "  actual: 347581259683", "  expected: 916352785239",
    "  operator: 'strictEqual'", "  ...",
  ].join("\n"), {tests:1, pass:0, fail:1, cancelled:0, skipped:0, todo:0});
  assert.doesNotMatch(summary, /347581259683|916352785239/);
});

test("stale sandbox reconciliation tolerates a container removed concurrently but rejects an unknown Docker failure", () => {
  const id = "aaaaaaaaaaaa";
  const listContainers = () => ({ status: 0, stdout: id });
  const removeContainer = () => assert.fail("already absent container must not be removed again");
  assert.deepEqual(reconcileStaleFactorySandboxContainers({
    runId: "47100000000",
    runAttempt: "1",
    listContainers, removeContainer,
    inspectContainer: () => ({ status: 1, stderr: "Error: No such object: " + id }),
  }), { scanned: 1, removed: [] });
  assert.throws(() => reconcileStaleFactorySandboxContainers({
    runId: "47100000000",
    runAttempt: "1",
    listContainers, removeContainer,
    inspectContainer: () => ({ status: 1, stderr: "Cannot connect to the Docker daemon" }),
  }), error => error.scope === "system");
});


test("valid strict TAP evidence does not produce a failure summary", () => {
  const output = tap();
  const summary = buildSandboxFailureSummary(output, parseStrictTapSummary(output));
  assert.equal(summary, "");
});

test("valid TAP evidence with a non-zero sandbox exit code retains a failure summary", () => {
  const output = tap();
  const summary = buildSandboxFailureSummary(output, parseStrictTapSummary(output), {
    verifiedExitCode: 1,
    processExitCode: 7,
  });
  assert.match(summary, /non-zero exit code 7/i);
  assert.match(summary, /TAP summary: tests=1, pass=1, fail=0, cancelled=0, skipped=0, todo=0\.$/);
});
