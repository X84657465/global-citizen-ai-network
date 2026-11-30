import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createLocalFactoryQueue } from "../lib/agent-factory-local-queue.mjs";
import { validateLocalFactoryTask } from "../lib/agent-factory-local-adapter.mjs";
import { validateAgentPlan } from "../lib/agent-plan-validation.mjs";
import { evaluateAgentDecision } from "../lib/agent-neural-decision.mjs";
import { validatePatchManifest } from "../lib/agent-patch-validation.mjs";
import { createTrustedAcceptanceOracle, verifyTrustedAcceptanceOracle } from "../lib/agent-factory-trusted-oracle.mjs";
import {
  createLocalFactoryPublicationTarget,
  verifyLocalFactoryPublicationTarget,
  validateLocalPublicationCheckpointShape,
} from "../lib/agent-factory-local-publication-contract.mjs";
import { publishAcceptedLocalFactoryTask } from "../lib/agent-factory-local-publisher.mjs";
import { persistFactoryPublicationCheckpoint } from "../lib/agent-factory-cross-executor-coordinator.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");

function git(root, args, options = {}) {
  const output = execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  return Buffer.isBuffer(output) ? output.toString("utf8").trim() : output.trim();
}

function tapEvidence(testFiles, count = 1) {
  return {
    exit_code: 0,
    passed_tests: count,
    test_files: [...testFiles],
    tap_summary: {
      valid: true,
      tests: count,
      pass: count,
      fail: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
    },
    stdout: "",
    stderr: "",
    duration_ms: 1,
  };
}

function createAcceptedFixture(t, { sourceEnvelope = null, taskId: suppliedTaskId = randomUUID() } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gcan-local-publisher-repo-"));
  const databaseDirectory = mkdtempSync(join(tmpdir(), "gcan-local-publisher-db-"));
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.email", "factory-publisher-test@example.invalid"]);
  git(root, ["config", "user.name", "Factory Publisher Test"]);
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(
    join(root, "tests", "oracle.test.mjs"),
    'import test from "node:test";\ntest("trusted publisher fixture", () => {});\n',
  );
  git(root, ["add", "tests/oracle.test.mjs"]);
  git(root, ["commit", "-m", "trusted Oracle fixture"]);
  const baseSha = git(root, ["rev-parse", "HEAD"]);

  const taskId = suppliedTaskId;
  const task = validateLocalFactoryTask({
    schema_version: 1,
    title: "Publish a local Factory patch",
    goal: "Create a deterministic documentation result and a generated unit test",
    allowed_paths: ["docs/local-result.md", "tests/local-result.test.mjs"],
    acceptance_criteria: ["The documentation file is added", "The generated test file is added"],
    explicit_exclusions: [],
  });
  const contract = createTrustedAcceptanceOracle({
    repositoryRoot: root,
    baseSha,
    taskId,
    oracleTestFiles: ["tests/oracle.test.mjs"],
    workerAllowedPaths: task.allowed_paths,
  });
  const target = createLocalFactoryPublicationTarget({
    taskId,
    repository: "test-owner/test-repo",
    baseBranch: "main",
    baseSha,
    contractSha256: contract.contract_sha256,
  });

  const plan = validateAgentPlan({
    schema_version: 1,
    tasks: [
      {
        id: "planner-inspect",
        title: "Inspect accepted task",
        role: "planner",
        action: "inspect",
        depends_on: [],
        allowed_paths: [...task.allowed_paths],
        acceptance_criteria: [...task.acceptance_criteria],
        max_output_bytes: 4096,
      },
      {
        id: "implementer-propose-patch",
        title: "Create result and regression test",
        role: "implementer",
        action: "propose_patch",
        depends_on: ["planner-inspect"],
        allowed_paths: [...task.allowed_paths],
        acceptance_criteria: [...task.acceptance_criteria],
        max_output_bytes: 16_384,
      },
      {
        id: "tester-validate-patch",
        title: "Validate result and regression test",
        role: "tester",
        action: "validate_patch",
        depends_on: ["implementer-propose-patch"],
        allowed_paths: [...task.allowed_paths],
        acceptance_criteria: [...task.acceptance_criteria],
        max_output_bytes: 4096,
      },
    ],
  }, task);
  const decision = evaluateAgentDecision(plan, task);
  assert.equal(decision.decision, "approve_for_sandbox_validation");

  const patchFiles = [
    {
      path: "docs/local-result.md",
      operation: "add",
      content: "# Locally accepted result\n\nPersisted by Agent Factory.\n",
    },
    {
      path: "tests/local-result.test.mjs",
      operation: "add",
      content: [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'test("local result is deterministic", () => { assert.equal("factory", "factory"); });',
        "",
      ].join("\n"),
    },
  ];
  const trackedPaths = git(root, ["ls-files", "-z"], { encoding: null })
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  const patch = validatePatchManifest({
    schema_version: 1,
    files: patchFiles,
  }, task, trackedPaths);

  const patchedFiles = patch.files.map((file) => ({
    path: file.path,
    operation: file.operation,
    bytes: Buffer.byteLength(file.content, "utf8"),
    sha256: sha(Buffer.from(file.content, "utf8")),
  }));
  const generatedEvidence = tapEvidence(["tests/local-result.test.mjs"], 1);
  const oracleEvidence = {
    valid: true,
    task_id: taskId,
    base_sha: baseSha,
    oracle_sha256: contract.oracle_sha256,
    contract_sha256: contract.contract_sha256,
    test_files: ["tests/oracle.test.mjs"],
    ...tapEvidence(["tests/oracle.test.mjs"], 2),
  };
  const result = {
    schema_version: 1,
    kind: "local-agent-task",
    outcome: "accepted",
    acceptance_status: "ACCEPTED",
    generated_code_executed: true,
    test_execution: "GENERATED_TESTS_AND_TRUSTED_ORACLE_PASSED_IN_SEPARATE_NETWORK_DISABLED_RUNS",
    trusted_oracle: verifyTrustedAcceptanceOracle({
      repositoryRoot: root,
      contract,
      taskId,
    }),
    acceptance_evidence: oracleEvidence,
    plan_artifact: {
      schema_version: 1,
      model: "publisher-test-model",
      plan: {
        schema_version: 1,
        execution_mode: "validated_plan_only",
        ai_execution_enabled: false,
        tasks: plan.tasks,
      },
      decision,
      status: "VALIDATED_PLAN",
    },
    patch_artifact: {
      schema_version: 1,
      status: "VALIDATED_PATCH",
      model: "publisher-test-model",
      patch,
    },
    scratch_evidence: {
      schema_version: 1,
      status: "SANDBOX_TESTS_PASSED",
      base_directory: "disposable-scratch",
      patched_files: patchedFiles,
      repository_files_modified: false,
      generated_code_executed: true,
      test_execution: "GENERATED_TESTS_AND_TRUSTED_ORACLE_PASSED_IN_SEPARATE_NETWORK_DISABLED_RUNS",
      sandbox_evidence: generatedEvidence,
      trusted_oracle_evidence: oracleEvidence,
    },
    persistence_contract: "SQLite ACCEPTED evidence is persisted before publication.",
  };

  const databasePath = join(databaseDirectory, "factory.sqlite");
  const queue = createLocalFactoryQueue({ databasePath, retryDelayMs: 0 });
  let queueClosed = false;
  const closeQueue = () => {
    if (queueClosed) return;
    queue.close();
    queueClosed = true;
  };
  t.after(() => {
    closeQueue();
    rmSync(root, { recursive: true, force: true });
    rmSync(databaseDirectory, { recursive: true, force: true });
  });
  const input = {
    id: taskId,
    title: task.title,
    payload: {
      schema_version: 1,
      kind: "local-agent-task",
      task_id: taskId,
      ...(sourceEnvelope ? { source_envelope: sourceEnvelope } : {}),
      task: sourceEnvelope?.kind === "github-issue-source" ? {
        ...task, mode: "preflight_only", ai_execution_enabled: false, repository: sourceEnvelope.repository,
        issue: { title: task.title, number: sourceEnvelope.issue_number, url: sourceEnvelope.canonical_url },
      } : task,
      trusted_oracle_contract: contract,
      publication_target: target,
    },
  };
  const queued = sourceEnvelope?.kind === "local-spool-source"
    ? queue.addFromSpool({ ...input, sourceEnvelope }).task
    : sourceEnvelope?.kind === "github-issue-source"
      ? queue.addFromSource({ ...input, sourceEnvelope }).task
      : queue.add(input);
  const issueOrigin = sourceEnvelope?.kind === "github-issue-source";
  if (issueOrigin) {
    // Issue-origin tasks must never run on an unfenced local claim.
    assert.equal(queue.claim("publisher-test-worker"), null);
  }
  const claim = queue.claim("publisher-test-worker", issueOrigin ? { coordinatorFencingToken: 1 } : {});
  assert.ok(claim, "publisher fixture must acquire the appropriate lease");
  assert.equal(claim.id, queued.id);
  assert.equal(queue.complete(taskId, "publisher-test-worker", claim.lease_token, result).status, "succeeded");

  return {
    root,
    databasePath,
    taskId,
    baseSha,
    task,
    contract,
    target,
    result,
    queue,
    closeQueue,
  };
}

