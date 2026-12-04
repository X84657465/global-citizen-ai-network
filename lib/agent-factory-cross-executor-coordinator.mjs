import { createHash, randomUUID } from "node:crypto";
import { validateLocalPublicationCheckpointShape } from "./agent-factory-local-publication-contract.mjs";

export const FACTORY_COORDINATOR_AUDIENCE = "gcan-factory-control-plane";
export const FACTORY_WORKER_SCOPE = "repo/X84657465/global-citizen-ai-network/factory-worker";

/**
 * Serialize the V2 Issue reservation with local Issue intake. The local path
 * writes its immutable intent under the same repository worker lease; V2 must
 * observe that intent before committing its GitHub-backed task reservation.
 */
export async function reserveV2IssueWithSharedCoordinator({
  coordinator,
  issueNumber,
  reserve,
  leaseMs = 300_000,
} = {}) {
  if (!coordinator || typeof coordinator.acquireLease !== "function" ||
      typeof coordinator.assertLease !== "function" ||
      typeof coordinator.getIssueIntakeIntent !== "function" ||
      typeof coordinator.releaseLease !== "function" ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1 ||
      typeof reserve !== "function" ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) {
    throw new TypeError("V2 reservation requires the authenticated shared coordinator, a valid Issue number and a reserve callback.");
  }
  const lease = await coordinator.acquireLease(FACTORY_WORKER_SCOPE, leaseMs);
  if (lease?.acquired !== true || lease.scope_key !== FACTORY_WORKER_SCOPE ||
      typeof lease.lease_token !== "string" ||
      !Number.isSafeInteger(lease.fencing_token) || lease.fencing_token < 1) {
    throw new Error("V2 reservation could not acquire the shared Factory worker lease.");
  }
  try {
    if (await coordinator.assertLease(lease) !== true) {
      throw new Error("V2 reservation shared Factory worker lease is not current.");
    }
    const intent = await coordinator.getIssueIntakeIntent(lease, issueNumber);
    if (intent?.reserved === true) {
      throw new Error("Issue #" + issueNumber + " already has a durable local Factory intake reservation; V2 reservation is blocked.");
    }
    if (intent?.reserved !== false || intent.replayed !== false || intent.payload !== null) {
      throw new Error("Shared Factory coordinator did not return an authoritative empty Issue intake intent.");
    }
    if (await coordinator.assertLease(lease) !== true) {
      throw new Error("V2 reservation lost the shared Factory worker lease before durable state mutation.");
    }
    const result = await reserve();
    if (await coordinator.assertLease(lease) !== true) {
      throw new Error("V2 reservation lost the shared Factory worker lease during durable state mutation.");
    }
    return result;
  } finally {
    // Expiry is the recovery path if the coordinator is temporarily unavailable.
    try { await coordinator.releaseLease(lease); } catch { /* do not mask the durable reservation result */ }
  }
}
const REQUEST_TIMEOUT_MS = 15_000;

export async function flushFactoryCoordinatorOutbox({ queue, coordinator, lease }) {
  // Keep replay ordered, bounded, and resumable. A missing receipt must leave
  // that entry and every successor durable for the next authenticated attempt.
  for (let batch = 0; batch < 4; batch += 1) {
    const entries = queue.listPendingCoordinatorStates();
    if (entries.length === 0) return;
    for (const entry of entries) {
      const receipt = await coordinator.persistTaskState(lease, entry.event_id, entry.state);
      if (receipt?.persisted !== true || !Number.isSafeInteger(receipt.version) || receipt.version < 1) {
        throw new Error("Durable Factory state delivery was not confirmed; the event is still in SQLite.");
      }
      if (!queue.acknowledgeCoordinatorState(entry.event_id)) {
        throw new Error("Factory outbox acknowledgment did not remove the expected event.");
      }
    }
  }
  if (queue.listPendingCoordinatorStates({ limit: 1 }).length > 0) {
    throw new Error("Factory state delivery still has pending events.");
  }
}

