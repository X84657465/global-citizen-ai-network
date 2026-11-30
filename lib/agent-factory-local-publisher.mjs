import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { validateAgentPlan } from "./agent-plan-validation.mjs";
import { evaluateAgentDecision } from "./agent-neural-decision.mjs";
import { validatePatchManifest } from "./agent-patch-validation.mjs";
import { restoreFactoryExecutionTask } from "./agent-factory-local-adapter.mjs";
import { isLocalSpoolSourceEnvelope } from "./agent-factory-local-spool-contract.mjs";
import { verifyTrustedAcceptanceOracle } from "./agent-factory-trusted-oracle.mjs";
import { verifyLocalFactoryPublicationTarget } from "./agent-factory-local-publication-contract.mjs";
import { ensureDeterministicBranch, guardPublicationWrites } from "./agent-publisher-branch.mjs";
import { collectGitHubPages } from "./github-pagination.mjs";
import { createGitHubApiClient } from "./github-api-client.mjs";

const SHA_RE = /^[a-f0-9]{40}$/i;
const MAX_PATCH_BYTES = 256 * 1024;

function reject(message, cause = undefined) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.name = "LocalFactoryPublisherError";
  error.scope = "task";
  throw error;
}

function git(repositoryRoot, args, { encoding = "utf8", maxBuffer = 4 * 1024 * 1024 } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: repositoryRoot,
      encoding,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer,
    });
  } catch (error) {
    reject("Local publication Git verification failed: " + args[0], error);
  }
}

function validTapEvidence(evidence, expectedFiles) {
  const summary = evidence?.tap_summary;
  return evidence?.exit_code === 0 &&
    Number.isSafeInteger(evidence?.passed_tests) && evidence.passed_tests > 0 &&
    summary?.valid === true &&
    summary.tests === evidence.passed_tests &&
    summary.pass === summary.tests &&
    summary.fail === 0 && summary.cancelled === 0 &&
    summary.skipped === 0 && summary.todo === 0 &&
    Array.isArray(evidence.test_files) &&
    JSON.stringify([...evidence.test_files].sort()) === JSON.stringify([...expectedFiles].sort());
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalPatchDigest(files) {
  return sha256(JSON.stringify(files.map((file) => ({
    path: file.path,
    operation: file.operation,
    content: file.content,
  }))));
}

function gitBlobSha(content) {
  const bytes = Buffer.from(content, "utf8");
  return createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
}

function expectedPublicationTree({ repositoryRoot, baseSha, files }) {
  const raw = git(repositoryRoot, ["ls-tree", "-r", "-z", "--full-tree", baseSha], { encoding: null });
  const entries = new Map();
  for (const record of raw.toString("utf8").split("\0").filter(Boolean)) {
    const separator = record.indexOf("\t");
    if (separator < 0) reject("The immutable intake base tree contains an invalid Git tree entry.");
    const [mode, type, sha] = record.slice(0, separator).split(" ");
    const path = record.slice(separator + 1);
    entries.set(path, { path, mode, type, sha });
  }
  for (const file of files) {
    if (file.operation === "delete") {
      entries.delete(file.path);
    } else {
      entries.set(file.path, {
        path: file.path,
        mode: "100644",
        type: "blob",
        sha: gitBlobSha(file.content),
      });
    }
  }
  return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
}

async function verifyRecoveredRemoteCommit({ github, basePath, commitSha, baseSha, repositoryRoot, files }) {
  const commit = await github(basePath + "/git/commits/" + commitSha);
  if (commit?.sha !== commitSha || !Array.isArray(commit.parents) ||
      commit.parents.length !== 1 || commit.parents[0]?.sha !== baseSha) {
    reject("Recovered remote candidate commit does not have the exact accepted base as its sole parent.");
  }
  const treeSha = commit.tree?.sha;
  if (!SHA_RE.test(treeSha ?? "")) reject("Recovered remote candidate commit has no valid Git tree.");
  await verifyRemotePublicationTree({ github, basePath, treeSha, baseSha, repositoryRoot, files });
}

async function verifyRemotePublicationTree({ github, basePath, treeSha, baseSha, repositoryRoot, files }) {
  const tree = await github(basePath + "/git/trees/" + treeSha + "?recursive=1");
  if (tree?.truncated !== false || tree?.sha !== treeSha || !Array.isArray(tree?.tree)) {
    reject("Recovered remote candidate tree is truncated or unavailable; refusing checkpoint recovery.");
  }
  const actual = tree.tree
    .filter((entry) => entry?.type !== "tree")
    .map((entry) => ({
      path: entry.path,
      mode: entry.mode,
      type: entry.type,
      sha: entry.sha,
    }))
    .sort((a, b) => String(a.path).localeCompare(String(b.path)));
  const expected = expectedPublicationTree({ repositoryRoot, baseSha, files });
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    reject("Recovered remote candidate tree does not match the exact accepted patch contents and intake base.");
  }
}

