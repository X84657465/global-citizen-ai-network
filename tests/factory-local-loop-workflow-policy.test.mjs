import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

function workflowJob(name) {
  const marker = "  " + name + ":\n";
  const start = workflow.indexOf(marker);
  if (start < 0) return null;
  const rest = workflow.slice(start + marker.length);
  const next = /^  [a-z0-9-]+:\s*$/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

test("Factory Windows E2E supersedes stale PR #789 synchronize runs only", () => {
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match, "workflow-level concurrency block must exist");
  const concurrency = match[0];
  assert.ok(concurrency.includes("group: ${{ github.event_name == 'pull_request_target' && format('factory-local-loop-windows-validation-pr-{0}', github.event.pull_request.number) || 'factory-local-loop-windows-validation' }}"));
  assert.ok(concurrency.includes("cancel-in-progress: ${{ github.event_name == 'pull_request_target' && github.event.pull_request.number == 789 && github.event.action == 'synchronize' }}"),
    "only PR #789 synchronize may supersede an in-flight primary E2E run");
  assert.equal(/^\s*queue:/m.test(concurrency), false,
    "default single-pending policy must not retain stale queued revisions");
  assert.equal(concurrency.includes("global-citizen-ai-network-self-hosted-runner"), false);
  assert.ok(workflow.includes("runs-on: windows-latest"));
  assert.doesNotMatch(workflow, /runs-on: \[self-hosted/);
  assert.ok(workflow.includes("tests/factory-local-loop-workflow-policy.test.mjs"),
    "the Windows E2E run must execute its own queue-policy regression");
  assert.ok(workflow.includes(".github/workflows/ci.yml"),
    "changes to the core CI dispatch and concurrency policy must trigger the Windows E2E regression");
  const windowsJob = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  linux-ollama-agent-validation:)/m.exec(workflow);
  assert.ok(windowsJob, "Windows candidate job must exist");
  const admission = /^    if: (.+)$/m.exec(windowsJob[1]);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.match(admission[1], /github\.event_name == 'pull_request_target'/);
  assert.match(admission[1], /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(admission[1], /github\.event\.pull_request\.number == 789/);
  assert.match(admission[1], /github\.event\.pull_request\.head\.sha == '63331f4d53194625b41244dffb1f7e959115f200'/);
  assert.doesNotMatch(admission[1], /github\.event_name != 'pull_request_target'/,
    "non-PR events must never bypass the trusted-runner allowlist");
});

test("non-PR triggers cannot bypass hosted Windows candidate admission", () => {
  const windowsJob = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  linux-ollama-agent-validation:)/m.exec(workflow);
  assert.ok(windowsJob);
  const admission = /^    if: (.+)$/m.exec(windowsJob[1]);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.match(admission[1], /github\.event_name == 'push' && github\.ref == 'refs\/heads\/feat\/factory-local-loop-v1' && github\.actor == github\.repository_owner/);
  assert.match(admission[1], /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && github\.actor == github\.repository_owner/);
  assert.doesNotMatch(admission[1], /github\.event_name != 'pull_request_target'/);
});




test("local-only Windows validation has no repository write permissions", () => {
  const job = /^  windows-local-loop-validation:\n([\s\S]*?)^    steps:/m.exec(workflow);
  assert.ok(job);
  assert.match(job[1], /^    permissions:\n      contents: read$/m);
  assert.doesNotMatch(job[1], /id-token: write/);
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf("jobs:")), /id-token: write/);
  assert.doesNotMatch(workflow, /^\s*(?:contents|pull-requests): write\s*$/m);
  assert.match(workflow, /publication\.state -ne "deferred_local_only"/);
});

test("Windows E2E artifacts are isolated by run and attempt", () => {
  const databases = workflow.split("\n").filter(line => line.includes("$env:GCAN_FACTORY_DB = Join-Path"));
  assert.equal(databases.length, 2);
  for (const line of databases) {
    assert.match(line, /\$env:GITHUB_RUN_ID \+ "-" \+ \$env:GITHUB_RUN_ATTEMPT \+ "\.sqlite"/);
  }
  assert.match(workflow, /\$taskPath = Join-Path \$env:RUNNER_TEMP \("factory-agent-task-" \+ \$env:GITHUB_RUN_ID \+ "-" \+ \$env:GITHUB_RUN_ATTEMPT \+ "\.json"\)/);
});