export async function persistFactoryPublicationCheckpoint({
  queue, coordinator = null, lease = null, taskId, value, remotePullPresent = false,
} = {}) {
  if (!queue || typeof queue.recordPublication !== "function" ||
      typeof taskId !== "string" || !taskId ||
      !value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("A local queue, task id, and publication checkpoint are required.");
  }
  if (Boolean(coordinator) !== Boolean(lease)) {
    throw new TypeError("A Factory coordinator and current lease must be supplied together.");
  }
  let sharedBranchCheckpoint = false;
  if (coordinator) {
    if (!["prepared", "branch_created", "draft_pr_created"].includes(value.state)) {
      throw new TypeError("Unsupported cross-executor publication checkpoint state.");
    }
    // Reject malformed stage fields before reserving or mutating shared state.
    validateLocalPublicationCheckpointShape(value);
    // Replay the same immutable reservation on every checkpoint to refresh the
    // current lease fence and obtain the authoritative shared publication state.
    const reservationPayload = {
      idempotency_key: value.idempotency_key,
      repository: value.repository,
      base_branch: value.base_branch,
      base_sha: value.base_sha,
      contract_sha256: value.contract_sha256,
      target_sha256: value.target_sha256,
      branch: value.branch,
      patch_sha256: value.patch_sha256,
      state: "prepared",
    };
    const payloadHash = createHash("sha256").update(JSON.stringify(reservationPayload)).digest("hex");
    const reservation = await coordinator.reservePublication(
      lease, value.idempotency_key, payloadHash, reservationPayload,
    );
    if (reservation?.reserved !== true) {
      throw new Error("Durable cross-executor publication intent was not reserved.");
    }
    if (typeof reservation.replayed !== "boolean" ||
        !["reserved", "branch_created", "published", "reconciled"].includes(reservation.status) ||
        (!reservation.replayed && reservation.status !== "reserved")) {
      throw new Error("Durable publication reservation returned an invalid or failed authoritative state.");
    }
    sharedBranchCheckpoint = value.state === "prepared" && reservation.status === "branch_created" && !remotePullPresent;
    if (reservation.status === "published" && remotePullPresent !== true) {
      throw new Error("Published coordinator intent has no matching remote PR; refusing to recreate publication.");
    }
    if (reservation.status === "reconciled" && remotePullPresent !== true) {
      throw new Error("Reconciled coordinator intent has no matching remote PR; refusing to recreate publication.");
    }
    if (value.state === "branch_created") {
      if (["published", "reconciled"].includes(reservation.status)) {
        throw new Error("Coordinator publication is already advanced beyond the branch checkpoint; refusing a local regression.");
      }
      const recorded = await coordinator.recordPublication(
        lease, value.idempotency_key, "branch_created", value.branch, null, value.commit_sha, null,
      );
      if (recorded !== true) {
        throw new Error("Durable cross-executor branch checkpoint was not recorded.");
      }
    } else if (value.state === "draft_pr_created") {
      if (remotePullPresent !== true) {
        throw new Error("A verified remote Draft PR is required before recording the publication checkpoint.");
      }
      // A terminal reconciled intent may rehydrate SQLite only after the publisher
      // has independently verified the exact remote Draft PR and immutable tree.
      const status = reservation.status === "reconciled" ? "reconciled" : "published";
      const recorded = await coordinator.recordPublication(
        lease, value.idempotency_key, status, value.branch, value.pull_request_number,
        value.commit_sha, value.pull_request_url,
      );
      if (recorded !== true) {
        throw new Error("Durable cross-executor publication result was not recorded.");
      }
    }
  }
  // If SQLite fails, the remote checkpoint remains durable and the next lease owner can replay it.
  const local = await queue.recordPublication(taskId, value);
  return sharedBranchCheckpoint ? { ...local, shared_branch_checkpoint: true } : local;
}

function base64UrlJson(segment) {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
}

function firstRow(data) {
  return Array.isArray(data) ? data[0] ?? null : data;
}

