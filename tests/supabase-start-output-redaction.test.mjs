import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readCiPortConfig, startIsolatedSupabase } from "../scripts/start-ci-supabase.mjs";
import { redactSupabaseStartOutput } from "../scripts/redact-supabase-start-output.mjs";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");

test("redacts Supabase named key rows and preserves useful diagnostics", () => {
  const secrets = [
    "anon key: eyJabcdefghijk.abcdefghijk.abcdefghijk",
    "service_role key: eyJserviceRole.abcdefghijk.abcdefghijk",
    "publishable key: sb_publishable_local_example",
    "secret key: sb_secret_local_example",
    "Storage Access Key: storage_access_example",
    "Storage Secret Key: storage_secret_example",
  ];
  const input = ["Starting local Supabase", "API URL: http://127.0.0.1:54321", ...secrets, "migration failed: relation missing"].join("\n");
  const output = redactSupabaseStartOutput(input);

  for (const secret of [
    "eyJabcdefghijk.abcdefghijk.abcdefghijk",
    "eyJserviceRole.abcdefghijk.abcdefghijk",
    "sb_publishable_local_example",
    "sb_secret_local_example",
    "storage_access_example",
    "storage_secret_example",
  ]) assert.equal(output.includes(secret), false, "secret must not survive redaction");

  assert.match(output, /\[REDACTED\]/);
  assert.match(output, /API URL: http:\/\/127\.0\.0\.1:54321/);
  assert.match(output, /migration failed: relation missing/);
});

test("redacts JWT-shaped values and database URL passwords outside named rows", () => {
  const input = [
    "diagnostic token eyJabcdefghijk.abcdefghijk.abcdefghijk",
    "Database URL: postgresql://postgres:local_password@127.0.0.1:54322/postgres",
    "JWT_SECRET=local_jwt_secret",
    "Access Key=local_access_secret",
  ].join("\n");
  const output = redactSupabaseStartOutput(input);

  for (const secret of ["eyJabcdefghijk.abcdefghijk.abcdefghijk", "local_password", "local_jwt_secret", "local_access_secret"]) {
    assert.equal(output.includes(secret), false);
  }
  assert.match(output, /postgresql:\/\/postgres:\[REDACTED\]@127\.0\.0\.1:54322/);
});


test("redacts Supabase Storage access and secret key values in bordered CLI table rows", () => {
  const input = [
    "? Access Key ? local_storage_access_value ?",
    "? Secret Key ? local_storage_secret_value ?",
    "│ Access Key │ local_unicode_access_value │",
    "│ Secret Key │ local_unicode_secret_value │",
  ].join("\n");
  const output = redactSupabaseStartOutput(input);

  for (const secret of [
    "local_storage_access_value",
    "local_storage_secret_value",
    "local_unicode_access_value",
    "local_unicode_secret_value",
  ]) assert.equal(output.includes(secret), false, "table credential value must not survive redaction");

  assert.match(output, /Access Key/);
  assert.match(output, /Secret Key/);
  assert.equal((output.match(/\[REDACTED\]/g) || []).length, 4);
});

test("redaction is idempotent", () => {
  const once = redactSupabaseStartOutput("secret key: sb_secret_example");
  assert.equal(redactSupabaseStartOutput(once), once);
});

test("CI invokes the isolated Supabase start wrapper and stops on a nonzero exit", () => {
  const start = workflow.indexOf("      - name: Start isolated Supabase and apply migrations");
  assert.ok(start >= 0);
  const next = workflow.indexOf("\n      - name:", start + 1);
  const section = workflow.slice(start, next);
  assert.match(section, /node scripts\/start-ci-supabase\.mjs/);
  assert.match(section, /if \(\$LASTEXITCODE -ne 0\) \{ throw /);
});

const config = 'project_id = "gcan-ci-47332564434"\n\n[api]\nport = 38162\n\n[db]\nport = 38163\nshadow_port = 38164\n';
const collision = "failed to start docker container: driver failed programming external connectivity: failed to bind host port 0.0.0.0:38162/tcp: address already in use";
const success = { status: 0, output: "ready" };
const fail = output => ({ status: 1, output });
async function simulate({ starts, stop = success, source = config, replacement = [27002, 27003, 27004] }, outcomes) {
  return startIsolatedSupabase({
    config: source, runId: "47332564434",
    run: args => { outcomes.calls.push(args); return args[0] === "stop" ? stop : starts.shift(); },
    pickPorts: async () => replacement,
    saveConfig: async updated => { outcomes.configs.push(updated); },
    report: message => outcomes.logs.push(message),
  });
}
const observations = () => ({ calls: [], configs: [], logs: [] });

test("exact allocated bind collision cleans only the run project and retries once with a fresh block", async () => {
  const observed = observations();
  await simulate({ starts: [fail("Publishable key: sb_publishable_testtoken\nerror from registry: Rate exceeded\n" + collision), success] }, observed);
  assert.deepEqual(observed.calls.map(args => args[0]), ["start", "stop", "start"]);
  assert.deepEqual(observed.calls[1], ["stop", "--no-backup", "--project-id", "gcan-ci-47332564434"]);
  assert.deepEqual(readCiPortConfig(observed.configs[0], "47332564434").ports, [27002, 27003, 27004]);
  assert.doesNotMatch(observed.logs.join("\n"), /sb_publishable_testtoken/);
  assert.match(observed.logs.join("\n"), /\[REDACTED\]/);
});

test("registry, migration, and unrelated port failures are never retried", async () => {
  for (const error of ["error from registry: Rate exceeded", "migration failed: SQLSTATE 42P01",
    collision.replace("38162", "38169"), collision + "\nmigration failed: SQLSTATE 42P01",
    "could not bind because permission denied", collision + "\n" + collision]) {
    const observed = observations();
    await assert.rejects(simulate({ starts: [fail(error)] }, observed), /startup or migration application failed/);
    assert.equal(observed.calls.length, 1);
    assert.equal(observed.configs.length, 0);
  }
});

test("failed cleanup, repeated collisions, and unowned config fail closed", async () => {
  const cleanup = observations();
  await assert.rejects(simulate({ starts: [fail(collision)], stop: fail("stop failed") }, cleanup), /cleanup failed/);
  assert.equal(cleanup.calls.length, 2);
  assert.equal(cleanup.configs.length, 0);
  const again = observations();
  await assert.rejects(simulate({ starts: [fail(collision), fail(collision.replace("38162", "27002"))] }, again), /after port reselection/);
  assert.equal(again.calls.length, 3);
  const foreign = observations();
  await assert.rejects(simulate({ starts: [], source: config.replace("47332564434", "123") }, foreign), /outside this CI run/);
  assert.equal(foreign.calls.length, 0);
});