test("push-triggered candidate validation uses only the Coordinator-authorized feature branch", () => {\n  const push = /^  push:\\n([\\s\\S]*?)(?=^  workflow_dispatch:)/m.exec(workflow);\n  assert.ok(push);\n  assert.match(push[1], /branches:\\s*\\n\\s*- feat\\/factory-local-loop-v1/);\n  assert.doesNotMatch(push[1], /- main/);\n});\n
test("trusted OIDC control-plane smoke is isolated from both candidate execution jobs", () => {
  const trusted = /^  trusted-live-fencing:\n([\s\S]*?)(?=^  windows-local-loop-validation:)/m.exec(workflow);
  const windows = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  linux-ollama-agent-validation:)/m.exec(workflow);
  const linux = /^  linux-ollama-agent-validation:\n([\s\S]*)$/m.exec(workflow);
  assert.ok(trusted && windows && linux);
  assert.match(trusted[1], /runs-on: ubuntu-latest/);
  assert.match(trusted[1], /id-token: write/);
  assert.doesNotMatch(trusted[1], /github\.event_name == 'push'/);
  assert.match(trusted[1], /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(trusted[1], /ref: \$\{\{ github\.workflow_sha \}\}/);
  assert.match(trusted[1], /node scripts\/factory-coordinator-smoke-test\.mjs/);
  assert.doesNotMatch(trusted[1], /Checkout exact branch revision|pull_request\.head\.sha/);
  assert.match(windows[1], /runs-on: windows-latest/);
  assert.doesNotMatch(windows[1], /id-token: write|live_fencing|factory-coordinator-smoke-test/);
  assert.match(linux[1], /runs-on: ubuntu-latest/);
  assert.doesNotMatch(linux[1], /id-token: write|factory-coordinator-smoke-test/);
  assert.match(linux[1], /docker pull node@sha256:/);
  assert.match(linux[1], /ollama pull qwen3:8b/);
  assert.ok(windows[1].includes("id: local_regression\n        if: ${{ !cancelled() && steps.factory_syntax.outcome == 'success' }}"));
  assert.ok(windows[1].includes("id: sqlite_readback\n        if: ${{ !cancelled() && steps.local_regression.outcome == 'success' }}"));
  const local = /- name: Run local Factory queue, adapter, worker and process-tree tests\n([\s\S]*?)(?=\n      - name:)/.exec(windows[1]);
  assert.ok(local);
  assert.match(local[1], /tests\/agent-factory-issue-intake-reservation\.test\.mjs/);
  assert.match(local[1], /tests\/agent-factory-cross-executor-coordinator\.test\.mjs/);
  assert.doesNotMatch(local[1], /GCAN_FACTORY_COORDINATOR_(?:URL|ANON_KEY)/);
});

test("Windows E2E admits only the exact authorized Factory loop PR HEAD", () => {
  assert.match(workflow, /pull_request_target:\n    branches: \[main\]\n    types: \[opened, synchronize, reopened, labeled\]/);
  assert.doesNotMatch(workflow, /^\s*pull_request:/m, "self-hosted PR validation must not use a PR-controlled workflow definition");
  assert.match(workflow, /github\.event_name == 'pull_request_target'/);
  assert.match(workflow, /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(workflow, /github\.event\.pull_request\.number == 789 && github\.event\.pull_request\.head\.sha == '63331f4d53194625b41244dffb1f7e959115f200'/);
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /github\.event\.pull_request\.user\.login == github\.repository_owner/);
  assert.doesNotMatch(workflow, /github\.event\.pull_request\.number == 706|github\.event\.pull_request\.number == 710/);
  const linuxAdmission = /^    if: (.+)$/m.exec(workflowJob("linux-ollama-agent-validation"));
  assert.ok(linuxAdmission);
  assert.match(linuxAdmission[1], /github\.event\.pull_request\.number == 789/);
  assert.match(linuxAdmission[1], /github\.event\.pull_request\.head\.sha == '63331f4d53194625b41244dffb1f7e959115f200'/);
});

