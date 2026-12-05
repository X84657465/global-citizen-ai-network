import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("Factory Windows E2E requires an explicit trusted owner dispatch for privileged execution", () => {
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match, "workflow-level concurrency block must exist");
  const concurrency = match[0];
  assert.ok(concurrency.includes("factory-local-loop-windows-validation-pr-{0}"));
  assert.doesNotMatch(concurrency, /pull_request\.number\s*!=\s*\d+/);
  const admission = /^    if: >-\n([\s\S]+?)\n    name: Windows local queue/m.exec(workflow);
  assert.ok(admission, "Windows job admission must be explicit");
  const expression = admission[1].replace(/\s+/g, " ");
  assert.ok(expression.includes("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"));
  assert.ok(expression.includes("github.actor == github.repository_owner && github.triggering_actor == github.repository_owner"));
  assert.doesNotMatch(expression, /pull_request|push/);
  assert.ok(expression.includes("inputs.pr_number == '' && inputs.expected_head == ''"));
  assert.ok(expression.includes("inputs.pr_number != '' && inputs.expected_head != ''"));
  const privilegedJob = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  windows-local-loop-pr981-validation:)/m.exec(workflow);
  assert.ok(privilegedJob, "privileged self-hosted job must be isolated from hosted PR jobs");
  assert.ok(privilegedJob[1].includes("ref: \${{ steps.authorize-pr.outputs.head || github.sha }}"));
  assert.doesNotMatch(privilegedJob[1], /github\.event\.pull_request\.head\.sha/);
  assert.ok(privilegedJob[1].includes("runs-on: [self-hosted, Windows, X64]"));
  assert.ok(privilegedJob[1].includes("id-token: write"));
});

test("owner-authorized Windows E2E grants publication permissions only to its isolated job", () => {
  const job = /^  windows-local-loop-validation:\n([\s\S]*?)^    steps:/m.exec(workflow);
  assert.ok(job);
  assert.match(job[1], /^    permissions:\n      contents: write\n      id-token: write\n      pull-requests: write$/m);
  const hosted = workflow.slice(workflow.indexOf("  windows-local-loop-pr981-validation:"));
  assert.doesNotMatch(hosted, /^      (?:contents|pull-requests): write$/m);
  assert.match(workflow, /publication\.state -ne "draft_pr_created"/);
});

test("the real Ollama E2E uses per-run OIDC fencing and the authorized candidate base ref", () => {
  assert.match(workflow, /core\.setOutput\('head_ref', pr\.head\.ref\)/);
  const step = /- name: Execute one real Ollama-to-sandbox agent task and reopen evidence\n([\s\S]*?)(?=\n      - name:|$)/.exec(workflow);
  assert.ok(step);
  for (const required of [
    "GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}",
    "GCAN_FACTORY_COORDINATOR_URL:",
    "GCAN_FACTORY_COORDINATOR_ANON_KEY:",
    "GCAN_FACTORY_COORDINATOR_SCOPE: repo/X84657465/global-citizen-ai-network/factory-smoke/",
    "AUTHORIZED_BASE_BRANCH: \${{ steps.authorize-pr.outputs.head_ref }}",
    "publication.state -ne \"draft_pr_created\"",
    "publication.pull_request_number",
    "publication.pull_request_url",
  ]) assert.ok(step[1].includes(required), "missing privileged publication binding: " + required);
  assert.match(step[1], /--base-branch \\$baseBranch/);
});

