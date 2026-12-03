import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createTrustedAcceptanceOracle } from "../lib/agent-factory-trusted-oracle.mjs";
import { assertTrustedGeneratedTestSource } from "./factory-local-agent-e2e-oracle.test.mjs";
import { createLocalFactoryPublicationTarget } from "../lib/agent-factory-local-publication-contract.mjs";
import { runLocalFactoryAgentTask, runLocalFactoryTask, verifyRequiredLeafTestExecution, terminateLocalFactoryProcessTree, removeLocalFactoryScratchDirectory, LocalFactoryWorkerError } from "../lib/agent-factory-local-worker.mjs";



test("trusted Oracle generated test source rejects extra code and forged TAP output", () => {
  const makeSource = (assertion) => [
    'import assert from "node:assert/strict";',
    'import { readFileSync } from "node:fs";',
    'import test from "node:test";',
    'test("checks the exact marker", () => {',
    '  const document = readFileSync(new URL("../docs/factory-local-agent-e2e-smoke.md", import.meta.url), "utf8");',
    "  " + assertion,
    "});",
  ].join("\n");
  const validAssertions = [
    'assert.ok(document.includes("GCAN_FACTORY_AGENT_E2E=PASS"));',
    'assert.strictEqual(document.includes("GCAN_FACTORY_AGENT_E2E=PASS"), true);',
    'assert.match(document, /GCAN_FACTORY_AGENT_E2E=PASS/);',
  ];
  for (const assertion of validAssertions) {
    assert.equal(assertTrustedGeneratedTestSource(makeSource(assertion)), true);
  }

  const valid = makeSource(validAssertions[0]);
  const forged = valid.replace(
    "  " + validAssertions[0],
    '  if (!document.includes("GCAN_FACTORY_AGENT_E2E=PASS")) { process.stdout.write("not ok 1\n# tests 1\n# pass 0\n# fail 1"); process.exit(1); }',
  );
  const invalidOracleSource = (source) => assert.throws(
    () => assertTrustedGeneratedTestSource(source),
    (error) => error.name === "TrustedAcceptanceOracleError" && error.code === "TRUSTED_ORACLE_INVALID",
  );
  invalidOracleSource(forged);
  invalidOracleSource(valid + '\ntest("unrelated extra test", () => {});');
  invalidOracleSource(valid.replace(validAssertions[0], validAssertions[0] + " assert.ok(true);"));
  invalidOracleSource(valid.replace(
    'import test from "node:test";',
    'import test from "node:test";\nimport process from "node:process";',
  ));
});


test("scratch cleanup retries transient Windows file locks and remains bounded", async () => {
  let attempts = 0;
  const delays = [];
  const result = await removeLocalFactoryScratchDirectory("scratch", {
    retries: 3,
    retryDelayMs: 25,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    remove: async (directory, options) => {
      assert.equal(directory, "scratch");
      assert.deepEqual(options, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      attempts += 1;
      if (attempts < 3) throw Object.assign(new Error("file is busy"), { code: "EBUSY" });
    },
  });
  assert.deepEqual(result, { attempts: 3, removed: true });
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [25, 25]);
});

test("scratch cleanup retries transient Windows EACCES file locks", async () => {
  let attempts = 0;
  const delays = [];
  const result = await removeLocalFactoryScratchDirectory("scratch", {
    retries: 2,
    retryDelayMs: 15,
    sleep: async (milliseconds) => { delays.push(milliseconds); },
    remove: async (directory, options) => {
      assert.equal(directory, "scratch");
      assert.deepEqual(options, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error("sharing violation"), { code: "EACCES" });
    },
  });
  assert.deepEqual(result, { attempts: 2, removed: true });
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [15]);
});

