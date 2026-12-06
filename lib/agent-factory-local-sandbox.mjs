import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import { candidateContainerFailureScope } from "./agent-factory-policy.mjs";

const IMAGE = "node@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a";
const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"];

function dockerBindSource(scratchRoot) {
  if (process.platform !== "win32" || !/^[\\/]{2}/.test(scratchRoot)) return scratchRoot;
  if (!/^\\\\\?\\[A-Za-z]:\\/.test(scratchRoot)) return null;

  // Stripping the namespace must not let Win32 reinterpret a path component.
  const source = scratchRoot.slice(4);
  const components = source.slice(3).replace(/\\$/, "").split("\\");
  if (source.length <= 3 || components.some((component) =>
    !component || /[. ]$|[<>:"/|?*\x00-\x1f]/.test(component) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(component)
  )) return null;
  return source;
}

function exposeScratchReadOnly(directory) {
  chmodSync(directory, 0o755);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) exposeScratchReadOnly(path);
    else if (entry.isFile()) chmodSync(path, 0o644);
    else throw new Error("The Factory scratch contains an unsupported file type.");
  }
}

function docker(args, timeout = 10_000) {
  return spawnSync("docker", args, { encoding: "utf8", windowsHide: true, timeout, maxBuffer: 512 * 1024 });
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function removeSandboxContainer(name, runDocker = docker) {
  let lastFailure = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const removed = runDocker(["rm", "--force", name]);
    if (!removed.error && removed.status === 0) return;
    const inspected = runDocker(["inspect", "--format", "{{.Id}}", name]);
    if (!inspected.error && inspected.status !== 0 &&
        /No such (?:object|container)/i.test(String(inspected.stderr ?? ""))) return;
    lastFailure = removed.error?.message ?? String(removed.stderr ?? "Docker removal was not confirmed.");
    if (attempt < 3) sleepSync(attempt * 100);
  }
  throw new Error("Unable to confirm removal of the Factory sandbox container after bounded retries: " + lastFailure);
}