function makeGitHubApi({ baseSha, baseBranch = "main", onCreatePull = "success", onListPulls = null }) {
  const calls = [];
  const blobs = [];
  const pulls = [];
  const baseTreeSha = "a".repeat(40);
  const candidateTreeSha = "b".repeat(40);
  const commitSha = "c".repeat(40);
  let candidateTreeResponseMetadata = { sha: candidateTreeSha, truncated: false };
  const baseFileContent = 'import test from "node:test";\ntest("trusted publisher fixture", () => {});\n';
  const gitBlobSha = (content) => createHash("sha1")
    .update("blob " + Buffer.byteLength(content, "utf8") + "\0")
    .update(content)
    .digest("hex");
  const baseTreeEntries = [{
    path: "tests/oracle.test.mjs",
    mode: "100644",
    type: "blob",
    sha: gitBlobSha(baseFileContent),
  }];
  let candidateTreeEntries = [...baseTreeEntries];
  let remoteCommitParents = [{ sha: baseSha }];
  let branchCreated = false;
  let prCreateCount = 0;
  let pullListReads = 0;

  const api = async (path, method = "GET", payload = undefined) => {
    calls.push({ path, method, payload });

    if (path === "/repos/test-owner/test-repo/branches/" + encodeURIComponent(baseBranch)) {
      return { commit: { sha: baseSha } };
    }
    if (path === "/repos/test-owner/test-repo/git/commits/" + baseSha) {
      return { sha: baseSha, tree: { sha: baseTreeSha } };
    }
    if (path === "/repos/test-owner/test-repo/git/commits/" + commitSha) {
      return { sha: commitSha, parents: remoteCommitParents, tree: { sha: candidateTreeSha } };
    }
    if (path === "/repos/test-owner/test-repo/git/trees/" + baseTreeSha + "?recursive=1") {
      return { sha: baseTreeSha, tree: [...baseTreeEntries], truncated: false };
    }
    if (path === "/repos/test-owner/test-repo/git/trees/" + candidateTreeSha + "?recursive=1") {
      return { ...candidateTreeResponseMetadata, tree: [...candidateTreeEntries] };
    }
    if (path === "/repos/test-owner/test-repo/git/blobs" && method === "POST") {
      const blobSha = gitBlobSha(payload.content);
      blobs.push({ blobSha, payload });
      return { sha: blobSha };
    }
    if (path === "/repos/test-owner/test-repo/git/trees" && method === "POST") {
      assert.equal(payload.base_tree, baseTreeSha);
      candidateTreeEntries = [
        ...baseTreeEntries.filter((entry) => !payload.tree.some((changed) => changed.path === entry.path)),
        ...payload.tree,
      ];
      return { sha: candidateTreeSha };
    }
    if (path.startsWith("/repos/test-owner/test-repo/git/ref/heads/")) {
      if (!branchCreated) {
        throw Object.assign(new Error("Reference not found"), { status: 404 });
      }
      return { object: { sha: commitSha } };
    }
    if (path === "/repos/test-owner/test-repo/git/commits" && method === "POST") {
      assert.equal(payload.tree, candidateTreeSha);
      assert.deepEqual(payload.parents, [baseSha]);
      return { sha: commitSha };
    }
    if (path === "/repos/test-owner/test-repo/git/refs" && method === "POST") {
      assert.equal(payload.sha, commitSha);
      branchCreated = true;
      return { ref: payload.ref, object: { sha: commitSha } };
    }
    if (path.startsWith("/repos/test-owner/test-repo/pulls?state=all&per_page=100&page=")) {
      pullListReads += 1;
      if (typeof onListPulls === "function") onListPulls({ readCount: pullListReads, pulls });
      return [...pulls];
    }
    if (path === "/repos/test-owner/test-repo/pulls" && method === "POST") {
      prCreateCount += 1;
      const url = "https://github.com/test-owner/test-repo/pull/777";
      const created = {
        number: 777,
        html_url: url,
        state: "open",
        draft: true,
        body: payload.body,
        base: { ref: baseBranch, repo: { full_name: "test-owner/test-repo" } },
        head: {
          ref: payload.head.split(":")[1],
          sha: commitSha,
          repo: { full_name: "test-owner/test-repo" },
        },
      };
      pulls.push(created);
      if (onCreatePull === "lost-response") {
        throw new Error("Simulated lost response after GitHub created the PR.");
      }
      return created;
    }
    throw new Error("Unexpected GitHub API request: " + method + " " + path);
  };

  return {
    api,
    calls,
    pulls,
    get prCreateCount() { return prCreateCount; },
    get blobs() { return blobs; },
    tamperRemoteCommit({ parents = remoteCommitParents, treeEntries = candidateTreeEntries } = {}) {
      remoteCommitParents = parents;
      candidateTreeEntries = treeEntries;
    },
    tamperRemoteTreeEntry(path) {
      candidateTreeEntries = candidateTreeEntries.map((entry) => entry.path === path
        ? { ...entry, sha: "f".repeat(40) }
        : entry);
    },
    tamperRemoteTreeMetadata(metadata) {
      candidateTreeResponseMetadata = metadata;
    },
  };
}