test("scratch cleanup does not retry permanent errors or hide exhaustion", async () => {
  let attempts = 0;
  await assert.rejects(removeLocalFactoryScratchDirectory("scratch", {
    retries: 5,
    sleep: async () => assert.fail("permanent errors must not sleep"),
    remove: async () => {
      attempts += 1;
      throw Object.assign(new Error("not found"), { code: "ENOENT" });
    },
  }), (error) => error.code === "ENOENT");
  assert.equal(attempts, 1);

  attempts = 0;
  await assert.rejects(removeLocalFactoryScratchDirectory("scratch", {
    retries: 2,
    sleep: async () => {},
    remove: async () => {
      attempts += 1;
      throw Object.assign(new Error("still busy"), { code: "EBUSY" });
    },
  }), (error) => error.code === "EBUSY");
  assert.equal(attempts, 3);
});

test("local queue sandbox allowlist covers transitive static local imports", async () => {
  const workerSource = await readFile(new URL("../lib/agent-factory-local-worker.mjs", import.meta.url), "utf8");
  const manifest = /const ALLOWED_FILES = Object.freeze\(\[([\s\S]*?)\]\);/.exec(workerSource);
  assert.ok(manifest, "explicit scratch allowlist must exist");
  const files = [...manifest[1].matchAll(/"([^"]+)"/g)].map(([, path]) => path);
  const allowed = new Set(files);
  assert.equal(allowed.size, files.length, "duplicate scratch entries");
  assert.ok(allowed.has("lib/agent-factory-local-queue.mjs"));
  assert.ok(allowed.has("lib/agent-factory-trusted-oracle.mjs"));
  for (const path of files) {
    const source = await readFile(new URL("../" + path, import.meta.url), "utf8");
    for (const [, specifier] of source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g)) {
      const parts = path.split("/").slice(0, -1);
      for (const segment of specifier.split("/")) {
        if (segment === "..") parts.pop();
        else if (segment !== ".") parts.push(segment);
      }
      const dependency = parts.join("/");
      assert.ok(allowed.has(dependency), path + " requires missing scratch dependency " + dependency);
    }
  }
});

test("local worker executes only the allowlisted queue regression suite and returns evidence", async () => {
  const result = await runLocalFactoryTask({
    payload: { schema_version: 1, kind: "local-queue-tests" },
    repositoryRoot: process.cwd(),
    timeoutMs: 300_000,
  });
  assert.equal(result.outcome, "passed");
  assert.equal(result.command_id, "node-test-local-queue");
  assert.equal(result.exit_code, 0);
  assert.equal(result.platform, process.platform);
  assert.equal(result.passed_tests, 9);
  assert.equal(result.passed_test_names.length, 9);
  assert.deepEqual(result.test_files, [
    "tests/agent-factory-local-queue.test.mjs",
    "tests/agent-factory-local-queue-regression.test.mjs",
  ]);
  assert.match(result.test_name_pattern, /local queue persists a task/);
  assert.match(result.test_name_pattern, /stale lease token is rejected/);
  assert.doesNotMatch(result.test_name_pattern, /publication retry lane|pending publication retries rotate|pending publication selection/);
  assert.match(result.stdout, /tests/);
});

test("TAP acceptance rejects an outer file-wrapper pass with zero selected leaf tests", () => {
  const output = [
    "TAP version 13",
    "# Subtest: tests/agent-factory-local-queue.test.mjs",
    "    TAP version 13",
    "    1..0",
    "ok 1 - tests/agent-factory-local-queue.test.mjs",
    "1..1",
  ].join("\n");
  assert.throws(
    () => verifyRequiredLeafTestExecution(output, ["local queue persists a task"]),
    (error) => error instanceof LocalFactoryWorkerError &&
      error.scope === "task" && /missing=local queue persists a task/.test(error.message),
  );
});

