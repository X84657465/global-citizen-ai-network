import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  createTrustedAcceptanceOracle,
  verifyTrustedAcceptanceOracle,
} from "../lib/agent-factory-trusted-oracle.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "gcan-trusted-oracle-"));
  execFileSync("git", ["init"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "factory-test@example.invalid"], { cwd: root });
  execFileSync("git", ["config", "user.name", "Factory Test"], { cwd: root });
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "tests/oracle.test.mjs"), 'import test from "node:test";\ntest("trusted oracle fixture", () => {});\n');
  execFileSync("git", ["add", "tests/oracle.test.mjs"], { cwd: root });
  execFileSync("git", ["commit", "-m", "fixture"], { cwd: root, stdio: "ignore" });
  return { root, baseSha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim() };
}

test("trusted Oracle binds exact base SHA and file hashes", (t) => {
  const { root, baseSha } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contract = createTrustedAcceptanceOracle({
    repositoryRoot: root, baseSha, taskId: "oracle-fixture-task", oracleTestFiles: ["tests/oracle.test.mjs"],
    workerAllowedPaths: ["lib/agent-factory-local-queue.mjs"],
  });
  const verified = verifyTrustedAcceptanceOracle({ repositoryRoot: root, contract, taskId: "oracle-fixture-task" });
  assert.equal(verified.valid, true);
  assert.equal(contract.schema_version, 2);
  assert.match(contract.contract_sha256, /^[a-f0-9]{64}$/);
  assert.equal(verified.base_sha, baseSha);
  assert.equal(verified.test_file_count, 1);
});

test("trusted Oracle rejects worker write overlap", (t) => {
  const { root, baseSha } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => createTrustedAcceptanceOracle({
    repositoryRoot: root, baseSha, taskId: "oracle-fixture-task", oracleTestFiles: ["tests/oracle.test.mjs"],
    workerAllowedPaths: ["tests/oracle.test.mjs"],
  }), /overlaps/);
});

test("trusted Oracle rejects Windows case-insensitive path aliases", (t) => {
  const { root, baseSha } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => createTrustedAcceptanceOracle({
    repositoryRoot: root,
    baseSha,
    taskId: "oracle-fixture-task",
    oracleTestFiles: ["tests/oracle.test.mjs"],
    workerAllowedPaths: ["tests/ORACLE.test.mjs"],
  }), /overlaps/);
  assert.throws(() => createTrustedAcceptanceOracle({
    repositoryRoot: root,
    baseSha,
    taskId: "oracle-fixture-task",
    oracleTestFiles: ["tests/oracle.test.mjs", "tests/ORACLE.test.mjs"],
  }), /unique/);
});

test("trusted Oracle accepts Windows CRLF checkout when Git blob identity is unchanged", (t) => {
  const { root, baseSha } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["config", "core.autocrlf", "true"], { cwd: root });
  const contract = createTrustedAcceptanceOracle({
    repositoryRoot: root,
    baseSha,
    taskId: "oracle-fixture-task",
    oracleTestFiles: ["tests/oracle.test.mjs"],
  });
  const path = join(root, "tests/oracle.test.mjs");
  const lf = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
  const crlf = lf.replace(/\n/g, "\r\n");
  writeFileSync(path, crlf);
  const written = readFileSync(path);
  assert.ok(written.includes(Buffer.from("\r\n")), "fixture must contain actual CRLF bytes");
  for (let index = 0; index < written.length; index += 1) {
    if (written[index] === 0x0a) assert.equal(written[index - 1], 0x0d, "fixture must not contain a bare LF");
  }
  const verified = verifyTrustedAcceptanceOracle({
    repositoryRoot: root,
    contract,
    taskId: "oracle-fixture-task",
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.oracle_sha256, contract.oracle_sha256);
});

test("trusted Oracle rejects a modified checkout file", (t) => {
  const { root, baseSha } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contract = createTrustedAcceptanceOracle({
    repositoryRoot: root, baseSha, taskId: "oracle-fixture-task", oracleTestFiles: ["tests/oracle.test.mjs"],
  });
  writeFileSync(join(root, "tests/oracle.test.mjs"), "tampered\n");
  assert.throws(() => verifyTrustedAcceptanceOracle({ repositoryRoot: root, contract, taskId: "oracle-fixture-task" }), /changed/);
});