test("checkpoint-loss recovery rejects PR identity substitution between remote reads", async (t) => {
  const fixture = createAcceptedFixture(t);
  let substitute = false;
  const github = makeGitHubApi({
    baseSha: fixture.baseSha,
    onListPulls: ({ readCount, pulls }) => {
      if (substitute && readCount === 4 && pulls[0]) {
        pulls[0] = { ...pulls[0], number: 778,
          html_url: "https://github.com/test-owner/test-repo/pull/778" };
      }
    },
  });
  const first = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: () => {},
  });
  assert.equal(first.pull_request_number, 777);
  assert.equal(fixture.queue.getPublication(fixture.taskId), null);
  substitute = true;
  const before = github.calls.length;
  await assert.rejects(publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    existingPublication: null,
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  }), /PR identity changed during recovery/);
  assert.equal(github.prCreateCount, 1);
  assert.ok(github.calls.slice(before).every((call) => call.method === "GET"));
  const checkpoint = fixture.queue.getPublication(fixture.taskId);
  assert.equal(checkpoint.state, "prepared");
  assert.equal(checkpoint.pull_request_number, null);
});

test("local publisher rejects Trusted Oracle evidence-body drift between recovery reads", async (t) => {
  const fixture = createAcceptedFixture(t);
  let tamperAfterInitialPublication = false;
  const github = makeGitHubApi({
    baseSha: fixture.baseSha,
    onListPulls: ({ readCount, pulls }) => {
      if (tamperAfterInitialPublication && readCount === 4 && pulls[0]) {
        const evidenceLine = pulls[0].body.split(/\r?\n/).find((line) => line.startsWith("- Trusted Oracle contract SHA-256: "));
        assert.ok(evidenceLine, "the published PR must contain its Oracle contract evidence");
        pulls[0].body = pulls[0].body.replace(evidenceLine,
          "- Trusted Oracle contract SHA-256: " + String.fromCharCode(96) + "f".repeat(64) + String.fromCharCode(96));
      }
    },
  });
  const first = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  });
  assert.equal(first.state, "draft_pr_created");
  assert.equal(github.prCreateCount, 1);

  tamperAfterInitialPublication = true;
  const beforeRecovery = github.calls.length;
  const beforeRecoveryPublication = fixture.queue.getPublication(fixture.taskId);
  const beforeRecoveryEvents = fixture.queue.events(fixture.taskId);
  assert.equal(beforeRecoveryPublication.state, "draft_pr_created");
  await assert.rejects(publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    existingPublication: fixture.queue.getPublication(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  }), /evidence/);

  assert.equal(github.prCreateCount, 1, "evidence drift must not create a duplicate Draft PR");
  assert.ok(github.calls.slice(beforeRecovery).every((call) => call.method === "GET"),
    "evidence drift recovery must remain read-only against GitHub");
  assert.deepEqual(fixture.queue.getPublication(fixture.taskId), beforeRecoveryPublication,
    "evidence rejection must preserve the previously durable Draft PR checkpoint");
  assert.deepEqual(fixture.queue.events(fixture.taskId), beforeRecoveryEvents,
    "evidence rejection must not add publication events");
});

for (const [label, conflictingLine] of [
  ["Oracle digest", "- Trusted Oracle contract SHA-256: `" + "f".repeat(64) + "`"],
  ["candidate commit", "- Candidate commit: `" + "f".repeat(40) + "`"],
  ["task marker", "<!-- gcan-local-task:another-task -->"],
]) {
  test("local publisher rejects contradictory " + label + " on recovery", async (t) => {
    const fixture = createAcceptedFixture(t);
    const github = makeGitHubApi({ baseSha: fixture.baseSha });
    const publish = (existingPublication = null) => publishAcceptedLocalFactoryTask({
      taskRecord: fixture.queue.get(fixture.taskId),
      taskEvents: fixture.queue.events(fixture.taskId),
      existingPublication,
      repositoryRoot: fixture.root,
      api: github.api,
      persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
    });
    assert.equal((await publish()).state, "draft_pr_created");
    const checkpoint = fixture.queue.getPublication(fixture.taskId);
    const events = fixture.queue.events(fixture.taskId);
    const before = github.calls.length;
    github.pulls[0].body += "\n" + conflictingLine;
    await assert.rejects(publish(checkpoint), /evidence/);
    assert.equal(github.prCreateCount, 1);
    assert.ok(github.calls.slice(before).every((call) => call.method === "GET"));
    assert.deepEqual(fixture.queue.getPublication(fixture.taskId), checkpoint);
    assert.deepEqual(fixture.queue.events(fixture.taskId), events);
  });
}

