import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-local-loop-windows-validation.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("Factory E2E keeps PR concurrency per-PR and cancels only obsolete synchronize runs", () => {
  const match = /^concurrency:\n([\s\S]*?)^jobs:\n/m.exec(workflow);
  assert.ok(match, "workflow-level concurrency block must exist");
  const concurrency = match[0];
  assert.ok(concurrency.includes("group: ${{ github.event_name == 'pull_request_target' && format('factory-local-loop-windows-validation-pr-{0}', github.event.pull_request.number) || 'factory-local-loop-windows-validation' }}"));
  assert.ok(concurrency.includes("cancel-in-progress: ${{ github.event_name == 'pull_request_target' && github.event.action == 'synchronize' }}"));
  assert.equal(/^\s*queue:/m.test(concurrency), false);
  assert.equal(concurrency.includes("global-citizen-ai-network-self-hosted-runner"), false);
});

test("trusted Windows Ollama E2E provisions the API and pinned model before executing candidate tasks", () => {
  const provisionAt = workflow.indexOf("- name: Provision Ollama and qwen3:8b model");
  const ollamaAt = workflow.indexOf("- name: Execute one real Ollama-to-sandbox agent task and reopen evidence");
  assert.ok(provisionAt >= 0 && ollamaAt > provisionAt, "Ollama provisioning must precede model-backed task execution");
  const provision = workflow.slice(provisionAt, ollamaAt);
  assert.equal(provision.includes("\\${{"), false, "GitHub expressions must not be escaped as literal text");
  assert.match(provision, /github\.event_name == 'workflow_dispatch'/);
  assert.match(provision, /https:\/\/ollama\.com\/install\.ps1/);
  assert.match(provision, /pull "qwen3:8b"/);
  assert.match(provision, /127\.0\.0\.1:11434/);
  assert.match(workflow, /timeout-minutes: 45/);
  assert.match(workflow, /ollama_provision_outcome: \$\{\{ steps\.provision_ollama\.outcome \}\}/);
  assert.match(workflow, /outputs\.ollama_provision_outcome == 'success'/);
});

test("cross-platform Factory regression and SQLite run on Linux; Windows retains desktop and Ollama", () => {
  const linux = /^  linux-local-loop-regression:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:\n|(?![\s\S]))/m.exec(workflow)?.[0] || "";
  const windows = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:\n|(?![\s\S]))/m.exec(workflow)?.[0] || "";
  const summary = /^  factory-e2e-acceptance-summary:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:\n|(?![\s\S]))/m.exec(workflow)?.[0] || "";
  assert.ok(linux);
  assert.match(linux, /runs-on: ubuntu-latest/);
  assert.match(linux, /id: factory_syntax/);
  assert.match(linux, /id: local_regression/);
  assert.match(linux, /id: sqlite_readback/);
  assert.match(linux, /node scripts\/factory-local-loop-sqlite-smoke\.mjs/);
  assert.match(linux, /tests\/agent-factory-cross-executor-coordinator\.test\.mjs/);
  assert.ok(windows);
  assert.match(windows, /name: Windows desktop supervisor and Ollama validation/);
  assert.match(windows, /id: desktop_one_click/);
  assert.match(windows, /Execute one real Ollama-to-sandbox agent task and reopen evidence/);
  assert.match(windows, /steps\.desktop_one_click\.outcome == 'success'/);
  assert.doesNotMatch(windows, /local_regression|sqlite_readback|factory_syntax/);
  assert.ok(summary);
  assert.match(summary, /needs: \[linux-local-loop-regression, windows-local-loop-validation\]/);
  assert.match(summary, /needs\.linux-local-loop-regression\.result == 'success'/);
  assert.match(summary, /needs\.windows-local-loop-validation\.result == 'success'/);
  for (const name of [
    "Verify local Factory source syntax",
    "Run local Factory queue, adapter, worker and process-tree tests",
    "Execute one real SQLite-backed local queue task and reopen evidence",
    "Exercise desktop one-click Windows supervisor harness",
    "Execute one real Ollama-to-sandbox agent task and reopen evidence",
  ]) assert.ok(summary.includes("- name: " + name), name);
});