function makePublicationIdentity({ taskId, target, branch, patchSha256 }) {
  const idempotencyKey = sha256([
    "gcan-local-factory-publish-v1",
    taskId,
    target.base_sha,
    target.target_sha256,
    patchSha256,
  ].join("\n"));
  return {
    idempotency_key: idempotencyKey,
    repository: target.repository,
    base_branch: target.base_branch,
    base_sha: target.base_sha,
    contract_sha256: target.contract_sha256,
    target_sha256: target.target_sha256,
    branch,
    patch_sha256: patchSha256,
  };
}

function validateAcceptedTask({ taskRecord, taskEvents, repositoryRoot }) {
  if (!taskRecord || taskRecord.status !== "succeeded" ||
      taskRecord.result?.outcome !== "accepted" ||
      taskRecord.result?.acceptance_status !== "ACCEPTED") {
    reject("Only a SQLite-persisted ACCEPTED task can be published.");
  }
  const id = taskRecord.id;
  if (!Array.isArray(taskEvents) ||
      !taskEvents.some((event) => event.task_id === id && event.event_type === "task_succeeded")) {
    reject("The durable task_succeeded event is missing; refusing publication.");
  }

  const payload = taskRecord.payload;
  const result = taskRecord.result;
  const sourceEnvelope = payload?.source_envelope ?? null;
  const contract = payload?.trusted_oracle_contract;
  let oracle;
  let target;
  let task;
  try {
    task = restoreFactoryExecutionTask(payload);
    oracle = verifyTrustedAcceptanceOracle({
      repositoryRoot,
      contract,
      taskId: id,
      allowAdvancedCheckout: true,
    });
    target = verifyLocalFactoryPublicationTarget(payload.publication_target, {
      taskId: id,
      contract,
    });
  } catch (error) {
    reject("Accepted task contract validation failed: " + (error instanceof Error ? error.message : "unknown validation error"), error);
  }
  if (id.startsWith("local-spool-") || sourceEnvelope?.kind === "local-spool-source") {
    if (!isLocalSpoolSourceEnvelope(sourceEnvelope, id) ||
        !taskEvents.some((event) => event.task_id === id &&
          event.event_type === "task_queued_from_local_spool" &&
          event.detail?.key === sourceEnvelope.key &&
          event.detail.manifest_sha256 === sourceEnvelope.manifest_sha256)) {
      reject("Persisted local spool source is invalid or detached from its original intake event.");
    }
  } else if (sourceEnvelope !== null) {
    const expectedDedupeKey = sha256(sourceEnvelope.repository?.toLowerCase() + "#" + sourceEnvelope.issue_number);
    if (sourceEnvelope.schema_version !== 1 ||
        sourceEnvelope.kind !== "github-issue-source" ||
        sourceEnvelope.repository !== target.repository ||
        !Number.isSafeInteger(sourceEnvelope.issue_number) || sourceEnvelope.issue_number < 1 ||
        id !== "github-issue-" + sourceEnvelope.issue_number ||
        sourceEnvelope.canonical_url !== "https://github.com/" + target.repository + "/issues/" + sourceEnvelope.issue_number ||
        typeof sourceEnvelope.updated_at !== "string" || !Number.isFinite(Date.parse(sourceEnvelope.updated_at)) ||
        !Number.isSafeInteger(sourceEnvelope.source_state_version) || sourceEnvelope.source_state_version < 0 ||
        sourceEnvelope.stable_dedupe_key !== expectedDedupeKey ||
        typeof sourceEnvelope.issue_body_sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(sourceEnvelope.issue_body_sha256) ||
        !taskEvents.some((event) => event.task_id === id && event.event_type === "task_queued_from_github_issue" &&
          event.detail?.source_dedupe_key === sourceEnvelope.stable_dedupe_key &&
          event.detail?.issue_updated_at === sourceEnvelope.updated_at &&
          event.detail?.source_state_version === sourceEnvelope.source_state_version)) {
      reject("Persisted GitHub Issue source envelope is invalid or detached from the publication target.");
    }
  }
  const planArtifact = result.plan_artifact;
  if (planArtifact?.status !== "VALIDATED_PLAN" ||
      planArtifact.plan?.execution_mode !== "validated_plan_only" ||
      planArtifact.plan?.ai_execution_enabled !== false) {
    reject("Persisted Planner artifact is missing its validated local-only execution contract.");
  }
  let plan;
  let decision;
  try {
    plan = validateAgentPlan({
      schema_version: planArtifact.plan.schema_version,
      tasks: planArtifact.plan.tasks,
    }, task);
    decision = evaluateAgentDecision(plan, task);
  } catch (error) {
    reject("Persisted Planner artifact failed publication-time revalidation.", error);
  }
  if (decision.decision !== "approve_for_sandbox_validation" ||
      JSON.stringify(planArtifact.decision) !== JSON.stringify(decision)) {
    reject("Persisted Planner decision no longer passes the independent neuro-symbolic publication gate.");
  }
  const plannedPaths = new Set(plan.tasks
    .filter((entry) => entry.role === "implementer" && entry.action === "propose_patch")
    .flatMap((entry) => entry.allowed_paths.map((path) => path.toLowerCase())));
  const patchablePaths = task.allowed_paths.filter((path) => plannedPaths.has(path.toLowerCase()));
  if (patchablePaths.length === 0) reject("The validated plan authorizes no patch paths.");

  const patchArtifact = result.patch_artifact;
  if (patchArtifact?.status !== "VALIDATED_PATCH" ||
      patchArtifact.patch?.schema_version !== 1 || !Array.isArray(patchArtifact.patch.files)) {
    reject("Persisted patch artifact is not a validated patch.");
  }
  const trackedPaths = git(repositoryRoot, ["ls-tree", "-r", "-z", "--name-only", contract.base_sha], { encoding: null })
    .toString("utf8").split("\0").filter(Boolean);
  let patch;
  try {
    patch = validatePatchManifest(
      { schema_version: patchArtifact.patch.schema_version, files: patchArtifact.patch.files },
      { ...task, allowed_paths: patchablePaths },
      trackedPaths,
    );
  } catch (error) {
    reject("Persisted patch failed independent path and content revalidation.", error);
  }
  const canonicalFiles = [...patch.files].sort((a, b) => a.path.localeCompare(b.path));
  const totalBytes = canonicalFiles.reduce((sum, file) => sum + Buffer.byteLength(file.content, "utf8"), 0);
  if (totalBytes < 1 || totalBytes > MAX_PATCH_BYTES) reject("Validated patch is empty or exceeds 256 KiB.");

  const scratch = result.scratch_evidence;
  if (scratch?.status !== "SANDBOX_TESTS_PASSED" ||
      scratch.generated_code_executed !== true ||
      scratch.repository_files_modified !== false ||
      !Array.isArray(scratch.patched_files) ||
      scratch.patched_files.length !== canonicalFiles.length) {
    reject("Persisted scratch evidence is not a complete accepted patch execution record.");
  }
  const expectedScratchFiles = canonicalFiles.map((file) => ({
    path: file.path,
    operation: file.operation,
    bytes: Buffer.byteLength(file.content, "utf8"),
    sha256: sha256(Buffer.from(file.content, "utf8")),
  }));
  const actualScratchFiles = scratch.patched_files.map((file) => ({
    path: file?.path,
    operation: file?.operation,
    bytes: file?.bytes,
    sha256: file?.sha256,
  })).sort((a, b) => String(a.path).localeCompare(String(b.path)));
  if (JSON.stringify(expectedScratchFiles) !== JSON.stringify(actualScratchFiles)) {
    reject("The persisted scratch file list or SHA-256 evidence does not match the exact Patch artifact.");
  }

  const expectedGeneratedTests = canonicalFiles
    .filter((file) => file.path.startsWith("tests/") && file.path.endsWith(".test.mjs"))
    .map((file) => file.path);
  if (!validTapEvidence(scratch.sandbox_evidence, expectedGeneratedTests)) {
    reject("Generated-test TAP evidence is missing, incomplete or not tied to the exact generated test files.");
  }
  const scratchOracleEvidence = scratch.trusted_oracle_evidence;
  if (!validTapEvidence(scratchOracleEvidence, oracle.test_files) ||
      scratchOracleEvidence.contract_sha256 !== contract.contract_sha256 ||
      scratchOracleEvidence.task_id !== id ||
      scratchOracleEvidence.base_sha !== contract.base_sha ||
      !validTapEvidence(result.acceptance_evidence, oracle.test_files) ||
      result.acceptance_evidence.contract_sha256 !== contract.contract_sha256 ||
      result.acceptance_evidence.task_id !== id ||
      result.acceptance_evidence.base_sha !== contract.base_sha ||
      scratchOracleEvidence.exit_code !== result.acceptance_evidence.exit_code ||
      scratchOracleEvidence.passed_tests !== result.acceptance_evidence.passed_tests ||
      JSON.stringify(scratchOracleEvidence.test_files) !== JSON.stringify(result.acceptance_evidence.test_files) ||
      result.trusted_oracle?.valid !== true ||
      result.trusted_oracle.contract_sha256 !== contract.contract_sha256 ||
      result.trusted_oracle.task_id !== id ||
      result.trusted_oracle.base_sha !== contract.base_sha) {
    reject("Independent Trusted Oracle evidence does not match the immutable task contract.");
  }

  return {
    task,
    result,
    contract,
    target,
    source_envelope: sourceEnvelope,
    files: canonicalFiles,
    patch_sha256: canonicalPatchDigest(canonicalFiles),
  };
}

