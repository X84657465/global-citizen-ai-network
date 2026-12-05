import test from "node:test";
import { ReadableStream } from "node:stream/web";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";
import { classifyTapFailureCause, parseStrictTapSummary } from "../lib/agent-factory-local-sandbox.mjs";
import { validatePlannerGenerationContract } from "../lib/agent-factory-policy.mjs";
import {
  validateLocalFactoryTask,
  restoreLocalFactoryTask,
  restoreFactoryExecutionTask,
  generateLocalFactoryPlan,
  generateLocalFactoryPatch,
  applyLocalFactoryPatchToScratch,
  removeLocalFactoryPatchScratchDirectory,
  removeStaleLocalFactoryPatchScratchDirectories,
} from "../lib/agent-factory-local-adapter.mjs";

function ollamaStreamBody(responseText) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({
        response: responseText,
        done: true,
        done_reason: "stop",
      }) + "\n"));
      controller.close();
    },
  });
}

function task(overrides = {}) {
  return {
    schema_version: 1,
    title: "Add a small local module",
    goal: "Add one isolated local module with a deterministic exported function.",
    allowed_paths: ["lib/local-adapter-fixture.mjs"],
    acceptance_criteria: ["The file is valid UTF-8 text.", "The repository checkout remains unchanged."],
    explicit_exclusions: ["No commands, network access, credentials, or deployment."],
    ...overrides,
  };
}

test("a staged Issue preserves the bounded execution fields and rejects broader Issue constraints", () => {
  const local = task();
  const source = {
    schema_version: 1, kind: "github-issue-source", repository: "owner/repo", issue_number: 42,
    canonical_url: "https://github.com/owner/repo/issues/42",
  };
  const staged = {
    ...validateLocalFactoryTask(local), repository: source.repository,
    issue: { number: 42, title: local.title, url: source.canonical_url },
    mode: "preflight_only", ai_execution_enabled: false,
  };
  const payload = { task_id: "github-issue-42", source_envelope: source, task: staged };
  assert.deepEqual(restoreFactoryExecutionTask(payload), local);
  assert.throws(() => restoreFactoryExecutionTask({ ...payload, task_id: "github-issue-43" }), /identity/);
  for (const constraint of [
    { required_patch_paths: local.allowed_paths },
    { forbidden_content: ["reserved value"] },
    { additional_context: { Scope: "extra context" } },
    { control_plane_authorized: true },
    { supabase_auth_path_authorized: true },
  ]) {
    assert.throws(() => restoreFactoryExecutionTask({ ...payload, task: { ...staged, ...constraint } }),
      /constraints that the local execution adapter does not support/);
  }
});

test("local task accepts only the explicit schema and never fabricates GitHub Issue identity", () => {
  const validated = validateLocalFactoryTask(task());
  assert.equal(validated.mode, "local_only");
  assert.equal(validated.safety.github_issue_identity_fabricated, false);
  assert.equal(validated.control_plane_authorized, false);
  assert.throws(() => validateLocalFactoryTask(task({ issue: { number: 682, url: "https://example.invalid/682", author: "owner" } })), /exactly the documented fields/);
});

test("local task rejects traversal, absolute paths, denied roots, duplicate paths and empty scope", () => {
  for (const path of ["../outside.mjs", "/tmp/outside.mjs", "scripts/agent.mjs", "lib/.env", "lib/secret.txt"]) {
    assert.throws(() => validateLocalFactoryTask(task({ allowed_paths: [path] })));
  }
  assert.throws(() => validateLocalFactoryTask(task({ allowed_paths: ["lib/a.mjs", "lib/A.mjs"] })), /unique/);
  assert.throws(() => validateLocalFactoryTask(task({ allowed_paths: [] })), /1–20/);
});

