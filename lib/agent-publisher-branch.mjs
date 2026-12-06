function isSha(value) {
  return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value);
}

function refPath(repository, branch) {
  const encodedBranch = branch.split("/").map(encodeURIComponent).join("/");
  return "/repos/" + repository + "/git/ref/heads/" + encodedBranch;
}

async function readBranchRef(api, repository, branch) {
  try {
    return await api(refPath(repository, branch));
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

function verifyCommitIdentity(commit, expectedTreeSha, expectedBaseCommit, description, expectedCommitSha) {
  if (commit?.sha !== expectedCommitSha) {
    throw new Error(description + " did not return the requested commit SHA.");
  }
  if (commit?.tree?.sha !== expectedTreeSha) {
    throw new Error(description + " does not contain the exact validated patch tree.");
  }
  if (!Array.isArray(commit.parents) || commit.parents.length !== 1 ||
      commit.parents[0]?.sha !== expectedBaseCommit) {
    throw new Error(description + " does not have the exact validated base commit.");
  }
}

async function verifyExistingBranch(api, repository, ref, expectedTreeSha, expectedBaseCommit) {
  const commitSha = ref?.object?.sha;
  if (!isSha(commitSha)) throw new Error("Existing deterministic branch has an invalid commit reference.");
  const commit = await api("/repos/" + repository + "/git/commits/" + commitSha);
  verifyCommitIdentity(commit, expectedTreeSha, expectedBaseCommit, "Existing deterministic branch", commitSha);
  return commitSha;
}


/**
 * Restore a branch checkpoint from the exact commit already recorded by the
 * shared coordinator. This path must never manufacture a replacement commit.
 */
export async function restoreRecordedDeterministicBranch(
  api, repository, branch, baseCommit, treeSha, recordedCommitSha,
) {
  if (typeof api !== "function") throw new TypeError("A GitHub API request function is required.");
  if (typeof repository !== "string" || !/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new TypeError("A valid repository name is required.");
  }
  if (typeof branch !== "string" || !/^[A-Za-z0-9._\\/-]+$/.test(branch) ||
      branch.startsWith("/") || branch.endsWith("/") || branch.includes("..") || branch.includes("//")) {
    throw new TypeError("A safe deterministic branch name is required.");
  }
  if (!isSha(baseCommit) || !isSha(treeSha) || !isSha(recordedCommitSha)) {
    throw new TypeError("A valid base commit, tree SHA, and immutable recorded commit SHA are required.");
  }

  const existing = await readBranchRef(api, repository, branch);
  if (existing) {
    const existingSha = await verifyExistingBranch(api, repository, existing, treeSha, baseCommit);
    if (existingSha !== recordedCommitSha) {
      throw new Error("Existing deterministic branch does not match the immutable recorded commit.");
    }
    return { commit_sha: recordedCommitSha, created: false, recovered: false };
  }

  const recordedCommit = await api("/repos/" + repository + "/git/commits/" + recordedCommitSha);
  verifyCommitIdentity(
    recordedCommit, treeSha, baseCommit, "Recorded deterministic commit", recordedCommitSha,
  );

  try {
    await api("/repos/" + repository + "/git/refs", "POST", {
      ref: "refs/heads/" + branch,
      sha: recordedCommitSha,
    });
  } catch (createError) {
    const raced = await readBranchRef(api, repository, branch);
    if (!raced) throw createError;
    const racedSha = await verifyExistingBranch(api, repository, raced, treeSha, baseCommit);
    if (racedSha !== recordedCommitSha) {
      throw new Error("Concurrent deterministic branch restoration does not match the immutable recorded commit.");
    }
    return { commit_sha: recordedCommitSha, created: false, recovered: true };
  }

  const restoredRef = await readBranchRef(api, repository, branch);
  if (!restoredRef) throw new Error("GitHub did not persist the restored deterministic branch.");
  const restoredSha = await verifyExistingBranch(api, repository, restoredRef, treeSha, baseCommit);
  if (restoredSha !== recordedCommitSha) {
    throw new Error("Restored deterministic branch does not match the immutable recorded commit.");
  }
  return { commit_sha: recordedCommitSha, created: false, recovered: true };
}

export async function ensureDeterministicBranch(api, repository, branch, baseCommit, treeSha, message) {
  if (typeof api !== "function") throw new TypeError("A GitHub API request function is required.");
  if (typeof repository !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new TypeError("A valid repository name is required.");
  }
  if (typeof branch !== "string" || !/^[A-Za-z0-9._\/-]+$/.test(branch) ||
      branch.startsWith("/") || branch.endsWith("/") || branch.includes("..") || branch.includes("//")) {
    throw new TypeError("A safe deterministic branch name is required.");
  }
  if (!isSha(baseCommit) || !isSha(treeSha) || typeof message !== "string" || !message.trim()) {
    throw new TypeError("A valid base commit, tree SHA, and commit message are required.");
  }

  const existing = await readBranchRef(api, repository, branch);
  if (existing) {
    return {
      commit_sha: await verifyExistingBranch(api, repository, existing, treeSha, baseCommit),
      created: false,
      recovered: false,
    };
  }

  const commit = await api("/repos/" + repository + "/git/commits", "POST", {
    message,
    tree: treeSha,
    parents: [baseCommit],
  });
  if (!isSha(commit?.sha)) throw new Error("GitHub did not return a valid commit SHA.");

  // Verify the object GitHub actually persisted before publishing a ref to it.
  const persistedCommit = await api("/repos/" + repository + "/git/commits/" + commit.sha);
  verifyCommitIdentity(persistedCommit, treeSha, baseCommit, "New deterministic commit", commit.sha);

  try {
    await api("/repos/" + repository + "/git/refs", "POST", {
      ref: "refs/heads/" + branch,
      sha: commit.sha,
    });
  } catch (createError) {
    const raced = await readBranchRef(api, repository, branch);
    if (raced) {
      return {
        commit_sha: await verifyExistingBranch(api, repository, raced, treeSha, baseCommit),
        created: false,
        recovered: true,
      };
    }
    throw createError;
  }
  // A successful create response is not the durable branch checkpoint.
  // Read the ref back and verify its complete commit identity before returning.
  const createdRef = await readBranchRef(api, repository, branch);
  if (!createdRef) throw new Error("GitHub did not persist the newly created deterministic branch.");
  const verifiedSha = await verifyExistingBranch(api, repository, createdRef, treeSha, baseCommit);
  if (verifiedSha !== commit.sha) {
    throw new Error("New deterministic branch does not point to the commit created for this publication.");
  }
  return { commit_sha: verifiedSha, created: true, recovered: false };
}

export function guardPublicationWrites(api, assertCurrentLease) {
  if (typeof api !== "function" || typeof assertCurrentLease !== "function") {
    throw new TypeError("Publication API and current-lease assertion are required.");
  }
  return async (path, method = "GET", payload = undefined) => {
    const verb = String(method).toUpperCase();
    if (!["GET", "HEAD", "OPTIONS"].includes(verb) && await assertCurrentLease() !== true) {
      throw new Error("Factory publication lease is no longer current; remote write blocked.");
    }
    return await api(path, verb, payload);
  };
}