test("trusted Oracle rejects an empty or untracked test source", (t) => {
  const { root, baseSha } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => createTrustedAcceptanceOracle({
    repositoryRoot: root, baseSha, taskId: "oracle-fixture-task", oracleTestFiles: ["tests/missing.test.mjs"],
  }));
});

test("trusted Oracle requires exact checked-out base SHA", (t) => {
  const { root } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => createTrustedAcceptanceOracle({
    repositoryRoot: root, baseSha: "0".repeat(40), taskId: "oracle-fixture-task", oracleTestFiles: ["tests/oracle.test.mjs"],
  }), /exact checked-out base SHA/);
});


test("complete contract digest binds task identity, base SHA and worker allowlist", (t) => {
  const { root, baseSha } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = {
    repositoryRoot: root,
    baseSha,
    taskId: "oracle-fixture-task",
    oracleTestFiles: ["tests/oracle.test.mjs"],
  };
  const first = createTrustedAcceptanceOracle({
    ...base,
    workerAllowedPaths: ["lib/agent-factory-local-queue.mjs"],
  });
  const differentAllowlist = createTrustedAcceptanceOracle({
    ...base,
    workerAllowedPaths: ["docs/local-factory.md"],
  });
  assert.equal(first.oracle_sha256, differentAllowlist.oracle_sha256);
  assert.notEqual(first.contract_sha256, differentAllowlist.contract_sha256);

  execFileSync("git", ["commit", "--allow-empty", "-m", "advance exact base"], {
    cwd: root, stdio: "ignore",
  });
  const nextBase = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root, encoding: "utf8",
  }).trim();
  const differentBase = createTrustedAcceptanceOracle({
    ...base,
    baseSha: nextBase,
    workerAllowedPaths: ["lib/agent-factory-local-queue.mjs"],
  });
  assert.equal(first.oracle_sha256, differentBase.oracle_sha256);
  assert.notEqual(first.contract_sha256, differentBase.contract_sha256);
  assert.throws(
    () => verifyTrustedAcceptanceOracle({
      repositoryRoot: root, contract: first, taskId: "different-task",
    }),
    /another task/,
  );
});

test("trusted Oracle accepts a maximum-size Git blob after Windows CRLF checkout expansion", (t) => {
  const { root } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "tests/oracle.test.mjs");
  const source = "//x\n".repeat(65_536);
  assert.equal(Buffer.byteLength(source), 256 * 1024, "tracked source must be exactly the Git blob limit");
  execFileSync("git", ["config", "core.autocrlf", "true"], { cwd: root });
  writeFileSync(path, source.replace(/\n/g, "\r\n"));
  execFileSync("git", ["add", "tests/oracle.test.mjs"], { cwd: root });
  execFileSync("git", ["commit", "-m", "maximum-size oracle fixture"], { cwd: root, stdio: "ignore" });
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const committedSize = Number(execFileSync("git", ["cat-file", "-s", "HEAD:tests/oracle.test.mjs"], {
    cwd: root, encoding: "utf8",
  }).trim());
  assert.equal(committedSize, 256 * 1024, "Git clean filters must preserve the 256 KiB blob limit");
  const checkoutBytes = readFileSync(path);
  assert.equal(checkoutBytes.length, 320 * 1024, "CRLF checkout should expand the fixture to 320 KiB");
  const contract = createTrustedAcceptanceOracle({
    repositoryRoot: root,
    baseSha,
    taskId: "oracle-fixture-task",
    oracleTestFiles: ["tests/oracle.test.mjs"],
  });
  const verified = verifyTrustedAcceptanceOracle({
    repositoryRoot: root,
    contract,
    taskId: "oracle-fixture-task",
  });
  assert.equal(verified.valid, true);
  assert.equal(verified.test_file_count, 1);
});

test("trusted Oracle still rejects an oversized committed Git blob", (t) => {
  const { root } = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "tests/oracle.test.mjs"), "//x\n".repeat(65_537));
  execFileSync("git", ["add", "tests/oracle.test.mjs"], { cwd: root });
  execFileSync("git", ["commit", "-m", "oversized oracle fixture"], { cwd: root, stdio: "ignore" });
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  assert.throws(() => createTrustedAcceptanceOracle({
    repositoryRoot: root, baseSha, taskId: "oracle-fixture-task", oracleTestFiles: ["tests/oracle.test.mjs"],
  }), { code: "TRUSTED_ORACLE_INVALID" });
});
