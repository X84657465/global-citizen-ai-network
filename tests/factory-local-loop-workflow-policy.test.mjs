import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("Factory Windows E2E uses per-PR concurrency and cancels only superseded synchronize runs", () => {
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match, "workflow-level concurrency block must exist");
  const concurrency = match[0];
  assert.ok(concurrency.includes("group: \${{ github.event_name == 'pull_request' && format('factory-local-loop-windows-validation-pr-{0}', github.event.pull_request.number) || 'factory-local-loop-windows-validation' }}"));
  assert.ok(concurrency.includes("cancel-in-progress: \${{ github.event_name == 'pull_request' && github.event.action == 'synchronize' }}"),
    "a new PR synchronize run may supersede only that PR's obsolete revision");
  assert.equal(/^\s*queue:/m.test(concurrency), false,
    "do not opt into an unbounded pending queue for the single Windows worker");
  assert.equal(concurrency.includes("global-citizen-ai-network-self-hosted-runner"), false);
  const windowsJob = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:\n|(?![\s\S]))/m.exec(workflow)?.[0] || "";
  assert.ok(windowsJob, "Windows validation job must exist");
  const jobIf = /^    if: (.+)$/m.exec(windowsJob)?.[1] || "";
  assert.match(jobIf, /!cancelled\(\)/);
  assert.match(jobIf, /github\.event_name == 'push'/);
  assert.match(jobIf, /needs\.detect-factory-scope\.outputs\.applicable == 'true'/);
  assert.match(jobIf, /needs\.detect-factory-scope\.outputs\.trusted_runner == 'true'/);
  assert.ok(workflow.includes("runs-on: ${{ github.event_name == 'pull_request' && 'windows-latest' || fromJSON('[\\"self-hosted\\", \\"Windows\\", \\"X64\\"]') }}"));
  assert.doesNotMatch(workflow, /^\\s*runs-on: \\[self-hosted, Windows, X64\\]$/m,
    "PR-controlled workflow YAML must never route candidate code to the persistent self-hosted runner");
  assert.match(workflow, /Execute one real Ollama-to-sandbox agent task and reopen evidence\\n        if: \\$\\{\\{ !cancelled\\(\\) && steps\\.sqlite_readback\\.outcome == 'success' && github\\.event_name != 'pull_request' \\}\\}/,
    "the local Ollama task is reserved for trusted non-PR execution");
  assert.ok(workflow.includes("tests/factory-local-loop-workflow-policy.test.mjs"),
    "the Windows E2E run must execute its own queue-policy regression");
  assert.ok(workflow.includes(".github/workflows/ci.yml"),
    "changes to the core CI dispatch and concurrency policy must trigger the Windows E2E regression");
});