function assertFreshPublicationCheckout({ repositoryRoot, contract, taskId }) {
  const baseSha = git(repositoryRoot, ["rev-parse", "HEAD"]).trim();
  if (baseSha !== contract.base_sha) {
    reject("The local checkout no longer matches the exact task intake base SHA; re-intake against the current base.");
  }
  const worktreeStatus = git(repositoryRoot, ["status", "--porcelain=v1", "--untracked-files=all"]).trim();
  if (worktreeStatus.length > 0) {
    reject("The local checkout is dirty; refusing publication to avoid mixing unrelated work.");
  }
  try {
    verifyTrustedAcceptanceOracle({ repositoryRoot, contract, taskId });
  } catch (error) {
    reject("Trusted Oracle checkout verification failed before new publication.", error);
  }
}

function markerFor(taskId) {
  return "<!-- gcan-local-task:" + taskId + " -->";
}

function publicationBody({ taskId, target, files, result, contract, branch, commitSha, sourceEnvelope }) {
  const changed = files.map((file) => "- " + file.path + " (" + file.operation + ")").join("\n");
  const sourceMarker = sourceEnvelope?.kind === "github-issue-source"
    ? "<!-- ai-task:" + sourceEnvelope.issue_number + " -->"
    : null;
  const criteria = target.acceptance_criteria?.map((item) => "- " + item).join("\n") ?? "";
  return [
    markerFor(taskId),
    ...(sourceMarker ? [sourceMarker] : []),
    "## Locally accepted Factory task",
    "",
    "This Draft PR was generated from a locally persisted Agent Factory task after independent Trusted Oracle acceptance.",
    "",
    "- Task ID: `" + taskId + "`",
    "- Intake base SHA: `" + target.base_sha + "`",
    "- Trusted Oracle contract SHA-256: `" + contract.contract_sha256 + "`",
    "- Deterministic branch: `" + branch + "`",
    "- Candidate commit: `" + commitSha + "`",
    "",
    "### Changed files",
    changed,
    "",
    "### Acceptance criteria",
    criteria || "- No additional task-specific criteria supplied.",
    "",
    "### Validation evidence",
    "- Local Ollama plan and patch passed schema / path-policy validation.",
    "- Generated tests: " + result.scratch_evidence.sandbox_evidence.passed_tests + " passed.",
    "- Independent Trusted Oracle tests: " + result.acceptance_evidence.passed_tests + " passed.",
    "- Both TAP runs: exit code 0, zero fail/cancel/skip/todo.",
    "- SQLite persisted ACCEPTED result and exact evidence before publication.",
    "",
    "### Safety boundary",
    "- This PR is Draft and requires exact-HEAD repository CI plus independent human review.",
    "- No automatic approval, merge, production deployment, or database write was performed.",
    "- The publisher only writes the validated allowlisted files to the isolated task branch.",
  ].join("\n");
}