export function parseStrictTapSummary(stdout) {
  const output = String(stdout ?? "");
  const summaryNames = ["tests", "pass", "fail", "cancelled", "skipped", "todo"];
  const summary = {};
  const summaryPositions = [];
  let summaryValid = true;

  for (const name of summaryNames) {
    const matches = [...output.matchAll(new RegExp("^# " + name + " (\\d+)$", "gm"))];
    if (matches.length !== 1) {
      summaryValid = false;
      summary[name] = null;
      continue;
    }
    summary[name] = Number(matches[0][1]);
    summaryPositions.push(matches[0].index);
    if (!Number.isSafeInteger(summary[name])) summaryValid = false;
  }

  // Only column-zero TAP records belong to the root suite. Indented plans and
  // points are nested subtests and must not be mistaken for root evidence.
  const plans = [...output.matchAll(/^1\.\.(\d+)(?:\s|$)/gm)];
  const rootPoints = [...output.matchAll(/^(not )?ok (\d+)(?:\s|$)/gm)];
  const planCount = plans.length === 1 ? Number(plans[0][1]) : null;
  const rootPointNumbers = rootPoints.map((match) => Number(match[2]));
  const rootPlanValid = plans.length === 1 &&
    Number.isSafeInteger(planCount) && planCount > 0 &&
    rootPoints.length === planCount &&
    rootPointNumbers.every((number, index) => number === index + 1) &&
    rootPoints.every((match) => !match[1] && match.index < plans[0].index) &&
    summaryPositions.every((position) => position > plans[0].index);

  const valid = summaryValid &&
    Object.values(summary).every(Number.isSafeInteger) &&
    summary.tests > 0 && summary.pass === summary.tests &&
    summary.fail === 0 && summary.cancelled === 0 &&
    summary.skipped === 0 && summary.todo === 0 &&
    rootPlanValid;

  return { ...summary, valid };
}
export function classifyTapFailureCause(output) {
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const missingExport = /^# SyntaxError: The requested module ['"]([^'"]{1,160})['"] does not provide an export named ['"]([^'"]{1,100})['"]/.exec(line);
    if (missingExport) {
      const moduleName = ["node:fs", "node:fs/promises", "node:test", "node:assert", "node:assert/strict", "node:path", "node:url"].includes(missingExport[1]) ? missingExport[1] : "unknown module";
      const exportName = ["readFileSync", "readFile", "test", "assert", "strictEqual", "ok", "default"].includes(missingExport[2]) ? missingExport[2] : "unknown export";
      return "SyntaxError (missing named export: " + exportName + " from " + moduleName + ")";
    }
    if (/^# SyntaxError: .*does not provide an export named /.test(line)) return "SyntaxError (missing named export)";
    if (/^# Error \[ERR_MODULE_NOT_FOUND\]:/.test(line)) return "ERR_MODULE_NOT_FOUND";
    if (/^# (?:Error: )?ENOENT:/.test(line)) return "ENOENT";
    const kind = /^# (SyntaxError|ReferenceError|TypeError|AssertionError):/.exec(line);
    if (kind) return kind[1];

    // Node's TAP reporter nests assertion diagnostics in YAML blocks beneath
    // the failing point. Read only fixed, allowlisted class/code fields; never
    // persist generated error messages, stack traces, paths, or symbols.
    const nestedCode = /^ {2,}code: ['"](ERR_ASSERTION|ERR_MODULE_NOT_FOUND|ERR_TEST_FAILURE|ERR_INVALID_ARG_TYPE|ERR_INVALID_MODULE_SPECIFIER|ENOENT)['"]\s*$/.exec(line);
    if (nestedCode) return nestedCode[1];
    const nestedName = /^ {2,}name: ['"](SyntaxError|ReferenceError|TypeError|AssertionError|Error)['"]\s*$/.exec(line);
    if (nestedName) return nestedName[1];
  }
  return "";
}

function classifyTapAssertionDetails(output) {
  const lines = String(output ?? "").split(/\r?\n/);
  const failureIndex = lines.findIndex((line) => /^not ok \d+(?:\s|$)/.test(line));
  if (failureIndex < 0) return "";
  const yamlStart = lines.findIndex((line, index) => index > failureIndex && /^ {2,}---\s*$/.test(line));
  if (yamlStart < 0) return "";
  const yamlEnd = lines.findIndex((line, index) => index > yamlStart && /^ {2,}\.\.\.\s*$/.test(line));
  const block = lines.slice(yamlStart + 1, yamlEnd < 0 ? yamlStart + 32 : yamlEnd);
  const scalarKind = (key) => {
    const line = block.find((item) => new RegExp("^ {2,6}" + key + ": ").test(item));
    if (!line) return null;
    const value = line.slice(line.indexOf(": ") + 2).trim();
    if (/^(?:true|false|null)$/.test(value)) return value;
    // Preserve only the value type; generated values may contain task data.
    if (value.startsWith("'") && value.endsWith("'") || value.startsWith('"') && value.endsWith('"')) return "string";
    const lastSlash = value.lastIndexOf("/");
    if (value.startsWith("/") && lastSlash > 0 && /^[dgimsuvy]*$/.test(value.slice(lastSlash + 1))) return "regexp";
    if (/^-?[0-9]+(?:[.][0-9]+)?$/.test(value)) return "number";
    return null;
  };
  const actual = scalarKind("actual");
  const expected = scalarKind("expected");
  if (actual === null || expected === null) return "";
  const operatorMatch = block.map((line) =>
    /^ {2,6}operator: ['"](==|===|!=|!==|deepEqual|deepStrictEqual|notDeepEqual|notDeepStrictEqual|strictEqual|notStrictEqual|ok|match)['"]\s*$/.exec(line),
  ).find(Boolean);
  return "Assertion details: actual=" + actual + ", expected=" + expected +
    (operatorMatch ? ", operator:" + operatorMatch[1] : "") + ". ";
}

export function buildSandboxFailureSummary(output, tap, {
  verifiedExitCode = 0,
  processExitCode = null,
} = {}) {
  // A valid strict TAP summary is positive evidence only when the sandbox
  // process also exits successfully. TAP output alone cannot override a
  // non-zero process exit.
  if (tap?.valid === true && verifiedExitCode === 0) return "";
  const cause = classifyTapFailureCause(output);
  const prefix = tap?.valid === true
    ? "Sandbox process exited with non-zero exit code " +
      (Number.isSafeInteger(processExitCode) ? String(processExitCode) : "unknown") +
      " despite valid strict TAP evidence. "
    : cause
      ? "First failure: " + cause + ". "
      : "Generated tests did not produce valid strict TAP evidence. ";
  const count = (value) => Number.isSafeInteger(value) ? String(value) : "unknown";
  return prefix + classifyTapAssertionDetails(output) + "TAP summary: tests=" + count(tap?.tests) +
    ", pass=" + count(tap?.pass) +
    ", fail=" + count(tap?.fail) +
    ", cancelled=" + count(tap?.cancelled) +
    ", skipped=" + count(tap?.skipped) +
    ", todo=" + count(tap?.todo) + ".";
}

// Stale cleanup is an explicit maintenance operation scoped to one exact GitHub
// run ID and attempt. Sandbox execution itself never performs host-wide enumeration.
export function reconcileStaleFactorySandboxContainers({
  runId,
  runAttempt,
  now = Date.now(),
  staleAfterMs = 48 * 60 * 60 * 1000,
  listContainers = () => docker([
    "ps", "--all", "--quiet",
    "--filter", "label=gcan.factory.run_id=" + runId,
    "--filter", "label=gcan.factory.run_attempt=" + runAttempt,
  ]),
  inspectContainer = (id) => docker(["inspect", "--format", "{{json .}}", id]),
  removeContainer = removeSandboxContainer,
} = {}) {
  if (typeof runId !== "string" || !/^[1-9][0-9]*$/.test(runId) ||
      typeof runAttempt !== "string" || !/^[1-9][0-9]*$/.test(runAttempt) ||
      !Number.isFinite(now) || !Number.isSafeInteger(staleAfterMs) ||
      staleAfterMs < 48 * 60 * 60 * 1000 || staleAfterMs > 30 * 24 * 60 * 60 * 1000 ||
      typeof listContainers !== "function" || typeof inspectContainer !== "function" ||
      typeof removeContainer !== "function") {
    throw new TypeError("Stale Factory container reconciliation options are invalid.");
  }
  const listed = listContainers();
  if (listed?.error || listed?.status !== 0) {
    const error = new Error("Unable to enumerate Factory-owned sandbox containers.");
    error.scope = "system";
    throw error;
  }
  const ids = String(listed.stdout ?? "").split(/\r?\n/).map((id) => id.trim()).filter(Boolean);
  const removed = [];
  for (const id of ids) {
    if (!/^[a-f0-9]{12,64}$/i.test(id)) continue;
    const inspected = inspectContainer(id);
    // Another cleanup may remove the container between enumeration and inspect.
    if (!inspected?.error && inspected?.status === 1 &&
        /^Error: No such (?:object|container): [a-f0-9]{12,64}\s*$/i.test(String(inspected.stderr ?? "")) &&
        String(inspected.stderr).trim().split(": ").at(-1).toLowerCase() === id.toLowerCase()) continue;
    if (inspected?.error || inspected?.status !== 0) {
      const error = new Error("Unable to verify Factory sandbox container ownership.");
      error.scope = "system";
      throw error;
    }
    let metadata;
    try { metadata = JSON.parse(String(inspected.stdout ?? "")); }
    catch {
      const error = new Error("Factory sandbox container metadata is invalid.");
      error.scope = "system";
      throw error;
    }
    const name = String(metadata?.Name ?? "");
    const labels = metadata?.Config?.Labels ?? {};
    const containerRunId = String(labels["gcan.factory.run_id"] ?? "");
    const containerAttempt = String(labels["gcan.factory.run_attempt"] ?? "");
    if (!/^\/gcan-factory-test-[A-Za-z0-9-]+$/.test(name) ||
        containerRunId !== runId || containerAttempt !== runAttempt) continue;
    const createdAt = Date.parse(String(metadata?.Created ?? ""));
    if (!Number.isFinite(createdAt) || now - createdAt < staleAfterMs) continue;
    removeContainer(id);
    removed.push(id);
  }
  return { scanned: ids.length, removed };
}

export function runLocalFactorySandboxTests({
  scratchRoot,
  testFiles,
  mode = "generated",
  dockerRunner = docker,
}) {
  if (!["generated", "trusted-oracle"].includes(mode) ||
      !isAbsolute(scratchRoot) || /[,"\r\n]/.test(scratchRoot) || !Array.isArray(testFiles) ||
      testFiles.length === 0 || testFiles.some((path) => !/^tests\/(?:[A-Za-z0-9_-][\w.-]*\/)*[A-Za-z0-9_-][\w.-]*\.test\.mjs$/.test(path))) {
    throw new Error("Invalid Factory sandbox workspace or test paths.");
  }
  if (typeof dockerRunner !== "function") {
    throw new TypeError("Factory sandbox Docker runner must be a function.");
  }
  const bindSource = dockerBindSource(scratchRoot);
  if (bindSource === null) throw new Error("Invalid Factory sandbox workspace or test paths.");

  // Do not enumerate or delete host-wide Docker containers from the sandbox
  // hot path. This invocation owns one unique container and removes only it.
  exposeScratchReadOnly(scratchRoot);
  const name = "gcan-factory-test-" + randomUUID();
  const runId = /^[0-9]+$/.test(process.env.GITHUB_RUN_ID ?? "") ? process.env.GITHUB_RUN_ID : "local";
  const runAttempt = /^[0-9]+$/.test(process.env.GITHUB_RUN_ATTEMPT ?? "") ? process.env.GITHUB_RUN_ATTEMPT : "local";
  const started = performance.now();
  const proxyArgs = PROXY_VARIABLES.flatMap((key) => ["--env", key + "=", "--env", key.toLowerCase() + "="]);
  const acceptanceArgs = mode === "trusted-oracle" ? ["--env", "GCAN_FACTORY_TRUSTED_ORACLE=1"] : [];
  const created = dockerRunner([
    "create", "--name", name,
    "--label", "gcan.factory.run_id=" + runId,
    "--label", "gcan.factory.run_attempt=" + runAttempt,
    "--pull", "never", "--network", "none", "--read-only",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "64",
    "--memory", "512m", "--cpus", "1", "--user", "1000:1000", "--log-driver", "none",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000",
    "--mount", "type=bind,src=" + bindSource + ",dst=/workspace,readonly",
    "--workdir", "/workspace", ...proxyArgs, ...acceptanceArgs, "--entrypoint", "/usr/local/bin/node", IMAGE,
    "--test", "--test-reporter=tap", ...testFiles,
  ]);

  try {
    if (created.error || created.status !== 0) {
      throw new Error("Unable to create the isolated Factory test container. Verify Docker and the pinned image.");
    }
    const executed = dockerRunner(["start", "--attach", name], 60_000);
    if (executed.error) throw new Error("Factory sandbox exceeded its execution or output limit, or Docker failed to attach.");
    const inspected = dockerRunner(["inspect", "--format", "{{json .State}}", name]);
    if (inspected.error || inspected.status !== 0) throw new Error("Unable to verify Factory sandbox container state.");
    const state = JSON.parse(inspected.stdout);
    if (candidateContainerFailureScope(state, executed.status) === "system") {
      throw new Error("Factory sandbox did not exit normally with verifiable test evidence.");
    }
    const tap = parseStrictTapSummary(executed.stdout);
  const passed = tap.pass ?? 0;
  const verifiedExitCode = executed.status === 0 && tap.valid ? 0 : 1;
    const failureSummary = buildSandboxFailureSummary(executed.stdout, tap, {
      verifiedExitCode,
      processExitCode: executed.status,
    });
    return {
      schema_version: 1,
      command_id: "docker-node-test-local-patch",
      image: IMAGE,
      network: "none",
      test_files: testFiles,
      exit_code: verifiedExitCode,
      passed_tests: passed,
      tap_summary: tap,
      stdout: String(executed.stdout ?? "").slice(-6000),
      stderr: String(executed.stderr ?? "").slice(-6000),
      failure_summary: failureSummary,
      duration_ms: Math.round(performance.now() - started),
    };
  } finally {
    if (created.status === 0 || created.error?.code === "ETIMEDOUT") {
      removeSandboxContainer(name, dockerRunner);
    }
  }
}