test("local publisher does not persist terminal checkpoint for ambiguous creation response", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const api = async (path, method = "GET", payload) => {
    const response = await github.api(path, method, payload);
    if (method === "POST" && path.endsWith("/pulls")) {
      return { ...response, body: response.body + "\n- Candidate commit: `" + "f".repeat(40) + "`" };
    }
    return response;
  };
  await assert.rejects(publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  }), /evidence/);
  assert.equal(github.prCreateCount, 1);
  assert.equal(fixture.queue.getPublication(fixture.taskId).state, "branch_created");
  assert.ok(!fixture.queue.events(fixture.taskId).some((event) => event.event_type === "publication_draft_pr_created"));
});

test("published Issue-origin Draft PR preserves the V2 ai-task marker", async (t) => {
  const sourceEnvelope = {
    schema_version: 1,
    kind: "github-issue-source",
    repository: "test-owner/test-repo",
    issue_number: 42,
    canonical_url: "https://github.com/test-owner/test-repo/issues/42",
    updated_at: "2026-11-28T00:00:00Z",
    source_state_version: 3,
    stable_dedupe_key: sha("test-owner/test-repo#42"),
    issue_body_sha256: "b".repeat(64),
  };
  const fixture = createAcceptedFixture(t, {
    taskId: "github-issue-42",
    sourceEnvelope,
  });
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const result = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  });
  assert.equal(result.state, "draft_pr_created");
  assert.equal(github.pulls.length, 1);
  assert.match(github.pulls[0].body, /<!-- ai-task:42 -->/);
  assert.match(github.pulls[0].body, /<!-- gcan-local-task:github-issue-42 -->/);
});

test("a spool task needs its original intake event and publishes without a GitHub Issue marker", async (t) => {
  const sourceEnvelope = {
    schema_version: 1,
    kind: "local-spool-source",
    key: "publish-test",
    manifest_sha256: "b".repeat(64),
  };
  const fixture = createAcceptedFixture(t, { taskId: "local-spool-publish-test", sourceEnvelope });
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const taskEvents = fixture.queue.events(fixture.taskId);
  const input = {
    taskRecord: fixture.queue.get(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  };
  await assert.rejects(publishAcceptedLocalFactoryTask({
    ...input, taskEvents: taskEvents.filter((event) => event.event_type !== "task_queued_from_local_spool"),
  }), /detached from its original intake event/);
  assert.equal(github.calls.length, 0);

  const result = await publishAcceptedLocalFactoryTask({ ...input, taskEvents });
  assert.equal(result.state, "draft_pr_created");
  assert.equal(github.pulls.length, 1);
  assert.match(github.pulls[0].body, /<!-- gcan-local-task:local-spool-publish-test -->/);
  assert.doesNotMatch(github.pulls[0].body, /<!-- ai-task:/);
});

test("publisher recovers a canonical Draft without a local checkpoint but rejects a foreign head repository", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const input = {
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  };
  const published = await publishAcceptedLocalFactoryTask(input);
  assert.equal(published.state, "draft_pr_created");

  // The remote PR body and deterministic branch are the recovery record when
  // every local publication checkpoint is unavailable.
  const recovered = await publishAcceptedLocalFactoryTask({
    ...input,
    existingPublication: null,
    persistPublication: null,
  });
  assert.equal(recovered.state, "draft_pr_created");
  assert.equal(recovered.commit_sha, published.commit_sha);
  assert.equal(recovered.pull_request_number, published.pull_request_number);
  assert.equal(github.prCreateCount, 1);

  // Recovery must still fail closed when the remote head repository is not canonical.
  github.pulls[0].head.repo.full_name = "foreign-owner/test-repo";
  await assert.rejects(publishAcceptedLocalFactoryTask({
    ...input, existingPublication: fixture.queue.getPublication(fixture.taskId),
  }), /persisted commit, canonical repository branches, or immutable publication evidence/);
  assert.equal(github.prCreateCount, 1);
});

test("accepted local task is published as one deterministic Draft PR and recovered after SQLite restart", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({
    baseSha: fixture.baseSha,
    onCreatePull: "lost-response",
  });

  const first = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  });

  assert.equal(first.state, "draft_pr_created");
  assert.equal(first.task_id, fixture.taskId);
  assert.equal(first.base_sha, fixture.baseSha);
  assert.equal(first.pull_request_number, 777);
  assert.equal(first.automatic_merge, false);
  assert.equal(first.production_deployment, false);
  assert.equal(github.prCreateCount, 1);
  assert.equal(github.pulls.length, 1);
  assert.deepEqual(
    github.calls.filter((call) => call.path === "/repos/test-owner/test-repo/git/blobs").map((call) => call.method),
    ["POST", "POST"],
  );

  const publication = fixture.queue.getPublication(fixture.taskId);
  assert.equal(publication.state, "draft_pr_created");
  assert.equal(publication.commit_sha, "c".repeat(40));
  assert.equal(publication.pull_request_url, "https://github.com/test-owner/test-repo/pull/777");
  assert.deepEqual(fixture.queue.events(fixture.taskId).slice(-3).map((event) => event.event_type), [
    "publication_prepared",
    "publication_branch_created",
    "publication_draft_pr_created",
  ]);

  fixture.closeQueue();
  const reopened = createLocalFactoryQueue({ databasePath: fixture.databasePath });
  try {
    const task = reopened.get(fixture.taskId);
    const restoredPublication = reopened.getPublication(fixture.taskId);
    assert.equal(task.status, "succeeded");
    assert.equal(task.result.acceptance_status, "ACCEPTED");
    assert.equal(restoredPublication.state, "draft_pr_created");
    assert.equal(restoredPublication.commit_sha, "c".repeat(40));
    assert.equal(restoredPublication.pull_request_number, 777);

    const replay = await publishAcceptedLocalFactoryTask({
      taskRecord: task,
      taskEvents: reopened.events(fixture.taskId),
      existingPublication: restoredPublication,
      repositoryRoot: fixture.root,
      api: github.api,
      persistPublication: (record) => reopened.recordPublication(fixture.taskId, record),
    });
    assert.equal(replay.state, "draft_pr_created");
    assert.equal(replay.commit_sha, "c".repeat(40));
    assert.equal(github.prCreateCount, 1, "recovery must not create a duplicate Draft PR");
    assert.equal(github.pulls.length, 1);
    assert.equal(reopened.getPublication(fixture.taskId).state, "draft_pr_created");
  } finally {
    reopened.close();
    // The fixture cleanup closes/removes the original resources after this test.
  }
});