async function listTaskPulls(api, repository, taskId) {
  const pulls = await collectGitHubPages((page) =>
    api("/repos/" + repository + "/pulls?state=all&per_page=100&page=" + page)
  );
  if (!Array.isArray(pulls)) reject("GitHub returned an invalid pull-request listing.");
  return pulls.filter((pull) => typeof pull.body === "string" && pull.body.includes(markerFor(taskId)));
}

function matchesDraftPull(pull, target, branch, commitSha) {
  const repository = target.repository.toLowerCase();
  return pull?.state === "open" && pull.draft === true &&
    pull.head?.ref === branch && pull.head?.sha === commitSha &&
    pull.head?.repo?.full_name?.toLowerCase() === repository &&
    pull.base?.ref === target.base_branch &&
    pull.base?.repo?.full_name?.toLowerCase() === repository;
}

function matchesPublicationEvidenceBody(pull, { taskId, target, contract, commitSha }) {
  const lines = typeof pull?.body === "string" ? pull.body.split(/\r?\n/) : [];
  const tick = String.fromCharCode(96);
  const required = [
    markerFor(taskId),
    "- Intake base SHA: " + tick + target.base_sha + tick,
    "- Trusted Oracle contract SHA-256: " + tick + contract.contract_sha256 + tick,
    "- Candidate commit: " + tick + commitSha + tick,
  ];
  const prefixes = [
    "<!-- gcan-local-task:",
    "- Intake base SHA:",
    "- Trusted Oracle contract SHA-256:",
    "- Candidate commit:",
  ];
  return required.every((line, index) => {
    const matches = lines.filter((candidate) => candidate.trimStart().startsWith(prefixes[index]));
    return matches.length === 1 && matches[0] === line;
  });
}