test("Windows E2E artifacts are isolated by run and attempt", () => {
  const databases = workflow.split("\n").filter(line => line.includes("$env:GCAN_FACTORY_DB = Join-Path"));
  assert.equal(databases.length, 5);
  assert.ok(databases.some(line => line.includes('"factory-pr993-"')), "PR #993 must use its own scoped SQLite database");
  assert.ok(databases.some(line => line.includes('"factory-pr789-"')), "PR #789 must use its own scoped SQLite database");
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

test("privileged Windows E2E cannot execute automatically on pull_request or push events", () => {
  const admission = /^    if: >-\n([\s\S]+?)\n    name: Windows local queue/m.exec(workflow);
  assert.ok(admission);
  assert.doesNotMatch(admission[1], /pull_request|push/);
  assert.match(admission[1], /workflow_dispatch/);
  assert.match(admission[1], /refs\/heads\/main/);
  assert.match(admission[1], /github\.triggering_actor == github\.repository_owner/);
  assert.match(workflow, /runs-on: \[self-hosted, Windows, X64\]/);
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


test("Windows harness preserves native GitHub CLI auth exit code and classifies missing auth as BLOCKED", () => {
  const harness = readFileSync(
    new URL("../scripts/windows/Test-FactoryWorker.ps1", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  assert.match(harness, /function Invoke-FactoryNativeExitCode/);
  assert.match(harness, /gh-auth-failure\.cmd/);
  assert.match(harness, /Invoke-FactoryNativeExitCode -Executable \$cmd\.Source -Arguments @\("\/c", \$ghAuthFailurePath, "auth", "status"\)/);
  assert.match(harness, /Invoke-FactoryNativeExitCode -Executable \$gh\.Source -Arguments @\("auth", "status"\)/);
  assert.match(harness, /Add-Check "GitHub CLI authentication" "BLOCKED"/);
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


test("PR #993 cleanup regression runs on a credential-free hosted Windows lane", () => {
  const boundary = workflow.indexOf("  windows-local-loop-pr993-validation:");
  assert.ok(boundary > 0);
  const hosted = workflow.slice(boundary);
  assert.match(hosted, /github.event_name == 'pull_request' && github.event.pull_request.number == 993 && github.event.pull_request.base.ref == 'main'/);
  assert.match(hosted, /github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login == github.repository_owner/);
  assert.ok(hosted.includes(`runs-on: windows-latest
    permissions:
      contents: read
`));
  assert.equal(hosted.includes("id-token: write"), false);
  assert.equal(hosted.includes("secrets."), false);
  assert.equal(hosted.includes("self-hosted"), false);
  assert.equal(hosted.includes("live_fencing"), false);
  assert.ok(hosted.includes("ref: ${{ github.event.pull_request.head.sha }}"));
  assert.ok(hosted.includes("tests/agent-factory-local-adapter.test.mjs"));
  assert.ok(hosted.includes("FACTORY_PR993_WINDOWS_SQLITE_REOPEN_READBACK_PASSED"));
});


test("Factory candidate PRs execute the real local Ollama Planner-Patch-Sandbox-Oracle task only on trusted mainline branches", () => {
  const coreCi = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const build = /^  build:\n([\s\S]*?)^  database:\n/m.exec(coreCi);
  assert.ok(build, "the Windows local execution integration job must exist");
  assert.match(build[1], /^    timeout-minutes: 35$/m, "the real local inference job needs a bounded end-to-end timeout");
  const step = /- name: Execute real local Ollama Planner-Patch-Sandbox-Oracle task \(Factory candidate PR\)\n([\s\S]*?)(?=\n      - name:|$)/.exec(build[1]);
  assert.ok(step, "PR #993 must execute the real local agent pipeline");
  assert.ok(step[1].includes("if: github.event_name == 'pull_request' && github.event.pull_request.base.ref == 'main' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login == github.repository_owner && github.event.pull_request.head.ref == 'codex/factory-dispatch-recovery-followup-682' && steps.head-check.outputs.current == 'true'"), "only the exact owner-authored, same-repository #682 candidate on main may use the privileged local runner");
  assert.doesNotMatch(step[1], /pull_request\.number == 993/);
  assert.match(step[1], /GCAN_FACTORY_SANDBOX_TESTS: "1"/);
  assert.match(step[1], /GCAN_OLLAMA_MODEL: qwen3:8b/);
  assert.match(step[1], /task add-agent --file/);
  assert.match(step[1], /--oracle-file tests\/factory-local-agent-e2e-oracle\.test\.mjs/);
  assert.match(step[1], /scripts\/factory-local\.mjs run-once/);
  assert.match(step[1], /acceptance_status -cne "ACCEPTED"/);
  assert.match(step[1], /generated_code_executed -ne \$true/);
  assert.match(step[1], /trusted_oracle_evidence\.valid -ne \$true/);
  assert.match(step[1], /factory-local\.mjs status/);
  assert.match(step[1], /factory-local\.mjs logs \$taskId/);
  assert.match(step[1], /FACTORY_LOCAL_OLLAMA_PLANNER_PATCH_SANDBOX_ORACLE_PASSED/);
  assert.match(step[1], /Write-Host "FACTORY_LOCAL_AGENT_FAILURE=task_failed"/,
    "task failure must emit a fixed diagnostic marker");
  assert.match(step[1], /\$safeFailure = \[string\]\$runResult\.task\.last_error/,
    "failure diagnostics may inspect persisted errors only for allowlisted fields");
  assert.match(step[1], /assertion_actual_type = \$actualType/);
  assert.match(step[1], /\$failureStage = switch -Regex \(\$safeFailure\)/,
    "failure evidence must classify known pipeline stages without persisting model-controlled diagnostics");
  assert.match(step[1], /failure_stage = \$failureStage/);
  assert.match(step[1], /tap_summary = \$tapSummary/);
  assert.doesNotMatch(step[1], /Write-Host\s+\$safeFailure|Write-Host.*\$runResult\.task\.last_error|task_error\s*=/,
    "CI must never echo or persist raw task errors or model-controlled values");
  const failureArtifact = /- name: Upload redacted local-agent failure diagnostics\n([\s\S]*?)(?=\n      - name:|$)/.exec(build[1]);
  assert.ok(failureArtifact, "task failure diagnostics must survive log retention as a redacted artifact");
  assert.match(failureArtifact[1], /actions\/upload-artifact@v4/);
  assert.match(failureArtifact[1], /factory-local-agent-failure-diagnostics\.json/);
  assert.match(failureArtifact[1], /if-no-files-found: ignore/);

  const cleanup = /- name: Reconcile run-scoped Factory sandbox containers and scratch directories\n([\s\S]*?)(?=\n      - name:|$)/.exec(build[1]);
  assert.ok(cleanup, "the persistent Runner must reconcile resources even after task failure or cancellation");
  assert.ok(cleanup[0].includes("if: always() && steps.head-check.outputs.current == 'true'"));
  assert.ok(cleanup[0].includes("label=gcan.factory.run_id="));
  assert.ok(cleanup[0].includes("label=gcan.factory.run_attempt="));
  assert.ok(cleanup[0].includes("docker rm --force"));
  assert.ok(cleanup[0].includes("gcan-factory-patch-$env:FACTORY_RUN_ID-$env:FACTORY_RUN_ATTEMPT-"));
  assert.ok(cleanup[0].includes("Get-ChildItem") && cleanup[0].includes("Remove-Item") && cleanup[0].includes("remainingScratch"));
  const sandboxSource = readFileSync(new URL("../lib/agent-factory-local-sandbox.mjs", import.meta.url), "utf8");
  assert.ok(sandboxSource.includes('"--label", "gcan.factory.run_id=" + runId'));
  assert.ok(sandboxSource.includes('"--label", "gcan.factory.run_attempt=" + runAttempt'));
  assert.ok(sandboxSource.includes("removeSandboxContainer(name, dockerRunner)"), "the sandbox must remove only its own container through the injected Docker runner");
  const adapterSource = readFileSync(new URL("../lib/agent-factory-local-adapter.mjs", import.meta.url), "utf8");
  assert.ok(adapterSource.includes('"gcan-factory-patch-" + runId + "-" + runAttempt + "-"'));
  assert.match(step[1], /runResult\.failure_scope -ceq "task"/,
    "a real model/patch rejection must retain task-scoped failure classification");
  assert.match(build[1], /if \(\$env:CLEANUP_OUTCOME -eq "failure"\) \{\s*\$scope = "system"[\s\S]*?\} elseif \(\$env:AGENT_FACTORY_FAILURE_SCOPE -ceq "task"\) \{\s*\$scope = "task"\s*\} else \{\s*\$scope = "system"\s*\}/,
    "cleanup failures and Runner/Docker/Ollama infrastructure failures must remain system-scoped; only classified task failures may be task-scoped");
  assert.doesNotMatch(step[1], /GITHUB_TOKEN|secrets\.|id-token: write/,
    "the local-only smoke task must not receive publication credentials or OIDC");
});

test("real local-agent Oracle is excluded from generic units but remains explicitly selected by CI", async () => {
  const { readFile } = await import("node:fs/promises");
  const runner = await readFile(new URL("../scripts/run-unit-tests.mjs", import.meta.url), "utf8");
  const scope = runner.match(/const e2eOnlyOracleTests = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? "";
  const oracle = "tests/factory-local-agent-e2e-oracle.test.mjs";
  assert.ok(scope.includes(JSON.stringify(oracle)));
  assert.ok(runner.includes("!e2eOnlyOracleTests.has(path)"));
  const ci = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.ok(ci.includes("--oracle-file " + oracle + " "));
});

test("PR #789 receives a dedicated Windows local E2E job without OIDC permissions", () => {
  const job = /^  windows-local-loop-pr789-validation:\n([\s\S]*)$/m.exec(workflow);
  assert.ok(job, "PR #789 local-only Windows validation job must exist");
  assert.match(job[1], /^    if: github\.event_name == 'pull_request' && github\.event\.pull_request\.number == 789 && github\.event\.pull_request\.base\.ref == 'main' && github\.event\.pull_request\.head\.repo\.full_name == github\.repository && github\.event\.pull_request\.user\.login == github\.repository_owner$/m);
  assert.match(job[1], /^    runs-on: windows-latest\n    permissions:\n      contents: read$/m);
  assert.doesNotMatch(job[1], /^\s*id-token:\s*write\s*$/m, "PR #789 local-only job must not receive OIDC token permission");
  assert.match(job[1], /persist-credentials: false/);
  assert.match(job[1], /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(job[1], /EXPECTED_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(job[1], /\$actualSha = \(git rev-parse HEAD\)\.Trim\(\)\s*if \(\$LASTEXITCODE -ne 0 -or \$actualSha -cne \$env:EXPECTED_SHA\) \{\s*throw/);
  assert.match(job[1], /node --test[\s\S]*agent-factory-local-queue-multiprocess\.test\.mjs[\s\S]*agent-factory-publication-fencing\.test\.mjs/);
  assert.match(job[1], /FACTORY_PR789_WINDOWS_SQLITE_REOPEN_READBACK_PASSED/);
  assert.doesNotMatch(job[1], /GCAN_FACTORY_COORDINATOR_(?:URL|ANON_KEY)|factory-coordinator-smoke-test|secrets\.|self-hosted|live_fencing/);
});


test("candidate admission validates the Edge Function authorization pair independently from the optional OIDC identity module", () => {
  const admission = readFileSync(
    new URL("../.github/workflows/factory-candidate-admission.yml", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  assert.match(admission, /\$oidcChanged = @\(\$changedFiles \| Where-Object \{ \$_\.filename -in \$oidcPaths -or \$_\.previous_filename -in \$oidcPaths \}\)/);
  assert.doesNotMatch(admission, /^\s*\$oidcChanged = .*supabase\/functions\/factory-coordinator/m);
  assert.match(admission, /"tests\/factory-coordinator-authorization\.test\.mjs"/,
    "the TypeScript Edge Function authorization regression must run in the standard trusted admission suite");
});