test("scratch apply revalidates the patch and never writes the repository checkout", () => {
  const root = mkdtempSync(join(tmpdir(), "gcan-local-adapter-test-"));
  try {
    mkdirSync(join(root, "lib"));
    const validatedTask = task();
    const result = applyLocalFactoryPatchToScratch({
      task: validatedTask,
      repositoryRoot: root,
      patchArtifact: {
        schema_version: 1,
        status: "VALIDATED_PATCH",
        patch: {
          schema_version: 1,
          files: [{
            path: "lib/local-adapter-fixture.mjs",
            operation: "add",
            content: "export const value = 42;\n",
          }],
        },
      },
    });
    assert.equal(result.status, "APPLIED_TO_SCRATCH_NOT_EXECUTED");
    assert.equal(result.repository_files_modified, false);
    assert.equal(result.generated_code_executed, false);
    assert.match(result.test_execution, /^NOT RUN\b/);
    assert.equal(result.sandbox_evidence, null);
    assert.equal(result.patched_files.length, 1);
    assert.equal(existsSync(join(root, "lib/local-adapter-fixture.mjs")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stored agent tasks can be restored without trusting derived permissions", () => {
  const input = task();
  const stored = JSON.parse(JSON.stringify(validateLocalFactoryTask(input)));
  assert.deepEqual(restoreLocalFactoryTask(input), input);
  assert.deepEqual(restoreLocalFactoryTask(stored), input);
  assert.throws(
    () => restoreLocalFactoryTask({ ...stored, control_plane_authorized: true }),
    /canonical queue format/,
  );
});

test("sandbox evidence requires a real exit code and at least one passing test", (t) => {
  const root = mkdtempSync(join(tmpdir(), "gcan-local-sandbox-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const testPath = "tests/local-adapter-fixture.test.mjs";
  const dependency = "lib/local-adapter-fixture.mjs";
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, dependency), "export const value = 42;\n");
  const proposal = {
    task: task({ allowed_paths: [testPath, dependency] }),
    repositoryRoot: root,
    patchArtifact: {
      status: "VALIDATED_PATCH",
      patch: {
        schema_version: 1,
        files: [{ path: testPath, operation: "add", content: "import test from 'node:test';\ntest('fixture', () => {});\n" }],
      },
    },
  };
  const run = (evidence) => applyLocalFactoryPatchToScratch({
    ...proposal,
    sandboxTestRunner({ scratchRoot, testFiles }) {
      assert.deepEqual(testFiles, [testPath]);
      assert.equal(readFileSync(join(scratchRoot, dependency), "utf8"), "export const value = 42;\n");
      assert.ok(existsSync(join(scratchRoot, testPath)));
      return {
        ...evidence,
        test_files: [...testFiles],
        tap_summary: {
          tests: evidence.passed_tests,
          pass: evidence.passed_tests,
          fail: 0,
          cancelled: 0,
          skipped: 0,
          todo: 0,
          valid: evidence.exit_code === 0 && evidence.passed_tests > 0,
        },
      };
    },
  });

  assert.throws(() => run({ exit_code: 0, passed_tests: 0 }), /exit code 0, passed 0/);
  assert.throws(() => run({ exit_code: 1, passed_tests: 0 }), /exit code 1, passed 0/);
  const result = run({ exit_code: 0, passed_tests: 1 });
  assert.equal(result.status, "SANDBOX_TESTS_PASSED");
  assert.equal(result.generated_code_executed, true);
  assert.equal(result.sandbox_evidence.exit_code, 0);
  assert.equal(existsSync(join(root, testPath)), false);
});

test("scratch apply rejects an unapproved patch path before writing", () => {
  const root = mkdtempSync(join(tmpdir(), "gcan-local-adapter-scope-"));
  try {
    mkdirSync(join(root, "lib"));
    assert.throws(() => applyLocalFactoryPatchToScratch({
      task: task(),
      repositoryRoot: root,
      patchArtifact: {
        status: "VALIDATED_PATCH",
        patch: {
          schema_version: 1,
          files: [{ path: "lib/other.mjs", operation: "add", content: "export default 1;\n" }],
        },
      },
    }), /not explicitly authorized|allowlist|Patch path/);
    assert.equal(existsSync(join(root, "lib/other.mjs")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local task refuses a path whose existing parent is a symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "gcan-local-adapter-symlink-"));
  const outside = mkdtempSync(join(tmpdir(), "gcan-local-adapter-outside-"));
  try {
    symlinkSync(outside, join(root, "lib"), "junction");
    assert.throws(() => applyLocalFactoryPatchToScratch({
      task: task(),
      repositoryRoot: root,
      patchArtifact: {
        status: "VALIDATED_PATCH",
        patch: {
          schema_version: 1,
          files: [{ path: "lib/local-adapter-fixture.mjs", operation: "add", content: "export default 1;\n" }],
        },
      },
    }), /symbolic link|outside/);
    assert.equal(existsSync(join(outside, "local-adapter-fixture.mjs")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("Ollama transport rejects non-loopback origins and URL redirection inputs before network access", async () => {
  const original = process.env.OLLAMA_BASE_URL;
  try {
    for (const value of [
      "https://example.invalid",
      "http://192.0.2.1:11434",
      "http://localhost:11434",
      "http://127.0.0.1:11434/proxy",
      "http://127.0.0.1:11434/?target=example.invalid",
      "http://user:pass@127.0.0.1:11434",
    ]) {
      process.env.OLLAMA_BASE_URL = value;
      await assert.rejects(
        generateLocalFactoryPlan({ task: task() }),
        /OLLAMA_BASE_URL must be a plain HTTP loopback origin/,
      );
    }
  } finally {
    if (original === undefined) delete process.env.OLLAMA_BASE_URL;
    else process.env.OLLAMA_BASE_URL = original;
  }
});


test("strict Trusted Oracle mode rejects a missing generated candidate", (t) => {
  const root = mkdtempSync(join(tmpdir(), "gcan-strict-oracle-missing-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tests"));
  writeFileSync(
    join(root, "tests/factory-local-loop-e2e-oracle.test.mjs"),
    readFileSync(new URL("./factory-local-loop-e2e-oracle.test.mjs", import.meta.url)),
  );
  const childEnv = { ...process.env, GCAN_FACTORY_TRUSTED_ORACLE: "1" };
  // Node test workers set NODE_TEST_CONTEXT; nested test runners inherit it
  // and can suppress their TAP output, producing a false zero-test success.
  delete childEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", join(root, "tests/factory-local-loop-e2e-oracle.test.mjs")], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    env: childEnv,
  });
  assert.equal(result.error, undefined, "strict Oracle subprocess must start successfully");
  assert.notEqual(result.status, 0,
    "strict acceptance must fail when the candidate is absent; stdout: " + result.stdout + "; stderr: " + result.stderr);
  assert.match(result.stdout + result.stderr, /candidate is required in strict acceptance mode/);
});

test("TAP failure classification preserves the exact missing ESM export and module", () => {
  const output = "# SyntaxError: The requested module 'node:fs/promises' does not provide an export named 'readFileSync'";
  assert.equal(
    classifyTapFailureCause(output),
    "SyntaxError (missing named export: readFileSync from node:fs/promises)",
  );
});

test("local patch generation prompt pins canonical Node ESM test imports", () => {
  const source = readFileSync(new URL("../lib/agent-factory-local-adapter.mjs", import.meta.url), "utf8");
  assert.ok(source.includes("use exactly these canonical imports"));
  assert.ok(source.includes('import test from \\"node:test\\";'));
  assert.ok(source.includes('import assert from \\"node:assert/strict\\";'));
  assert.ok(source.includes('import { readFileSync } from \\"node:fs\\";'));
  assert.ok(source.includes("Do not import readFileSync from node:fs/promises"));
});

test("strict TAP evidence rejects missing, failed, skipped, todo and empty test summaries", () => {
  const valid = [
    "TAP version 13",
    "ok 1 - one",
    "1..1",
    "# tests 1",
    "# pass 1",
    "# fail 0",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
  ].join("\n");
  assert.equal(parseStrictTapSummary(valid).valid, true);
  assert.equal(parseStrictTapSummary(valid.replace("# skipped 0", "# skipped 1")).valid, false);
  assert.equal(parseStrictTapSummary(valid.replace("# todo 0", "# todo 1")).valid, false);
  assert.equal(parseStrictTapSummary(valid.replace("# pass 1", "# pass 0").replace("# tests 1", "# tests 0")).valid, false);
  assert.equal(parseStrictTapSummary(valid.replace("# fail 0", "# fail 1").replace("ok 1 - one", "not ok 1 - one")).valid, false);
  assert.equal(parseStrictTapSummary(valid.replace("1..1", "")).valid, false);
  assert.equal(parseStrictTapSummary("TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0").valid, false);
});


test("local planner generation contract rejects loose budgets and incomplete dependency chains", () => {
  const sourceTask = task();
  const valid = {
    schema_version: 1,
    tasks: [
      { id: "inspect", role: "planner", action: "inspect", depends_on: [], max_output_bytes: 16384 },
      { id: "implement", role: "implementer", action: "propose_patch", depends_on: ["inspect"], max_output_bytes: 16384 },
      { id: "validate", role: "tester", action: "validate_patch", depends_on: ["implement"], max_output_bytes: 16384 },
    ],
  };
  assert.equal(validatePlannerGenerationContract(valid, sourceTask), valid);
  const smallerNonPatchBudgets = structuredClone(valid);
  smallerNonPatchBudgets.tasks[0].max_output_bytes = 1024;
  smallerNonPatchBudgets.tasks[2].max_output_bytes = 512;
  assert.equal(validatePlannerGenerationContract(smallerNonPatchBudgets, sourceTask), smallerNonPatchBudgets);
  const duplicateImplementer = structuredClone(valid);
  duplicateImplementer.tasks.push({ ...valid.tasks[1], id: "implement-two" });
  assert.throws(() => validatePlannerGenerationContract(duplicateImplementer, sourceTask),
    /exactly one implementer propose_patch/);
  const missingInspect = structuredClone(valid);
  missingInspect.tasks[1].depends_on = [];
  assert.throws(() => validatePlannerGenerationContract(missingInspect, sourceTask),
    /planner inspect before propose_patch/);
  const missingTester = structuredClone(valid);
  missingTester.tasks[2].depends_on = [];
  assert.throws(() => validatePlannerGenerationContract(missingTester, sourceTask),
    /tester validate_patch after propose_patch/);
});



test("Ollama planner provider boundary validates generated JSON, budgets, dependencies and timeout failures", async (t) => {
  const validPlan = {
    schema_version: 1,
    tasks: [
      {
        id: "inspect", title: "Inspect the allowed module", role: "planner", action: "inspect",
        depends_on: [], allowed_paths: [], acceptance_criteria: ["Inspect only the approved module."],
        max_output_bytes: 1024,
      },
      {
        id: "implement", title: "Propose the approved module patch", role: "implementer", action: "propose_patch",
        depends_on: ["inspect"], allowed_paths: ["lib/local-adapter-fixture.mjs"],
        acceptance_criteria: ["Propose only the approved module patch."], max_output_bytes: 16384,
      },
      {
        id: "validate", title: "Validate the proposed patch", role: "tester", action: "validate_patch",
        depends_on: ["implement"], allowed_paths: [], acceptance_criteria: ["Validate the patch in isolation."],
        max_output_bytes: 512,
      },
    ],
  };
  const makeFetch = (
    responseText,
    onGenerate = () => {},
    models = [{ name: "test-model", size: 1 }],
    expectedModel = "test-model",
  ) => async (url, options = {}) => {
    if (url.endsWith("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models }) };
    }
    assert.ok(url.endsWith("/api/generate"));
    const request = JSON.parse(options.body);
    assert.equal(request.model, expectedModel);
    assert.equal(request.stream, true);
    assert.equal(request.format.properties.tasks.items.properties.max_output_bytes.minimum, 1);
    assert.equal(request.format.properties.tasks.items.properties.max_output_bytes.maximum, 65536);
    onGenerate(request);
    return { ok: true, status: 200, body: ollamaStreamBody(responseText) };
  };

  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const validRequests = [];
  const observedTimeouts = [];
  const originalAbortTimeout = AbortSignal.timeout;
  let accepted;
  try {
    AbortSignal.timeout = (milliseconds) => {
      observedTimeouts.push(milliseconds);
      return originalAbortTimeout(milliseconds);
    };
    accepted = await generateLocalFactoryPlan({
      task: task(),
      fetchImpl: async (url, options) => {
        const response = await makeFetch(JSON.stringify(validPlan), (request) => validRequests.push(request))(url, options);
        if (url.endsWith("/api/tags")) {
          return { ...response, json: async () => { clock += 25; return response.json(); } };
        }
        return response;
      },
    });
  } finally {
    AbortSignal.timeout = originalAbortTimeout;
  }
  assert.equal(accepted.status, "VALIDATED_PLAN");
  assert.equal(accepted.decision.decision, "approve_for_sandbox_validation");
  assert.equal(validRequests.length, 1);

  const originalRequestedModel = process.env.GCAN_OLLAMA_MODEL;
  const availableModels = [
    { name: "qwen2.5-coder:1.5b", size: 1_173_136_342 },
    { name: "qwen2.5-coder:3b", size: 2_000_000_000 },
  ];
  const selectedModelRequests = [];
  try {
    delete process.env.GCAN_OLLAMA_MODEL;
    await generateLocalFactoryPlan({
      task: task(),
      fetchImpl: makeFetch(
        JSON.stringify(validPlan),
        (request) => selectedModelRequests.push(request),
        availableModels,
        "qwen2.5-coder:1.5b",
      ),
    });
    process.env.GCAN_OLLAMA_MODEL = "qwen2.5-coder:3b";
    await generateLocalFactoryPlan({
      task: task(),
      fetchImpl: makeFetch(
        JSON.stringify(validPlan),
        (request) => selectedModelRequests.push(request),
        availableModels,
        "qwen2.5-coder:3b",
      ),
    });
  } finally {
    if (originalRequestedModel === undefined) delete process.env.GCAN_OLLAMA_MODEL;
    else process.env.GCAN_OLLAMA_MODEL = originalRequestedModel;
  }
  assert.deepEqual(selectedModelRequests.map((request) => request.model), [
    "qwen2.5-coder:1.5b",
    "qwen2.5-coder:3b",
  ], "default model selection chooses the faster installed model while honoring an explicit local override");
  assert.match(validRequests[0].prompt, /propose_patch tasks, output budget must be 16384/);
  assert.equal(validRequests[0].keep_alive, "10m", "the model must stay loaded across the plan and patch stages");
  assert.equal(validRequests[0].options.temperature, 0);
  assert.equal(validRequests[0].options.num_predict, 1024);
  const defaultPlannerPromptBytes = new TextEncoder().encode(validRequests[0].prompt).byteLength;
  assert.ok(validRequests[0].options.num_ctx >= defaultPlannerPromptBytes + 1024 + 512,
    "planner context must reserve space for the complete task prompt and output");
  assert.ok(validRequests[0].options.num_ctx <= 32768);
  assert.deepEqual(observedTimeouts, [10_000, 419_975], "listing and generation share the configured budget");


  const largeTask = task({
    goal: "g".repeat(3000),
    acceptance_criteria: Array.from({ length: 8 }, (_, index) => "criterion-" + index + " " + "c".repeat(280)),
    explicit_exclusions: Array.from({ length: 12 }, (_, index) => "exclusion-" + index + " " + "e".repeat(280)),
  });
  const largePlannerRequests = [];
  await generateLocalFactoryPlan({
    task: largeTask,
    fetchImpl: makeFetch(JSON.stringify(validPlan), (request) => largePlannerRequests.push(request)),
  });
  const largePlannerPromptBytes = new TextEncoder().encode(largePlannerRequests[0].prompt).byteLength;
  assert.ok(largePlannerPromptBytes > 4096, "the regression fixture must exceed the old fixed context size");
  assert.ok(largePlannerRequests[0].options.num_ctx > 4096,
    "planner context must grow for a valid large task instead of truncating its prompt");
  assert.ok(largePlannerRequests[0].options.num_ctx >= largePlannerPromptBytes + 1024 + 512);
  assert.ok(largePlannerRequests[0].options.num_ctx <= 32768);

  const patchRoot = mkdtempSync(join(tmpdir(), "gcan-local-model-options-"));
  try {
    mkdirSync(join(patchRoot, "lib"));
    const patchRequests = [];
    const patchResponse = {
      schema_version: 1,
      files: [{ path: "lib/local-adapter-fixture.mjs", operation: "add", content: "export const value = 42;\n" }],
    };
    const patchFetch = async (url, options = {}) => {
      if (url.endsWith("/api/tags")) {
        return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
      }
      const request = JSON.parse(options.body);
      patchRequests.push(request);
      const responseText = request.options.num_predict >= 2048
        ? JSON.stringify(patchResponse)
        : '{"schema_version":1,"files":[{"path":';
      return { ok: true, status: 200, body: ollamaStreamBody(responseText) };
    };
    const patched = await generateLocalFactoryPatch({
      task: task(), plan: accepted, repositoryRoot: patchRoot, fetchImpl: patchFetch,
    });
    assert.equal(patched.status, "VALIDATED_PATCH");
    assert.equal(patchRequests.length, 1);
    assert.equal(patchRequests[0].keep_alive, "10m");
    assert.equal(patchRequests[0].options.temperature, 0);
    assert.equal(patchRequests[0].options.num_predict, 2048,
      "new-file patch generation must retain its bounded output budget");
    const newFilePromptBytes = new TextEncoder().encode(patchRequests[0].prompt).byteLength;
    assert.ok(patchRequests[0].options.num_ctx >= newFilePromptBytes + patchRequests[0].options.num_predict + 512,
      "Ollama context must reserve space for the full prompt, output, and safety margin");
    assert.ok(patchRequests[0].options.num_ctx <= 32768);  } finally {
    rmSync(patchRoot, { recursive: true, force: true });
  }


  const modifyRoot = mkdtempSync(join(tmpdir(), "gcan-local-model-context-"));
  try {
    mkdirSync(join(modifyRoot, "lib"));
    writeFileSync(join(modifyRoot, "lib/local-adapter-fixture.mjs"), "x".repeat(8192));
    const modifyRequests = [];
    const modifyResponse = {
      schema_version: 1,
      files: [{ path: "lib/local-adapter-fixture.mjs", operation: "modify", content: "export const value = 43;\\n" }],
    };
    const modifyFetch = async (url, options = {}) => {
      if (url.endsWith("/api/tags")) {
        return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
      }
      const request = JSON.parse(options.body);
      modifyRequests.push(request);
      return { ok: true, status: 200, body: ollamaStreamBody(JSON.stringify(modifyResponse)) };
    };
    const modified = await generateLocalFactoryPatch({
      task: task(), plan: accepted, repositoryRoot: modifyRoot, fetchImpl: modifyFetch,
    });
    assert.equal(modified.status, "VALIDATED_PATCH");
    assert.equal(modifyRequests.length, 1);
    assert.equal(modifyRequests[0].options.num_predict, 16384);
    const modifyPromptBytes = new TextEncoder().encode(modifyRequests[0].prompt).byteLength;
    assert.ok(modifyRequests[0].options.num_ctx >= modifyPromptBytes + modifyRequests[0].options.num_predict + 512,
      "existing-file context must fit both the complete source prompt and the output allowance");
    assert.ok(modifyRequests[0].options.num_ctx > 4096);
    assert.ok(modifyRequests[0].options.num_ctx <= 32768);
  } finally {
    rmSync(modifyRoot, { recursive: true, force: true });
  }

  const oversizedRoot = mkdtempSync(join(tmpdir(), "gcan-local-model-oversized-context-"));
  try {
    mkdirSync(join(oversizedRoot, "lib"));
    writeFileSync(join(oversizedRoot, "lib/local-adapter-fixture.mjs"), "x".repeat(64 * 1024));
    let oversizedFetchCalls = 0;
    const oversizedFetch = async () => {
      oversizedFetchCalls += 1;
      throw new Error("provider must not be called for an oversized context");
    };
    await assert.rejects(
      generateLocalFactoryPatch({
        task: task(), plan: accepted, repositoryRoot: oversizedRoot, fetchImpl: oversizedFetch,
      }),
      /exceeds the configured Ollama context budget: Ollama prompt cannot fit within the 32768-token context window/,
    );
    assert.equal(oversizedFetchCalls, 0, "oversized prompts must fail before any Ollama provider request");
  } finally {
    rmSync(oversizedRoot, { recursive: true, force: true });
  }

  await assert.rejects(() => generateLocalFactoryPlan({
    task: task(), timeoutMs: 420_001, fetchImpl: makeFetch(JSON.stringify(validPlan)),
  }), /timeout must be between 1 and 420000/);

  await assert.rejects(() => generateLocalFactoryPlan({
    task: task(),
    fetchImpl: makeFetch("{malformed-json"),
  }), /Ollama planner did not return valid JSON/);

  const invalidBudget = structuredClone(validPlan);
  invalidBudget.tasks[1].max_output_bytes = 4096;
  await assert.rejects(() => generateLocalFactoryPlan({
    task: task(),
    fetchImpl: makeFetch(JSON.stringify(invalidBudget)),
  }), /Generated plan failed independent validation/);

  const invalidDependency = structuredClone(validPlan);
  invalidDependency.tasks[1].depends_on = [];
  await assert.rejects(() => generateLocalFactoryPlan({
    task: task(),
    fetchImpl: makeFetch(JSON.stringify(invalidDependency)),
  }), /Generated plan failed independent validation/);

  let generateCallsAfterExpiredTags = 0;
  const slowTagsFetch = async (url) => {
    if (url.endsWith("/api/tags")) {
      clock += 5;
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
    }
    generateCallsAfterExpiredTags += 1;
    throw new Error("generation must not start after the shared request deadline");
  };
  await assert.rejects(() => generateLocalFactoryPlan({
    task: task(), timeoutMs: 5, fetchImpl: slowTagsFetch,
  }), (error) => error.scope === "system" && /time budget expired before generation/.test(error.message));
  assert.equal(generateCallsAfterExpiredTags, 0,
    "model discovery time must be deducted from the shared inference deadline");

  let generateCalls = 0;
  const timeoutFetch = async (url) => {
    if (url.endsWith("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
    }
    generateCalls += 1;
    throw new Error("simulated provider timeout");
  };
  await assert.rejects(() => generateLocalFactoryPlan({
    task: task(), timeoutMs: 1, fetchImpl: timeoutFetch,
  }), (error) => error.scope === "system" && /Local Ollama planner generation failed or timed out/.test(error.message));
  assert.equal(generateCalls, 1);

  await assert.rejects(() => generateLocalFactoryPlan({
    task: task(),
    timeoutMs: 5,
    fetchImpl: makeFetch(JSON.stringify(validPlan), () => { clock += 5; }),
  }), (error) => error.scope === "system" && /time budget expired before accepting generation/.test(error.message),
  "a complete, valid model response at the deadline must not be accepted");

  for (const [responseText, expectedTaskError] of [
    ["{malformed-json", /did not return valid JSON/],
    ["", /empty or oversized response/],
  ]) {
    await assert.rejects(() => generateLocalFactoryPlan({
      task: task(), timeoutMs: 5,
      fetchImpl: makeFetch(responseText, () => { clock += 5; }),
    }), (error) => error.scope === "system" && /time budget expired before accepting generation/.test(error.message),
    "late invalid output must be classified as a system deadline failure");
    await assert.rejects(() => generateLocalFactoryPlan({
      task: task(), timeoutMs: 5,
      fetchImpl: makeFetch(responseText, () => { clock += 4; }),
    }), (error) => error.scope === "task" && expectedTaskError.test(error.message),
    "on-time invalid output must still be classified as a task failure");
  }

  const withinDeadline = await generateLocalFactoryPlan({
    task: task(),
    timeoutMs: 5,
    fetchImpl: makeFetch(JSON.stringify(validPlan), () => { clock += 4; }),
  });
  assert.equal(withinDeadline.status, "VALIDATED_PLAN",
    "a complete valid response before the deadline remains accepted");
});


test("Ollama patch generation enforces a shared task budget across batches", async (t) => {
  const priorModel = process.env.GCAN_OLLAMA_MODEL;
  delete process.env.GCAN_OLLAMA_MODEL;
  t.after(() => {
    if (priorModel === undefined) delete process.env.GCAN_OLLAMA_MODEL;
    else process.env.GCAN_OLLAMA_MODEL = priorModel;
  });
  const optionalPath = "lib/local-adapter-optional-fixture.mjs";
  const changedPath = "lib/local-adapter-required-fixture.mjs";
  const multiTask = task({ allowed_paths: [optionalPath, changedPath] });
  const multiPlan = {
    schema_version: 1,
    tasks: [
      {
        id: "inspect", title: "Inspect the allowed modules", role: "planner", action: "inspect",
        depends_on: [], allowed_paths: [], acceptance_criteria: ["Inspect only approved modules."],
        max_output_bytes: 1024,
      },
      {
        id: "implement", title: "Propose approved module patches", role: "implementer", action: "propose_patch",
        depends_on: ["inspect"], allowed_paths: [optionalPath, changedPath],
        acceptance_criteria: ["Change only modules that need a change."], max_output_bytes: 16384,
      },
      {
        id: "validate", title: "Validate the proposed patches", role: "tester", action: "validate_patch",
        depends_on: ["implement"], allowed_paths: [], acceptance_criteria: ["Validate the aggregate patch."],
        max_output_bytes: 512,
      },
    ],
  };
  const tagsResponse = { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
  const planFetch = async (url, options = {}) => url.endsWith("/api/tags")
    ? tagsResponse
    : { ok: true, status: 200, body: ollamaStreamBody(JSON.stringify(multiPlan)) };
  const accepted = await generateLocalFactoryPlan({ task: multiTask, fetchImpl: planFetch });
  const root = mkdtempSync(join(tmpdir(), "gcan-local-noop-batch-"));
  try {
    mkdirSync(join(root, "lib"));
    const patchRequests = [];
    const patchFetch = (pathsToChange) => async (url, options = {}) => {
      if (url.endsWith("/api/tags")) return tagsResponse;
      const request = JSON.parse(options.body);
      patchRequests.push(request);
      assert.equal(request.format.properties.files.minItems, 0,
        "the per-batch schema must permit an explicit no-op");
      const prompt = JSON.parse(request.prompt);
      const targetPath = prompt.approved_patch_paths[0];
      assert.deepEqual(request.format.properties.files.items.properties.path.enum, [targetPath],
        "structured output must constrain every batch to its exact writable path");
      assert.equal(request.format.properties.files.maxItems, 1,
        "a single-file batch cannot propose multiple output files");
      const response = !pathsToChange.includes(targetPath)
        ? { schema_version: 1, files: [] }
        : { schema_version: 1, files: [{
            path: targetPath, operation: "add", content: "export const changed = true;\n",
          }] };
      return { ok: true, status: 200, body: ollamaStreamBody(JSON.stringify(response)) };
    };
    const generated = await generateLocalFactoryPatch({
      task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: patchFetch([changedPath]),
    });
    assert.equal(generated.status, "VALIDATED_PATCH");
    assert.equal(patchRequests.length, 2);
    assert.deepEqual(patchRequests.map(request => JSON.parse(request.prompt).approved_patch_paths), [
      [optionalPath], [changedPath],
    ]);
    assert.deepEqual(generated.patch.files.map(file => file.path), [changedPath]);
    const both = await generateLocalFactoryPatch({
      task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: patchFetch([optionalPath, changedPath]),
    });
    assert.deepEqual(both.patch.files.map(file => file.path), [optionalPath, changedPath]);
    const secondPrompt = JSON.parse(patchRequests.at(-1).prompt);
    assert.deepEqual(secondPrompt.approved_patch_paths, [changedPath]);
    assert.deepEqual(secondPrompt.source_files.map(file => file.path), [changedPath]);
    assert.deepEqual(secondPrompt.read_only_context, [{
      path: optionalPath, revision: "proposed", content: "export const changed = true;\n",
    }]);
    const previousOptional = "export const api = 'old';\n";
    const updatedOptional = "export const api = 'new';\n";
    const optionalOnDisk = join(root, optionalPath);
    const reportedPath = optionalPath.replace("optional", "OPTIONAL");
    let caseVariantPrompt;
    try {
      writeFileSync(optionalOnDisk, previousOptional);
      const mixedCaseFetch = async (url, options = {}) => {
        if (url.endsWith("/api/tags")) return tagsResponse;
        const prompt = JSON.parse(JSON.parse(options.body).prompt);
        const currentPath = prompt.approved_patch_paths[0];
        if (currentPath === changedPath) caseVariantPrompt = prompt;
        const files = currentPath === optionalPath
          ? [{ path: reportedPath, operation: "modify", content: updatedOptional }]
          : [];
        return { ok: true, body: ollamaStreamBody(JSON.stringify({ schema_version: 1, files })) };
      };
      const caseVariant = await generateLocalFactoryPatch({
        task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: mixedCaseFetch,
      });
      assert.equal(caseVariant.patch.files[0].path, reportedPath);
      assert.deepEqual(caseVariantPrompt.source_files.map(file => file.path), [changedPath]);
      assert.deepEqual(caseVariantPrompt.read_only_context, [{
        path: reportedPath, revision: "proposed", content: updatedOptional,
      }], "the validated proposal must shadow case-equivalent original context");
      await assert.rejects(generateLocalFactoryPatch({
      task: multiTask, plan: accepted, repositoryRoot: root,
      fetchImpl: async (url) => {
        if (url.endsWith("/api/tags")) return tagsResponse;
        return { ok: true, status: 200, body: ollamaStreamBody(JSON.stringify({
          schema_version: 1,
          files: [{ path: changedPath, operation: "add", content: "export const rejected = true;\n" }],
        })) };
      },
    }), /Patch batch 1 failed independent validation: Patch path was not explicitly authorized/,
    "a model response ignoring its output schema must still be rejected");
  } finally {
      rmSync(optionalOnDisk, { force: true });
    }
    const original = "export const siblingApi = true;\n";
    const storedPath = join(root, changedPath);
    try {
      writeFileSync(storedPath, original);
      const wrongScope = async (url, options = {}) => {
        if (url.endsWith("/api/tags")) return tagsResponse;
        const prompt = JSON.parse(JSON.parse(options.body).prompt);
        assert.equal(prompt.read_only_context[0].path, changedPath);
        return { ok: true, body: ollamaStreamBody(JSON.stringify({
          schema_version: 1, files: [{ path: changedPath, operation: "modify", content: original }],
        })) };
      };
      await assert.rejects(generateLocalFactoryPatch({
        task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: wrongScope,
      }), /Patch batch 1 failed independent validation/);
      for (const content of [original, "x".repeat(9000)]) {
        writeFileSync(storedPath, content);
        const withSibling = await generateLocalFactoryPatch({
          task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: patchFetch([optionalPath]),
        });
        const earlierPrompt = JSON.parse(patchRequests.at(-2).prompt);
        assert.deepEqual(earlierPrompt.approved_patch_paths, [optionalPath]);
        assert.deepEqual(withSibling.patch.files.map(file => file.path), [optionalPath]);
        assert.deepEqual(earlierPrompt.read_only_context, [{
          path: changedPath, revision: "original", content,
        }], "every approved sibling source must be visible to each batch that may depend on its API");
      }
      writeFileSync(storedPath, "x".repeat(64 * 1024));
      let oversizedContextProviderCalls = 0;
      const oversizedContextFetch = async (url, options = {}) => {
        if (url.endsWith("/api/tags")) return tagsResponse;
        oversizedContextProviderCalls += 1;
        return patchFetch([optionalPath])(url, options);
      };
      await assert.rejects(generateLocalFactoryPatch({
        task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: oversizedContextFetch,
      }), /Approved sibling source context for .* cannot fit within the Ollama context budget/);
      assert.equal(oversizedContextProviderCalls, 0,
        "an incomplete cross-file context must fail closed before requesting a model proposal");
    } finally {
      rmSync(storedPath, { force: true });
    }
    await assert.rejects(generateLocalFactoryPatch({
      task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: patchFetch([]),
    }), /Patch manifest failed independent validation: Patch must contain between 1 and 20 files/);

    // A later no-op batch must neither silently switch the model nor
    // attribute the first batch's accepted changes to a different model.
    for (const modelRemoved of [false, true]) {
      let modelLists = 0;
      const selectedModels = [];
      const base = patchFetch([optionalPath]);
      const changingModels = async (url, options = {}) => {
        if (url.endsWith("/api/tags")) {
          if (++modelLists === 1) return tagsResponse;
          return { ok: true, json: async () => ({ models: [
            { name: "smaller-model", size: 1 },
            ...(modelRemoved ? [] : [{ name: "test-model", size: 2 }]),
          ] }) };
        }
        selectedModels.push(JSON.parse(options.body).model);
        return base(url, options);
      };
      const generation = generateLocalFactoryPatch({
        task: multiTask, plan: accepted, repositoryRoot: root, fetchImpl: changingModels,
      });
      if (modelRemoved) {
        await assert.rejects(generation, error =>
          error.scope === "system" && /selected Ollama model is no longer available/.test(error.message));
        assert.deepEqual(selectedModels, ["test-model"]);
      } else {
        const patch = await generation;
        assert.deepEqual(selectedModels, ["test-model", "test-model"]);
        assert.equal(patch.model, "test-model");
        assert.deepEqual(patch.patch.files.map(file => file.path), [optionalPath]);
      }
    }

    // A valid first batch can consume the shared task budget. Do not grant
    // a fresh timeout to the second batch; this is task-scoped exhaustion and
    // must not pause unrelated workers through the queue-wide system breaker.
    let clock = 0;
    t.mock.method(performance, "now", () => clock);
    let tagCalls = 0;
    let generationCalls = 0;
    const baseFetch = patchFetch([optionalPath, changedPath]);
    const budgetedFetch = async (url, options = {}) => {
      if (url.endsWith("/api/tags")) tagCalls += 1;
      else {
        generationCalls += 1;
        clock += 4.5;
      }
      return baseFetch(url, options);
    };
    await assert.rejects(generateLocalFactoryPatch({
      task: multiTask, plan: accepted, repositoryRoot: root, timeoutMs: 5,
      fetchImpl: budgetedFetch,
    }), (error) => error.scope === "task" && /shared Ollama patch-generation time budget expired before batch 2/.test(error.message));
    assert.equal(tagCalls, 1, "no second model listing after shared budget exhaustion");
    assert.equal(generationCalls, 1, "no second inference or partial accepted patch");

    for (const phase of [
      "generation-abort", "late-output", "tags-abort", "late-http", "late-tags-http",
      "late-tags-empty", "early-provider-failure", "early-http-failure", "early-tags-http", "early-tags-empty",
    ]) {
      clock = 0;
      let listings = 0;
      let generations = 0;
      const fetchForPhase = async (url, options = {}) => {
        if (url.endsWith("/api/tags")) {
          listings++;
          if (listings === 2 && phase.endsWith("tags-http")) {
            if (phase.startsWith("late-")) clock = 6;
            return { ok: false, status: 503 };
          }
          if (listings === 2 && phase.endsWith("tags-empty")) {
            return { ok: true, status: 200, json: async () => {
              if (phase.startsWith("late-")) clock = 6;
              return { models: [] };
            } };
          }
          if (listings === 2 && phase === "tags-abort") {
            clock = 6;
            throw new Error("model lookup exceeded the task budget");
          }
        } else if (++generations === 1) {
          clock = 3;
        } else if (phase === "early-provider-failure") {
          throw new Error("connection refused");
        } else if (phase === "early-http-failure") {
          return { ok: false, status: 503 };
        } else {
          clock = 6;
          if (phase === "generation-abort") throw new Error("timed out");
          if (phase === "late-http") return { ok: false, status: 503 };
        }
        return baseFetch(url, options);
      };
      const expected = phase.startsWith("early-") ? "system" : "task";
      await assert.rejects(generateLocalFactoryPatch({
        task: multiTask, plan: accepted, repositoryRoot: root, timeoutMs: 5, fetchImpl: fetchForPhase,
      }), error => {
        assert.equal(error.scope, expected, phase);
        return true;
      });
      assert.equal(listings, 2, phase);
    }

    // Propagate the actual adapter error scope through the existing durable
    // queue. A healthy provider with an expensive task must not starve a
    // short unrelated task, including after a database reopen.
    let queueClock = 1_800_000_000_000;
    const queueOptions = {
      databasePath: join(root, "budget-isolation.sqlite"),
      retryDelayMs: 100,
      now: () => queueClock,
    };
    let queue = createLocalFactoryQueue(queueOptions);
    try {
      queue.add({ id: "budget-a", title: "expensive patch", payload: {} });
      queue.add({ id: "budget-b", title: "unrelated work", payload: {} });
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const claimed = queue.claim("budget-worker");
        assert.equal(claimed.id, "budget-a");
        clock = 0;
        const priorCalls = generationCalls;
        let failure;
        await assert.rejects(generateLocalFactoryPatch({
          task: multiTask, plan: accepted, repositoryRoot: root,
          timeoutMs: 5, fetchImpl: budgetedFetch,
        }), (error) => {
          failure = error;
          return error.scope === "task" &&
            /shared Ollama patch-generation time budget expired before batch 2/.test(error.message);
        });
        assert.equal(generationCalls, priorCalls + 1);
        const failed = queue.fail(claimed.id, "budget-worker", claimed.lease_token,
          failure.message, { scope: failure.scope });
        assert.equal(failed.failures, attempt);
        assert.equal(failed.system_failures, 0);
        assert.equal(failed.status, attempt === 3 ? "quarantined" : "retry_wait");
        if (attempt === 1) {
          queue.close();
          queue = null;
          queue = createLocalFactoryQueue(queueOptions);
          const unrelated = queue.claim("other-worker");
          assert.equal(unrelated.id, "budget-b");
          queue.complete(unrelated.id, "other-worker", unrelated.lease_token,
            { test_exit_code: 0 });
        }
        queueClock += 100;
      }
      assert.equal(queue.get("budget-b").status, "succeeded");
      assert.equal(queue.get("budget-a").status, "quarantined");
      assert.equal(queue.claim("other-worker"), null);
    } finally {
      queue?.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Ollama adapter cancels an invalid provider stream instead of leaving generation running", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("not-json\n"));
    },
    cancel() {
      cancelled = true;
    },
  });
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
    }
    assert.equal(JSON.parse(options.body).stream, true);
    return { ok: true, status: 200, body };
  };
  await assert.rejects(
    generateLocalFactoryPlan({ task: task(), fetchImpl }),
    /invalid NDJSON stream chunk/,
  );
  assert.equal(cancelled, true, "a rejected provider stream must be cancelled so Ollama can stop generation");
});


test("oversized Ollama output is task-scoped unless the provider deadline has expired", async (t) => {
  let clock = 0;
  let elapsed = 4;
  t.mock.method(performance, "now", () => clock);
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
    }
    clock += elapsed;
    return { ok: true, status: 200, body: ollamaStreamBody("x".repeat(256 * 1024 + 1)) };
  };
  await assert.rejects(
    generateLocalFactoryPlan({ task: task(), timeoutMs: 5, fetchImpl }),
    (error) => error.scope === "task" && /maximum response size/i.test(error.message),
  );
  clock = 0;
  elapsed = 5;
  await assert.rejects(
    generateLocalFactoryPlan({ task: task(), timeoutMs: 5, fetchImpl }),
    (error) => error.scope === "system" && /time budget expired before accepting generation/.test(error.message),
  );
});

test("provider error text cannot spoof task-scoped response-limit classification", async () => {
  const providerErrorBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({
        error: "provider reports maximum response size unavailable",
      }) + "\n"));
      controller.close();
    },
  });
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
    }
    return { ok: true, status: 200, body: providerErrorBody };
  };
  await assert.rejects(
    generateLocalFactoryPlan({ task: task(), fetchImpl }),
    (error) => error.scope === "system" && /maximum response size/i.test(error.message),
  );
});