export async function publishAcceptedLocalFactoryTask({
  taskRecord,
  taskEvents,
  existingPublication = null,
  repositoryRoot = process.cwd(),
  api = null,
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "",
  apiBase = process.env.GITHUB_API_URL || "https://api.github.com",
  dryRun = false,
  persistPublication = null,
  assertPublicationLease = null,
} = {}) {
  const accepted = validateAcceptedTask({ taskRecord, taskEvents, repositoryRoot });
  const taskId = taskRecord.id;
  const { target, contract, result, files, patch_sha256 } = accepted;
  const owner = target.repository.split("/")[0];
  // Reserve one remote branch per logical task, not per patch digest.
  // GitHub's atomic ref creation makes competing executors with different accepted patches
  // contend for the same task identity. The winning branch is verified against the exact tree/base;
  // losers fail closed.
  const branch = "factory/local-task/" + taskId;
  const identity = makePublicationIdentity({ taskId, target, branch, patchSha256: patch_sha256 });

  if (existingPublication) {
    for (const [key, value] of Object.entries(identity)) {
      if (existingPublication[key] !== value) {
        reject("Stored publication record no longer matches the accepted task's deterministic publication identity.");
      }
    }
  }

  const save = async (state, extras = {}, context = {}) => {
    const value = { ...identity, state, ...extras };
    if (typeof persistPublication === "function") return (await persistPublication(value, context)) ?? value;
    return value;
  };
  if (dryRun) {
    assertFreshPublicationCheckout({ repositoryRoot, contract, taskId });
    return {
      state: "dry_run",
      task_id: taskId,
      repository: target.repository,
      base_branch: target.base_branch,
      base_sha: target.base_sha,
      branch,
      patch_sha256,
      idempotency_key: identity.idempotency_key,
      changed_files: files.map((file) => file.path),
      no_remote_writes: true,
    };
  }

  if (!api && typeof assertPublicationLease !== "function") {
    reject("Real GitHub publication requires a current coordinator lease assertion.");
  }
  if (!token && !api) reject("GH_TOKEN or GITHUB_TOKEN with contents:write and pull-requests:write is required for Draft PR publication.");
  const client = api ? null : createGitHubApiClient({
    baseUrl: apiBase.replace(/\/+$/, ""),
    token,
    timeoutMs: 20_000,
    maxRetries: 2,
    maxInlineRetryDelayMs: 30_000,
  });
  const rawGitHub = api ?? ((path, method = "GET", payload = undefined) =>
    client.request(path, { method, body: payload }));
  // Check every mutation, including between commit, ref and Draft PR creation.
  // This is a client-side guard, not atomic fencing by GitHub itself.
  const github = assertPublicationLease === null ? rawGitHub :
    guardPublicationWrites(rawGitHub, assertPublicationLease);
  const basePath = "/repos/" + target.repository;
  let baseBranch;
  try {
    baseBranch = await github(basePath + "/branches/" + encodeURIComponent(target.base_branch));
  } catch (error) {
    reject("Unable to read the publication base branch; no remote write has been attempted.", error);
  }
  const existingPulls = await listTaskPulls(github, target.repository, taskId);
  if (existingPulls.length > 1) reject("Multiple Pull Requests already carry this task marker; refusing ambiguous recovery.");
  let existingPull = existingPulls[0] ?? null;
  // A new publication must prove the exact intake checkout is clean before
  // writing even the durable prepared checkpoint. Recovery of an existing
  // remote Draft remains allowed from an advanced or dirty checkout.
  if (!existingPull) assertFreshPublicationCheckout({ repositoryRoot, contract, taskId });
  const prepared = !existingPull ? await save("prepared", {}, { remotePullPresent: false }) : null;

  if (!existingPull && baseBranch?.commit?.sha !== target.base_sha) {
    reject("Remote base branch advanced since task intake; refusing to publish stale accepted code.");
  }
  if (existingPublication?.state === "draft_pr_created" && !existingPull) {
    reject("SQLite records a Draft PR, but no matching remote PR exists; refusing to create a duplicate after remote deletion.");
  }

  let commitSha = existingPublication?.commit_sha ?? null;
  if (existingPull) {
    // A remote Draft may have been created successfully while the final SQLite
    // checkpoint was lost. Recover its immutable commit from the canonical,
    // task-marked deterministic branch instead of creating a duplicate or
    // requiring a stale local checkout. The PR body binds the intake contract.
    const remoteCommitSha = existingPull.head?.sha ?? null;
    const exactRecoveryBody = matchesPublicationEvidenceBody(existingPull, {
      taskId, target, contract, commitSha: remoteCommitSha,
    });
    if (commitSha === null && SHA_RE.test(remoteCommitSha ?? "") &&
        matchesDraftPull(existingPull, target, branch, remoteCommitSha) && exactRecoveryBody) {
      commitSha = remoteCommitSha;
    }
    if (!SHA_RE.test(commitSha ?? "") ||
        !matchesDraftPull(existingPull, target, branch, commitSha) ||
        !matchesPublicationEvidenceBody(existingPull, { taskId, target, contract, commitSha })) {
      reject("An existing task PR does not match the persisted commit, canonical repository branches, or immutable publication evidence.");
    }
    // Verify the immutable parent and accepted file contents before any checkpoint write.
    await verifyRecoveredRemoteCommit({ github, basePath, commitSha, baseSha: target.base_sha, repositoryRoot, files });
    await save("prepared", {}, { remotePullPresent: true });
  } else if (commitSha !== null || prepared?.shared_branch_checkpoint === true) {
    // A shared checkpoint can survive loss of the local SQLite record. Read
    // the existing ref only; the fenced same-state checkpoint below must
    // confirm its immutable identity before any new GitHub write.
    if (commitSha === null && prepared?.shared_branch_checkpoint === true) {
      const sharedRef = await github(basePath + "/git/ref/heads/" + branch.split("/").map(encodeURIComponent).join("/"));
      commitSha = sharedRef?.object?.sha ?? null;
    }
    // A durable branch checkpoint binds the commit, not merely its tree.
    // Never recreate or substitute a missing/changed ref after that checkpoint.
    if (typeof commitSha !== "string" || !SHA_RE.test(commitSha)) reject("Stored branch checkpoint has no valid commit SHA.");
    const ref = await github(basePath + "/git/ref/heads/" + branch.split("/").map(encodeURIComponent).join("/"));
    if (ref?.object?.sha !== commitSha) {
      reject("Remote branch differs from the durable branch checkpoint.");
    }
    await verifyRecoveredRemoteCommit({ github, basePath, commitSha, baseSha: target.base_sha, repositoryRoot, files });
    await save("branch_created", { commit_sha: commitSha });
  } else {
    const baseCommitInfo = await github(basePath + "/git/commits/" + target.base_sha);
    if (baseCommitInfo?.sha !== target.base_sha || !SHA_RE.test(baseCommitInfo?.tree?.sha ?? "")) reject("GitHub did not return the exact base commit tree.");
    const blobEntries = [];
    for (const file of files) {
      const blob = await github(basePath + "/git/blobs", "POST", {
        content: file.content,
        encoding: "utf-8",
      });
      if (blob?.sha !== gitBlobSha(file.content)) reject("GitHub did not return the exact accepted blob SHA for " + file.path + ".");
      blobEntries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
    }
    const tree = await github(basePath + "/git/trees", "POST", {
      base_tree: baseCommitInfo.tree.sha,
      tree: blobEntries,
    });
    if (!SHA_RE.test(tree?.sha ?? "")) reject("GitHub did not return a valid candidate tree SHA.");
    // Verify the accepted tree before creating any commit or branch ref.
    await verifyRemotePublicationTree({ github, basePath, treeSha: tree.sha, baseSha: target.base_sha, repositoryRoot, files });
    const branchResult = await ensureDeterministicBranch(
      github,
      target.repository,
      branch,
      target.base_sha,
      tree.sha,
      "feat(factory): publish accepted local task " + taskId,
    );
    commitSha = branchResult.commit_sha;
    if (!SHA_RE.test(commitSha ?? "")) reject("Deterministic task branch did not resolve to a valid exact commit.");
    await save("branch_created", { commit_sha: commitSha });
  }

  const currentBase = await github(basePath + "/branches/" + encodeURIComponent(target.base_branch));
  const refreshedPulls = await listTaskPulls(github, target.repository, taskId);
  if (refreshedPulls.length > 1) reject("Multiple task PRs appeared during publication; refusing duplicate creation.");
  if (existingPull && !refreshedPulls[0]) reject("The existing task PR disappeared during recovery; refusing duplicate creation.");
  if (existingPull && (existingPull.number !== refreshedPulls[0].number ||
      existingPull.html_url !== refreshedPulls[0].html_url)) {
    reject("The existing task PR identity changed during recovery; refusing checkpoint substitution.");
  }
  existingPull = refreshedPulls[0] ?? null;
  if (existingPull && !matchesPublicationEvidenceBody(existingPull, {
    taskId, target, contract, commitSha,
  })) {
    reject("Draft PR evidence body changed or no longer matches the exact task, intake base, Trusted Oracle contract, and candidate commit.");
  }
  if (!existingPull && currentBase?.commit?.sha !== target.base_sha) {
    reject("Remote base branch advanced during publication; branch is retained but no Draft PR was created.");
  }
  if (!existingPull) {
    const title = ("[Factory Task " + taskId + "] " + taskRecord.title).slice(0, 240);
    const body = publicationBody({ taskId, target: {
      ...target,
      acceptance_criteria: accepted.task.acceptance_criteria,
    }, files, result, contract, branch, commitSha, sourceEnvelope: accepted.source_envelope });
    try {
      existingPull = await github(basePath + "/pulls", "POST", {
        title,
        head: owner + ":" + branch,
        base: target.base_branch,
        body,
        draft: true,
      });
    } catch (error) {
      const recovered = await listTaskPulls(github, target.repository, taskId);
      if (recovered.length !== 1) throw error;
      existingPull = recovered[0];
    }
  }
  if (!matchesPublicationEvidenceBody(existingPull, { taskId, target, contract, commitSha })) {
    reject("GitHub did not confirm the exact immutable publication evidence body.");
  }
  if (!matchesDraftPull(existingPull, target, branch, commitSha) ||
      !Number.isSafeInteger(existingPull.number) || existingPull.number < 1 ||
      typeof existingPull.html_url !== "string" ||
      existingPull.html_url.toLowerCase() !== ("https://github.com/" + target.repository + "/pull/" + existingPull.number).toLowerCase()) {
    reject("GitHub did not confirm the exact open Draft PR handoff.");
  }
  if (existingPublication?.state === "draft_pr_created" &&
      (existingPublication.pull_request_number !== existingPull.number ||
       existingPublication.pull_request_url !== existingPull.html_url)) {
    reject("Remote PR identity differs from the durable Draft PR checkpoint.");
  }
  if (assertPublicationLease !== null && !await assertPublicationLease()) {
    reject("The publication lease is no longer current before recording the Draft PR checkpoint.");
  }

  await save("draft_pr_created", {
    commit_sha: commitSha,
    pull_request_number: existingPull.number,
    pull_request_url: existingPull.html_url,
  }, { remotePullPresent: true });
  return {
    state: "draft_pr_created",
    task_id: taskId,
    repository: target.repository,
    base_branch: target.base_branch,
    base_sha: target.base_sha,
    branch,
    commit_sha: commitSha,
    pull_request_number: existingPull.number,
    pull_request_url: existingPull.html_url,
    idempotency_key: identity.idempotency_key,
    changed_files: files.map((file) => file.path),
    automatic_merge: false,
    production_deployment: false,
  };
}
