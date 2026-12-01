import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createGitHubActionsFactoryCoordinator,
  FACTORY_COORDINATOR_AUDIENCE,
} from "../lib/agent-factory-cross-executor-coordinator.mjs";
import { validateFactoryCoordinatorOidcIdentity } from "../lib/agent-factory-coordinator-oidc-identity.mjs";

const oidcUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "";
const oidcRequestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? "";
if (!oidcUrl || !oidcRequestToken) {
  throw new Error("Trusted Factory smoke requires GitHub Actions OIDC token request credentials.");
}
const tokenUrl = new URL(oidcUrl);
tokenUrl.searchParams.set("audience", FACTORY_COORDINATOR_AUDIENCE);
const tokenResponse = await fetch(tokenUrl, {
  method: "GET",
  headers: { authorization: "Bearer " + oidcRequestToken, accept: "application/json" },
  signal: AbortSignal.timeout(15_000),
});
if (!tokenResponse.ok) throw new Error("GitHub Actions OIDC identity request failed: HTTP " + tokenResponse.status);
const tokenBody = await tokenResponse.json();
if (typeof tokenBody.value !== "string") throw new Error("GitHub Actions OIDC identity response did not include a token.");
const tokenParts = tokenBody.value.split(".");
if (tokenParts.length !== 3) throw new Error("GitHub Actions OIDC identity token is malformed.");
const oidcClaims = JSON.parse(Buffer.from(tokenParts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
const oidcIdentity = validateFactoryCoordinatorOidcIdentity(oidcClaims);

const first = createGitHubActionsFactoryCoordinator();
const second = createGitHubActionsFactoryCoordinator();
if (!first || !second) {
  throw new Error("Factory coordinator smoke test requires GitHub Actions OIDC and coordinator endpoint configuration.");
}

const scopeKey = "repo/X84657465/global-citizen-ai-network/factory-smoke/" +
  process.env.GITHUB_RUN_ID + "/" + process.env.GITHUB_RUN_ATTEMPT;
const firstLease = await first.acquireLease(scopeKey, 5_000);
assert.equal(firstLease?.acquired, true, "first executor must acquire the empty lease");
assert.equal(firstLease.fencing_token, 1, "first lease generation must be one");
const renewedLease = await first.renewLease(firstLease, 5_000);
assert.equal(renewedLease?.renewed, true, "current lease owner must be able to renew");

const competingLease = await second.acquireLease(scopeKey, 5_000);
assert.equal(competingLease?.acquired, false, "a competing executor must not acquire an active lease");
assert.equal(competingLease.reason, "lease_held");

await new Promise((resolve) => setTimeout(resolve, 5_250));

const takeoverLease = await second.acquireLease(scopeKey, 60_000);
assert.equal(takeoverLease?.acquired, true, "second executor must reclaim the expired lease");
assert.equal(takeoverLease.fencing_token, firstLease.fencing_token + 1, "takeover must increment fencing token");
assert.equal(await first.assertLease(firstLease), false, "the old lease must be fenced out");

await assert.rejects(
  () => first.persistTaskState(firstLease, randomUUID(), { stage: "stale-writer" }),
  /factory coordinator persist_state failed/i,
  "stale executor must not persist state",
);

const persisted = await second.persistTaskState(takeoverLease, randomUUID(), {
  stage: "fencing-smoke",
  run_id: process.env.GITHUB_RUN_ID,
  status: "verified",
});
assert.equal(persisted?.persisted, true);
assert.equal(persisted?.version, 1);

const idempotencyKey = "a".repeat(64);
const payloadHash = "b".repeat(64);
const reservation = await second.reservePublication(
  takeoverLease,
  idempotencyKey,
  payloadHash,
  { task_id: "fencing-smoke", branch: "factory/local-task/fencing-smoke" },
);
assert.equal(reservation?.reserved, true);
const replay = await second.reservePublication(
  takeoverLease,
  idempotencyKey,
  payloadHash,
  { task_id: "fencing-smoke", branch: "factory/local-task/fencing-smoke" },
);
assert.equal(replay?.replayed, true, "same publication intent must be idempotent");
assert.equal(await second.recordPublication(
  takeoverLease,
  idempotencyKey,
  "failed",
  null,
  null,
), true);
assert.equal(await second.releaseLease(takeoverLease), true);

console.log(JSON.stringify({
  status: "FACTORY_CROSS_EXECUTOR_FENCING_PASSED",
  candidate: {
    pr_number: oidcIdentity.candidate_pr_number,
    head_sha: oidcIdentity.candidate_head_sha,
  },
  oidc_identity_validated: true,
  oidc_identity: oidcIdentity,
  scope_key: scopeKey,
  initial_fencing_token: firstLease.fencing_token,
  takeover_fencing_token: takeoverLease.fencing_token,
  stale_executor_rejected: true,
  durable_state_version: persisted.version,
  publication_intent_recorded: true,
}));