export function createGitHubActionsFactoryCoordinator({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const endpoint = env.GCAN_FACTORY_COORDINATOR_URL ?? "";
  const apiKey = env.GCAN_FACTORY_COORDINATOR_ANON_KEY ?? "";
  const oidcUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "";
  const oidcRequestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const runAttempt = env.GITHUB_RUN_ATTEMPT ?? "";
  const repository = env.GITHUB_REPOSITORY ?? "";
  const configured = Boolean(endpoint && apiKey && oidcUrl && oidcRequestToken &&
    /^[0-9]+$/.test(runId) && /^[0-9]+$/.test(runAttempt) &&
    repository === "X84657465/global-citizen-ai-network");
  if (!configured) return null;
  if (typeof fetchImpl !== "function") throw new TypeError("A Fetch implementation is required.");

  const ownerId = "github-actions:" + runId + ":" + runAttempt;
  const requestId = randomUUID();
  let cachedToken = null;
  let tokenExpiresAt = 0;

  async function getOidcToken() {
    if (cachedToken && tokenExpiresAt > Date.now() + 30_000) return cachedToken;
    const url = new URL(oidcUrl);
    url.searchParams.set("audience", FACTORY_COORDINATOR_AUDIENCE);
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { authorization: "Bearer " + oidcRequestToken, accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("GitHub Actions OIDC token request failed: HTTP " + response.status);
    const body = await response.json();
    if (typeof body.value !== "string") throw new Error("GitHub Actions OIDC response did not include a token.");
    const parts = body.value.split(".");
    if (parts.length !== 3) throw new Error("GitHub Actions OIDC token is malformed.");
    const claims = base64UrlJson(parts[1]);
    if (typeof claims.exp !== "number" || claims.exp <= Date.now() / 1000) {
      throw new Error("GitHub Actions OIDC token is expired or has no expiry.");
    }
    cachedToken = body.value;
    tokenExpiresAt = claims.exp * 1000;
    return cachedToken;
  }

  async function call(action, args) {
    const token = await getOidcToken();
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        apikey: apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ action, args }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let body;
    try { body = await response.json(); } catch { throw new Error("Factory coordinator returned invalid JSON."); }
    if (!response.ok || body?.ok !== true) {
      const reason = typeof body?.error === "string" ? body.error : "HTTP " + response.status;
      const dbStatus = reason === "factory_database_operation_rejected" &&
        Number.isInteger(body.status) && body.status >= 400 && body.status <= 599
        ? " (database HTTP " + body.status + ")" : "";
      throw new Error("Factory coordinator " + action + " failed: " + reason + dbStatus);
    }
    return body.data;
  }

  function leaseArgs(lease) {
    if (!lease || typeof lease.scope_key !== "string" ||
        typeof lease.lease_token !== "string" ||
        !Number.isSafeInteger(lease.fencing_token) ||
        lease.fencing_token < 1) {
      throw new TypeError("A valid Factory coordinator lease is required.");
    }
    return {
      p_scope_key: lease.scope_key,
      p_owner_id: ownerId,
      p_request_id: requestId,
      p_lease_token: lease.lease_token,
      p_fencing_token: lease.fencing_token,
    };
  }

  return Object.freeze({
    ownerId,
    requestId,
    async acquireLease(scopeKey, leaseMs = 300_000) {
      const row = firstRow(await call("acquire", {
        p_scope_key: scopeKey,
        p_owner_id: ownerId,
        p_request_id: requestId,
        p_lease_ms: leaseMs,
      }));
      return row ? { ...row, scope_key: scopeKey } : null;
    },
    async renewLease(lease, leaseMs = 300_000) {
      const row = firstRow(await call("renew", { ...leaseArgs(lease), p_lease_ms: leaseMs }));
      return row ?? { renewed: false, expires_at: null };
    },
    async assertLease(lease) {
      return await call("assert", leaseArgs(lease)) === true;
    },
    async releaseLease(lease) {
      return await call("release", leaseArgs(lease)) === true;
    },
    async persistTaskState(lease, eventId, state) {
      return firstRow(await call("persist_state", {
        ...leaseArgs(lease), p_event_id: eventId, p_state: state,
      }));
    },
    async getIssueIntakeIntent(lease, issueNumber) {
      if (lease?.scope_key !== FACTORY_WORKER_SCOPE || !Number.isSafeInteger(issueNumber) || issueNumber < 1) {
        throw new TypeError("Issue intake requires the shared Factory worker scope and a valid Issue number.");
      }
      return firstRow(await call("issue_intake_intent", {
        ...leaseArgs(lease), p_issue_number: issueNumber, p_payload: null,
      }));
    },
    async reserveIssueIntakeIntent(lease, issueNumber, payload) {
      if (lease?.scope_key !== FACTORY_WORKER_SCOPE || !Number.isSafeInteger(issueNumber) || issueNumber < 1 ||
          !payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new TypeError("Issue intake requires the shared Factory worker scope, Issue number and task payload.");
      }
      const receipt = firstRow(await call("issue_intake_intent", {
        ...leaseArgs(lease), p_issue_number: issueNumber, p_payload: payload,
      }));
      if (receipt?.reserved !== true || typeof receipt.replayed !== "boolean" ||
          !receipt.payload || typeof receipt.payload !== "object" || Array.isArray(receipt.payload)) {
        throw new Error("Durable Issue intake intent was not confirmed.");
      }
      return receipt;
    },
    async reservePublication(lease, idempotencyKey, payloadHash, payload) {
      return firstRow(await call("reserve_publication", {
        ...leaseArgs(lease),
        p_idempotency_key: idempotencyKey,
        p_payload_hash: payloadHash,
        p_payload: payload,
      }));
    },
    async recordPublication(
      lease, idempotencyKey, status, branchName = null, pullRequestNumber = null,
      commitSha = null, pullRequestUrl = null,
    ) {
      if (typeof idempotencyKey !== "string" || !/^[a-f0-9]{64}$/.test(idempotencyKey)) {
        throw new TypeError("A valid publication idempotency key is required.");
      }
      if (status === "branch_created") {
        if (typeof branchName !== "string" || !branchName ||
            typeof commitSha !== "string" || !/^[a-f0-9]{40}$/.test(commitSha) ||
            pullRequestNumber !== null || pullRequestUrl !== null) {
          throw new TypeError("A branch-created checkpoint requires one branch and commit, without a PR.");
        }
      } else if (status === "published" || status === "reconciled") {
        if (typeof branchName !== "string" || !branchName ||
            typeof commitSha !== "string" || !/^[a-f0-9]{40}$/.test(commitSha) ||
            !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1 ||
            typeof pullRequestUrl !== "string" ||
            !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/.test(pullRequestUrl) ||
            pullRequestUrl.toLowerCase() !== ("https://github.com/" + repository + "/pull/" + pullRequestNumber).toLowerCase()) {
          throw new TypeError("A published checkpoint requires its exact branch, commit, PR number and canonical URL.");
        }
      } else if (status !== "failed" || pullRequestNumber !== null || pullRequestUrl !== null) {
        throw new TypeError("Unsupported or malformed publication checkpoint.");
      }
      const args = {
        ...leaseArgs(lease),
        p_idempotency_key: idempotencyKey,
        p_status: status,
        p_branch_name: branchName,
        p_pull_request_number: pullRequestNumber,
      };
      // Keep null trailing defaults out of the request body. The deployed main
      // RPC has nine parameters; the branch-checkpoint migration adds two
      // defaulted parameters, so the same nine-argument failed checkpoint
      // remains compatible before and after that migration is applied.
      if (commitSha !== null) args.p_commit_sha = commitSha;
      if (pullRequestUrl !== null) args.p_pull_request_url = pullRequestUrl;
      return await call("record_publication", args) === true;
    },
  });
}