test("durable branch checkpoint is recovered without recreating Git objects", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const args = {
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
  };
  await assert.rejects(publishAcceptedLocalFactoryTask({
    ...args,
    api: async (path, method = "GET", payload) => {
      if (path.endsWith("/pulls") && method === "POST") throw new Error("simulated interruption before PR creation");
      return github.api(path, method, payload);
    },
  }), /simulated interruption before PR creation/);
  const checkpoint = fixture.queue.getPublication(fixture.taskId);
  assert.equal(checkpoint.state, "branch_created");
  assert.equal(checkpoint.commit_sha, "c".repeat(40));
  for (const scenario of ["missing", "substituted"]) {
    const writes = [];
    await assert.rejects(publishAcceptedLocalFactoryTask({
      ...args,
      existingPublication: checkpoint,
      api: async (path, method = "GET", payload) => {
        if (method !== "GET") writes.push(path);
        if (path.includes("/git/ref/heads/")) {
          if (scenario === "missing") throw Object.assign(new Error("Reference not found"), { status: 404 });
          return { object: { sha: "d".repeat(40) } };
        }
        return github.api(path, method, payload);
      },
    }), /Reference not found|Remote branch differs from the durable branch checkpoint/);
    assert.deepEqual(writes, []);
    assert.equal(fixture.queue.getPublication(fixture.taskId).commit_sha, checkpoint.commit_sha);
  }
  const start = github.calls.length;
  const replay = await publishAcceptedLocalFactoryTask({ ...args, existingPublication: checkpoint, api: github.api });
  assert.equal(replay.commit_sha, checkpoint.commit_sha);
  assert.equal(replay.state, "draft_pr_created");
  assert.deepEqual(github.calls.slice(start).filter((call) => call.method === "POST").map((call) => call.path),
    ["/repos/test-owner/test-repo/pulls"]);
});

test("local publisher refuses a base SHA that differs from the intake checkout before any GitHub write", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: "d".repeat(40) });
  await assert.rejects(
    publishAcceptedLocalFactoryTask({
      taskRecord: fixture.queue.get(fixture.taskId),
      taskEvents: fixture.queue.events(fixture.taskId),
      repositoryRoot: fixture.root,
      api: github.api,
      persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
    }),
    /Remote base branch advanced since task intake/,
  );
  assert.equal(github.calls.filter((call) => call.method === "POST").length, 0);
  assert.equal(fixture.queue.getPublication(fixture.taskId).state, "prepared");
});

test("local publisher refuses a dirty checkout before any GitHub write", async (t) => {
  const fixture = createAcceptedFixture(t);
  writeFileSync(join(fixture.root, "unrelated-local-change.txt"), "must not be published\\n");
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  await assert.rejects(
    publishAcceptedLocalFactoryTask({
      taskRecord: fixture.queue.get(fixture.taskId),
      taskEvents: fixture.queue.events(fixture.taskId),
      repositoryRoot: fixture.root,
      api: github.api,
      persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
    }),
    /checkout is dirty/,
  );
  assert.equal(github.calls.filter((call) => call.method === "POST").length, 0);
  assert.equal(fixture.queue.getPublication(fixture.taskId), null);
});

test("local publisher dry-run verifies accepted evidence without API or SQLite writes", async (t) => {
  const fixture = createAcceptedFixture(t);
  let apiCalls = 0;
  let persistenceCalls = 0;
  const result = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: async () => { apiCalls += 1; throw new Error("dry-run must not call the GitHub API"); },
    dryRun: true,
    persistPublication: () => { persistenceCalls += 1; },
  });
  assert.equal(result.state, "dry_run");
  assert.equal(result.no_remote_writes, true);
  assert.equal(apiCalls, 0);
  assert.equal(persistenceCalls, 0);
  assert.equal(fixture.queue.getPublication(fixture.taskId), null);
});

test("a remote Draft PR survives checkpoint loss, main advancement and SQLite restart without GitHub writes", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const input = {
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => {
      if (record.state === "draft_pr_created") throw new Error("injected crash before final SQLite checkpoint");
      return fixture.queue.recordPublication(fixture.taskId, record);
    },
  };
  await assert.rejects(publishAcceptedLocalFactoryTask(input), /injected crash/);
  assert.equal(github.prCreateCount, 1);
  assert.equal(fixture.queue.getPublication(fixture.taskId).state, "branch_created");
  fixture.closeQueue();
  const reopened = createLocalFactoryQueue({ databasePath: fixture.databasePath });
  try {
    const writes = [];
    const advancedApi = async (path, method = "GET", payload = undefined) => {
      if (method !== "GET") {
        writes.push(path);
        throw new Error("recovery must not mutate GitHub");
      }
      if (path === "/repos/test-owner/test-repo/branches/main") {
        return { commit: { sha: "e".repeat(40) } };
      }
      return github.api(path, method, payload);
    };
    const replayInput = {
      taskRecord: reopened.get(fixture.taskId),
      taskEvents: reopened.events(fixture.taskId),
      repositoryRoot: fixture.root,
      existingPublication: reopened.getPublication(fixture.taskId),
      api: advancedApi,
      persistPublication: (record) => reopened.recordPublication(fixture.taskId, record),
    };
    await assert.rejects(publishAcceptedLocalFactoryTask({
      ...replayInput, assertPublicationLease: async () => false,
    }), /lease is no longer current/);
    assert.equal(reopened.getPublication(fixture.taskId).state, "branch_created");
    const originalUrl = github.pulls[0].html_url;
    github.pulls[0].html_url = "https://github.com/other/repo/pull/777";
    await assert.rejects(publishAcceptedLocalFactoryTask(replayInput), /exact open Draft PR handoff/);
    github.pulls[0].html_url = originalUrl;
    const replay = await publishAcceptedLocalFactoryTask({
      ...replayInput, assertPublicationLease: async () => true,
    });
    assert.equal(replay.pull_request_number, 777);
    assert.equal(reopened.getPublication(fixture.taskId).state, "draft_pr_created");
    assert.equal(github.prCreateCount, 1);
    assert.deepEqual(writes, []);
  } finally {
    reopened.close();
  }
});