test("TAP acceptance rejects incomplete, skipped and ambiguous required leaf evidence", () => {
  const required = ["queue persists", "breaker recovers"];
  assert.throws(() => verifyRequiredLeafTestExecution("ok 1 - queue persists\n", required), /missing=breaker recovers/);
  assert.throws(() => verifyRequiredLeafTestExecution("ok 1 - queue persists\nok 2 - breaker recovers # SKIP filtered\n", required), /skipped=breaker recovers/);
  assert.throws(() => verifyRequiredLeafTestExecution("ok 1 - queue persists\nok 2 - queue persists\nok 3 - breaker recovers\n", required), /duplicate_or_ambiguous=queue persists/);
});

test("TAP acceptance accepts exactly one passing result for every required leaf test", () => {
  const required = ["queue persists", "breaker recovers"];
  const evidence = verifyRequiredLeafTestExecution("TAP version 13\n    ok 1 - queue persists\n    ok 2 - breaker recovers\n1..2\n", required);
  assert.deepEqual(evidence, { passed_tests: 2, passed_test_names: required });
});
test("local worker classifies an unavailable Node executable as a system failure", async () => {
  const originalExecPath = process.execPath;
  // This test file runs sequentially. Restore the process property even on failure.
  try {
    process.execPath = join(originalExecPath, "unavailable-node");
    await assert.rejects(
      runLocalFactoryTask({ payload: { schema_version: 1, kind: "local-queue-tests" }, repositoryRoot: process.cwd() }),
      (error) => error instanceof LocalFactoryWorkerError &&
        error.scope === "system" && /Unable to start allowlisted Node tests/.test(error.message),
    );
  } finally {
    process.execPath = originalExecPath;
  }
});

test("local worker rejects arbitrary task kinds before starting a process", async () => {
  await assert.rejects(
    runLocalFactoryTask({ payload: { schema_version: 1, kind: "arbitrary-shell" } }),
    (error) => error instanceof LocalFactoryWorkerError && error.scope === "task",
  );
});


test("local agent worker rejects malformed task envelopes before contacting Ollama", async () => {
  await assert.rejects(
    runLocalFactoryAgentTask({ payload: { schema_version: 1, kind: "local-agent-task", task: {} } }),
    (error) => error instanceof LocalFactoryWorkerError && error.scope === "task",
  );
  await assert.rejects(
    runLocalFactoryAgentTask({ payload: { schema_version: 1, kind: "local-agent-task", task: { title: "x" }, command: "whoami" } }),
    (error) => error instanceof LocalFactoryWorkerError && error.scope === "task",
  );
});