test("local-only Windows validation has no repository write permissions", () => {
  const job = /^  windows-local-loop-validation:\n([\s\S]*?)^    steps:/m.exec(workflow);
  assert.ok(job);
  assert.match(job[1], /^    permissions:\n      contents: read$/m);
  assert.doesNotMatch(job[1], /id-token: write/);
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

test("Windows E2E derives applicability from changed paths and gates owner-only ephemeral candidate validation", () => {
  assert.match(workflow, /const applicable = !completeFileList \|\| files\.some/);
  assert.match(workflow, /files\.length === expectedFileCount && files\.length < 3000/);
  assert.match(workflow, /file\.filename, file\.previous_filename/);
  assert.match(workflow, /core\.setOutput\('applicable', String\(applicable\)\)/);
  assert.match(workflow, /core\.setOutput\('trusted_runner', String\(trustedRunner\)\)/);
  assert.ok(workflow.includes("const trustedRunner = context.eventName !== 'pull_request' ||"));
  assert.ok(workflow.includes("context.payload.pull_request.head.repo.full_name === context.repo.owner + '/' + context.repo.repo"));
  assert.ok(workflow.includes("context.payload.pull_request.user.login === context.repo.owner"));
  assert.match(workflow, /factory-untrusted-pr-block:/);
  assert.doesNotMatch(workflow, /pull_request\.number\s*==\s*(706|710)/);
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


test("trusted workflow_dispatch resolves and validates one exact owner-authored main PR head before Windows execution", () => {
  assert.match(workflow, /workflow_dispatch:\n    inputs:\n      pr_number:[\s\S]*?required: true[\s\S]*?type: number/);
  assert.match(workflow, /resolve-dispatch-target:/);
  assert.match(workflow, /github\.rest\.pulls\.get/);
  assert.match(workflow, /pull\.state !== 'open'/);
  assert.match(workflow, /pull\.base\?\.ref !== 'main'/);
  assert.match(workflow, /pull\.base\?\.repo\?\.full_name !== expectedRepository/);
  assert.match(workflow, /pull\.head\?\.repo\?\.full_name !== expectedRepository/);
  assert.match(workflow, /pull\.user\?\.login !== context\.repo\.owner/);
  assert.match(workflow, /core\.setOutput\('head_sha', pull\.head\.sha\)/);
  const dispatchIdentityStep = /- name: Persist trusted PR target identity\n([\s\S]*?)(?=\n      - name:)/.exec(workflow);
  assert.ok(dispatchIdentityStep, "manual dispatch must persist the resolved PR identity before execution");
  assert.match(dispatchIdentityStep[1], /FACTORY_TARGET_HEAD_SHA\.Length -ne 40/);
  assert.match(dispatchIdentityStep[1], /FACTORY_TARGET_PR_NUMBER/);
  assert.match(workflow, /- name: Set up Node\.js\n        uses: actions\/setup-node@v5\n        with:\n          node-version: "22\.13\.0"/);
  const windowsJob = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:\n|(?![\s\S]))/m.exec(workflow)?.[0] || "";
  assert.match(windowsJob, /needs: \[detect-factory-scope, resolve-dispatch-target\]/);
  assert.match(windowsJob, /needs\.resolve-dispatch-target\.result == 'success'/);
  assert.match(windowsJob, /needs\.resolve-dispatch-target\.outputs\.head_sha/);
  assert.match(windowsJob, /ref: \$\{\{[\s\S]*?needs\.resolve-dispatch-target\.outputs\.head_sha/);
  assert.match(windowsJob, /Verify exact checked-out candidate/);
  const trusted = workflow.slice(workflow.indexOf("  trusted-live-fencing:\n"));
  assert.match(trusted, /Persist trusted PR target identity/);
  assert.match(trusted, /factory-dispatch-target-/);
  assert.doesNotMatch(windowsJob, /id-token: write/);
});


test("Factory workflow has one canonical step sequence with no duplicate IDs or stray YAML fragments", () => {
  const ids = Array.from(workflow.matchAll(/^        id: (.+)$/gm), match => match[1]);
  assert.equal(ids.length, new Set(ids).size, "step IDs must be unique");
  assert.doesNotMatch(workflow, /^\) \{ throw/m, "no detached PowerShell fragments");
  assert.equal(workflow.split("\n").filter(line => line.includes("$env:GCAN_FACTORY_DB = Join-Path")).length, 2);
});

test("only owner-dispatched trusted main smoke has OIDC permission and creates the target receipt", () => {
  const offset = workflow.indexOf("  trusted-live-fencing:\n");
  assert.ok(offset > 0);
  const trusted = workflow.slice(offset);
  assert.doesNotMatch(workflow.slice(0, offset), /^\s*id-token: write$/m);
  assert.equal(Array.from(trusted.matchAll(/^\s*id-token: write$/gm)).length, 1);
  assert.match(trusted, /github\.event_name == 'workflow_dispatch'/);
  assert.match(trusted, /github\.ref == 'refs\/heads\/main'/);
  assert.match(trusted, /github\.actor == github\.repository_owner/);
  assert.match(trusted, /github\.triggering_actor == github\.repository_owner/);
  assert.match(trusted, /github\.workflow_sha/);
  assert.doesNotMatch(trusted, /ref:.*outputs\.head_sha/);
  assert.match(trusted, /WriteAllText/);
  assert.match(trusted, /factory-dispatch-target\.json/);
});
