import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflowText = readFileSync(new URL("../.github/workflows/agent-task-preflight.yml", import.meta.url), "utf8");
const workflow = workflowText.replace(/\r\n/g, "\n");
const generator = readFileSync(new URL("../scripts/generate-agent-patch.mjs", import.meta.url), "utf8");
const image = "node@sha256:01b8b70140312dbece7b4b0a802eee55558165fbc2086ca3fd4dce66a5401c38";

test("Factory offline candidate suites use a pinned Git-capable Node image without relaxing isolation", () => {
  const offline = [...workflow.matchAll(/^      - name: Test patched candidate offline inside restricted container\n([\s\S]*?)(?=^      - name:|(?![\s\S]))/gm)];
  assert.equal(offline.length, 2);
  for (const [, step] of offline) {
    assert.ok(step.includes(image));
    assert.match(step, /npm run test:unit && npx --no-install tsc --noEmit && npm run lint/);
    for (const guard of ["--network none", "--cap-drop ALL", "--read-only", "--user 1000:1000", "--security-opt no-new-privileges"]) {
      assert.ok(step.includes(guard), guard);
    }
    assert.doesNotMatch(step, /GITHUB_TOKEN|GH_TOKEN/);
  }
  assert.equal(workflow.split(image).length - 1, 7, "install, retry and test stages use the same pinned image");
});

test("patch generation asks for executable ESM test imports rather than bare require", () => {
  const guard = generator.split("\n").find(line => line.includes("For new .test.mjs files use the ES module imports"));
  assert.ok(guard);
  assert.ok(guard.includes("import test from 'node:test'"));
  assert.ok(guard.includes("import assert from 'node:assert/strict'"));
  assert.ok(guard.includes("Do not use bare require()"));
});

test("offline step parsing is identical for LF and Windows CRLF checkouts", () => {
  const blocks = text => [...text.replace(/\r\n/g, "\n").matchAll(
    /^      - name: Test patched candidate offline inside restricted container\n([\s\S]*?)(?=^      - name:|(?![\s\S]))/gm,
  )].map(match => match[1]);
  assert.equal(blocks(workflow).length, 2);
  assert.deepEqual(blocks(workflow.replace(/\n/g, "\r\n")), blocks(workflow));
});

test("live Git prerequisite fails before candidate execution can charge a task attempt", () => {
  const live = workflow.match(/^        id: candidate-tests\n([\s\S]*?)(?=^      - name:)/m)?.[1];
  assert.ok(live);
  const probe = live.split("\n").find(line => line.includes("$imageDigest git --version"));
  assert.ok(probe);
  for (const guard of ["--pull never", "--network none", "--cap-drop ALL", "--read-only", "--user 1000:1000", "--security-opt no-new-privileges"]) {
    assert.ok(probe.includes(guard), guard);
  }
  assert.doesNotMatch(probe, /--mount|--env/);
  assert.doesNotMatch(live, /git --version &&/);
  const markSystem = live.indexOf("AGENT_FACTORY_FAILURE_SCOPE=system");
  const probeFailure = live.indexOf('throw "Pinned offline Git toolchain check failed');
  const create = live.indexOf("docker create");
  const markTask = live.indexOf("AGENT_FACTORY_FAILURE_SCOPE=task");
  assert.ok(markSystem >= 0 && markSystem < live.indexOf(probe));
  assert.ok(live.indexOf(probe) < probeFailure && probeFailure < create && create < markTask);
  assert.match(live, /AppendAllText\(\$env:GITHUB_ENV, "AGENT_FACTORY_FAILURE_SCOPE=system"\s*\+/);
  assert.match(live, /AGENT_FACTORY_FAILURE_SCOPE=task/);
  assert.match(live, /\$gitProbeExitCode = \$LASTEXITCODE\n\s+if \(\$gitProbeExitCode -ne 0\) \{\n\s+throw/);
});