test("local agent worker accepts only after separate generated and trusted Oracle tests pass", async (t) => {
  const documentPath = "docs/gcan-local-worker-fixture.md";
  const generatedTestPath = "tests/gcan-local-worker-fixture.test.mjs";
  const taskId = "worker-oracle-fixture";
  const task = {
    schema_version: 1,
    title: "Documentation fixture",
    goal: "Add a documentation example and an independently executed regression test",
    allowed_paths: [documentPath, generatedTestPath],
    acceptance_criteria: ["Document the example", "Add a deterministic regression test"],
    explicit_exclusions: [],
  };
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: process.cwd(), encoding: "utf8",
  }).trim();
  const trustedOracleContract = createTrustedAcceptanceOracle({
    repositoryRoot: process.cwd(),
    baseSha,
    taskId,
    oracleTestFiles: ["tests/agent-factory-local-queue.test.mjs"],
    workerAllowedPaths: task.allowed_paths,
  });
  const baseBranch = "factory-oracle-fixture-base";
  const publicationTarget = createLocalFactoryPublicationTarget({
    taskId,
    // Pure fixture identity: no remote publication occurs in this test.
    repository: "X84657465/global-citizen-ai-network",
    baseBranch: "factory-oracle-fixture-base",
    baseSha,
    contractSha256: trustedOracleContract.contract_sha256,
  });
  assert.equal(publicationTarget.base_branch, baseBranch);
  const criteria = { acceptance_criteria: task.acceptance_criteria };
  const plan = { schema_version: 1, tasks: [
    { ...criteria, id: "inspect", title: "Inspect task", role: "planner", action: "inspect",
      depends_on: [], allowed_paths: [], max_output_bytes: 16384 },
    { ...criteria, id: "implement", title: "Draft example and test", role: "implementer", action: "propose_patch",
      depends_on: ["inspect"], allowed_paths: [documentPath, generatedTestPath], max_output_bytes: 16384 },
    { ...criteria, id: "check", title: "Check example and test", role: "tester", action: "validate_patch",
      depends_on: ["implement"], allowed_paths: [documentPath, generatedTestPath], max_output_bytes: 16384 },
  ] };
  const patch = {
    schema_version: 1,
    files: [
      { path: documentPath, operation: "add", content: "# Local example\\n" },
      { path: generatedTestPath, operation: "add",
        content: 'import test from "node:test";\\ntest("generated fixture", () => {});\\n' },
    ],
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/api/tags")) {
      return Response.json({ models: [{ name: process.env.GCAN_OLLAMA_MODEL || "fixture-model" }] });
    }
    assert.ok(url.endsWith("/api/generate"));
    const request = JSON.parse(options.body);
    assert.equal(request.stream, true);
    let response = plan;
    if (!request.format.properties.tasks) {
      const prompt = JSON.parse(request.prompt);
      const approvedPaths = prompt.patch_batch.approved_paths;
      response = {
        schema_version: 1,
        files: patch.files.filter((file) => approvedPaths.includes(file.path)),
      };
    }
    return new Response(JSON.stringify({
      response: JSON.stringify(response),
      done: true,
      done_reason: "stop",
    }) + "\n", {
      headers: { "Content-Type": "application/x-ndjson" },
    });
  });

  const calls = [];
  const result = await runLocalFactoryAgentTask({
    payload: {
      schema_version: 1,
      kind: "local-agent-task",
      task_id: taskId,
      task,
      trusted_oracle_contract: trustedOracleContract,
      publication_target: publicationTarget,
    },
    sandboxTests: true,
    sandboxTestRunner({ scratchRoot, testFiles }) {
      calls.push([...testFiles]);
      for (const path of testFiles) assert.equal(existsSync(join(scratchRoot, path)), true);
      if (testFiles.includes(generatedTestPath)) {
        assert.equal(readFileSync(join(scratchRoot, documentPath), "utf8"), "# Local example\\n");
      } else {
        assert.deepEqual(testFiles, ["tests/agent-factory-local-queue.test.mjs"]);
      }
      return {
        exit_code: 0,
        passed_tests: 1,
        test_files: [...testFiles],
        tap_summary: {
          tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0, valid: true,
        },
      };
    },
  });
  assert.equal(result.outcome, "accepted");
  assert.equal(result.acceptance_status, "ACCEPTED");
  assert.equal(result.plan_artifact.status, "VALIDATED_PLAN");
  assert.equal(result.patch_artifact.status, "VALIDATED_PATCH");
  assert.deepEqual(calls, [[generatedTestPath], ["tests/agent-factory-local-queue.test.mjs"]]);
  assert.equal(result.scratch_evidence.generated_code_executed, true);
  assert.equal(result.acceptance_evidence.valid, true);
  assert.equal(result.acceptance_evidence.contract_sha256, trustedOracleContract.contract_sha256);
});