test("local publisher reconciles an existing task PR from an advanced and dirty checkout", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const input = {
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (record) => {
      if (record.state === "draft_pr_created") throw new Error("injected crash before final SQLite checkpoint");
      return fixture.queue.recordPublication(fixture.taskId, record);
    },
  };
  await assert.rejects(publishAcceptedLocalFactoryTask(input), /injected crash/);
  assert.equal(github.prCreateCount, 1);
  assert.equal(fixture.queue.getPublication(fixture.taskId).state, "branch_created");
  fixture.closeQueue();

  const reopened = createLocalFactoryQueue({ databasePath: fixture.databasePath });
  try {
    mkdirSync(join(fixture.root, "docs"), { recursive: true });
    writeFileSync(join(fixture.root, "docs", "advanced-main.md"), "local main advanced after remote publication\\n");
    git(fixture.root, ["add", "docs/advanced-main.md"]);
    git(fixture.root, ["commit", "-m", "advance local main after remote publication"]);
    writeFileSync(join(fixture.root, "unrelated-local-change.txt"), "uncommitted local work\\n");

    const writes = [];
    const advancedApi = async (path, method = "GET", payload = undefined) => {
      if (method !== "GET") {
        writes.push(path);
        throw new Error("recovery must not mutate GitHub");
      }
      if (path === "/repos/test-owner/test-repo/branches/main") {
        return { commit: { sha: "e".repeat(40) } };
      }
      return github.api(path, method, payload);
    };
    const replay = await publishAcceptedLocalFactoryTask({
      taskRecord: reopened.get(fixture.taskId),
      taskEvents: reopened.events(fixture.taskId),
      repositoryRoot: fixture.root,
      existingPublication: reopened.getPublication(fixture.taskId),
      api: advancedApi,
      persistPublication: (record) => reopened.recordPublication(fixture.taskId, record),
      assertPublicationLease: async () => true,
    });
    assert.equal(replay.pull_request_number, 777);
    assert.equal(reopened.getPublication(fixture.taskId).state, "draft_pr_created");
    assert.equal(github.prCreateCount, 1);
    assert.deepEqual(writes, []);
  } finally {
    reopened.close();
  }
});


test("checkpoint-loss recovery rejects a remote candidate with a substituted parent", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: () => {},
  });
  assert.equal(github.prCreateCount, 1);
  github.tamperRemoteCommit({ parents: [{ sha: "f".repeat(40) }] });

  const beforeRecovery = github.calls.length;
  let recoveryCheckpointWrites = 0;
  await assert.rejects(publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    existingPublication: null,
    api: github.api,
    persistPublication: () => { recoveryCheckpointWrites += 1; },
  }), /exact accepted base as its sole parent/);
  assert.equal(github.prCreateCount, 1, "recovery must not create a replacement PR");
  assert.equal(recoveryCheckpointWrites, 0);
  assert.ok(github.calls.slice(beforeRecovery).every(call => call.method === "GET"));
});

test("checkpoint-loss recovery rejects a remote candidate tree with substituted file contents", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: () => {},
  });
  assert.equal(github.prCreateCount, 1);
  github.tamperRemoteTreeEntry("docs/local-result.md");

  const beforeRecovery = github.calls.length;
  let recoveryCheckpointWrites = 0;
  await assert.rejects(publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    existingPublication: null,
    api: github.api,
    persistPublication: () => { recoveryCheckpointWrites += 1; },
  }), /does not match the exact accepted patch contents/);
  assert.equal(github.prCreateCount, 1, "recovery must not create a replacement PR");
  assert.equal(recoveryCheckpointWrites, 0);
  assert.ok(github.calls.slice(beforeRecovery).every(call => call.method === "GET"));
});

test("checkpoint-loss recovery rejects missing, mismatched, or truncated remote tree identity", async (t) => {
  const invalidMetadata = [
    { name: "mismatched tree SHA", value: { sha: "d".repeat(40), truncated: false } },
    { name: "missing tree SHA", value: { truncated: false } },
    { name: "truncated tree", value: { sha: "b".repeat(40), truncated: true } },
    { name: "missing truncated flag", value: { sha: "b".repeat(40) } },
  ];

  for (const scenario of invalidMetadata) {
    await t.test(scenario.name, async (t) => {
      const fixture = createAcceptedFixture(t);
      const github = makeGitHubApi({ baseSha: fixture.baseSha });
      await publishAcceptedLocalFactoryTask({
        taskRecord: fixture.queue.get(fixture.taskId),
        taskEvents: fixture.queue.events(fixture.taskId),
        repositoryRoot: fixture.root,
        api: github.api,
        persistPublication: () => {},
      });
      assert.equal(github.prCreateCount, 1);
      github.tamperRemoteTreeMetadata(scenario.value);

      const beforeRecovery = github.calls.length;
      let recoveryCheckpointWrites = 0;
      await assert.rejects(publishAcceptedLocalFactoryTask({
        taskRecord: fixture.queue.get(fixture.taskId),
        taskEvents: fixture.queue.events(fixture.taskId),
        repositoryRoot: fixture.root,
        existingPublication: null,
        api: github.api,
        persistPublication: () => { recoveryCheckpointWrites += 1; },
      }), /tree is truncated or unavailable/);
      assert.equal(github.prCreateCount, 1, "invalid recovery must not create a replacement PR");
      assert.equal(recoveryCheckpointWrites, 0);
      assert.ok(github.calls.slice(beforeRecovery).every(call => call.method === "GET"));
    });
  }
});

