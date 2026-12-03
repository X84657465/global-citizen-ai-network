import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

const preflightWorkflow = readFileSync(
  new URL("../.github/workflows/agent-task-preflight.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

const EXPECTED_PUSH_BRANCHES = Object.freeze([
  "feat/factory-local-loop-v1",
  "fix/factory-windows-validation-admit-pr-789",
  "codex/factory-global-system-breaker-v1",
]);

function assertExactPushBranchAllowlist(source) {
  const push = /^  push:\n([\s\S]*?)(?=^  workflow_dispatch:)/m.exec(source);
  assert.ok(push, "push trigger must exist");
  const lines = push[1].split("\n");
  const start = lines.indexOf("    branches:");
  assert.notEqual(start, -1, "push branch allowlist must be an explicit YAML list");
  const actual = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (/^    [^\s#]/.test(line)) break;
    const entry = /^      - ([^\s#]+)(?:\s+#.*)?\s*$/.exec(line);
    assert.ok(entry, "unexpected push branch allowlist syntax");
    actual.push(entry[1]);
  }
  assert.deepEqual(actual, EXPECTED_PUSH_BRANCHES,
    "push branch allowlist must contain exactly the Coordinator-authorized branches");
  return actual;
}

function workflowJob(name) {
  const marker = "  " + name + ":\n";
  const start = workflow.indexOf(marker);
  if (start < 0) return null;
  const rest = workflow.slice(start + marker.length);
  const next = /^  [a-z0-9-]+:\s*$/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

test("Factory Windows E2E isolates branch diagnostics from trusted PR concurrency", () => {
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match, "workflow-level concurrency block must exist");
  const concurrency = match[0];
  assert.match(concurrency, /format\('factory-local-loop-windows-validation-pr-\{0\}-\{1\}-\{2\}', github\.event\.pull_request\.number, github\.event\.pull_request\.head\.sha, github\.sha\)/,
    "different candidate or trusted base SHAs must never compete for the same pending slot");
  assert.match(concurrency, /format\('factory-local-loop-windows-validation-trusted-\{0\}-\{1\}', inputs\.candidate_pr_number, inputs\.candidate_head_sha\)/,
    "manual fencing requests for different candidates must not replace each other");
  assert.ok(concurrency.includes("cancel-in-progress: ${{ github.event_name == 'push' && github.ref == 'refs/heads/fix/factory-windows-validation-admit-pr-789' }}"),
    "only branch diagnostics may cancel an active run");
  assert.doesNotMatch(concurrency, /factory-local-loop-windows-validation-pr-789[\x27\x22]/,
    "branch diagnostics must not use a trusted PR concurrency group");
  assert.equal(/^\s*queue:/m.test(concurrency), false,
    "same exact revision should use the default single pending slot");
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
  assert.doesNotMatch(admission[1], /github\.event\.pull_request\.number\s*==/);
  assert.doesNotMatch(admission[1], /github\.event\.pull_request\.head\.sha\s*==\s*['\"][0-9a-f]{40}['\"]/i,
    "candidate admission must not pin a stale commit SHA");
  assert.doesNotMatch(admission[1], /github\.event_name != 'pull_request_target'/,
    "non-PR events must never bypass the trusted-runner allowlist");
});

test("non-PR triggers cannot bypass hosted Windows candidate admission", () => {
  const windowsJob = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  linux-ollama-agent-validation:)/m.exec(workflow);
  assert.ok(windowsJob);
  const admission = /^    if: (.+)$/m.exec(windowsJob[1]);
  assert.ok(admission, "Windows job admission must be explicit");
  assert.match(admission[1], /github\.event_name == 'push'/);
  assert.match(admission[1], /refs\/heads\/feat\/factory-local-loop-v1/);
  assert.match(admission[1], /refs\/heads\/fix\/factory-windows-validation-admit-pr-789/);
  assert.match(admission[1], /github\.actor == github\.repository_owner/);
  assert.doesNotMatch(admission[1], /workflow_dispatch/,
    "main workflow_dispatch is reserved for the trusted OIDC fencing job, never candidate execution");
  assert.doesNotMatch(admission[1], /github\.event_name != 'pull_request_target'/);
});




test("local-only Windows validation has no repository write permissions", () => {
  const job = /^  windows-local-loop-validation:\n([\s\S]*?)^    steps:/m.exec(workflow);
  assert.ok(job);
  assert.match(job[1], /^    permissions:\n      contents: read\n      pull-requests: read$/m);
  assert.doesNotMatch(job[1], /id-token: write/);
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf("jobs:")), /id-token: write/);
  assert.doesNotMatch(workflow, /^\s*(?:contents|pull-requests): write\s*$/m);
  assert.match(workflow, /publication\.state -ne "deferred_local_only"/);
});

test("Windows E2E artifacts are isolated by run and attempt", () => {
  const databases = workflow.split("\n").filter(line => line.includes("$env:GCAN_FACTORY_DB = Join-Path"));
  assert.equal(databases.length, 3);
  assert.ok(databases.some(line => line.includes('"factory-pr981-"')));
  for (const line of databases) {
    assert.match(line, /\$env:GITHUB_RUN_ID \+ "-" \+ \$env:GITHUB_RUN_ATTEMPT \+ "\.sqlite"/);
  }
  assert.match(workflow, /\$taskPath = Join-Path \$env:RUNNER_TEMP \("factory-agent-task-" \+ \$env:GITHUB_RUN_ID \+ "-" \+ \$env:GITHUB_RUN_ATTEMPT \+ "\.json"\)/);
});

test("push-triggered candidate validation uses the exact Coordinator-authorized branch allowlist", () => {
  assert.deepEqual(assertExactPushBranchAllowlist(workflow), EXPECTED_PUSH_BRANCHES);
});

test("push branch allowlist rejects appended or removed branches", () => {
  const appended = workflow.replace(
    /^([ ]*- codex\/factory-global-system-breaker-v1)$/m,
    (_, line) => line + "\n" + line.match(/^[ ]*/)[0] + "- unexpected-branch",
  );
  assert.notEqual(appended, workflow, "mutation fixture must append an unexpected branch");
  assert.throws(() => assertExactPushBranchAllowlist(appended), assert.AssertionError);

  const removed = workflow.replace(
    /^[ ]*- fix\/factory-windows-validation-admit-pr-789\n/m,
    "",
  );
  assert.notEqual(removed, workflow, "mutation fixture must remove an authorized branch");
  assert.throws(() => assertExactPushBranchAllowlist(removed), assert.AssertionError);
});

test("push branch allowlist scans past YAML comments and blank lines", () => {
  const finalBranch = /^      - codex\/factory-global-system-breaker-v1$/m;
  for (const separator of ["\n", "\n      # branch annotation"]) {
    const annotated = workflow.replace(finalBranch, (line) => line + separator);
    assert.notEqual(annotated, workflow, "mutation fixture must change the allowlist");
    assert.deepEqual(assertExactPushBranchAllowlist(annotated), EXPECTED_PUSH_BRANCHES);
    const appended = workflow.replace(finalBranch, (line) => line + separator + "\n      - unexpected-branch");
    assert.notEqual(appended, workflow, "mutation fixture must append an unexpected branch");
    assert.throws(() => assertExactPushBranchAllowlist(appended), assert.AssertionError);
  }
});

test("trusted OIDC control-plane smoke is isolated from both candidate execution jobs", () => {
  const trusted = /^  trusted-live-fencing:\n([\s\S]*?)(?=^  resolve-diagnostic-candidate:)/m.exec(workflow);
  const windows = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  linux-ollama-agent-validation:)/m.exec(workflow);  const linux = /^  linux-ollama-agent-validation:\n([\s\S]*)$/m.exec(workflow);
  assert.ok(trusted && windows && linux);
  assert.match(trusted[1], /runs-on: ubuntu-latest/);
  assert.match(trusted[1], /id-token: write/);
  assert.doesNotMatch(trusted[1], /github\.event_name == 'push'/);
  assert.match(trusted[1], /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.match(trusted[1], /github\.triggering_actor == github\.repository_owner/);
  assert.match(trusted[1], /inputs\.candidate_pr_number > 0/);
  assert.match(trusted[1], /ref: \$\{\{ github\.workflow_sha \}\}/);
  assert.match(trusted[1], /test "\$GITHUB_WORKFLOW_SHA" = "\$GITHUB_SHA"/,
    "trusted OIDC smoke must prove the checked-out workflow revision equals the run's main HEAD");
  assert.match(trusted[1], /Verify trusted main ref and candidate identity before requesting OIDC/);
  assert.match(trusted[1], /Verify GitHub Actions OIDC identity claims and cross-executor lease fencing/);
  assert.match(trusted[1], /GCAN_FACTORY_GITHUB_API_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(trusted[1], /node scripts\/factory-coordinator-smoke-test\.mjs/);
  assert.match(workflow, /run-name:.*Factory Trusted Live Fencing PR/);
  assert.ok(workflow.includes("format('Factory candidate validation PR-{0} @ {1} base {2}', github.event.pull_request.number, github.event.pull_request.head.sha, github.sha)"),
    "candidate run-name must immutably bind the PR number, candidate HEAD, and trusted base SHA");
  assert.doesNotMatch(workflow, /github\.event\.pull_request\.head\.sha\s*==\s*['"][0-9a-f]{40}['"]/i,
    "candidate validation must follow the current PR HEAD instead of pinning a stale SHA");
  assert.match(workflow, /candidate_head_sha:/);
  assert.match(workflow, /FACTORY_CANDIDATE_HEAD_SHA: \$\{\{ inputs\.candidate_head_sha \}\}/);
  assert.match(workflow, /agent-factory-coordinator-oidc-identity\.mjs/);
  assert.doesNotMatch(trusted[1], /Checkout exact branch revision|pull_request\.head\.sha/);
  assert.doesNotMatch(trusted[1], /FACTORY_EXPECTED_HEAD/);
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

test("trusted live-fencing dispatch re-fetches and verifies the exact owner PR before requesting OIDC", () => {
  const trusted = /^  trusted-live-fencing:\n([\s\S]*?)(?=^  resolve-diagnostic-candidate:)/m.exec(workflow);
  assert.ok(trusted);
  assert.match(trusted[1], /pull-requests: read/);
  const verify = trusted[1].indexOf("- name: Re-fetch exact owner PR and bind candidate HEAD");
  const oidc = trusted[1].indexOf("- name: Verify GitHub Actions OIDC identity claims and cross-executor lease fencing");
  assert.ok(verify >= 0 && verify < oidc, "candidate identity must be verified before the OIDC token is requested");
  const step = trusted[1].slice(verify, oidc);
  assert.match(step, /uses: actions\/github-script@v7/);
  assert.doesNotMatch(step, /^\s*(?:if|continue-on-error):/m, "candidate identity verification must not be skipped or allowed to fail");
  assert.match(step, /github\.rest\.pulls\.get/);
  assert.match(step, /candidate\.state !== 'open'/);
  assert.match(step, /candidate\.merged !== false/);
  assert.match(step, /candidate\.base\?\.ref !== 'main'/);
  assert.match(step, /candidate\.head\?\.sha !== candidateHeadSha/);
  assert.match(step, /candidate\.head\?\.repo\?\.full_name !== expectedRepository/);
  assert.match(step, /candidate\.user\?\.login\?\.toLowerCase\(\) !== context\.repo\.owner\.toLowerCase\(\)/);
});

test("Windows E2E admits same-repository owner PRs for Factory changed paths", () => {
  assert.match(workflow, /pull_request_target:\n    branches: \[main\]\n    types: \[opened, synchronize, reopened, labeled, edited\]\n    paths:/);
  const trigger = /^  pull_request_target:\n([\s\S]*?)(?=^permissions:)/m.exec(workflow);
  assert.ok(trigger);
  assert.ok(trigger[1].split("\n").includes("      - lib/agent-factory-*"));
  assert.ok(trigger[1].split("\n").includes("      - scripts/agent-factory-*"));
  for (const path of [
    "scripts/factory-local.mjs",
    "scripts/run-unit-tests.mjs",
    "scripts/pr-acceptance-policy.cjs",
    "lib/github-pagination.mjs",
    "lib/agent-factory-notes.md",
    "tests/pr-acceptance-policy.test.mjs",
    "tests/pr-acceptance-run-association.test.mjs",
    "tests/factory-local-loop-e2e-oracle.test.mjs",
    "supabase/migrations/*.sql",
    "supabase/tests/*.sql"
  ]) assert.ok(trigger[1].split("\n").includes("      - " + path),
    "Factory acceptance path must trigger PR E2E: " + path);
  assert.doesNotMatch(workflow, /^\s*pull_request:/m, "self-hosted PR validation must not use a PR-controlled workflow definition");
  assert.match(workflow, /github\.event_name == 'pull_request_target'/);
  assert.match(workflow, /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.doesNotMatch(workflow, /github\.event\.pull_request\.number\s*==\s*789/);
  assert.ok(workflow.includes("ref: ${{ needs.resolve-diagnostic-candidate.outputs.head_sha || github.event.pull_request.head.sha || github.sha }}"));
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /github\.event\.pull_request\.user\.login == github\.repository_owner/);
  assert.doesNotMatch(workflow, /github\.event\.pull_request\.number == 706|github\.event\.pull_request\.number == 710/);
  for (const job of ["windows-local-loop-validation", "linux-ollama-agent-validation"]) {
    const admission = /^    if: (.+)$/m.exec(workflowJob(job));
    assert.ok(admission);
    const prAdmission = admission[1].split("|| (github.event_name == 'push'")[0];
    for (const guard of [
      "github.event_name == 'pull_request_target'",
      "(github.event.action != 'edited' || github.event.changes.base != null)",
      "github.event.pull_request.base.ref == 'main'",
      "github.event.pull_request.head.repo.full_name == github.repository",
      "github.event.pull_request.user.login == github.repository_owner",
    ]) assert.ok(prAdmission.includes(guard), job + " PR lane requires " + guard);
  }
  const linuxAdmission = /^    if: (.+)$/m.exec(workflowJob("linux-ollama-agent-validation"));
  assert.ok(linuxAdmission);
  assert.doesNotMatch(linuxAdmission[1], /github\.event\.pull_request\.number\s*==/);
  assert.doesNotMatch(linuxAdmission[1], /github\.event\.pull_request\.head\.sha\s*==\s*['\"][0-9a-f]{40}['\"]/i);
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
  '[string]$_.task_id -ceq $taskId -and $_.event_type -ceq "task_succeeded"',  'if ($matchingEvents.Count -ne 1) {',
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
    assert.ok(job.slice(candidate, verify).includes("ref: ${{ needs.resolve-diagnostic-candidate.outputs.head_sha || github.event.pull_request.head.sha || github.sha }}"), jobName);
    assert.ok(job.includes("needs: [resolve-diagnostic-candidate]"), jobName);
    assert.doesNotMatch(job, /name: Resolve exact owner-controlled PR #789 HEAD/);
    assert.ok(job.slice(verify).includes("$actual = git rev-parse HEAD"), jobName);
    assert.ok(job.slice(verify).includes("[string]$actual -cne $env:FACTORY_EXPECTED_HEAD"), jobName);
  }
});


test("candidate code runs only on hosted unprivileged runners; OIDC exists only in the trusted job", () => {
  const windows = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  linux-ollama-agent-validation:)/m.exec(workflow);
  const linux = /^  linux-ollama-agent-validation:\n([\s\S]*)$/m.exec(workflow);
  const trusted = /^  trusted-live-fencing:\n([\s\S]*?)(?=^  resolve-diagnostic-candidate:)/m.exec(workflow);
  assert.ok(windows && linux && trusted);
  assert.match(windows[1], /runs-on: windows-latest/);
  assert.match(linux[1], /runs-on: ubuntu-latest/);
  assert.doesNotMatch(windows[1] + linux[1], /self-hosted|id-token: write|GCAN_FACTORY_WINDOWS_RUNNER_ISOLATED/);
  assert.match(trusted[1], /id-token: write/);
  assert.doesNotMatch(trusted[1], /Checkout exact branch revision|github\.event\.pull_request\.head\.sha/);
  assert.doesNotMatch(workflow, /runs-on: \[self-hosted/);
});

const mergeAuditWorkflow = readFileSync(
  new URL("../.github/workflows/main-merge-audit.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("manual merge-audit backfill is owner-only and bound to exact PR and merge SHAs", () => {
  assert.match(mergeAuditWorkflow, /workflow_dispatch:[\s\S]*?pr_number:[\s\S]*?source_head_sha:[\s\S]*?merge_commit_sha:/);
  assert.match(mergeAuditWorkflow, /github\.actor == github\.repository_owner &&\s*github\.triggering_actor == github\.repository_owner &&\s*github\.ref == 'refs\/heads\/main'/);
  assert.match(mergeAuditWorkflow, /matchesManualMergeBackfill/);
  assert.match(mergeAuditWorkflow, /Manual merge audit backfill identity does not match the exact merged PR metadata/);
});


test("Linux preflight validates PR #797 policy and exact PR #789 candidate", () => {
  assert.match(preflightWorkflow, /fix\/factory-windows-validation-admit-pr-789/);
  assert.match(preflightWorkflow, /name: Run PR #797 workflow and acceptance policy tests/);
  assert.match(preflightWorkflow, /name: Resolve exact owner-controlled PR #789 HEAD/);
  assert.match(preflightWorkflow, /name: Checkout exact PR #789 candidate/);
  assert.match(preflightWorkflow, /name: Run exact PR #789 Factory regression tests/);
  assert.match(preflightWorkflow, /pull-requests: read/);
  assert.match(preflightWorkflow, /github\.event\.pull_request\.head\.sha \|\| github\.sha/);
  for (const path of [
    "tests/agent-factory-coordinator-oidc-identity.test.mjs",
    "tests/factory-coordinator-authorization.test.mjs",
    "tests/factory-operations-report.test.mjs",
    "tests/factory-local-loop-workflow-policy.test.mjs",
    "tests/pr-acceptance-policy.test.mjs",
    "tests/pr-acceptance-run-association.test.mjs",
  ]) assert.ok(preflightWorkflow.includes(path), "PR #797 regression suite must include " + path);
  assert.match(preflightWorkflow, /working-directory: factory-candidate/);
  assert.match(preflightWorkflow, /name: Run exact PR #789 Factory regression tests/);
  for (const path of [
    "tests/agent-factory-local-adapter.test.mjs",
    "tests/agent-factory-local-cli.test.mjs",
    "tests/agent-factory-local-queue.test.mjs",
    "tests/agent-factory-local-worker.test.mjs",
    "tests/agent-patch-validation.test.mjs",
    "tests/ollama-generate-stream.test.mjs",
    "tests/ollama-patch-batches.test.mjs",
  ]) assert.ok(preflightWorkflow.includes(path), "PR #789 exact-head suite must include " + path);
});


test("Windows harness classifies unauthenticated GitHub CLI as BLOCKED instead of throwing on native stderr", () => {
  const source = readFileSync(new URL("../scripts/windows/Test-FactoryWorker.ps1", import.meta.url), "utf8");
  assert.ok(source.includes("$previousErrorActionPreference = $ErrorActionPreference"));
  assert.ok(source.includes('$ErrorActionPreference = "Continue"'));
  assert.ok(source.includes("& $gh.Source auth status *> $null"));
  assert.ok(source.includes("$ghAuthExitCode = $LASTEXITCODE"));
  assert.ok(source.includes('Add-Check "GitHub CLI authentication" "BLOCKED"'));
  assert.ok(source.includes("$ErrorActionPreference = $previousErrorActionPreference"));
});


test("candidate Windows harness auth policy is checked before the harness executes", () => {
  const verification = workflow.indexOf("name: Verify candidate Windows harness has non-interactive GitHub auth handling");
  const execution = workflow.indexOf("name: Exercise desktop one-click Windows supervisor harness");
  assert.ok(verification >= 0 && verification < execution, "candidate harness policy must be checked before execution");
  assert.ok(workflow.includes("$harness = Get-Content scripts/windows/Test-FactoryWorker.ps1 -Raw"));
  assert.ok(workflow.includes('Add-Check "GitHub CLI authentication" "BLOCKED"'));
});

test("Linux candidate validation runs Issue intake and shared coordinator contract tests before live model execution", () => {
  const issueIntake = workflow.indexOf("name: Run Issue intake and cross-executor coordinator contract tests");
  const docker = workflow.indexOf("name: Verify Docker Engine and preload the pinned network-disabled sandbox image");
  const ollama = workflow.indexOf("name: Install and start Ollama and preload the pinned model");
  assert.ok(issueIntake >= 0 && issueIntake < docker && docker < ollama,
    "Issue intake and coordinator contracts must pass before the live Ollama agent task");
  assert.ok(workflow.includes("node --test tests/agent-factory-local-issue-intake.test.mjs tests/agent-factory-cross-executor-coordinator.test.mjs"));
});

test("Linux regression artifacts bind each actual checkout and run attempt", () => {
  const start = preflightWorkflow.indexOf("      - name: Run PR #797 workflow and acceptance policy tests");
  const end = preflightWorkflow.indexOf("      - name: Upload Linux fixture failure evidence", start);
  assert.ok(start >= 0 && end > start);
  const source = preflightWorkflow.slice(start, end);
  assert.match(source, /name: Run PR #797 workflow and acceptance policy tests[\s\S]*?EXPECTED_CHECKOUT_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}[\s\S]*?actual_sha=\$\(git rev-parse HEAD\)[\s\S]*?\[\[ "\$actual_sha" == "\$EXPECTED_CHECKOUT_SHA" \]\]/);
  assert.match(source, /name: Run exact PR #789 Factory regression tests[\s\S]*?EXPECTED_CHECKOUT_SHA: \$\{\{ steps\.resolve-factory-candidate\.outputs\.head_sha \}\}[\s\S]*?actual_sha=\$\(git rev-parse HEAD\)[\s\S]*?\[\[ "\$actual_sha" == "\$EXPECTED_CHECKOUT_SHA" \]\]/);
  assert.match(source, /name: factory-regression-validation-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(source, /\$\{\{ runner\.temp \}\}\/factory-policy-evidence\.txt/);
  assert.match(source, /\$\{\{ runner\.temp \}\}\/factory-candidate-evidence\.txt/);
  const policyStep = source.slice(0, source.indexOf("      - name: Resolve exact owner-controlled PR #789 HEAD"));
  const candidateStep = source.slice(source.indexOf("      - name: Run exact PR #789 Factory regression tests"));
  for (const step of [policyStep, candidateStep]) {
    assert.ok(step.includes("$GITHUB_RUN_ID") && step.includes("$GITHUB_RUN_ATTEMPT"));
    assert.ok(step.includes("test_exit_code=%s") && step.includes("log_exit_code=%s"));
    assert.ok(step.indexOf("actual_sha=$(git rev-parse HEAD)") < step.indexOf("node --"));
  }
});

test("Linux candidate regression covers queue races, Issue intake, publication and coordinator replay", () => {
  const start = preflightWorkflow.indexOf("- name: Run exact PR #789 Factory regression tests");
  const end = preflightWorkflow.indexOf("- name: Upload Factory regression test evidence", start);
  assert.ok(start >= 0 && end > start);
  const step = preflightWorkflow.slice(start, end);
  for (const path of [
  "tests/agent-factory-local-queue-regression.test.mjs",
  "tests/agent-factory-local-queue-multiprocess.test.mjs",
  "tests/agent-factory-local-publisher.test.mjs",
  "tests/agent-factory-publication-fencing.test.mjs",
  "tests/agent-factory-local-issue-intake.test.mjs",
  "tests/agent-factory-issue-intake-reservation.test.mjs",
  "tests/agent-factory-cross-executor-coordinator.test.mjs"
]) {
    assert.ok(step.includes(path), "missing offline Factory regression: " + path);
  }
  assert.match(step, /working-directory: factory-candidate/);
  assert.match(step, /git rev-parse HEAD/);
});

test("Factory diagnostic push validates admission policy changes", () => {
  const push = /^  push:\n([\s\S]*?)(?=^  workflow_dispatch:)/m.exec(workflow);
  assert.ok(push);
  const paths = push[1].split("\n").map(line => line.trim());
  assert.ok(paths.includes("- scripts/pr-acceptance-policy.cjs"));
  assert.ok(paths.includes("- tests/pr-acceptance-policy.test.mjs"));
});

test("Factory diagnostic push admits the active #789 branch and relevant runtime changes", () => {
  const push = /^  push:\n([\s\S]*?)(?=^  workflow_dispatch:)/m.exec(workflow);
  assert.ok(push);
  const lines = push[1].split("\n").map(line => line.trim());
  for (const entry of [
    "codex/factory-global-system-breaker-v1",
    "lib/agent-patch-validation.mjs",
    "lib/ollama-patch-batches.mjs",
    "lib/ollama-generate-stream.mjs",
    "scripts/windows/Start-FactoryWorker.ps1",
    "scripts/windows/Test-FactoryWorker.ps1",
    "tests/agent-patch-validation.test.mjs",
    "tests/ollama-patch-batches.test.mjs",
    "tests/ollama-generate-stream.test.mjs"
  ]) {
    assert.ok(lines.includes("- " + entry), "missing diagnostic trigger: " + entry);
  }
  for (const name of ["windows-local-loop-validation", "linux-ollama-agent-validation"]) {
    const job = workflowJob(name);
    assert.ok(job, name);
    const admission = /^    if: (.+)$/m.exec(job);
    assert.ok(admission, name);
    assert.ok(admission[1].includes("github.ref == 'refs/heads/codex/factory-global-system-breaker-v1'"), name);
    assert.ok(admission[1].includes("github.actor == github.repository_owner"), name);
    assert.doesNotMatch(job.split("    steps:")[0], /id-token: write|contents: write|pull-requests: write/);
  }
});

test("Ollama diagnostic binds the resolved candidate branch and SHA through SQLite reopen", () => {
  const linux = workflowJob("linux-ollama-agent-validation");
  assert.ok(linux);
  const resolver = workflowJob("resolve-diagnostic-candidate");
  assert.ok(resolver);
  assert.ok(resolver.includes("core.setOutput('head_ref', candidate.head.ref);"));
  const start = linux.indexOf("name: Execute one real Ollama-to-sandbox agent task and reopen evidence");
  assert.ok(start >= 0);
  const step = linux.slice(start);
  for (const expected of [
    "FACTORY_EXPECTED_BRANCH: ${{ needs.resolve-diagnostic-candidate.outputs.head_ref || github.event.pull_request.head.ref || github.ref_name }}",
    "FACTORY_EXPECTED_HEAD: ${{ needs.resolve-diagnostic-candidate.outputs.head_sha || github.event.pull_request.head.sha || github.sha }}",
    "$baseBranch = $env:FACTORY_EXPECTED_BRANCH",
    "$added.publication_target.base_branch -cne $baseBranch",
    "$added.publication_target.base_sha -cne $env:FACTORY_EXPECTED_HEAD",
    "$restored.payload.publication_target.base_branch -cne $baseBranch",    "$restored.payload.publication_target.base_sha -cne $env:FACTORY_EXPECTED_HEAD"
  ]) {
    assert.ok(step.includes(expected), expected);
  }
  assert.doesNotMatch(step, /\$baseBranch = if \(\$env:GITHUB_HEAD_REF\)/);
});

test("PR #981 runs only on a credential-free hosted Windows lane", () => {
  const boundary = workflow.indexOf("  windows-local-loop-pr981-validation:");
  assert.ok(boundary > 0);
  const legacy = workflow.slice(0, boundary);
  const hosted = workflow.slice(boundary);
  assert.doesNotMatch(legacy, /github\.event\.pull_request\.number == 981/);
  assert.doesNotMatch(legacy.split("jobs:")[0], /id-token: write/);
  assert.match(hosted, /github\.event_name == 'pull_request_target' && github\.event\.pull_request\.number == 981 && github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(hosted, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository && github\.event\.pull_request\.user\.login == github\.repository_owner/);
  assert.match(hosted, /runs-on: windows-latest\n    permissions:\n      contents: read\n/);
  assert.doesNotMatch(hosted, /id-token: write|secrets\.|self-hosted|live_fencing/);
  assert.match(hosted, /persist-credentials: false/);
  assert.ok(hosted.includes("ref: ${{ github.event.pull_request.head.sha }}"));
  assert.match(hosted, /FACTORY_PR981_WINDOWS_SQLITE_REOPEN_READBACK_PASSED/);
});


test("title-only edited events cannot replace a queued Factory candidate validation", () => {
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match);
  assert.match(match[1], /github\.event\.action == 'edited' && github\.event\.changes\.base == null/);
  assert.match(match[1], /factory-local-loop-windows-validation-noncandidate-\{0\}.*github\.run_id/);
});

test("Factory E2E path triggers cover every classifier prefix including non-MJS files", () => {
  const trigger = /^  pull_request_target:\n([\s\S]*?)(?=^permissions:)/m.exec(workflow);
  assert.ok(trigger);
  assert.ok(trigger[1].split("\n").includes("      - lib/agent-factory-*"));
  assert.ok(trigger[1].split("\n").includes("      - scripts/agent-factory-*"));
});

test("push diagnostics resolve the candidate PR once for both platform jobs", () => {
  const resolver = /^  resolve-diagnostic-candidate:\n([\s\S]*?)(?=^  windows-local-loop-validation:)/m.exec(workflow);
  assert.ok(resolver, "one shared diagnostic candidate resolver must exist");
  assert.match(resolver[1], /pull_number: 789/);
  for (const name of ["windows-local-loop-validation", "linux-ollama-agent-validation"]) {
    const job = workflowJob(name);
    assert.match(job, /needs: \[resolve-diagnostic-candidate\]/);
    assert.doesNotMatch(job, /name: Resolve exact owner-controlled PR #789 HEAD/);
    assert.match(job, /needs\.resolve-diagnostic-candidate\.outputs\.head_sha/);
  }
});