test("Windows candidate validation uses ephemeral hosted runners for trusted PR-target events and has read-only permissions", () => {
  assert.ok(workflow.includes("  pull_request_target:\n    branches: [main, codex/factory-p0-local-loop-682]"));
  assert.equal(workflow.includes("  pull_request:\n"), false);
  assert.equal(workflow.includes("  push:\n"), false);
  assert.doesNotMatch(workflow, /github\\.event_name == 'push'/);

  const windows = /^  windows-local-loop-validation:\n([\s\S]*?)(?=^  [a-zA-Z0-9_-]+:\n|(?![\s\S]))/m.exec(workflow)?.[0] || "";
  assert.ok(windows);
  const jobIf = /^    if: (.+)$/m.exec(windows)?.[1] || "";
  assert.match(jobIf, /!cancelled\(\)/);
  assert.match(jobIf, /github\.event_name == 'pull_request_target'/);
  assert.match(jobIf, /needs\.detect-factory-scope\.outputs\.applicable == 'true'/);
  assert.match(jobIf, /needs\.detect-factory-scope\.outputs\.trusted_runner == 'true'/);
  assert.match(windows, /runs-on: windows-latest/);
  assert.doesNotMatch(windows, /self-hosted|fromJSON\(/);
  assert.match(windows, /github\.event_name == 'workflow_dispatch'/);
  assert.match(windows, /github\.ref == 'refs\/heads\/main'/);
  assert.match(windows, /github\.actor == github\.repository_owner/);
  assert.match(windows, /github\.triggering_actor == github\.repository_owner/);
  assert.match(windows, /^    permissions:\n      contents: read$/m);
  assert.doesNotMatch(windows, /id-token: write/);
  assert.doesNotMatch(workflow, /^\s*(?:contents|pull-requests): write\s*$/m);
});

test("Linux SQLite smoke uses isolated run/attempt storage and verifies task, result and success event after reopen", () => {
  assert.match(workflow, /GCAN_FACTORY_DB: \$\{\{ runner\.temp \}\}\/factory-local-e2e-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}\.sqlite/);
  const smoke = readFileSync(new URL("../scripts/factory-local-loop-sqlite-smoke.mjs", import.meta.url), "utf8");
  assert.match(smoke, /spawnSync/);
  for (const command of ['["task", "add"', '["run-once"]', '["status"]', '["logs", taskId]']) {
    assert.ok(smoke.includes(command), "missing isolated CLI reopen operation: " + command);
  }
  assert.match(smoke, /execution\.task\?\.result\?\.exit_code !== 0/);
  assert.match(smoke, /event\.event_type === "task_succeeded"/);
  assert.match(smoke, /FACTORY_SQLITE_REOPEN_READBACK_PASSED/);
  assert.match(workflow, /\$env:GCAN_FACTORY_DB = Join-Path \$env:RUNNER_TEMP \("factory-agent-e2e-"/);
});

test("trusted Coordinator fencing remains a hard gate separate from candidate execution", () => {
  const trusted = workflow.slice(workflow.indexOf("  trusted-live-fencing:\n"));
  assert.ok(trusted);
  assert.match(trusted, /id: live_fencing/);
  assert.match(trusted, /run: node scripts\/factory-coordinator-smoke-test\.mjs/);
  assert.doesNotMatch(workflow, /^\s*continue-on-error:/m);
  assert.match(trusted, /github\.workflow_sha/);
  assert.match(trusted, /id-token: write/);
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf("  trusted-live-fencing:\n")), /id-token: write/);
});

test("Factory applicability is derived from complete changed-path inventory and fails closed", () => {
  assert.match(workflow, /const applicable = !inventoryComplete \|\| files\.some/);
  assert.match(workflow, /comparison\.base_commit\?\.sha === baseSha/);
  assert.doesNotMatch(workflow, /comparison\.head_commit/);
  assert.match(workflow, /comparisonFiles\.length === expectedFileCount/);
  assert.match(workflow, /currentPullResponse\.data\.head\?\.sha === headSha/);
  assert.match(workflow, /file\.filename, file\.previous_filename/);
  assert.match(workflow, /core\.setOutput\('applicable', String\(applicable\)\)/);
  assert.match(workflow, /core\.setOutput\('trusted_runner', String\(trustedRunner\)\)/);
  assert.match(workflow, /factory-untrusted-pr-block:/);
  assert.doesNotMatch(workflow, /pull_request\.number\s*==\s*(706|710)/);
});