test("local publisher recovers a marked remote Draft after every SQLite publication checkpoint was lost", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const first = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    // Simulate the remote Draft succeeding while every local publication
    // checkpoint write is lost before SQLite can persist it.
    persistPublication: () => {},
  });
  assert.equal(first.state, "draft_pr_created");
  assert.equal(github.prCreateCount, 1);
  assert.equal(fixture.queue.getPublication(fixture.taskId), null);
  fixture.closeQueue();

  const reopened = createLocalFactoryQueue({ databasePath: fixture.databasePath });
  try {
    mkdirSync(join(fixture.root, "docs"), { recursive: true });
    writeFileSync(join(fixture.root, "docs", "advanced-main.md"), "main advanced after remote publication\n");
    git(fixture.root, ["add", "docs/advanced-main.md"]);
    git(fixture.root, ["commit", "-m", "advance local main after remote publication"]);
    writeFileSync(join(fixture.root, "unrelated-local-change.txt"), "uncommitted local work\n");

    const writes = [];
    const advancedApi = async (path, method = "GET", payload = undefined) => {
      if (method !== "GET") {
        writes.push(path);
        throw new Error("recovery must not mutate GitHub");
      }
      if (path === "/repos/test-owner/test-repo/branches/main") {
        return { commit: { sha: "e".repeat(40) } };
      }
      return github.api(path, method, payload);
    };
    const replay = await publishAcceptedLocalFactoryTask({
      taskRecord: reopened.get(fixture.taskId),
      taskEvents: reopened.events(fixture.taskId),
      repositoryRoot: fixture.root,
      // Deliberately no SQLite publication record: recover from the exact
      // task marker, canonical deterministic branch and immutable PR body.
      existingPublication: null,
      api: advancedApi,
      persistPublication: (record) => reopened.recordPublication(fixture.taskId, record),
      assertPublicationLease: async () => true,
    });
    assert.equal(replay.state, "draft_pr_created");
    assert.equal(replay.commit_sha, first.commit_sha);
    assert.equal(replay.pull_request_number, first.pull_request_number);
    assert.equal(reopened.getPublication(fixture.taskId).state, "draft_pr_created");
    assert.equal(github.prCreateCount, 1, "checkpoint-loss recovery must not create a duplicate Draft PR");
    assert.deepEqual(writes, [], "recovery must be read-only against GitHub");
  } finally {
    reopened.close();
  }
});

test("published coordinator intent with a missing remote PR cannot recreate GitHub objects", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  let sqliteWrites = 0;
  await assert.rejects(publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    persistPublication: (value, context) => persistFactoryPublicationCheckpoint({
      queue: { recordPublication: () => { sqliteWrites += 1; } },
      coordinator: { reservePublication: async () => ({
        reserved: true, status: "published", replayed: true,
      }) },
      lease: { fencing_token: 7 }, taskId: fixture.taskId, value,
      remotePullPresent: context.remotePullPresent,
    }),
  }), /Published coordinator intent has no matching remote PR/);
  assert.equal(sqliteWrites, 0);
  assert.equal(github.prCreateCount, 0);
  assert.ok(github.calls.every(call => call.method === "GET"));
});

test("reconciled coordinator intent rehydrates SQLite only after exact remote Draft verification", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const first = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: github.api,
    // The remote Draft succeeds while every local publication checkpoint is lost.
    persistPublication: () => {},
  });
  assert.equal(first.state, "draft_pr_created");
  assert.equal(github.prCreateCount, 1);
  assert.equal(fixture.queue.getPublication(fixture.taskId), null);

  const beforeRecovery = github.calls.length;
  const coordinatorStatuses = [];
  let reservationCalls = 0;
  const coordinator = {
    async reservePublication(_lease, key, hash, payload) {
      reservationCalls += 1;
      assert.equal(key, payload.idempotency_key);
      assert.match(hash, /^[a-f0-9]{64}$/);
      assert.equal(payload.state, "prepared");
      return { reserved: true, status: "reconciled", replayed: true };
    },
    async recordPublication(_lease, key, status, branch, number, commit, url) {
      coordinatorStatuses.push(status);
      assert.equal(key, first.idempotency_key);
      assert.equal(status, "reconciled");
      assert.equal(branch, first.branch);
      assert.equal(number, first.pull_request_number);
      assert.equal(commit, first.commit_sha);
      assert.equal(url, first.pull_request_url);
      return true;
    },
  };
  const readOnlyApi = async (path, method = "GET", payload = undefined) => {
    if (method !== "GET") throw new Error("reconciled recovery must not mutate GitHub");
    return github.api(path, method, payload);
  };
  const recovered = await publishAcceptedLocalFactoryTask({
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
    api: readOnlyApi,
    assertPublicationLease: async () => true,
    persistPublication: (value, context) => persistFactoryPublicationCheckpoint({
      queue: fixture.queue, coordinator, lease: { fencing_token: 7 },
      taskId: fixture.taskId, value, remotePullPresent: context.remotePullPresent,
    }),
  });
  assert.equal(recovered.state, "draft_pr_created");
  assert.equal(recovered.commit_sha, first.commit_sha);
  assert.equal(recovered.pull_request_number, first.pull_request_number);
  assert.equal(fixture.queue.getPublication(fixture.taskId).state, "draft_pr_created");
  assert.equal(reservationCalls, 2);
  assert.deepEqual(coordinatorStatuses, ["reconciled"]);
  assert.equal(github.prCreateCount, 1, "reconciled recovery must not create a duplicate Draft PR");
  assert.ok(github.calls.slice(beforeRecovery).every(call => call.method === "GET"),
    "reconciled recovery must be read-only against GitHub");
});


test("publication target constructor rejects non-string repository and digest identities", () => {
  const valid = {
    taskId: "strict-string-contract",
    repository: "owner/repo",
    baseBranch: "main",
    baseSha: "a".repeat(40),
    contractSha256: "b".repeat(64),
  };
  assert.doesNotThrow(() => createLocalFactoryPublicationTarget(valid));
  for (const field of ["repository", "baseSha", "contractSha256"]) {
    assert.throws(
      () => createLocalFactoryPublicationTarget({ ...valid, [field]: [valid[field]] }),
      /valid task, repository, base branch, exact base SHA and Trusted Oracle contract digest/,
      field,
    );
  }
});

