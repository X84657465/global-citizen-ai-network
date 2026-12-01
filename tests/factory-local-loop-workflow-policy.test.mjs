import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("Factory Windows E2E admits trusted owner PRs only for Factory-related paths", () => {
  const pullRequest = /^  pull_request:\n([\s\S]*?)(?=^permissions:)/m.exec(workflow);
  assert.ok(pullRequest, "pull_request trigger must be present");
  for (const path of [
    ".github/workflows/pr-acceptance.yml",
    ".github/workflows/agent-task-preflight.yml",
    ".github/workflows/main-merge-audit.yml",
    "lib/agent-factory-*.mjs",
    "lib/ollama-generate-stream.mjs",
    "scripts/factory-coordinator-*.mjs",
    "supabase/functions/factory-coordinator/**",
    "tests/factory-local-loop-workflow-policy.test.mjs",
    "lib/agent-task-validation.mjs",
    "lib/agent-plan-validation.mjs",
    "lib/agent-patch-validation.mjs",
    "lib/agent-task-queue.mjs",
    "lib/agent-path-safety.mjs",
    "lib/agent-scratch-evidence.mjs",
    "lib/agent-failure-scope.mjs",
    "lib/agent-factory-policy.mjs",
    "lib/ollama-patch-batches.mjs",
    "lib/ollama-generate-stream.mjs",
    "lib/github-api-client.mjs",
    "scripts/prepare-agent-task.mjs",
    "scripts/select-agent-task.mjs",
    "scripts/generate-agent-plan.mjs",
    "scripts/generate-agent-patch.mjs",
    "scripts/apply-agent-patch-to-scratch.mjs",
    "scripts/windows/Start-FactoryWorker.ps1",
    "scripts/windows/Test-FactoryWorker.ps1",
    "tests/agent-task-validation.test.mjs",
    "tests/agent-plan-validation.test.mjs",
    "tests/agent-patch-validation.test.mjs",
    "tests/agent-task-queue.test.mjs",
    "tests/agent-path-safety.test.mjs",
    "tests/agent-scratch-evidence.test.mjs",
    "tests/agent-factory-policy.test.mjs",
    "tests/agent-failure-scope.test.mjs",
    "tests/ollama-patch-batches.test.mjs",
    "tests/ollama-generate-stream.test.mjs",
    "tests/github-api-client.test.mjs",
    "tests/github-pagination.test.mjs"
  ]) assert.ok(pullRequest[1].includes(path), "Factory E2E path filter must include " + path);
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match, "workflow-level concurrency block must exist");
  const concurrency = match[0];
  assert.ok(concurrency.includes("factory-local-loop-windows-validation-pr-{0}"));
  assert.ok(concurrency.includes("cancel-in-progress:") && concurrency.includes("github.event.action == 'synchronize'"));
  assert.doesNotMatch(concurrency, /github\.event\.pull_request\.number == 706|github\.event\.pull_request\.number == 710/);
  const admission = /^    if: (.+)$/m.exec(workflow);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.equal(admission[1], "github.event_name != 'pull_request' || (github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login == github.repository_owner)");
  assert.equal(/^\s*queue:/m.test(concurrency), false);
  assert.equal(concurrency.includes("global-citizen-ai-network-self-hosted-runner"), false);
  assert.ok(workflow.includes("runs-on: [self-hosted, Windows, X64]"));
  assert.ok(workflow.includes("tests/factory-local-loop-workflow-policy.test.mjs"));
  assert.ok(pullRequest[1].includes(".github/workflows/ci.yml"), "Core CI workflow changes must trigger Factory E2E");
});

test("local-only Windows validation has no repository write permissions", () => {
  const job = /^  windows-local-loop-validation:\n([\s\S]*?)^    steps:/m.exec(workflow);
  assert.ok(job);
  assert.match(job[1], /^    permissions:\n      contents: read\n      id-token: write$/m);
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

test("live fencing remains a hard gate while independent local evidence can still execute", () => {
  const live = /- name: Verify cross-executor lease fencing against the live Factory control plane\n([\s\S]*?)(?=\n      (?:#|- name:))/.exec(workflow);
  assert.ok(live);
  assert.match(live[1], /id: live_fencing/);
  assert.match(live[1], /run: node scripts\/factory-coordinator-smoke-test\.mjs/);
  assert.doesNotMatch(workflow, /^\s*continue-on-error:/m);
  assert.ok(workflow.includes("id: local_regression\n        if: ${{ !cancelled() && steps.factory_syntax.outcome == 'success' }}"));
  assert.ok(workflow.includes("id: sqlite_readback\n        if: ${{ !cancelled() && steps.local_regression.outcome == 'success' }}"));
  assert.ok(workflow.includes("if: ${{ !cancelled() && steps.sqlite_readback.outcome == 'success' }}"));
  const local = /- name: Run local Factory queue, adapter, worker and process-tree tests\n([\s\S]*?)(?=\n      - name:)/.exec(workflow);
  assert.ok(local);
  assert.match(local[1], /tests\/agent-factory-issue-intake-reservation\.test\.mjs/);
  assert.match(local[1], /tests\/agent-factory-cross-executor-coordinator\.test\.mjs/);
  assert.doesNotMatch(local[1], /GCAN_FACTORY_COORDINATOR_(?:URL|ANON_KEY)/);
});

test("Windows E2E admits same-repository owner PRs without fixed PR-number allowlists", () => {
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /github\.event\.pull_request\.user\.login == github\.repository_owner/);
  assert.doesNotMatch(workflow, /github\.event\.pull_request\.number == 706|github\.event\.pull_request\.number == 710/);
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