test("Ollama receipt must match the queued task and exit successfully before acceptance", () => {
  assert.match(workflow, /\$runExitCode = \$LASTEXITCODE[\s\S]*?if \(\$null -eq \$candidate -or \$null -eq \$candidate\.task -or \[string\]\$candidate\.task\.id -cne \$taskId\) \{\s*throw "[^"]+"\s*\}\s*if \(\$runExitCode -eq 0 -and \$candidate\.claimed -eq \$true -and \$candidate\.completed -eq \$true -and \$candidate\.task\.status -ceq "succeeded" -and \$candidate\.publication\.state -ceq "deferred_local_only"\) \{\s*\$runResult = \$candidate\s*break/, "reject a missing or wrong task ID before classifying retry, and require zero exit before accepting a receipt");
});

test("SQLite E2E binds execution, unique readback and success event to the same task", () => {
  const sqlite = /- name: Execute one real SQLite-backed local queue task and reopen evidence\n([\s\S]*?)(?=\n      - name:)/.exec(workflow);
  assert.ok(sqlite);
  for (const guard of [
  "[string]$runResult.task.id -cne $taskId",
  "$null -eq $runResult.task.result.exit_code -or $runResult.task.result.exit_code -ne 0",
  "$matchingRows = @($statusRows | Where-Object { [string]$_.id -ceq $taskId })",
  "if ($matchingRows.Count -ne 1)",
  "$null -eq $restored.result.exit_code -or $restored.result.exit_code -ne 0",
  '$events = ($logsOutput -join [Environment]::NewLine) | ConvertFrom-Json',
  '$matchingEvents = @($events | Where-Object {',
  '[string]$_.task_id -ceq $taskId -and $_.event_type -ceq "task_succeeded"',
  'if ($matchingEvents.Count -ne 1) {',
  'throw "Persisted task_succeeded event is missing or ambiguous."'
] ) {
    assert.ok(sqlite[1].includes(guard), "missing SQLite evidence guard: " + guard);
  }
  assert.doesNotMatch(sqlite[1], /\bnode\s+-e\b/, "do not pass JSON through native process arguments on Windows PowerShell 5.1");
});

test("trusted policy is validated before exact candidate checkout in both unprivileged jobs", () => {
  for (const jobName of ["windows-local-loop-validation", "linux-ollama-agent-validation"]) {
    const job = workflowJob(jobName);
    assert.ok(job, "missing candidate job " + jobName);
    const trusted = job.indexOf("- name: Checkout trusted workflow revision");
    const policy = job.indexOf("- name: Verify trusted workflow policy");
    const candidate = job.indexOf("- name: Checkout exact branch revision");
    const verify = job.indexOf("- name: Verify exact checked-out candidate");
    assert.ok(trusted >= 0 && trusted < policy && policy < candidate && candidate < verify, jobName);
    assert.ok(job.slice(trusted, policy).includes("ref: ${{ github.workflow_sha }}"), jobName);
    assert.ok(job.slice(candidate, verify).includes("ref: ${{ github.event.pull_request.head.sha || github.sha }}"), jobName);
    assert.ok(job.slice(verify).includes("$actual = git rev-parse HEAD"), jobName);
    assert.ok(job.slice(verify).includes("[string]$actual -cne $env:FACTORY_EXPECTED_HEAD"), jobName);
  }
});


test("candidate code runs only on hosted unprivileged runners; OIDC exists only in the trusted job", () => {
  const windows = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  linux-ollama-agent-validation:)/m.exec(workflow);
  const linux = /^  linux-ollama-agent-validation:\n([\s\S]*)$/m.exec(workflow);
  const trusted = /^  trusted-live-fencing:\n([\s\S]*?)(?=^  windows-local-loop-validation:)/m.exec(workflow);
  assert.ok(windows && linux && trusted);
  assert.match(windows[1], /runs-on: windows-latest/);
  assert.match(linux[1], /runs-on: ubuntu-latest/);
  assert.doesNotMatch(windows[1] + linux[1], /self-hosted|id-token: write|GCAN_FACTORY_WINDOWS_RUNNER_ISOLATED/);
  assert.match(trusted[1], /id-token: write/);
  assert.doesNotMatch(trusted[1], /Checkout exact branch revision|github\.event\.pull_request\.head\.sha/);
  assert.doesNotMatch(workflow, /runs-on: \[self-hosted/);
});