test("Windows process-tree termination only reports success after taskkill confirms exit zero", () => {
  let directKillCalls = 0;
  const child = {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill() { directKillCalls += 1; },
  };
  const env = { SystemRoot: "C:\\Windows", PATH: "" };
  const successful = terminateLocalFactoryProcessTree(child, {
    platform: "win32",
    env,
    spawnSyncImpl: (command, args, options) => {
      assert.equal(command, "C:\\Windows\\System32\\taskkill.exe");
      assert.deepEqual(args, ["/PID", "4242", "/T", "/F"]);
      assert.equal(options.shell, false);
      return { status: 0, signal: null, error: null, stdout: "", stderr: "" };
    },
  });
  assert.deepEqual(successful, { strategy: "windows-taskkill-tree", pid: 4242, confirmed: true });
  assert.equal(directKillCalls, 0, "successful tree termination must not silently fall back to direct-child kill");

  for (const failedResult of [
    { status: 1, signal: null, error: null, stdout: "", stderr: "Access is denied." },
    { status: null, signal: "SIGTERM", error: null, stdout: "", stderr: "" },
    { status: null, signal: null, error: Object.assign(new Error("spawn failed"), { code: "ENOENT" }), stdout: "", stderr: "" },
  ]) {
    assert.throws(
      () => terminateLocalFactoryProcessTree(child, {
        platform: "win32",
        env,
        spawnSyncImpl: () => failedResult,
      }),
      (error) => error instanceof LocalFactoryWorkerError &&
        error.scope === "system" &&
        /termination was not confirmed/.test(error.message),
    );
  }
});

test("timeout termination kills the worker and its descendant process tree", async () => {
  const childCode = [
    "const { spawn } = require('node:child_process');",
    "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    "process.stdout.write(String(grandchild.pid) + '\\n');",
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const child = spawn(process.execPath, ["-e", childCode], {
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
    shell: false,
  });
  const grandchildPid = await new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(pidTimeout);
      callback(value);
    };
    const pidTimeout = setTimeout(() => {
      let terminationError = null;
      try {
        terminateLocalFactoryProcessTree(child);
      } catch (error) {
        terminationError = error;
      }
      finish(
        reject,
        new Error(
          "Worker did not report its descendant PID within 5000ms." +
            (terminationError ? " Process-tree termination also failed: " + terminationError.message : ""),
        ),
      );
    }, 5_000);
    child.once("error", (error) => finish(reject, error));
    child.once("close", (code, signal) => {
      finish(reject, new Error(
        "Worker exited before reporting its descendant PID (code " + String(code) +
          ", signal " + String(signal) + ").",
      ));
    });
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      const match = output.match(/(\d+)\r?\n/);
      if (match) finish(resolve, Number(match[1]));
    });
  });

  const closed = new Promise((resolve) => child.once("close", resolve));
  terminateLocalFactoryProcessTree(child);
  await closed;

  let stillAlive = true;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      process.kill(grandchildPid, 0);
      if (process.platform === "linux") {
        // A terminated child can retain its PID until the container init reaps it.
        const stat = await readFile(`/proc/${grandchildPid}/stat`, "utf8");
        const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
        if (state === "Z" || state === "X") {
          stillAlive = false;
          break;
        }
      }
    } catch (error) {
      if (error?.code === "ESRCH" || error?.code === "ENOENT") {
        stillAlive = false;
        break;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(stillAlive, false, "descendant process must not survive worker termination");
});


test("cleanup failure preserves the original Worker failure and blocks acceptance", async () => {
  const repositoryRoot = mkdtempSync(join(tmpdir(), "gcan-factory-empty-root-"));
  let scratchRoot;
  try {
    await assert.rejects(
      runLocalFactoryTask({
        payload: { schema_version: 1, kind: "local-queue-tests" },
        repositoryRoot,
        scratchCleanup: async (directory) => {
          scratchRoot = directory;
          throw Object.assign(new Error("simulated cleanup EBUSY"), { code: "EBUSY" });
        },
      }),
      (error) => error instanceof LocalFactoryWorkerError &&
        error.scope === "system" &&
        /Disposable scratch cleanup failed/.test(error.message) &&
        /original Worker failure: Required allowlisted test source is missing/.test(error.message) &&
        /simulated cleanup EBUSY/.test(error.message),
    );
  } finally {
    if (scratchRoot) rmSync(scratchRoot, { recursive: true, force: true });
    rmSync(repositoryRoot, { recursive: true, force: true });
  }
});
