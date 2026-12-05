import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { CANDIDATE_ADMISSION_POLICY_PATHS, resolveCandidateAdmissionPolicyApplicability } from "../scripts/factory-candidate-policy-applicability.mjs";

const workflow = readFileSync(
  new URL("../.github/workflows/factory-candidate-admission.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");
const ciWorkflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

const require = createRequire(import.meta.url);
const { isFactoryCandidateAdmissionApplicable, isFactoryAcceptanceApplicable } =
  require("../scripts/pr-acceptance-policy.cjs");

const FACTORY_V2_SOURCE_PATHS = [
  "scripts/agent-factory-controller.mjs",
  "scripts/agent-factory-v2-controller.mjs",
  "scripts/prepare-agent-task.mjs",
  "scripts/select-agent-task.mjs",
  "scripts/resolve-agent-task-pr.mjs",
  "scripts/generate-agent-plan.mjs",
  "scripts/generate-agent-patch.mjs",
  "scripts/apply-agent-patch-to-scratch.mjs",
  "scripts/publish-agent-patch.mjs",
  "lib/agent-factory-controller.mjs",
  "lib/agent-factory-state-machine.mjs",
  "lib/agent-factory-state-store.mjs",
  "lib/agent-task-validation.mjs",
  "lib/agent-task-queue.mjs",
  "lib/agent-failure-scope.mjs",
  "lib/agent-scratch-evidence.mjs",
  "lib/agent-publisher-branch.mjs",
  "lib/agent-task-pr-metadata.mjs",
  "lib/github-api-client.mjs",
  "lib/github-pagination.mjs",
];
const FACTORY_V2_TEST_PATHS = [
  "tests/agent-factory-controller.test.mjs",
  "tests/agent-factory-lifecycle.integration.test.mjs",
  "tests/agent-factory-state-machine.test.mjs",
  "tests/agent-factory-state-store.test.mjs",
  "tests/agent-factory-policy.test.mjs",
  "tests/agent-failure-scope.test.mjs",
  "tests/agent-task-queue.test.mjs",
  "tests/github-api-client.test.mjs",
  "tests/github-pagination.test.mjs",
  "tests/agent-patch-to-scratch.test.mjs",
  "tests/agent-task-validation.test.mjs",
  "tests/agent-plan-validation.test.mjs",
  "tests/agent-patch-validation.test.mjs",
  "tests/agent-path-safety.test.mjs",
  "tests/agent-scratch-evidence.test.mjs",
  "tests/agent-publisher-branch.test.mjs",
  "tests/agent-task-pr-metadata.test.mjs",
];



test("CI coalesces stale ordinary PR runs and rechecks exact HEAD after Runner allocation", () => {
  assert.match(ciWorkflow, /group: global-citizen-ai-network-ci-\$\{\{[\s\S]*github\.event\.pull_request\.number[\s\S]*\}\}/);
  assert.match(ciWorkflow, /cancel-in-progress: \$\{\{ !\(/);
  assert.doesNotMatch(ciWorkflow, /global-citizen-ai-network-ci-run-\$\{\{ github\.run_id \}\}/);

  const qualityJob = ciWorkflow.split("\n  quality:\n")[1]?.split("\n  build:\n")[0] ?? "";
  const buildJob = ciWorkflow.split("\n  build:\n")[1]?.split("\n  database:\n")[0] ?? "";
  const databaseJob = ciWorkflow.split("\n  database:\n")[1]?.split("\n  circuit-breaker:\n")[0] ?? "";
  const successWriterJob = ciWorkflow.split("\n  circuit-breaker-success:\n")[1]?.split("\n  candidate-admission-policy-tap:\n")[0] ?? "";
  const headCheck = qualityJob.indexOf("name: Revalidate exact PR HEAD after Runner allocation");
  const dependencyInstall = qualityJob.indexOf("name: Install locked dependencies");
  assert.ok(headCheck >= 0 && dependencyInstall > headCheck,
    "exact HEAD must be rechecked before dependency installation on the hosted Windows Runner");
  assert.match(qualityJob, /runs-on: windows-latest/);
  assert.doesNotMatch(qualityJob, /shell: bash/);
  assert.match(qualityJob, /name: Revalidate exact PR HEAD after Runner allocation[\s\S]*?shell: pwsh/);
  assert.match(qualityJob, /git rev-parse HEAD/);
  assert.match(qualityJob, /current_head: \$\{\{ steps\.head-check\.outputs\.current \}\}/);
  assert.match(qualityJob, /name: Set up Node\.js\n\s+if: steps\.head-check\.outputs\.current == 'true'/);
  assert.match(qualityJob, /name: Install locked dependencies\n\s+if: steps\.head-check\.outputs\.current == 'true'/);
  assert.match(buildJob, /needs\.quality\.outputs\.current_head == 'true'/);
  assert.match(databaseJob, /needs\.quality\.outputs\.current_head == 'true'/);
  for (const [name, job] of [["quality", qualityJob], ["build", buildJob], ["database", databaseJob]]) {
    assert.ok(job.includes("name: Revalidate exact PR HEAD after Runner allocation"),
      name + " must recheck exact PR HEAD after its own Runner allocation");
    assert.match(job, /current_head: \$\{\{ steps\.head-check\.outputs\.current \}\}/);
    assert.match(job, /name: Set up Node\.js\n\s+if: steps\.head-check\.outputs\.current == 'true'/);
  }
  assert.match(successWriterJob, /needs\.quality\.outputs\.current_head == 'true'/);
  assert.match(successWriterJob, /needs\.build\.outputs\.current_head == 'true'/);
  assert.match(successWriterJob, /needs\.database\.outputs\.current_head == 'true'/);
});

test("CI coalesces stale ordinary PR runs and rechecks exact HEAD after Runner allocation", () => {
  assert.match(ciWorkflow, /group: global-citizen-ai-network-ci-\$\{\{[\s\S]*github\.event\.pull_request\.number[\s\S]*\}\}/);
  assert.match(ciWorkflow, /cancel-in-progress: \$\{\{ !\(/);
  assert.doesNotMatch(ciWorkflow, /global-citizen-ai-network-ci-run-\$\{\{ github\.run_id \}\}/);

  const qualityJob = ciWorkflow.split("\n  quality:\n")[1]?.split("\n  build:\n")[0] ?? "";
  const buildJob = ciWorkflow.split("\n  build:\n")[1]?.split("\n  database:\n")[0] ?? "";
  const databaseJob = ciWorkflow.split("\n  database:\n")[1]?.split("\n  circuit-breaker:\n")[0] ?? "";
  const headCheck = qualityJob.indexOf("name: Revalidate exact PR HEAD after Runner allocation");
  const dependencyInstall = qualityJob.indexOf("name: Install locked dependencies");
  assert.ok(headCheck >= 0 && dependencyInstall > headCheck,
    "exact HEAD must be rechecked before dependency installation on the self-hosted Runner");
  assert.match(qualityJob, /current_head: \$\{\{ steps\.head-check\.outputs\.current \}\}/);
  assert.match(qualityJob, /name: Set up Node\.js\n\s+if: steps\.head-check\.outputs\.current == 'true'/);
  assert.match(qualityJob, /name: Install locked dependencies\n\s+if: steps\.head-check\.outputs\.current == 'true'/);
  assert.match(buildJob, /needs\.quality\.outputs\.current_head == 'true'/);
  assert.match(databaseJob, /needs\.quality\.outputs\.current_head == 'true'/);
});

test("Agent Factory V2 controller and lifecycle paths require trusted candidate admission", () => {
  for (const path of [...FACTORY_V2_SOURCE_PATHS, ...FACTORY_V2_TEST_PATHS]) {
    assert.equal(isFactoryCandidateAdmissionApplicable([path]), true,
      "Agent Factory V2 change must require trusted candidate admission: " + path);
    assert.equal(isFactoryAcceptanceApplicable([path]), false,
      "ordinary V2 runtime changes must not receive privileged OIDC admission: " + path);
  }
});

test("trusted admission executes syntax and regression checks for the Agent Factory V2 lifecycle", () => {
  const syntaxStep = workflow.split("name: Verify Factory source syntax")[1]?.split("name: Run Windows Factory regression")[0] ?? "";
  const regressionStep = workflow.split("name: Run Windows Factory regression and scoped OIDC authorization tests")[1]?.split("name: Upload candidate TAP report")[0] ?? "";
  for (const path of FACTORY_V2_SOURCE_PATHS) {
    assert.ok(syntaxStep.includes('"' + path + '"'),
      "Agent Factory V2 source must receive exact syntax validation: " + path);
  }
  for (const path of FACTORY_V2_TEST_PATHS) {
    assert.ok(regressionStep.includes('"' + path + '"'),
      "Agent Factory V2 regression suite must execute: " + path);
  }
});

test("trusted admission run identity binds the PR number, candidate HEAD and trusted base", () => {
  const scalar = workflow.split("\n").find(line => line.startsWith("run-name: "))?.slice("run-name: ".length);
  // JSON string syntax is the YAML double-quoted scalar subset used here. This
  // test also runs in a TAP job without npm dependencies.
  const runNameExpression = JSON.parse(scalar);
  assert.ok(runNameExpression.startsWith("${{ github.event.action == 'edited' && !github.event.changes.base.ref.from && 'METADATA-ONLY "),
    "only eligible metadata edits receive the explicit marker");
  assert.ok(runNameExpression.endsWith("BASE ${{ github.event.pull_request.base.sha }}"),
    "candidate identity is bound to the immutable event base SHA");
  assert.match(workflow, /github\.event\.action == 'edited' && !github\.event\.changes\.base\.ref\.from && 'METADATA-ONLY/);
  const admissionJobStart = workflow.indexOf("  windows-candidate-admission:");
  const trustedTapJobStart = workflow.indexOf("  windows-trusted-tap-verification:", admissionJobStart);
  assert.ok(admissionJobStart >= 0 && trustedTapJobStart > admissionJobStart,
    "trusted Windows admission job must remain explicitly identifiable");
  const admissionJob = workflow.slice(admissionJobStart, trustedTapJobStart);
  assert.match(admissionJob,
    /if:\s*>-\s*\(github\.event\.action != 'edited' \|\| github\.event\.changes\.base\.ref\.from != ''\)/,
    "the job must skip exactly the same metadata-only edited events that receive the marker");
});

test("candidate admission is defined by a base-trusted pull_request_target workflow", () => {
  assert.match(workflow, /^on:\n  pull_request_target:\n/m);
  assert.match(workflow, /branches: \[main\]/);
  assert.match(workflow, /types: \[opened, synchronize, reopened, ready_for_review, edited\]/);
  assert.match(workflow, /factory-local-loop-windows-validation\.yml/);
  assert.match(workflow, /factory-candidate-admission\.yml/);
});

test("every protected candidate-admission policy path triggers the trusted workflow", () => {
  const pathFilter = workflow.split("    paths:\n")[1]?.split("\n\npermissions:")[0] ?? "";
  const triggerPaths = new Set(pathFilter.split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2)));
  for (const path of CANDIDATE_ADMISSION_POLICY_PATHS) {
    assert.ok(triggerPaths.has(path), "protected policy path does not trigger trusted admission: " + path);
  }
});

test("candidate admission is read-only and never receives OIDC or repository secrets", () => {
  const permissions = [...workflow.matchAll(/^( *)['"]?permissions['"]? *:([^\n]*)\n((?:^[ ]+[^\n]+\n)+)/gm)]
    .map(([, indent, inline, block]) => {
      assert.equal(inline.trim(), "");
      // Stop at the next sibling key; require every child to be an approved
      // scalar permission so unexpected scopes and inline maps fail the test.
      const lines = block.trimEnd().split("\n").filter(line => line.length > 0);
      const children = [];
      for (const line of lines) {
        const depth = line.length - line.trimStart().length;
        if (depth <= indent.length) break;
        assert.equal(depth, indent.length + 2);
        children.push(line.trim());
      }
      return children;
    });
  assert.equal([...workflow.matchAll(/^ *['"]?permissions['"]? *:/gm)].length, permissions.length);
  assert.deepEqual(permissions, [
    ["contents: read", "pull-requests: read"],
    ["contents: read", "pull-requests: read"],
    ["contents: read"],
  ]);
  assert.doesNotMatch(workflow, /secrets\./i);
  assert.doesNotMatch(workflow, /runs-on:\s*\[?self-hosted/i);
  assert.match(workflow, /runs-on: windows-latest/);
});

test("only owner-authored same-repository PRs targeting main are admitted", () => {
  assert.match(workflow, /github\.event\.pull_request\.base\.ref == 'main'/);
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /github\.event\.pull_request\.user\.login == github\.repository_owner/);
  assert.match(workflow, /EXPECTED_HEAD: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(workflow, /EXPECTED_REPOSITORY: \$\{\{ github\.repository \}\}/);
  assert.match(workflow, /git rev-parse HEAD/);
  assert.match(workflow, /actual -cne \$env:EXPECTED_HEAD/);
});

test("candidate checkout is exact-head and cannot persist the read token", () => {
  assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /fetch-depth: 1/);
  assert.match(workflow, /FACTORY_EXACT_CANDIDATE_HEAD=/);
});

test("Windows validation proves regression, supervisor, and durable SQLite read-back", () => {
  for (const marker of [
    "Run Windows Factory regression and scoped OIDC authorization tests",
    "Exercise desktop supervisor harness",
    "Execute and reopen one SQLite-backed Factory task",
    "FACTORY_SQLITE_REOPEN_READBACK_PASSED",
    "FACTORY_TRUSTED_WINDOWS_CANDIDATE_ADMISSION_PASSED",
  ]) assert.ok(workflow.includes(marker), "missing admission evidence: " + marker);
  assert.match(workflow, /\$testPaths = @\(/);
  assert.match(workflow, /node --experimental-strip-types --experimental-transform-types --test --test-reporter=tap @testPaths/);
  assert.match(workflow, /Validate candidate TAP using isolated trusted parser/);
  assert.match(workflow, /parseStrictTapSummary/);
  assert.match(workflow, /TAP_REPORT_PATH/);
  assert.match(workflow, /Isolated trusted TAP verification rejected/);
  assert.match(workflow, /tests\/factory-coordinator-authorization\.test\.mjs/);
  assert.match(workflow, /tests\/agent-factory-coordinator-oidc-identity\.test\.mjs/);
});

test("every directly executed Factory validation input triggers trusted admission", () => {
  const requiredPaths = [
    "scripts/windows/Test-FactoryWorker.ps1",
    "scripts/windows/Start-FactoryWorker.ps1",
    "tests/agent-factory-publication-fencing.test.mjs",
    "tests/agent-factory-issue-intake-reservation.test.mjs",
    "tests/ci-trigger-policy.test.mjs",
  ];
  const pathFilter = workflow.split("    paths:\n")[1]?.split("\n\npermissions:")[0] ?? "";
  for (const path of requiredPaths) {
    assert.ok(pathFilter.split("\n").some((entry) => entry.trim() === "- " + path),
      "missing trusted-admission path filter for executed input: " + path);
  }
});

test("Factory publication contract receives explicit syntax validation and path-trigger coverage", () => {
  const pathFilter = workflow.split("    paths:\n")[1]?.split("\n\npermissions:")[0] ?? "";
  const syntaxStep = workflow.split("name: Verify Factory source syntax")[1]?.split("name: Run Windows Factory regression")[0] ?? "";
  assert.ok(pathFilter.split("\n").some((entry) => entry.trim() === "- lib/agent-factory-local-*.mjs"),
    "publication contract must remain covered by the Factory module glob");
  assert.ok(syntaxStep.includes("\"lib/agent-factory-local-publication-contract.mjs\""),
    "publication contract must be included in the explicit syntax-check list");
});

test("trusted admission consistently uses the immutable PR event base SHA", () => {
  const baseStep = workflow.split("name: Verify admission policy from trusted base before candidate checkout")[1]?.split("name: Checkout exact admitted candidate")[0] ?? "";
  const verifierStep = workflow.split("name: Verify trusted parser matches immutable base")[1]?.split("name: Require uploaded candidate TAP identity")[0] ?? "";
  assert.ok(baseStep.includes("EXPECTED_BASE_SHA: ${{ github.event.pull_request.base.sha }}"));
  assert.ok(baseStep.includes("actual -cne $env:EXPECTED_BASE_SHA"));
  assert.ok(!baseStep.includes("actual -cne $env:GITHUB_SHA"));
  assert.ok(verifierStep.includes("EXPECTED_BASE_SHA: ${{ github.event.pull_request.base.sha }}"));
  assert.ok(verifierStep.includes("$env:EXPECTED_BASE_SHA"));
});

test("trusted admission policy is checked from base before candidate checkout", () => {
  assert.match(workflow, /name: Checkout trusted base policy\n[\s\S]*?ref: \$\{\{ github.event.pull_request.base.sha \}\}/);
  assert.match(workflow, /working-directory: candidate/);
  assert.match(workflow, /name: Verify admission policy from trusted base before candidate checkout\n        working-directory: \./);
  assert.ok(workflow.indexOf("Verify admission policy from trusted base before candidate checkout") < workflow.indexOf("Checkout exact admitted candidate"));
  assert.match(workflow, /ref: \$\{\{ github.event.pull_request.head.sha \}\}\n          path: candidate/);
  assert.match(workflow, /node --test tests\/agent-factory-local-sandbox\.test\.mjs/);
  assert.match(workflow, /TRUSTED_TAP_NEGATIVE_FIXTURES_REJECTED/);
  assert.ok(workflow.includes("if (allSkipped.valid || zeroTests.valid)"));
  assert.doesNotMatch(workflow, /node --test tests\/factory-candidate-admission-policy\.test\.mjs\\n/);
  assert.doesNotMatch(workflow, /node --test tests\/factory-candidate-admission-policy\.test\.mjs tests\//);
});


test("every executed validation input is covered by the trusted admission path filter", () => {
  const pathFilter = workflow.split("    paths:\n")[1]?.split("\n\npermissions:")[0] ?? "";
  const patterns = pathFilter.split("\n")
    .map((entry) => {
      const trimmed = entry.trim();
      return trimmed.startsWith("- ") ? trimmed.slice(2) : trimmed;
    })
    .filter(Boolean);
  const matchesPattern = (path, pattern) => {
    if (!pattern.includes("*")) return path === pattern;
    const [prefix, suffix] = pattern.split("*");
    return path.startsWith(prefix) && path.endsWith(suffix);
  };
  const executedInputs = [
    "scripts/factory-local.mjs",
    "scripts/windows/Test-FactoryWorker.ps1",
    "scripts/windows/Start-FactoryWorker.ps1",
    "lib/agent-factory-local-queue.mjs",
    "lib/agent-factory-local-worker.mjs",
    "lib/agent-factory-local-adapter.mjs",
    "lib/agent-factory-local-publisher.mjs",
    "lib/agent-factory-local-publication-contract.mjs",
    "lib/agent-factory-local-issue-intake.mjs",
    "lib/agent-factory-local-sandbox.mjs",
    "lib/agent-factory-trusted-oracle.mjs",
    "lib/agent-factory-coordinator-oidc-identity.mjs",
    "tests/agent-factory-local-queue.test.mjs",
    "tests/agent-factory-local-queue-regression.test.mjs",
    "tests/agent-factory-local-queue-multiprocess.test.mjs",
    "tests/agent-factory-local-adapter.test.mjs",
    "tests/agent-factory-local-cli.test.mjs",
    "tests/agent-factory-local-worker.test.mjs",
    "tests/agent-factory-local-publisher.test.mjs",
    "tests/agent-factory-publication-fencing.test.mjs",
    "tests/agent-factory-local-issue-intake.test.mjs",
    "tests/agent-factory-issue-intake-reservation.test.mjs",
    "tests/agent-factory-cross-executor-coordinator.test.mjs",
    "tests/agent-factory-trusted-oracle.test.mjs",
    "tests/factory-coordinator-authorization.test.mjs",
    "tests/agent-factory-coordinator-oidc-identity.test.mjs",
    "tests/factory-local-loop-workflow-policy.test.mjs",
    "tests/ci-trigger-policy.test.mjs",
  ];
  for (const path of executedInputs) {
    assert.ok(patterns.some((pattern) => matchesPattern(path, pattern)),
      "executed validation input is not covered by trusted admission: " + path);
  }
});


test("candidate CI policy lane runs only for applicable bootstrap-policy changes", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const producer = ci.split("\n  candidate-admission-policy-tap:\n")[1]?.split("\n  candidate-admission-policy-regression:\n")[0] ?? "";
  const verifier = ci.split("\n  candidate-admission-policy-regression:\n")[1] ?? "";
  assert.ok(producer && verifier, "candidate policy TAP producer and isolated verifier must remain separate jobs");
  assert.match(producer, /pull-requests: read/);
  assert.match(producer, /Resolve candidate policy-lane applicability/);
  assert.match(producer, /const policyPaths = new Set/);
  assert.ok(producer.includes('"/pulls/" + prNumber +'), "applicability must use the PR changed-files API");
  assert.match(producer, /if: steps\.applicability\.outputs\.applicable == 'true'/);
  assert.match(verifier, /needs\.candidate-admission-policy-tap\.outputs\.applicable == 'true'/);
  assert.match(verifier, /PRODUCER_RESULT: \$\{\{ needs\.candidate-admission-policy-tap\.result \}\}/);
  assert.match(verifier, /test "\$PRODUCER_RESULT" = success/);
  assert.doesNotMatch(ci, /name: Trusted admission policy regression — GitHub-hosted/);
});

test("pre-bootstrap Factory candidates skip the new policy lane without hiding applicable missing tests", () => {
  const oldFactoryCandidate = resolveCandidateAdmissionPolicyApplicability({
    changedFiles: [
      "lib/agent-factory-local-adapter.mjs",
      "lib/agent-factory-local-queue.mjs",
      "tests/agent-factory-local-queue.test.mjs",
    ],
    candidateTestExists: false,
  });
  assert.deepEqual(oldFactoryCandidate, {
    applicable: false,
    touches_policy: false,
    candidate_test_present: false,
  });

  assert.throws(() => resolveCandidateAdmissionPolicyApplicability({
    changedFiles: [
      "scripts/pr-acceptance-policy.cjs",
      "tests/pr-acceptance-policy.test.mjs",
    ],
    candidateTestExists: false,
  }), /omits its required regression test/,
  "a candidate changing protected acceptance policy must contain the bootstrap regression test");

  assert.throws(() => resolveCandidateAdmissionPolicyApplicability({
    changedFiles: [".github/workflows/ci.yml"],
    candidateTestExists: false,
  }), /omits its required regression test/,
  "a candidate changing the admission CI policy must fail closed when its required test is absent");

  assert.deepEqual(resolveCandidateAdmissionPolicyApplicability({
    changedFiles: [
      ".github/workflows/ci.yml",
      ".github/workflows/factory-candidate-admission.yml",
      "tests/factory-candidate-admission-policy.test.mjs",
      "scripts/factory-candidate-policy-applicability.mjs",
    ],
    candidateTestExists: true,
  }), {
    applicable: true,
    touches_policy: true,
    candidate_test_present: true,
  });
});

test("trusted admission explicitly disables automatic package-manager caching", () => {
  const setup = workflow.split("      - name: Set up Node.js\n")[1]?.split("\n      - name:")[0] ?? "";
  assert.match(setup, /^        uses: actions\/setup-node@v5$/m);
  assert.match(setup, /^          package-manager-cache: false$/m);
  assert.doesNotMatch(setup, /^          cache:/m);
});

// Worker scratch inputs and Adapter imports also affect admission.
test("transitive Worker and Adapter validation inputs trigger trusted admission", () => {
  const pathFilter = workflow.split("    paths:\n")[1]?.split("\n\npermissions:")[0] ?? "";
  const entries = pathFilter.split("\n").map((entry) => entry.trim());
  for (const path of [
    "lib/agent-plan-validation.mjs",
    "lib/agent-neural-decision.mjs",
    "lib/agent-patch-validation.mjs",
    "lib/agent-path-safety.mjs",
    "lib/agent-factory-policy.mjs",
    "lib/agent-write-policy.mjs",
    "lib/agent-generated-test-contract.mjs",
    "lib/agent-factory-issue-intake-reservation.mjs",
    "lib/ollama-patch-batches.mjs",
    "lib/ollama-generate-stream.mjs"
  ]) {
    assert.ok(entries.includes("- " + path), "missing transitive admission input: " + path);
  }
});


test("trusted admission fails closed when a required Factory source file is absent", () => {
  const syntaxStep = workflow.split("name: Verify Factory source syntax")[1]?.split("name: Run Windows Factory regression")[0] ?? "";
  assert.match(syntaxStep, /if\s*\(\s*-not\s+\(Test-Path -LiteralPath \$path -PathType Leaf\)\s*\)/);
  assert.match(syntaxStep, /throw "Required Factory source file is missing: \$path"/);
  assert.doesNotMatch(syntaxStep, /if\s*\(Test-Path \$path\)\s*\{/);
});


test("OIDC admission is candidate-scoped and fails closed when a changed contract is incomplete", () => {
  const scopeStep = workflow.split("name: Resolve OIDC validation scope")[1]?.split("name: Verify Factory source syntax")[0] ?? "";
  const syntaxStep = workflow.split("name: Verify Factory source syntax")[1]?.split("name: Run Windows Factory regression")[0] ?? "";
  const testStep = workflow.split("name: Run Windows Factory regression and scoped OIDC authorization tests")[1]?.split("name: Exercise desktop supervisor harness")[0] ?? "";

  assert.ok(scopeStep, "OIDC scope must be resolved before validation");
  assert.match(scopeStep, /compare\/\$\(\$env:EXPECTED_BASE\)\.\.\.\$\(\$env:EXPECTED_HEAD\)/);
  assert.doesNotMatch(scopeStep, /pulls\/\$env:PR_NUMBER\/files/);
  assert.match(scopeStep, /EXPECTED_BASE: \$\{\{ github.event.pull_request.base.sha \}\}/);
  assert.match(scopeStep, /EXPECTED_HEAD: \$\{\{ github.event.pull_request.head.sha \}\}/);
  assert.match(scopeStep, /\$pr.changed_files -gt 300/);
  assert.match(scopeStep, /\$changedFiles.Count -ne \$pr.changed_files/);
  assert.match(scopeStep, /\$lastPage.commits\[-1\].sha -cne \$env:EXPECTED_HEAD/);
  assert.match(scopeStep, /previous_filename/);
  assert.match(scopeStep, /\$comparison.base_commit.sha -cne \$env:EXPECTED_BASE/);
  assert.match(scopeStep, /GH_TOKEN/);
  assert.match(scopeStep, /lib\/agent-factory-coordinator-oidc-identity\.mjs/);
  assert.match(scopeStep, /tests\/agent-factory-coordinator-oidc-identity\.test\.mjs/);
  assert.match(scopeStep, /if \(\(\$oidcChanged -or \$baseSourceExists -or \$baseTestExists\) -and \(-not \$sourceExists -or -not \$testExists\)\)/);
  assert.match(scopeStep, /Join-Path \$env:GITHUB_WORKSPACE \$oidcSource/);
  assert.match(scopeStep, /Join-Path \$env:GITHUB_WORKSPACE \$oidcTest/);
  assert.match(scopeStep, /if \(\$sourceExists -xor \$testExists\)/);
  assert.match(scopeStep, /FACTORY_OIDC_VALIDATION=\$scope/);

  assert.match(syntaxStep, /if \(\$env:FACTORY_OIDC_VALIDATION -eq "present"\)/);
  assert.match(syntaxStep, /node --check \$oidcPath/);
  assert.doesNotMatch(syntaxStep, /"lib\/agent-factory-coordinator-oidc-identity\.mjs"\s*,/);

  assert.match(testStep, /if \(\$env:FACTORY_OIDC_VALIDATION -eq "present"\)/);
  assert.match(testStep, /\$testPaths \+= "tests\/agent-factory-coordinator-oidc-identity\.test\.mjs"/);
  assert.match(testStep, /OIDC_VALIDATION=NOT_PRESENT_UNCHANGED/);
  assert.doesNotMatch(testStep, /node --test[^\n]*tests\/agent-factory-coordinator-oidc-identity\.test\.mjs/);
});


test("candidate policy TAP verification is isolated and fails closed", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const producer = ci.split("\n  candidate-admission-policy-tap:\n")[1]?.split("\n  candidate-admission-policy-regression:\n")[0] ?? "";
  const verifier = ci.split("\n  candidate-admission-policy-regression:\n")[1] ?? "";
  assert.ok(producer && verifier, "candidate TAP producer and verifier must be separate jobs");
  assert.ok(producer.includes("ref: ${{ github.event.pull_request.head.sha }}"));
  assert.ok(producer.includes("node --test --test-reporter=tap tests/factory-candidate-admission-policy.test.mjs"));
  assert.ok(!producer.includes("parseStrictTapSummary") && !producer.includes("Checkout trusted base TAP verifier"));
  assert.ok(verifier.includes("needs: [resolve-candidate, candidate-admission-policy-tap]"));
  assert.ok(verifier.includes("always() &&") && verifier.includes('test "$PRODUCER_RESULT" = success'));
  assert.ok(verifier.includes("ref: ${{ github.event.pull_request.base.sha }}"));
  assert.ok(!verifier.includes("github.event.pull_request.head.sha") && !verifier.includes("factory-candidate-admission-policy.test.mjs"));
  assert.ok(verifier.includes("git hash-object lib/agent-factory-local-sandbox.mjs") && verifier.includes("git rev-parse HEAD"));
  assert.match(producer, /artifact_name: .*steps\.upload-tap\.outputs\.artifact-id.*steps\.tap-name\.outputs\.name/);
  assert.ok(producer.includes("name: ${{ steps.tap-name.outputs.name }}"));
  assert.ok(verifier.includes("name: ${{ needs.candidate-admission-policy-tap.outputs.artifact_name }}"));
  assert.doesNotMatch(verifier, /github\.run_attempt/);
  assert.ok(producer.includes("actions/upload-artifact@v4") && verifier.includes("actions/download-artifact@v4"));
  assert.ok(verifier.includes("parseStrictTapSummary") && verifier.includes("if (!result.valid) process.exit(1)"));
  for (const job of [producer, verifier]) {
    assert.ok(job.includes("runs-on: ubuntu-latest") && job.includes("persist-credentials: false") && job.includes("package-manager-cache: false"));
    assert.doesNotMatch(job, /continue-on-error: true|id-token: write|contents: write/);
  }
});

test("candidate policy verifier fails closed on producer failure or missing applicability", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const job = ci.split("\n  candidate-admission-policy-regression:\n")[1] ?? "";
  const condition = job.split("\n    runs-on:")[0] ?? "";
  assert.ok(!condition.includes("outputs.applicable"), "producer failure must not skip the verifier job");
  assert.ok(job.includes("PRODUCER_RESULT:"));
  assert.ok(job.includes("needs.candidate-admission-policy-tap.result"));
  assert.ok(job.includes("APPLICABLE:"));
  assert.ok(job.includes("needs.candidate-admission-policy-tap.outputs.applicable"));
  assert.ok(job.includes('test "$PRODUCER_RESULT" = success'));
  assert.ok(job.includes('case "$APPLICABLE" in'));
  assert.ok(job.includes('true) test -n "$ARTIFACT_NAME"'));
  assert.ok(job.includes("false) ;;"));
  assert.ok(job.includes("Record non-applicable candidate policy lane"));
  const guardedSteps = [
    "Checkout trusted base TAP verifier",
    "Set up Node.js",
    "Verify immutable trusted parser",
    "Verify trusted TAP parser fixtures",
    "Download candidate admission policy TAP",
    "Verify candidate-controlled TAP in isolated job",
  ];
  for (const name of guardedSteps) {
    const step = job.split("- name: " + name + "\n")[1]?.split("\n      - name:")[0] ?? "";
    assert.ok(step.includes("if: needs.candidate-admission-policy-tap.outputs.applicable == 'true'"),
      name + " must run only when the producer explicitly reports applicable=true");
  }
});

test("Windows TAP evidence is persisted as UTF-8 and artifacts survive a failing test process", () => {
  const step = workflow.split("name: Run Windows Factory regression and scoped OIDC authorization tests")[1]?.split("name: Validate Windows TAP report with trusted base parser")[0] ?? "";
  assert.match(step, /\$tapLines = @\(node --experimental-strip-types --experimental-transform-types --test --test-reporter=tap @testPaths\)\n\s+\$testExitCode = \$LASTEXITCODE\n\s+\[System\.IO\.File\]::WriteAllLines\(\$tapPath, \[string\[\]\]\$tapLines, \[System\.Text\.UTF8Encoding\]::new\(\$false\)\)/);
  assert.ok(step.indexOf("FACTORY_ADMISSION_TAP_DIAGNOSTICS status=not_completed") >= 0 &&
    step.indexOf("FACTORY_ADMISSION_TAP_DIAGNOSTICS status=not_completed") < step.indexOf("$tapLines = @("),
    "a crash leaves a diagnostic summary distinct from trusted TAP evidence");
  assert.doesNotMatch(step, /node --test[^\n]*>\s*\$tapPath/);
  assert.ok(step.includes("'^# (tests|pass|fail|cancelled|skipped|todo) ([0-9]{1,7})$'"));
  assert.match(step, /FACTORY_ADMISSION_TAP_DIAGNOSTICS exit_code=/);
  const nameStep = workflow.split("name: Name candidate TAP report")[1]?.split("name: Upload candidate TAP report")[0] ?? "";
  const uploadStep = workflow.split("name: Upload candidate TAP report")[1]?.split("name: Upload candidate admission failure summary")[0] ?? "";
  const failureUpload = workflow.split("name: Upload candidate admission failure summary")[1]?.split("name: Exercise desktop supervisor harness")[0] ?? "";
  assert.match(nameStep, /if: steps\.run-windows-factory-tests\.outcome == 'success'/);
  assert.match(uploadStep, /if: steps\.run-windows-factory-tests\.outcome == 'success'/);
  assert.doesNotMatch(uploadStep, /always\(\)|failure\(\)/);
  assert.match(failureUpload, /if: failure\(\).*diagnostics_generated == 'true'/);
  assert.match(failureUpload, /factory-admission-diagnostics\.txt/);
  assert.doesNotMatch(failureUpload, /factory-admission-tests\.tap/);
  assert.doesNotMatch(step, /FACTORY_ADMISSION_TAP_BEGIN|Write-Host\s+(?:\$_|\$tapLines?)\b/);
});

test("Windows TAP verification avoids native argument quoting", () => {
  assert.doesNotMatch(workflow, /node --input-type=module -e /);
  assert.equal([...workflow.matchAll(/\$tapVerifierSource \| node --input-type=module -\s*$/gm)].length, 2);
  assert.match(workflow, /readFileSync\(process\.env\.TAP_REPORT_PATH, "utf8"\)/);
});


test("candidate tampering cannot modify the verifier or its parser in a fresh trusted job", () => {
  const verifierJob = workflow.split("  windows-trusted-tap-verification:\n")[1] ?? "";
  assert.ok(verifierJob, "trusted TAP verification must run as a separate job");
  assert.match(workflow, /name: Upload candidate TAP report/);
  assert.match(verifierJob, /needs: windows-candidate-admission/);
  assert.match(verifierJob, /runs-on: windows-latest/);
  assert.match(verifierJob, /uses: actions\/setup-node@v5/);
  assert.match(verifierJob, /node-version: "22\.13\.0"/);
  assert.match(verifierJob, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(verifierJob, /actions\/download-artifact@v4/);
  assert.match(verifierJob, /parseStrictTapSummary/);
  assert.match(verifierJob, /git hash-object/);
  assert.doesNotMatch(
    workflow.split("  windows-candidate-admission:\n")[1]?.split("  windows-trusted-tap-verification:\n")[0] ?? "",
    /Validate Windows TAP report with trusted base parser/,
  );
});


test("changing the applicability helper itself requires the candidate regression test", () => {
  assert.throws(() => resolveCandidateAdmissionPolicyApplicability({
    changedFiles: ["scripts/factory-candidate-policy-applicability.mjs"],
    candidateTestExists: false,
  }), /omits its required regression test/);
});

test("CI resolves applicability against stable event PR identity without importing candidate helper", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const producer = ci.split("\n  candidate-admission-policy-tap:\n")[1]?.split("\n  candidate-admission-policy-regression:\n")[0] ?? "";
  assert.ok(producer, "candidate policy TAP producer must exist");
  assert.match(producer, /EXPECTED_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(producer, /EXPECTED_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(producer, /await readIdentity\(\);[\s\S]*await readIdentity\(\);/);
  assert.match(producer, /pr\.base\?\.sha !== baseSha \|\| pr\.head\?\.sha !== headSha/);
  assert.match(producer, /\/pulls\/" \+ prNumber \+ "\/files\?per_page=100&page="/);
  assert.match(producer, /previous_filename/);
  assert.doesNotMatch(producer, /import\s+\{\s*resolveCandidateAdmissionPolicyApplicability\s*\}/);
  assert.match(producer, /scripts\/factory-candidate-policy-applicability\.mjs/);
});


test("CI candidate applicability fails closed on incomplete changed-file metadata", async () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const producer = ci.slice(ci.indexOf("  candidate-admission-policy-tap:"));
  const match = producer.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n\s*NODE\n/);
  assert.ok(match, "candidate applicability script missing");
  const script = match[1].replace(/^\s*import \{ appendFileSync, existsSync \} from "node:fs";\s*/, "");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const evaluate = new AsyncFunction("process", "fetch", "appendFileSync", "existsSync", "console", script);
  const fixtures = [
  [
    "complete unrelated",
    1,
    1,
    [
      {
        "filename": "docs/a.md",
        "status": "modified"
      }
    ],
    true,
    false
  ],
  [
    "complete policy",
    1,
    1,
    [
      {
        "filename": ".github/workflows/ci.yml",
        "status": "modified"
      }
    ],
    true,
    true
  ],
  [
    "truncated",
    2,
    2,
    [
      {
        "filename": "docs/a.md"
      }
    ],
    false,
    null
  ],
  [
    "duplicate",
    2,
    2,
    [
      {
        "filename": "docs/a.md"
      },
      {
        "filename": "docs/a.md"
      }
    ],
    false,
    null
  ],
  [
    "rename missing origin",
    1,
    1,
    [
      {
        "filename": "docs/a.md",
        "status": "renamed"
      }
    ],
    false,
    null
  ],
  [
    "rename from policy",
    1,
    1,
    [
      {
        "filename": "docs/a.md",
        "status": "renamed",
        "previous_filename": ".github/workflows/ci.yml"
      }
    ],
    true,
    true
  ],
  [
    "invalid filename",
    1,
    1,
    [
      {
        "filename": " "
      }
    ],
    false,
    null
  ],
  [
    "changed total",
    1,
    2,
    [
      {
        "filename": "docs/a.md"
      }
    ],
    false,
    null
  ],
  [
    "unknown total",
    null,
    null,
    [
      {
        "filename": "docs/a.md"
      }
    ],
    false,
    null
  ],
  [
    "malformed origin",
    1,
    1,
    [
      {
        "filename": "docs/a.md",
        "previous_filename": 23
      }
    ],
    false,
    null
  ],
  [
    "empty valid",
    0,
    0,
    [],
    true,
    false
  ]
];
  for (const [name, first, last, files, expected, applicable] of fixtures) {
    let reads = 0;
    let output = "";
    const env = { GH_TOKEN: "fixture", GH_REPOSITORY: "owner/repo", PR_NUMBER: "1",
      EXPECTED_BASE_SHA: "a".repeat(40), EXPECTED_HEAD_SHA: "b".repeat(40), GITHUB_OUTPUT: "fixture" };
    const fetch = async url => ({ ok: true, json: async () => url.includes("/files?") ? files : {
      base: { sha: env.EXPECTED_BASE_SHA }, head: { sha: env.EXPECTED_HEAD_SHA },
      changed_files: reads++ === 0 ? first : last
    } });
    const invoke = () => evaluate({ env }, fetch, (_, data) => { output += data; },
      () => name === "complete policy" || name === "rename from policy", { log() {} });
    if (expected) {
      await assert.doesNotReject(invoke, name);
      assert.ok(output.includes("applicable=" + applicable), name);
    } else {
      await assert.rejects(invoke, /changed-file/, name);
      assert.equal(output, "", name);
    }
  }
});

test("candidate changed-file pagination accepts exactly the 3000-file API ceiling", async () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const producer = ci.slice(ci.indexOf("  candidate-admission-policy-tap:"));
  const match = producer.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n\s*NODE\n/);
  assert.ok(match, "candidate applicability script missing");
  const script = match[1].replace(/^\s*import \{ appendFileSync, existsSync \} from "node:fs";\s*/m, "");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const evaluate = new AsyncFunction("process", "fetch", "appendFileSync", "existsSync", "console", script);
  const expectedSha = "a".repeat(40);
  const candidateSha = "b".repeat(40);
  let identityReads = 0;
  let output = "";
  const env = {
    GH_TOKEN: "fixture",
    GH_API_URL: "https://api.github.com",
    GH_REPOSITORY: "owner/repo",
    PR_NUMBER: "1",
    EXPECTED_BASE_SHA: expectedSha,
    EXPECTED_HEAD_SHA: candidateSha,
    GITHUB_OUTPUT: "fixture",
  };
  const fetch = async (url) => {
    if (url.includes("/files?")) {
      const page = Number(new URL(url).searchParams.get("page"));
      if (page >= 1 && page <= 30) {
        return { ok: true, json: async () => Array.from({ length: 100 }, (_, index) => ({
          filename: "docs/file-" + page + "-" + index + ".md",
          status: "modified",
        })) };
      }
      return { ok: true, json: async () => [] };
    }
    identityReads += 1;
    return {
      ok: true,
      json: async () => ({
        base: { sha: expectedSha },
        head: { sha: candidateSha },
        changed_files: 3000,
      }),
    };
  };
  await assert.doesNotReject(() => evaluate(
    { env },
    fetch,
    (_path, value) => { output += value; },
    () => false,
    { log() {} },
  ));
  assert.equal(identityReads, 2);
  assert.match(output, /applicable=false/);
});

test("acceptance policy consumer changes and renames require the admission policy lane", async () => {
  const { isCandidateAdmissionPolicyApplicable } = (await import("../scripts/pr-acceptance-policy.cjs")).default;
  const paths = [".github/workflows/ci.yml",".github/workflows/factory-candidate-admission.yml",".github/workflows/agent-task-preflight.yml",".github/workflows/factory-exact-head-linux-regression.yml",".github/workflows/main-merge-audit.yml","lib/agent-factory-publication-fencing.mjs","tests/factory-candidate-admission-policy.test.mjs","scripts/factory-candidate-policy-applicability.mjs","scripts/pr-acceptance-policy.cjs",".github/workflows/pr-acceptance.yml","tests/pr-acceptance-policy.test.mjs"];
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const producer = ci.slice(ci.indexOf("  candidate-admission-policy-tap:"));
  const match = producer.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n\s*NODE\n/);
  assert.ok(match, "candidate applicability script missing");
  const script = match[1].replace(/^\s*import \{ appendFileSync, existsSync \} from "node:fs";\s*/, "");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const evaluate = new AsyncFunction("process", "fetch", "appendFileSync", "existsSync", "console", script);
  for (const path of paths) {
    assert.equal(isCandidateAdmissionPolicyApplicable([path]), true, path);
    assert.equal(isCandidateAdmissionPolicyApplicable(["docs/renamed.md", path]), true, "renamed " + path);
    assert.throws(() => resolveCandidateAdmissionPolicyApplicability({ changedFiles: [path], candidateTestExists: false }), /omits its required regression test/, path);
    for (const renamed of [false, true]) {
      const files = [renamed ? { filename: "docs/renamed.md", previous_filename: path, status: "renamed" } : { filename: path, status: "modified" }];
      const env = { GH_TOKEN: "fixture", GH_REPOSITORY: "owner/repo", PR_NUMBER: "1",
        EXPECTED_BASE_SHA: "a".repeat(40), EXPECTED_HEAD_SHA: "b".repeat(40), GITHUB_OUTPUT: "fixture" };
      const fetch = async url => ({ ok: true, json: async () => url.includes("/files?") ? files : {
        base: { sha: env.EXPECTED_BASE_SHA }, head: { sha: env.EXPECTED_HEAD_SHA }, changed_files: 1
      } });
      let output = "";
      const invoke = exists => evaluate({ env }, fetch, (_, data) => { output += data; }, () => exists, { log() {} });
      await assert.rejects(() => invoke(false), /omits its required regression test/, path);
      assert.equal(output, "", path);
      await invoke(true);
      assert.match(output, /applicable=true/, path);
    }
  }
});

test("every literal Factory acceptance path triggers trusted candidate admission", () => {
  const policy = readFileSync(new URL("../scripts/pr-acceptance-policy.cjs", import.meta.url), "utf8");
  const literals = policy.match(/const FACTORY_ACCEPTANCE_EXACT_PATHS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(literals, "Factory acceptance path inventory must exist");
  const paths = [...literals[1].matchAll(/"([^"]+)"/g)].map(match => match[1]);
  assert.ok(paths.length > 0);
  const filters = (workflow.split("    paths:\n")[1]?.split("\n\npermissions:")[0] ?? "")
    .split("\n").map(line => line.trim()).filter(line => line.startsWith("- ")).map(line => line.slice(2));
  const uncovered = paths.filter(path => !filters.some(pattern => {
    const regex = pattern.split("**").map(part => part.split("*").map(segment => segment.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&")).join("[^/]*")).join(".*");
    return new RegExp("^" + regex + "$").test(path);
  }));
  assert.deepEqual(uncovered, [], "all Factory acceptance paths require a trusted admission trigger");
});

test("candidate admission rejects whitespace-only changed path metadata regardless of test presence", () => {
  for (const path of ["", " ", "\t", "\r\n"]) {
    for (const candidateTestExists of [false, true]) {
      assert.throws(() => resolveCandidateAdmissionPolicyApplicability({ changedFiles: [path], candidateTestExists }), /Changed PR paths/);
    }
  }
});

test("candidate admission preserves valid filenames containing spaces and exact policy paths", () => {
  assert.equal(resolveCandidateAdmissionPolicyApplicability({ changedFiles: ["docs/a file.md"], candidateTestExists: false }).applicable, false);
  assert.equal(resolveCandidateAdmissionPolicyApplicability({ changedFiles: [".github/workflows/ci.yml"], candidateTestExists: true }).applicable, true);
});

test("PR metadata edits do not create an admission run that shadows exact-head evidence", () => {
  const declaration = workflow.match(/^    types: \[([^\]]+)\]/m);
  assert.deepEqual(declaration?.[1].split(", "), ["opened", "synchronize", "reopened", "ready_for_review", "edited"]);
  assert.match(workflow, /factory-admission-metadata-\{0\}/);
  assert.match(workflow, /cancel-in-progress: \$\{\{ github\.event\.action != 'edited' \|\| github\.event\.changes\.base\.ref\.from != '' \}\}/);
  assert.match(workflow, /github\.event\.pull_request\.base\.ref == 'main'/);
});

test("trusted admission verifier uses the name from the successful producer upload", () => {
  const [producer, verifier] = workflow.split("\n  windows-trusted-tap-verification:\n");
  assert.match(producer, /artifact_name: .*steps\.upload-tap\.outputs\.artifact-id.*steps\.tap-name\.outputs\.name/);
  assert.match(producer, /name: \$\{\{ steps\.tap-name\.outputs\.name \}\}/);
  assert.match(verifier, /name: \$\{\{ needs\.windows-candidate-admission\.outputs\.artifact_name \}\}/);
  assert.doesNotMatch(verifier, /github\.run_attempt/);
});
