import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("Factory Windows E2E cancels stale synchronize runs only within the matching PR group", () => {
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match, "workflow-level concurrency block must exist");
  const concurrency = match[0];
  assert.ok(concurrency.includes("group: ${{ github.event_name == 'pull_request' && github.event.pull_request.number != 706 && format('factory-local-loop-windows-validation-excluded-pr-{0}', github.event.pull_request.number) || 'factory-local-loop-windows-validation' }}"));
  assert.ok(concurrency.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' && github.event.action == 'synchronize' }}"),
    "a synchronize event must supersede the obsolete SHA within that PR's isolated concurrency group");
  const admission = /^    if: (.+)$/m.exec(workflow);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.equal(admission[1], "github.event_name != 'pull_request' || (github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login == github.repository_owner && (github.event.pull_request.number == 706 || github.event.pull_request.number == 710))",
    "only the two explicitly authorized same-repository owner PRs may acquire the self-hosted worker");
  assert.equal(/^\s*queue:/m.test(concurrency), false,
    "default single-pending policy must not retain stale queued revisions");
  assert.equal(concurrency.includes("global-citizen-ai-network-self-hosted-runner"), false);
  assert.ok(workflow.includes("runs-on: [self-hosted, Windows, X64]"));
  assert.ok(workflow.includes("tests/factory-local-loop-workflow-policy.test.mjs"),
    "the Windows E2E run must execute its own queue-policy regression");
  assert.ok(workflow.includes(".github/workflows/ci.yml"),
    "changes to the core CI dispatch and concurrency policy must trigger the Windows E2E regression");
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
  assert.equal(databases.length, 4);
  assert.ok(databases.some(line => line.includes('"factory-pr789-"')),
    "PR #789 must use its own run/attempt-scoped SQLite database");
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

test("Windows E2E admission is pinned to the exact Factory PR identities", () => {
  assert.match(workflow, /github\.event\.pull_request\.number == 706 \|\| github\.event\.pull_request\.number == 710/);
  assert.doesNotMatch(workflow, /github\.event\.pull_request\.head\.ref == 'codex\/factory-worker-windows-cleanup-diagnostics'/, "branch-name reuse must not grant privileged Runner admission");
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /github\.event\.pull_request\.user\.login == github\.repository_owner/);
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

test("PR #981 runs only on a credential-free hosted Windows lane", () => {
  const boundary = workflow.indexOf("  windows-local-loop-pr981-validation:");
  assert.ok(boundary > 0);
  const legacy = workflow.slice(0, boundary);
  const hosted = workflow.slice(boundary);
  assert.doesNotMatch(legacy, /github\.event\.pull_request\.number == 981/);
  assert.doesNotMatch(legacy.split("jobs:")[0], /id-token: write/);
  assert.match(hosted, /github\.event_name == 'pull_request' && github\.event\.pull_request\.number == 981 && github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(hosted, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository && github\.event\.pull_request\.user\.login == github\.repository_owner/);
  assert.match(hosted, /runs-on: windows-latest\n    permissions:\n      contents: read\n/);
  assert.doesNotMatch(hosted, /id-token: write|secrets\.|self-hosted|live_fencing/);
  assert.match(hosted, /persist-credentials: false/);
  assert.ok(hosted.includes("ref: ${{ github.event.pull_request.head.sha }}"));
  assert.match(hosted, /FACTORY_PR981_WINDOWS_SQLITE_REOPEN_READBACK_PASSED/);
});

test("Windows harness treats missing GitHub CLI authentication as blocked", () => {
  const script = readFileSync(
    new URL("../scripts/windows/Test-FactoryWorker.ps1", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const auth = /^\s{2}if \(\$gh\) \{([\s\S]*?)^\s{2}\} else \{/m.exec(script);
  assert.ok(auth, "GitHub CLI authentication check must remain explicit");
  assert.match(auth[1], /\$previousErrorActionPreference = \$ErrorActionPreference/);
  assert.match(auth[1], /\$ErrorActionPreference = "Continue"/);
  assert.match(auth[1], /& \$gh\.Source auth status \*> \$null/);
  assert.match(auth[1], /\$ghAuthExitCode = \$LASTEXITCODE/);
  assert.match(auth[1], /finally\s*\{\s*\$ErrorActionPreference = \$previousErrorActionPreference/);
  assert.match(auth[1], /Add-Check "GitHub CLI authentication" "BLOCKED" "GitHub CLI is installed but is not authenticated\."/);
});


test("PR #789 receives a dedicated Windows local E2E job without OIDC permissions", () => {
  const job = /^  windows-local-loop-pr789-validation:\n([\s\S]*)$/m.exec(workflow);
  assert.ok(job, "PR #789 local-only Windows validation job must exist");
  assert.match(job[1], /^    if: github\.event_name == 'pull_request' && github\.event\.pull_request\.number == 789 && github\.event\.pull_request\.base\.ref == 'main' && github\.event\.pull_request\.head\.repo\.full_name == github\.repository && github\.event\.pull_request\.user\.login == github\.repository_owner$/m);
  assert.match(job[1], /^    runs-on: windows-latest\n    permissions:\n      contents: read$/m);
  assert.doesNotMatch(job[1], /^\s*id-token:\s*write\s*$/m, "PR #789 local-only job must not receive OIDC token permission");
  assert.match(job[1], /persist-credentials: false/);
  assert.match(job[1], /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(job[1], /node --test[\s\S]*agent-factory-local-queue-multiprocess\.test\.mjs[\s\S]*agent-factory-publication-fencing\.test\.mjs/);
  assert.match(job[1], /FACTORY_PR789_WINDOWS_SQLITE_REOPEN_READBACK_PASSED/);
  assert.doesNotMatch(job[1], /GCAN_FACTORY_COORDINATOR_(?:URL|ANON_KEY)|factory-coordinator-smoke-test|secrets\.|self-hosted|live_fencing/);
});