test("Ollama receipt is bound to the queued task and a zero exit before acceptance", () => {
  assert.match(workflow, /\$runExitCode = \$LASTEXITCODE[\s\S]*?if \(\$null -eq \$candidate -or \$null -eq \$candidate\.task -or \[string\]\$candidate\.task\.id -cne \$taskId\)/);
  assert.match(workflow, /if \(\$runExitCode -eq 0 -and \$candidate\.claimed -eq \$true -and \$candidate\.completed -eq \$true -and \$candidate\.task\.status -ceq "succeeded"/);
});

test("trusted workflow_dispatch resolves one exact owner-authored main PR head before Windows execution", () => {
  assert.match(workflow, /workflow_dispatch:\n    inputs:\n      pr_number:[\s\S]*?required: true[\s\S]*?type: number/);
  assert.match(workflow, /resolve-dispatch-target:/);
  assert.match(workflow, /github\.rest\.pulls\.get/);
  assert.match(workflow, /pull\.state !== 'open'/);
  assert.match(workflow, /pull\.base\?\.ref !== 'main'/);
  assert.match(workflow, /pull\.head\?\.repo\?\.full_name !== expectedRepository/);
  assert.match(workflow, /pull\.user\?\.login !== context\.repo\.owner/);
  assert.match(workflow, /core\.setOutput\('head_sha', pull\.head\.sha\)/);
  assert.match(workflow, /Verify exact checked-out candidate/);
  assert.match(workflow, /Persist trusted PR target identity/);
  assert.match(workflow, /factory-dispatch-target-/);
});

test("Factory workflow has unique step IDs, no detached PowerShell fragments and a stable evidence summary", () => {
  const ids = Array.from(workflow.matchAll(/^        id: (.+)$/gm), match => match[1]);
  assert.equal(ids.length, new Set(ids).size);
  assert.doesNotMatch(workflow, /^\) \{ throw/m);
  const jobsSection = workflow.slice(workflow.indexOf("jobs:\n"));
  const jobIds = Array.from(jobsSection.matchAll(/^  ([a-zA-Z0-9_-]+):$/gm), match => match[1]);
  assert.equal(jobIds.length, new Set(jobIds).size, "workflow job IDs must be unique");
  assert.equal(workflow.split("\n").filter(line => line.includes("$env:GCAN_FACTORY_DB = Join-Path")).length, 1);
  assert.match(workflow, /name: Linux local queue, worker and SQLite read-back/);
});

test("only owner-dispatched trusted main smoke has OIDC permission and creates the target receipt", () => {
  const offset = workflow.indexOf("  trusted-live-fencing:\n");
  assert.ok(offset > 0);
  const trusted = workflow.slice(offset);
  assert.equal(Array.from(trusted.matchAll(/^\s*id-token: write$/gm)).length, 1);
  assert.match(trusted, /github\.event_name == 'workflow_dispatch'/);
  assert.match(trusted, /github\.ref == 'refs\/heads\/main'/);
  assert.match(trusted, /github\.actor == github\.repository_owner/);
  assert.match(trusted, /github\.triggering_actor == github\.repository_owner/);
  assert.match(trusted, /factory-dispatch-target\.json/);
});

test("Factory acceptance summary requires every actual producer step outcome, never skipped Ollama", () => {
  const job = id => new RegExp("^  " + id + ":\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:\\n|(?![\\s\\S]))", "m").exec(workflow)?.[0] || "";
  const summary = job("factory-e2e-acceptance-summary");
  const summaryIf = /^    if: (.+)$/m.exec(summary)?.[1] || "";
  assert.match(job("windows-local-loop-validation"), /name: Execute one real Ollama-to-sandbox agent task and reopen evidence\n        id: real_ollama_e2e/);
  for (const [jobId, output, step] of [["linux-local-loop-regression","syntax_outcome","factory_syntax"],["linux-local-loop-regression","regression_outcome","local_regression"],["linux-local-loop-regression","sqlite_outcome","sqlite_readback"],["windows-local-loop-validation","desktop_outcome","desktop_one_click"],["windows-local-loop-validation","ollama_outcome","real_ollama_e2e"]]) {
    assert.ok(job(jobId).includes(output + ": " + "$" + "{{ steps." + step + ".outcome }}"), output + " must bind the actual producer step outcome");
    assert.ok(summaryIf.includes("&& needs." + jobId + ".outputs." + output + " == 'success'"), output + " must be required explicitly");
  }
  assert.doesNotMatch(summaryIf, /\|\|/, "no alternate admission path may bypass producer outcomes");
  assert.match(summary, /Verified upstream step outcome:/);
});

test("Factory producer requires E2E for malformed individual API file entries", async () => {
  const start = workflow.indexOf("const expectedFileCount =");
  const end = workflow.indexOf("const trustedRunner =", start);
  assert.ok(start >= 0 && end > start, "scope classifier must exist");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const classify = new AsyncFunction(
    "pull", "baseSha", "headSha", "github", "context",
    workflow.slice(start, end) + "\nreturn applicable;",
  );
  const baseSha = "a".repeat(40);
  const headSha = "b".repeat(40);
  const context = { repo: { owner: "owner", repo: "repo" }, issue: { number: 945 } };
  for (const [entry, expected] of [
    [null, true], [{}, true], [{ filename: "" }, true],
    [{ filename: "   " }, true], [{ filename: "README.md", status: "renamed" }, true],
    [{ filename: "README.md", previous_filename: null }, true],
    [{ filename: "README.md" }, false],
    [{ filename: "README.md", status: "renamed", previous_filename: "lib/agent-factory-local-queue.mjs" }, true],
    [{ filename: "lib/agent-factory-local-queue.mjs" }, true],
    ["README.md", true],
  ]) {
    const pull = { changed_files: 1, base: { sha: baseSha }, head: { sha: headSha } };
    const github = {
      request: async () => ({ data: {
        base_commit: { sha: baseSha }, files: [entry],
      } }),
      rest: { pulls: { get: async () => ({ data: pull }) } },
    };
    assert.equal(await classify(pull, baseSha, headSha, github, context), expected, JSON.stringify(entry));
  }
  const sparseEntryPull = { changed_files: 1, base: { sha: baseSha }, head: { sha: headSha } };
  const sparseEntryGithub = {
    request: async () => ({ data: {
      base_commit: { sha: baseSha }, files: [undefined],
    } }),
    rest: { pulls: { get: async () => ({ data: sparseEntryPull }) } },
  };
  assert.equal(await classify(sparseEntryPull, baseSha, headSha, sparseEntryGithub, context), true);
});

test("pull_request_target admits only owner-authored same-repository candidates", () => {
  const match = /const trustedRunner = ([\s\S]*?);\n\s*core\.setOutput\('applicable'/m.exec(workflow);
  assert.ok(match, "trusted runner admission expression must exist");
  const evaluate = new Function("context", "return (" + match[1] + ");");
  const contextFor = (repository, author) => ({
    eventName: "pull_request_target",
    repo: { owner: "owner", repo: "repo" },
    payload: { pull_request: {
      head: { repo: repository === null ? null : { full_name: repository } },
      user: author === null ? null : { login: author },
    } },
  });

  assert.equal(evaluate(contextFor("owner/repo", "owner")), true);
  assert.equal(evaluate(contextFor("fork/repo", "owner")), false);
  assert.equal(evaluate(contextFor("owner/repo", "external-contributor")), false);
  assert.equal(evaluate(contextFor(null, "owner")), false);
  assert.equal(evaluate({
    eventName: "workflow_dispatch",
    repo: { owner: "owner", repo: "repo" },
    payload: {},
  }), true);
});
