import test from "node:test";
import assert from "node:assert/strict";
import { ensureDeterministicBranch, restoreRecordedDeterministicBranch } from "../lib/agent-publisher-branch.mjs";

const repository = "owner/repo";
const branch = "ai-task/issue-73-abcdef123456";
const baseSha = "a".repeat(40);
const treeSha = "b".repeat(40);
const commitSha = "c".repeat(40);
const refPath = "/repos/" + repository + "/git/ref/heads/ai-task/issue-73-abcdef123456";

function notFound() {
  return Object.assign(new Error("Not Found"), { status: 404 });
}

function fakeApi(options = {}) {
  const calls = [];
  let ref = options.ref ?? null;
  const api = async (path, method = "GET", body) => {
    calls.push({ path, method, body });
    if (path === refPath && method === "GET") {
      if (!ref) throw notFound();
      return ref;
    }
    if (path === "/repos/owner/repo/git/commits" && method === "POST") {
      return { sha: commitSha };
    }
    if (path === "/repos/owner/repo/git/refs" && method === "POST") {
      ref = { ref: "refs/heads/" + branch, object: { sha: options.createdRefSha ?? body.sha } };
      if (options.ambiguousCreate) throw new Error("connection lost after ref creation");
      return ref;
    }
    if (path.startsWith("/repos/owner/repo/git/commits/") && method === "GET") {
      return {
        sha: ref ? (Object.hasOwn(options, "refCommitSha") ? options.refCommitSha : path.split("/").at(-1)) : (Object.hasOwn(options, "newCommitSha") ? options.newCommitSha : path.split("/").at(-1)),
        tree: { sha: options.commitTreeSha ?? options.existingTreeSha ?? treeSha },
        parents: [{ sha: options.commitBaseSha ?? options.existingBaseSha ?? baseSha }],
      };
    }
    throw new Error("Unexpected fake API request: " + method + " " + path);
  };
  return { api, calls, get ref() { return ref; } };
}

test("creates a deterministic branch from the exact expected tree", async () => {
  const fake = fakeApi();
  const result = await ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch");
  assert.deepEqual(result, { commit_sha: commitSha, created: true, recovered: false });
  assert.equal(fake.ref.object.sha, commitSha);
  assert.equal(fake.calls.filter((call) => call.method === "POST").length, 2);
});


test("verifies a newly created commit tree and sole parent before creating its branch", async () => {
  const wrongTree = fakeApi({ commitTreeSha: "d".repeat(40) });
  await assert.rejects(
    ensureDeterministicBranch(wrongTree.api, repository, branch, baseSha, treeSha, "test patch"),
    /New deterministic commit does not contain the exact validated patch tree/,
  );
  assert.equal(wrongTree.calls.some((call) => call.path === "/repos/owner/repo/git/refs" && call.method === "POST"), false);

  const wrongParent = fakeApi({ commitBaseSha: "d".repeat(40) });
  await assert.rejects(
    ensureDeterministicBranch(wrongParent.api, repository, branch, baseSha, treeSha, "test patch"),
    /New deterministic commit does not have the exact validated base commit/,
  );
  assert.equal(wrongParent.calls.some((call) => call.path === "/repos/owner/repo/git/refs" && call.method === "POST"), false);
});

test("reads back and verifies the created branch ref before reporting publication", async () => {
  const fake = fakeApi();
  const result = await ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch");
  assert.deepEqual(result, { commit_sha: commitSha, created: true, recovered: false });
  assert.equal(fake.calls.filter((call) => call.path === refPath && call.method === "GET").length, 2);
  assert.equal(fake.calls.some((call) => call.path === "/repos/owner/repo/git/commits/" + commitSha && call.method === "GET"), true);
});

test("reuses an existing branch only when its commit has the exact expected tree", async () => {
  const fake = fakeApi({ ref: { object: { sha: commitSha } }, existingTreeSha: treeSha });
  const result = await ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch");
  assert.deepEqual(result, { commit_sha: commitSha, created: false, recovered: false });
  assert.equal(fake.calls.some((call) => call.method === "POST"), false);
});

test("fails closed when an existing deterministic branch contains different content", async () => {
  const fake = fakeApi({ ref: { object: { sha: commitSha } }, existingTreeSha: "d".repeat(40) });
  await assert.rejects(
    ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch"),
    /does not contain the exact validated patch tree/,
  );
});

test("recovers an ambiguous ref creation only after verifying the resulting tree", async () => {
  const fake = fakeApi({ ambiguousCreate: true });
  const result = await ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch");
  assert.deepEqual(result, { commit_sha: commitSha, created: false, recovered: true });
});