test("publication target verifier rejects non-string identity and digest fields", () => {
  const input = {
    taskId: "strict-string-verifier",
    repository: "owner/repo",
    baseBranch: "main",
    baseSha: "c".repeat(40),
    contractSha256: "d".repeat(64),
  };
  const target = createLocalFactoryPublicationTarget(input);
  const contract = {
    task_id: input.taskId,
    base_sha: input.baseSha,
    contract_sha256: input.contractSha256,
  };
  assert.equal(verifyLocalFactoryPublicationTarget(target, {
    taskId: input.taskId,
    contract,
  }).valid, true);
  for (const field of ["task_id", "repository", "base_sha", "contract_sha256", "target_sha256"]) {
    assert.throws(
      () => verifyLocalFactoryPublicationTarget({
        ...target,
        [field]: [target[field]],
      }, { taskId: input.taskId, contract }),
      /malformed, modified, or detached/,
      field,
    );
  }
});

test("publication checkpoint rejects unknown and non-string states", () => {
  const repository = "owner/repo";
  const commit_sha = "a".repeat(40);
  assert.doesNotThrow(() => validateLocalPublicationCheckpointShape({ repository, state: "prepared" }));
  assert.doesNotThrow(() => validateLocalPublicationCheckpointShape({ repository, state: "branch_created", commit_sha }));
  assert.doesNotThrow(() => validateLocalPublicationCheckpointShape({
    repository, state: "draft_pr_created", commit_sha, pull_request_number: 12,
    pull_request_url: "https://github.com/owner/repo/pull/12",
  }));
  for (const state of ["unknown", "constructor", "__proto__", null, ["branch_created"]]) {
    assert.throws(() => validateLocalPublicationCheckpointShape({ repository, state, commit_sha }),
      /Unsupported local publication checkpoint state/);
  }
});

test("initial publication rejects incorrect remote object identity before branch creation", async (t) => {
  for (const scenario of ["base", "blob", "tree", "truncated", "tree-sha"]) {
    await t.test(scenario, async (t) => {
      const fixture = createAcceptedFixture(t);
      const github = makeGitHubApi({ baseSha: fixture.baseSha });
      const api = async (path, method = "GET", payload) => {
        const response = await github.api(path, method, payload);
        if (scenario === "base" && path.endsWith("/git/commits/" + fixture.baseSha)) return { ...response, sha: "f".repeat(40) };
        if (scenario === "blob" && path.endsWith("/git/blobs") && method === "POST") return { ...response, sha: "f".repeat(40) };
        if (path.includes("/git/trees/") && path.endsWith("?recursive=1")) {
          if (scenario === "tree") return { ...response, tree: response.tree.slice(1) };
          if (scenario === "truncated") return { ...response, truncated: true };
          if (scenario === "tree-sha") return { ...response, sha: "f".repeat(40) };
        }
        return response;
      };
      await assert.rejects(publishAcceptedLocalFactoryTask({
        taskRecord: fixture.queue.get(fixture.taskId),
        taskEvents: fixture.queue.events(fixture.taskId),
        repositoryRoot: fixture.root,
        api,
        persistPublication: (record) => fixture.queue.recordPublication(fixture.taskId, record),
      }), /exact base commit tree|exact accepted blob SHA|candidate tree/);
      assert.equal(github.prCreateCount, 0);
      assert.ok(!github.calls.some((call) => call.method === "POST" &&
        (call.path.endsWith("/git/commits") || call.path.endsWith("/git/refs"))));
      assert.equal(fixture.queue.getPublication(fixture.taskId).state, "prepared");
    });
  }
});


test("shared branch checkpoint survives lost SQLite without recreating Git objects", async (t) => {
  const fixture = createAcceptedFixture(t);
  const github = makeGitHubApi({ baseSha: fixture.baseSha });
  const args = {
    taskRecord: fixture.queue.get(fixture.taskId),
    taskEvents: fixture.queue.events(fixture.taskId),
    repositoryRoot: fixture.root,
  };
  await assert.rejects(publishAcceptedLocalFactoryTask({
    ...args,
    api: async (path, method = "GET", payload) => {
      if (path.endsWith("/pulls") && method === "POST") throw new Error("simulated crash before PR");
      return github.api(path, method, payload);
    },
    persistPublication: () => {},
  }), /simulated crash before PR/);
  assert.equal(fixture.queue.getPublication(fixture.taskId), null);
  let status = "branch_created";
  const coordinator = {
    reservePublication: async () => ({ reserved: true, replayed: true, status }),
    recordPublication: async (_lease, _key, next, _branch, _number, commit) => {
      if (commit !== "c".repeat(40)) throw new Error("factory_publication_identity_is_immutable");
      status = next;
      return true;
    },
  };
  const persistPublication = (value, context) => persistFactoryPublicationCheckpoint({
    queue: fixture.queue, coordinator, lease: { fencing_token: 8 },
    taskId: fixture.taskId, value, remotePullPresent: context.remotePullPresent,
  });
  for (const scenario of ["missing", "substituted"]) {
    const writes = [];
    await assert.rejects(publishAcceptedLocalFactoryTask({
      ...args, persistPublication,
      api: async (path, method = "GET", payload) => {
        if (method !== "GET") writes.push(path);
        if (path.includes("/git/ref/heads/")) {
          if (scenario === "missing") throw Object.assign(new Error("Reference not found"), { status: 404 });
          return { object: { sha: "d".repeat(40) } };
        }
        if (path.endsWith("/git/commits/" + "d".repeat(40))) {
          return { sha: "d".repeat(40), parents: [{ sha: fixture.baseSha }], tree: { sha: "b".repeat(40) } };
        }
        return github.api(path, method, payload);
      },
    }), /Reference not found|factory_publication_identity_is_immutable/);
    assert.deepEqual(writes, []);
    assert.equal(status, "branch_created");
    assert.equal(fixture.queue.getPublication(fixture.taskId).state, "prepared");
  }
  const start = github.calls.length;
  const result = await publishAcceptedLocalFactoryTask({ ...args, persistPublication, api: github.api });
  assert.equal(result.state, "draft_pr_created");
  assert.equal(result.commit_sha, "c".repeat(40));
  assert.equal(status, "published");
  assert.deepEqual(github.calls.slice(start).filter(call => call.method !== "GET").map(call => call.path),
    ["/repos/test-owner/test-repo/pulls"]);
});