test("an explicitly configured but unavailable Ollama model is a system-scoped failure", async () => {
  const originalRequestedModel = process.env.GCAN_OLLAMA_MODEL;
  process.env.GCAN_OLLAMA_MODEL = "gcan-model-that-is-not-installed";
  let generateCalls = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ models: [{ name: "installed-model", size: 1 }] }),
      };
    }
    generateCalls += 1;
    throw new Error("Generation must not start for an unavailable configured model.");
  };
  try {
    await assert.rejects(
      generateLocalFactoryPlan({ task: task(), fetchImpl }),
      (error) => error.scope === "system" &&
        /GCAN_OLLAMA_MODEL is not installed locally/.test(error.message),
    );
    assert.equal(generateCalls, 0, "an unavailable configured model must fail before generation");
  } finally {
    if (originalRequestedModel === undefined) delete process.env.GCAN_OLLAMA_MODEL;
    else process.env.GCAN_OLLAMA_MODEL = originalRequestedModel;
  }
});


test("each patch batch receives bounded source context for every approved file", async () => {
  const firstPath = "lib/cross-file-first.mjs";
  const secondPath = "lib/cross-file-second.mjs";
  const multiTask = task({ allowed_paths: [firstPath, secondPath] });
  const multiPlan = {
    schema_version: 1,
    tasks: [
      {
        id: "inspect", title: "Inspect approved modules", role: "planner", action: "inspect",
        depends_on: [], allowed_paths: [], acceptance_criteria: ["Inspect approved modules."],
        max_output_bytes: 1024,
      },
      {
        id: "implement", title: "Implement approved modules", role: "implementer", action: "propose_patch",
        depends_on: ["inspect"], allowed_paths: [firstPath, secondPath],
        acceptance_criteria: ["Keep cross-file imports and exports consistent."], max_output_bytes: 16384,
      },
      {
        id: "validate", title: "Validate the patch", role: "tester", action: "validate_patch",
        depends_on: ["implement"], allowed_paths: [], acceptance_criteria: ["Validate the aggregate patch."],
        max_output_bytes: 512,
      },
    ],
  };
  const tagsResponse = { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
  const planFetch = async (url) => url.endsWith("/api/tags")
    ? tagsResponse
    : { ok: true, status: 200, body: ollamaStreamBody(JSON.stringify(multiPlan)) };
  const planArtifact = await generateLocalFactoryPlan({ task: multiTask, fetchImpl: planFetch });
  const root = mkdtempSync(join(tmpdir(), "gcan-cross-file-context-"));
  try {
    mkdirSync(join(root, "lib"));
    const firstSource = 'import { second } from "./cross-file-second.mjs";\nexport const first = second;\n';
    const secondSource = "export const second = 42;\n";
    writeFileSync(join(root, firstPath), firstSource);
    writeFileSync(join(root, secondPath), secondSource);
    const observedBatches = [];
    const patchFetch = async (url, options = {}) => {
      if (url.endsWith("/api/tags")) return tagsResponse;
      const request = JSON.parse(options.body);
      const prompt = JSON.parse(request.prompt);
      observedBatches.push(prompt);
      const targetPath = prompt.approved_patch_paths[0];
      try {
        const siblingPath = targetPath === firstPath ? secondPath : firstPath;
        assert.deepEqual(prompt.source_files.map((file) => file.path), [targetPath],
          "only the current batch's source may be presented as writable source input");
        assert.equal(prompt.approved_patch_paths.length, 1,
          "cross-file context must not expand the current batch's write allowlist");
        assert.equal(prompt.read_only_context.length, 1,
          "each batch must receive its approved sibling as read-only context");
        assert.equal(prompt.read_only_context[0].path, siblingPath);
        if (targetPath === firstPath) {
          assert.equal(prompt.read_only_context[0].revision, "original");
          assert.equal(prompt.read_only_context[0].content, secondSource);
        } else {
          assert.equal(prompt.read_only_context[0].revision, "proposed");
          assert.equal(prompt.read_only_context[0].content,
            'import { second } from "./cross-file-second.mjs";\nexport const first = second + 1;\n');
        }
      } catch (error) {
        observedBatches.push({ assertion_error: error.message, stack: error.stack });
      }
      return {
        ok: true,
        status: 200,
        body: ollamaStreamBody(JSON.stringify({
          schema_version: 1,
          files: [{
            path: targetPath,
            operation: "modify",
            content: targetPath === firstPath
              ? 'import { second } from "./cross-file-second.mjs";\nexport const first = second + 1;\n'
              : "export const second = 43;\n",
          }],
        })),
      };
    };
    const generated = await generateLocalFactoryPatch({
      task: multiTask,
      plan: planArtifact,
      repositoryRoot: root,
      fetchImpl: patchFetch,
    });
    assert.equal(generated.status, "VALIDATED_PATCH");
    assert.equal(observedBatches.filter((prompt) => !prompt.assertion_error).length, 2);
    assert.deepEqual(observedBatches.filter((prompt) => prompt.assertion_error), [],
      "cross-file prompt contract must hold for every batch");
    assert.deepEqual(
      observedBatches.filter((prompt) => !prompt.assertion_error).map((prompt) => prompt.approved_patch_paths[0]),
      [firstPath, secondPath],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("Patch Sandbox cleanup refuses paths outside its owned temp-directory namespace", () => {
  let removals = 0;
  const remove = () => { removals += 1; };
  for (const path of [
    tmpdir(),
    join(tmpdir(), "unrelated-directory"),
    join(tmpdir(), "gcan-factory-patch-parent", "nested"),
  ]) {
    assert.throws(
      () => removeLocalFactoryPatchScratchDirectory(path, { remove }),
      /only a direct gcan-factory-patch-\* child/,
    );
  }
  assert.equal(removals, 0, "invalid cleanup targets must never reach recursive removal");
});

test("stale Patch Sandbox reconciliation removes only aged owned temp directories", () => {
  const now = Date.UTC(2026, 11, 3, 12, 0, 0);
  const entries = [
    { name: "gcan-factory-patch-47100000000-1-old123", isDirectory: () => true },
    { name: "gcan-factory-patch-47100000001-1-fresh1", isDirectory: () => true },
    { name: "gcan-factory-patch-47100000002-1-link01", isDirectory: () => true },
    { name: "gcan-factory-patch-47100000004-1-gone01", isDirectory: () => true },
    { name: "unrelated-directory", isDirectory: () => true },
    { name: "gcan-factory-patch-47100000003-1-file01", isDirectory: () => false },
  ];
  const removed = [];
  const result = removeStaleLocalFactoryPatchScratchDirectories({
    now,
    readDirectory: (_parent, options) => {
      assert.deepEqual(options, { withFileTypes: true });
      return entries;
    },
    stat: (path) => {
      const name = path.split(/[\\/]/).pop();
      if (name.includes("link01")) {
        return { isSymbolicLink: () => true, isDirectory: () => false, mtimeMs: now - 72 * 60 * 60 * 1000 };
      }
      if (name.includes("gone01")) {
        throw Object.assign(new Error("directory disappeared after enumeration"), { code: "ENOENT" });
      }
      return {
        isSymbolicLink: () => false,
        isDirectory: () => true,
        mtimeMs: now - (name.includes("old123") ? 72 : 2) * 60 * 60 * 1000,
      };
    },
    remove: (path) => removed.push(path.split(/[\\/]/).pop()),
  });
  assert.deepEqual(removed, ["gcan-factory-patch-47100000000-1-old123"]);
  assert.deepEqual(result, { scanned: entries.length, removed });
});

test("stale Patch Sandbox reconciliation cannot use a TTL shorter than the runner safety window", () => {
  let removals = 0;
  assert.throws(() => removeStaleLocalFactoryPatchScratchDirectories({
    staleAfterMs: 60 * 60 * 1000,
    readDirectory: () => [],
    remove: () => { removals += 1; },
  }), /options are invalid/);
  assert.equal(removals, 0);
});

test("Patch Sandbox scratch cleanup retries transient Windows locks within a bounded budget", () => {
  let attempts = 0;
  const delays = [];
  const result = removeLocalFactoryPatchScratchDirectory(join(tmpdir(), "gcan-factory-patch-fixture"), {
    maxAttempts: 3,
    retryDelayMs: 25,
    sleep: (milliseconds) => delays.push(milliseconds),
    remove: (_directory, options) => {
      attempts += 1;
      assert.deepEqual(options, {
        recursive: true, force: true, maxRetries: 0, retryDelay: 100,
      });
      if (attempts < 3) {
        throw Object.assign(new Error("sharing violation"), { code: "EBUSY" });
      }
    },
  });
  assert.deepEqual(result, { attempts: 3, removed: true });
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [25, 25]);
});

test("Patch Sandbox scratch cleanup never exceeds eight outer attempts by default", () => {
  let attempts = 0;
  const delays = [];
  assert.throws(() => removeLocalFactoryPatchScratchDirectory(join(tmpdir(), "gcan-factory-patch-fixture"), {
    sleep: (milliseconds) => delays.push(milliseconds),
    remove: () => {
      attempts += 1;
      throw Object.assign(new Error("persistent sharing violation"), { code: "EBUSY" });
    },
  }), /persistent sharing violation/);
  assert.equal(attempts, 8);
  assert.equal(delays.length, 7);
});

test("Patch Sandbox scratch cleanup stops after the configured retry budget", () => {
  let attempts = 0;
  const delays = [];
  assert.throws(() => removeLocalFactoryPatchScratchDirectory(join(tmpdir(), "gcan-factory-patch-fixture"), {
    maxAttempts: 3,
    retryDelayMs: 10,
    sleep: (milliseconds) => delays.push(milliseconds),
    remove: () => {
      attempts += 1;
      throw Object.assign(new Error("persistent sharing violation"), { code: "EBUSY" });
    },
  }), /persistent sharing violation/);
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [10, 10]);
});

test("Patch Sandbox cleanup failure preserves the original sandbox error and blocks acceptance", () => {
  const root = mkdtempSync(join(tmpdir(), "gcan-patch-cleanup-failure-"));
  let retainedScratchRoot;
  try {
    const generatedTest = "tests/patch-cleanup-fixture.test.mjs";
    assert.throws(() => applyLocalFactoryPatchToScratch({
      task: task({ allowed_paths: [generatedTest] }),
      repositoryRoot: root,
      patchArtifact: {
        status: "VALIDATED_PATCH",
        patch: {
          schema_version: 1,
          files: [{
            path: generatedTest,
            operation: "add",
            content: "import test from 'node:test';\\ntest('fixture', () => {});\\n",
          }],
        },
      },
      sandboxTestRunner: () => {
        throw new Error("simulated sandbox execution failure");
      },
      scratchCleanup: (directory) => {
        retainedScratchRoot = directory;
        throw Object.assign(new Error("simulated cleanup EBUSY"), { code: "EBUSY" });
      },
    }), (error) => error.scope === "system" &&
      /Patch Sandbox scratch cleanup failed/.test(error.message) &&
      /simulated cleanup EBUSY/.test(error.message) &&
      /original Patch Sandbox failure: simulated sandbox execution failure/.test(error.message));
  } finally {
    try {
      if (retainedScratchRoot) rmSync(retainedScratchRoot, { recursive: true, force: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});


test("Patch Sandbox scratch cleanup retries transient Windows EACCES locks", () => {
  let attempts = 0;
  const delays = [];
  const result = removeLocalFactoryPatchScratchDirectory(join(tmpdir(), "gcan-factory-patch-fixture"), {
    maxAttempts: 2,
    retryDelayMs: 15,
    sleep: (milliseconds) => delays.push(milliseconds),
    remove: () => {
      attempts += 1;
      if (attempts === 1) {
        throw Object.assign(new Error("access denied while releasing Windows file handle"), { code: "EACCES" });
      }
    },
  });
  assert.deepEqual(result, { attempts: 2, removed: true });
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [15]);
});


test("Patch Sandbox cleanup failure preserves a non-Error sandbox failure as the original cause", () => {
  const root = mkdtempSync(join(tmpdir(), "gcan-patch-cleanup-non-error-"));
  const originalFailure = { code: "SANDBOX_FAILED", detail: "model-generated test rejected" };
  let wrappedFailure;
  let retainedScratchRoot;
  try {
    assert.throws(() => applyLocalFactoryPatchToScratch({
      task: task({ allowed_paths: ["tests/patch-cleanup-non-error-fixture.test.mjs"] }),
      repositoryRoot: root,
      patchArtifact: {
        status: "VALIDATED_PATCH",
        patch: {
          schema_version: 1,
          files: [{
            path: "tests/patch-cleanup-non-error-fixture.test.mjs",
            operation: "add",
            content: "import test from 'node:test';\\ntest('fixture', () => {});\\n",
          }],
        },
      },
      sandboxTestRunner: () => { throw originalFailure; },
      scratchCleanup: (directory) => {
        retainedScratchRoot = directory;
        throw Object.assign(new Error("simulated cleanup EBUSY"), { code: "EBUSY" });
      },
    }), (error) => {
      wrappedFailure = error;
      return error.scope === "system" &&
        /Patch Sandbox scratch cleanup failed/.test(error.message) &&
        /original Patch Sandbox failure/.test(error.message);
    });
    assert.equal(wrappedFailure.cause, originalFailure);
    assert.match(wrappedFailure.message, /SANDBOX_FAILED/);
  } finally {
    try {
      if (retainedScratchRoot) rmSync(retainedScratchRoot, { recursive: true, force: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("local patch generation prompt includes an executable minimal ESM test template and undeclared-identifier guard", () => {
  const source = readFileSync(new URL("../lib/agent-factory-local-adapter.mjs", import.meta.url), "utf8");
  assert.ok(source.includes("verify every identifier used in its top-level code and callback is declared"));
  assert.ok(source.includes("const contents = readFileSync(new URL"));
  assert.ok(source.includes("Do not use undeclared variables, test context helpers, or additional imports."));
});


test("Ollama HTTP 5xx errors expose only a bounded allowlisted provider failure category", async () => {
  const originalModel = process.env.GCAN_OLLAMA_MODEL;
  process.env.GCAN_OLLAMA_MODEL = "test-model";
  const providerMessage = "model runner has unexpectedly stopped, this may be due to resource limitations or an internal error";
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "test-model", size: 1 }] }) };
    }
    return {
      ok: false,
      status: 500,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: providerMessage })));
          controller.close();
        },
      }),
    };
  };
  try {
    await assert.rejects(generateLocalFactoryPlan({ task: task(), fetchImpl }), (error) => {
      assert.equal(error.scope, "system");
      assert.match(error.message, /HTTP 500 \\(provider_error=model_runner_failure\\)/);
      assert.doesNotMatch(error.message, /model runner has unexpectedly stopped/);
      return true;
    });
  } finally {
    if (originalModel === undefined) delete process.env.GCAN_OLLAMA_MODEL;
    else process.env.GCAN_OLLAMA_MODEL = originalModel;
  }
});