test("rejects unsafe branch names and malformed commit identifiers", async () => {
  const fake = fakeApi();
  await assert.rejects(
    ensureDeterministicBranch(fake.api, repository, "../main", baseSha, treeSha, "test patch"),
    /safe deterministic branch/,
  );
  await assert.rejects(
    ensureDeterministicBranch(fake.api, repository, branch, "not-a-sha", treeSha, "test patch"),
    /valid base commit/,
  );
});


test("rejects an existing branch whose parent is not the validated base commit", async () => {
  const fake = fakeApi({
    ref: { object: { sha: commitSha } },
    existingTreeSha: treeSha,
    existingBaseSha: "d".repeat(40),
  });
  await assert.rejects(
    ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch"),
    /exact validated base commit/,
  );
});

test("rejects same-tree commit substitution after acknowledged ref creation", async () => {
  const fake = fakeApi({ createdRefSha: "d".repeat(40) });
  await assert.rejects(
    ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch"),
    /New deterministic branch does not point to the commit created/,
  );
  assert.equal(fake.calls.filter((call) => call.path === refPath && call.method === "GET").length, 2);
});

test("rejects missing or substituted commit SHA before creating a ref", async () => {
  for (const newCommitSha of [undefined, "d".repeat(40)]) {
    const fake = fakeApi({ newCommitSha });
    await assert.rejects(
      ensureDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, "test patch"),
      /New deterministic commit did not return the requested commit SHA/,
    );
    assert.equal(fake.calls.some((call) => call.path.endsWith("/git/refs") && call.method === "POST"), false);
  }
});

test("rejects missing or substituted commit SHA on existing and raced ref recovery", async () => {
  for (const refCommitSha of [undefined, "d".repeat(40)]) {
    const existing = fakeApi({ ref: { object: { sha: commitSha } }, refCommitSha });
    await assert.rejects(
      ensureDeterministicBranch(existing.api, repository, branch, baseSha, treeSha, "test patch"),
      /Existing deterministic branch did not return the requested commit SHA/,
    );
    assert.equal(existing.calls.some((call) => call.method === "POST"), false);
    const raced = fakeApi({ ambiguousCreate: true, refCommitSha });
    await assert.rejects(
      ensureDeterministicBranch(raced.api, repository, branch, baseSha, treeSha, "test patch"),
      /Existing deterministic branch did not return the requested commit SHA/,
    );
    assert.equal(raced.calls.filter((call) => call.path.endsWith("/git/refs") && call.method === "POST").length, 1);
  }
});


test("restores a missing branch from the immutable recorded commit without creating a replacement commit", async () => {
  const fake = fakeApi();
  const result = await restoreRecordedDeterministicBranch(
    fake.api, repository, branch, baseSha, treeSha, commitSha,
  );
  assert.deepEqual(result, { commit_sha: commitSha, created: false, recovered: true });
  assert.equal(fake.ref.object.sha, commitSha);
  assert.equal(fake.calls.some((call) => call.path === "/repos/owner/repo/git/commits" && call.method === "POST"), false);
  assert.equal(fake.calls.some((call) => call.path === "/repos/owner/repo/git/refs" && call.method === "POST" && call.body.sha === commitSha), true);
});

test("refuses to replace an existing branch that differs from the recorded commit", async () => {
  const fake = fakeApi({ ref: { object: { sha: "d".repeat(40) } } });
  await assert.rejects(
    restoreRecordedDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, commitSha),
    /does not match the immutable recorded commit/,
  );
  assert.equal(fake.calls.some((call) => call.method === "POST"), false);
});

test("refuses to restore a recorded commit whose tree or parent no longer matches the validated candidate", async () => {
  for (const options of [{ commitTreeSha: "d".repeat(40) }, { commitBaseSha: "d".repeat(40) }]) {
    const fake = fakeApi(options);
    await assert.rejects(
      restoreRecordedDeterministicBranch(fake.api, repository, branch, baseSha, treeSha, commitSha),
      /Recorded deterministic commit/,
    );
    assert.equal(fake.calls.some((call) => call.path === "/repos/owner/repo/git/refs" && call.method === "POST"), false);
  }
});

test("accepts an ambiguous branch restoration only when read-back confirms the recorded SHA", async () => {
  const fake = fakeApi({ ambiguousCreate: true });
  const result = await restoreRecordedDeterministicBranch(
    fake.api, repository, branch, baseSha, treeSha, commitSha,
  );
  assert.deepEqual(result, { commit_sha: commitSha, created: false, recovered: true });
  assert.equal(fake.calls.some((call) => call.path === "/repos/owner/repo/git/commits" && call.method === "POST"), false);
});
