import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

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
  assert.ok(workflow.includes("runs-on: [self-hosted, Windows, X64]"));
  assert.ok(workflow.includes("tests/factory-local-loop-workflow-policy.test.mjs"),
    "the Windows E2E run must execute its own queue-policy regression");
  assert.ok(workflow.includes(".github/workflows/ci.yml"),
    "changes to the core CI dispatch and concurrency policy must trigger the Windows E2E regression");
  const admission = /^    if: (.+)$/m.exec(workflow);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.match(admission[1], /github\.event_name == 'pull_request_target'/);
  assert.match(admission[1], /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(admission[1], /github\.event\.pull_request\.number == 789/);
  assert.match(admission[1], /github\.event\.pull_request\.head\.sha == '766623e8a1f3a835da6774a2284c6ad90489f6f0'/);
  assert.doesNotMatch(admission[1], /github\.event_name != 'pull_request_target'/,
    "non-PR events must never bypass the trusted-runner allowlist");
});

test("non-PR triggers cannot bypass trusted Windows runner admission", () => {
  const admission = /^    if: (.+)$/m.exec(workflow);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.match(admission[1], /github\.event_name == 'push' && github\.ref == 'refs\/heads\/feat\/factory-local-loop-v1' && github\.actor == github\.repository_owner/);
  assert.match(admission[1], /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && github\.actor == github\.repository_owner/);
  assert.doesNotMatch(admission[1], /github\.event_name != 'pull_request_target'/);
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

test("Windows E2E admits only the exact authorized Factory loop PR HEAD", () => {
  assert.match(workflow, /pull_request_target:\n    branches: \[main\]\n    types: \[opened, synchronize, reopened, labeled\]/);
  assert.doesNotMatch(workflow, /^\s*pull_request:/m, "self-hosted PR validation must not use a PR-controlled workflow definition");
  assert.match(workflow, /github\.event_name == 'pull_request_target'/);
  assert.match(workflow, /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(workflow, /github\.event\.pull_request\.number == 789 && github\.event\.pull_request\.head\.sha == '766623e8a1f3a835da6774a2284c6ad90489f6f0'/);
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

test("trusted policy is validated before candidate checkout and candidate SHA is verified", () => {
  const trusted = workflow.indexOf("- name: Checkout trusted workflow revision");
  const policy = workflow.indexOf("- name: Verify trusted workflow policy");
  const candidate = workflow.indexOf("- name: Checkout exact branch revision");
  const verify = workflow.indexOf("- name: Verify exact checked-out candidate");
  const source = workflow.indexOf("- name: Verify local Factory source syntax");
  assert.ok(trusted >= 0 && trusted < policy && policy < candidate && candidate < verify && verify < source);
  assert.ok(workflow.slice(trusted, policy).includes("ref: ${{ github.workflow_sha }}"));
  assert.ok(workflow.slice(policy, candidate).includes("node --test tests/factory-local-loop-workflow-policy.test.mjs"));
  assert.ok(workflow.slice(candidate, verify).includes("ref: ${{ github.event.pull_request.head.sha || github.sha }}"));
  assert.ok(workflow.slice(verify, source).includes("$actual = git rev-parse HEAD"));
  assert.ok(workflow.slice(verify, source).includes("[string]$actual -cne $env:FACTORY_EXPECTED_HEAD"));
});


test("privileged self-hosted Windows execution fails closed until runner isolation is attested", () => {
  const admission = /^    if: (.+)$/m.exec(workflow);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.ok(admission[1].endsWith("&& vars.GCAN_FACTORY_WINDOWS_RUNNER_ISOLATED == 'true'"),
    "OIDC-enabled self-hosted execution must require an explicit isolation attestation");
  assert.match(workflow, /id-token: write/,
    "OIDC permission is retained only behind the fail-closed runner isolation gate");
  assert.ok(workflow.includes("Keep it unset/false until the self-hosted Windows Runner is ephemeral and isolated."));
});
