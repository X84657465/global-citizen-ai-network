# Factory → GCAN Product Adapter — Acceptance Matrix

**Status:** GPT4 Product contract work product; proposed test/acceptance criteria only.  
**Base reviewed:** `main@c55779acb78ed52d2681a1b3563cc4b000c82cab`.  
**Companion contract:** `docs/architecture/agent-factory-product-read-adapter.md`.  
**Activation:** Not authorization to implement the adapter, connect B Runtime, or bypass Factory V2 acceptance.

## 1. Ownership and trust boundaries

| Concern | Owner | Required invariant |
|---|---|---|
| Factory task state, queue, lease, worker, Runner/Sandbox, candidate publication | A / Factory | B receives a sanitized projection only; B cannot mutate or orchestrate Factory |
| Product identity, workspace membership, roles, tenant mapping, API policy | B / Product | Derive caller and workspace from authenticated server session; never trust client-supplied workspace identifiers |
| Adapter service identity and authorization | A + B jointly | Authenticate the calling service and authorize the requested operation; opaque IDs are references, not credentials |
| Independent Factory acceptance | GPT3 / authorized reviewer | Exact candidate SHA and evidence; GPT1/GPT4 self-review is not independent approval |

## 2. Normative service-to-service security requirements

The existing read-adapter proposal specifies server-side authorization but leaves the wire-level service identity lifecycle open. Before implementation, the adapter design MUST define:

1. **Identity:** dedicated service principal per environment; explicit issuer, audience, subject, and narrowly scoped read permission. Human user tokens and browser-held credentials MUST NOT be accepted as adapter service credentials.
2. **Credential lifetime:** short-lived credentials, bounded clock skew, rotation without downtime, emergency revocation, and documented key ownership. No long-lived static shared secret in application config or client bundles.
3. **Replay and transport:** TLS is mandatory. The adapter MUST enforce request-level replay resistance for every accepted credential; a token mechanism without an enforceable replay defense MUST NOT be accepted. Bind each authorization to a unique request nonce or equivalent one-time request identifier, enforce uniqueness atomically within a documented retention window that covers credential validity and maximum accepted clock skew, and reject duplicate/replayed requests (including a still-valid credential replayed with the same or a different request). A and B MUST define nonce generation, scope, uniqueness, retention, and expiry behavior before implementation. Also reject expired/not-yet-valid tokens, wrong issuer/audience, missing scope, malformed signatures, and revoked credentials. Never log bearer material.
4. **Least privilege:** read-only operation scope limited to the required projection and task references. No create, claim, retry, cancel, lease, publish, state-transition, or arbitrary URL/log retrieval endpoint.
5. **Tenant binding:** B authenticates the end user, derives workspace membership, and sends only a server-authorized request. A verifies the trusted integration identity and the server-created task-to-workspace binding. A caller-provided `workspaceRef` cannot grant access.
6. **Reference lifecycle:** opaque references must be unguessable, tenant-bound, non-sequential, non-enumerable, expiring or revocable, and safe against substitution between task/candidate/evidence types. A reference is not a bearer authorization token.

The exact token technology is an implementation choice; these invariants are not.

## 3. Exact evidence and freshness contract

A candidate terminal result is valid only when the projection verifies the required evidence tuple or tuples for its scope. Each tuple is independently bound to trusted GitHub metadata:

`(repository_id, repository_full_name, workflow_id, workflow_path, event, pull_request_number, head_ref, base_ref, full_head_sha, run_id, run_attempt, required_checks)`

A Factory local-loop candidate requires **two distinct tuples**: (1) the `pull_request` CI tuple and (2) the `workflow_dispatch` Local Loop tuple. Each tuple has its own workflow ID/path, event, run ID, run attempt, and required-check set; do not collapse both executions into one run ID or require their jobs to belong to the same run. Both tuples MUST independently resolve through trusted GitHub metadata to the same repository ID and canonical full name, current PR number, candidate head ref, allowed base ref, and full 40-character candidate SHA. Verify the PR association for the dispatch run using trusted metadata, not a client-supplied PR number or workflow input. The run ID and attempt are scoped to their own tuple.

The trust anchor MUST use explicitly allowlisted workflow IDs, paths, and events. Verify those fields from trusted GitHub metadata and bind every tuple to the same repository ID and canonical full name, PR number, head ref, allowed base ref, and full candidate SHA. The required check set and candidate scope MUST come from a version-controlled policy maintained outside the candidate PR. The policy classifies scope using trusted repository and Factory task metadata; candidate or client claims and the jobs that happen to run cannot determine it.

- **Standard PRs:** The trusted base ref is `main`. Require an exact-head `pull_request` tuple for `.github/workflows/ci.yml` with all three jobs successful: `Windows Runner quality gates — tests, types, lint, audit and production build`, `Windows Supabase migrations, PostgreSQL and RLS integration`, and `Windows Ollama and local execution integration`.
- **Factory local-loop PRs:** The trusted base ref is `feat/factory-local-loop-v1`. Require a `pull_request` CI tuple for `.github/workflows/ci.yml` with the same three jobs successful, plus a separate allowlisted `workflow_dispatch` tuple for `.github/workflows/factory-local-loop-windows-validation.yml`. In the dispatch tuple, require the `Windows local queue, worker and SQLite read-back` job and successful source syntax, cross-executor lease fencing, local queue/adapter/worker/process-tree tests, SQLite task read-back, and real Ollama-to-sandbox task read-back steps in that tuple's selected attempt. Both tuples must bind to the same current PR, base ref, candidate head ref, and full SHA as described above. A push run on the Factory base branch cannot substitute for evidence on a separate candidate head.

Factory-scoped candidates targeting other bases, or candidates whose scope or base cannot be verified, are outside this acceptance policy and MUST NOT fall back to standard PR rules. A skipped required job or step leaves the evidence incomplete, including for bot-generated Factory local-task PRs whose standard CI integration jobs are skipped.

Workflow identity and path do not establish content trust. Before projecting success, the adapter MUST verify that each required run executed workflow definitions (including reusable workflows it invokes) from an approved, immutable revision or that an independent policy verified the executed definitions match that trusted revision. If the candidate PR modifies any workflow definition covered by the trust anchor, or if the executed definitions cannot be verified, the projection MUST treat that run as unverifiable and MUST NOT project success. As part of the design approval in Section 7, the A and B owners MUST select and document the trusted source, covered definitions, and verification method before adapter implementation. The candidate PR cannot control the trusted source or the policy.

For a given trusted workflow, select the newest matching run for the exact PR/ref/SHA by `created_at` (use run ID as deterministic tie-breaker), then evaluate that run's latest attempt. A newer pending, failed, skipped, cancelled, or incomplete authoritative run MUST NOT fall back to an older successful run. The selected run and every required job must belong to the same repository, workflow, event, PR, SHA, run ID, and attempt.

<!-- /coderabbit-ai-generated:v1 -->

- SHA must be the full 40-character commit identifier, not a branch name or abbreviated prefix.
- Run ID and attempt must refer to the same PR candidate SHA. A later attempt supersedes an earlier attempt for the same candidate.
- A new candidate SHA invalidates all previous terminal CI evidence immediately for the new head.
- Queued, pending, in-progress, skipped, cancelled, neutral, missing, rate-limited, or unverifiable evidence MUST NOT map to success.
- A failed terminal attempt maps to `not_passed`; missing or unverifiable evidence maps to `pending` or CI `unavailable`, never success.
- A success means only that the configured checks passed for that exact attempt. It is not merge, deployment, billing, or production authorization.
- Timestamps are UTC RFC 3339 and come from the verified attempt, not synthesized from task timestamps.

### Cache and projection versioning

Every projection response must carry a monotonic projection version or equivalent server-generated freshness token plus `updatedAt`. Define a bounded maximum cache age and invalidation behavior for candidate SHA change, new CI attempt, cancellation, supersession, task closure, reference revocation, and workspace membership changes. Cache keys must include tenant identity and opaque resource reference; cross-tenant cache reuse is forbidden. A stale cached success must never survive a newer SHA/attempt.

## 4. Failure behavior

- Unknown internal Factory state, unknown contract version, malformed required field, tuple mismatch, or ambiguous attempt: fail closed.
- Unknown failure code: map to `unknown`; do not pass raw exception text, workflow names, log excerpts, host paths, or arbitrary URLs to the client.
- Authentication failure: deny without disclosing whether a task/reference exists.
- Authorization failure and cross-tenant reference substitution: deny; emit privacy-minimized security audit event.
- Adapter unavailable or stale source: return an explicit unavailable response; do not replay a previous success as current.
- Rate limiting: bounded retry guidance; no hidden mutation/retry of Factory work.

## 5. Required acceptance test matrix

| ID | Scenario | Expected result |
|---|---|---|
| AUTH-01 | Valid service identity, issuer, audience, scope, and active credential | Read-only projection allowed |
| AUTH-02 | Expired, not-yet-valid, malformed, revoked, wrong-issuer, or wrong-audience credential | Denied; no task data disclosed |
| AUTH-03 | Missing read scope or write/privileged scope presented to read endpoint | Denied; no mutation endpoint exists |
| AUTH-04 | Credential rotation overlap and emergency revocation | New credential works; revoked credential fails within documented bound |
| AUTH-05 | Replay of expired or request-bound credential | Denied |
| AUTH-06 | Replay an otherwise valid, unexpired credential/request (same nonce or duplicated request identifier) | Denied; nonce uniqueness is enforced atomically for the documented retention window |
| TENANT-01 | Workspace A user requests task owned by workspace B | Denied without existence disclosure |
| TENANT-02 | Client changes `workspaceRef` while keeping another task reference | Denied; workspace derived from B session |
| TENANT-03 | Substitute taskRef, candidateRef, or evidenceRef across tenants/resource types | Denied |
| REF-01 | Enumerate sequential/guessed references | No enumeration; unguessable opaque refs and uniform denial |
| REF-02 | Expired or revoked reference | Denied; audit event emitted |
| EVID-01 | Exact trust-anchored tuple matches current PR head and terminal successful run attempt, with every configured required check passed | Success projection permitted |
| EVID-07 | Otherwise matching tuple comes from an untrusted workflow or event, wrong repository/ref/PR association, or lacks any configured required check | Never success; unavailable/unknown |
| EVID-08 | Newer authoritative run for the same PR/ref/SHA is pending, failed, skipped, cancelled, or incomplete while an older run succeeded | Newer run governs; never fall back to stale success |
| EVID-02 | Same run ID but wrong SHA, PR number, repository, or attempt | No success; unavailable/unknown |
| EVID-03 | New SHA exists while prior SHA had successful CI | Prior success invalidated for new candidate |
| EVID-04 | Earlier attempt succeeded, later attempt is pending/failure/cancelled | Latest authoritative attempt governs; no stale success |
| EVID-05 | CI queued, pending, skipped, cancelled, neutral, missing, rate-limited, or logs unavailable | Never `passed`; no terminal evidenceRef |
| EVID-06 | Missing or malformed full SHA / run ID / attempt | Fail closed |
| CACHE-01 | Cached success followed by new SHA or attempt | Cache invalidated; old success not served |
| CACHE-02 | Same opaque ref requested by two tenants | Tenant-scoped cache isolation |
| CACHE-03 | Membership revoked or reference revoked while cache exists | Access denied within documented invalidation bound |
| MAP-01 | Unknown internal task state or failure code | Fail closed / public `unknown`; no raw value leak |
| PRIV-01 | Projection serialization | No lease, Runner, worker prompt, patch, raw logs, secrets, environment, host path, retry counter, or private transition detail |
| API-01 | Client attempts create/claim/retry/cancel/publish/state mutation | No such B-facing capability; request rejected |
| AVAIL-01 | A adapter or source CI unavailable | Explicit unavailable state; never reuse old success |
| RATE-01 | Adapter rate limit | Bounded retry metadata; no implicit Factory retry or task mutation |
| VERSION-01 | Unknown major contract version | Fail closed |
| VERSION-02 | Unknown additive field under supported version | Ignore safely; preserve required-field validation |
| AUDIT-01 | Auth denial, tenant mismatch, reference substitution, revocation | Privacy-minimized audit record without credentials or sensitive payload |

## 6. Contract test implementation guidance

- Keep tests split into schema/unit tests, A projection integration tests, B authorization/tenant tests, cache invalidation tests, and adversarial security tests.
- Use deterministic fixtures with two tenants, at least two candidate SHAs, two CI run IDs, and multiple attempts. Include stale-success/new-failure and stale-success/new-pending sequences.
- Assert both positive behavior and forbidden data absence. Snapshot tests alone are insufficient for authorization or freshness.
- Test the real adapter boundary, not only a mocked DTO mapper. Mocks may supplement but cannot replace service-auth, tenant-binding, revocation, and cache integration tests.
- Test that every B endpoint remains read-only. Do not add Factory mutation APIs as a shortcut to product UX.
- Record exact source SHA, test command, test result, and artifact/run identity for every acceptance execution.

## 7. Sequencing and release gates

1. GPT1/Factory completes and publishes the accepted Factory V2 evidence.
2. GPT3 independently reviews Factory security, durability, recovery, execution isolation, and exact-head acceptance.
3. A and B owners approve the service identity, tenant binding, reference lifecycle, freshness, and failure mapping design.
4. Implement the read-only adapter and B consumer only after the preceding gates.
5. Pass all applicable tests in Section 5 against the exact release candidate; attach exact SHA and run evidence.
   <!-- coderabbit-ai-generated:v1 -->

   <!-- coderabbit-ai-generated-section:v1:e7b746de9a01766d1c297838169e53663abad47550887b5867442fcf1f5b7f06 -->

   Before release, complete independent security and product review of the implemented adapter; the Factory review and A/B owners' design approval do not replace this review.

   <!-- /coderabbit-ai-generated:v1 -->
6. Keep B Runtime disabled until the authorized release gate explicitly accepts it.

**Current disposition:** design/test criteria only. No adapter implementation, Factory state access, B Runtime activation, merge authorization, or replacement for GPT3 independent review is implied.


## GPT-4 Round 149 — current-main source and contract freshness checkpoint (2026-11-30)

**Reviewed main:** `c55779acb78ed52d2681a1b3563cc4b000c82cab`  
**Companion read-adapter proposal blob:** `5be7f9f4b1d19c5c210b062d914e41a944d5d407`  
**This document before checkpoint:** `0c8d76952815d6b1acd42c30a6e6600aff66af06`

### Current implementation boundary (read-only inspection)
- The repository `app/api` directory currently exposes `admin`, `ai`, `auth`, `contribution`, `conversations`, `health`, and `projects` route groups; no Factory Product projection route is present in this directory listing.
- The current `lib` directory includes Factory controller/state/evidence/local-worker modules, including `agent-factory-controller.mjs`, `agent-factory-evidence.mjs`, `agent-factory-local-adapter.mjs`, `agent-factory-local-issue-intake.mjs`, `agent-factory-local-publication-contract.mjs`, and `agent-factory-local-publisher.mjs`. These are Factory implementation modules, not a B-facing projection endpoint or B tenant authorization layer.
- Targeted repository code search found the read-model DTO and acceptance criteria in documentation, but no concrete `FactoryTaskReadModelV1` implementation or dedicated Product projection endpoint. This is a repository search / directory inspection result, not a claim that every possible dynamic route was exhaustively executed.
- No trusted task-to-workspace binding or B consumer adapter was verified in this pass. Existing Product project/conversation routes do not themselves establish Factory task ownership mapping.

### Consumer acceptance status
- The proposed v1 DTO, status mapping, exact candidate SHA/run-ID/run-attempt evidence tuple, fail-closed stale/pending/skipped behavior, least-privilege read-only scope, service identity, replay defense, tenant binding, opaque-reference lifecycle and cache invalidation requirements remain design criteria only.
- The failure-category allowlist still needs to be tied to current stable A error codes and verified by the A owner; B must not infer categories from free-form messages.
- No adapter runtime, browser, service-auth, nonce/replay, two-workspace RLS/IDOR, cache invalidation, or end-to-end tests were executed. All acceptance cases remain NOT RUN unless a separate exact-candidate artifact proves otherwise.
- Factory Local Loop PR #683 is merged, but that alone does not satisfy the broader Factory acceptance gate or authorize B Runtime.

### Disposition
**DESIGN ONLY / NOT IMPLEMENTED / NOT ACCEPTED / B RUNTIME BLOCKED.** This checkpoint corrects the reviewed-main reference and records current implementation evidence. It does not authorize an A route, B route, schema/table, credential, migration, feature flag activation, provider traffic, or deployment. GPT1 remains owner of any Factory-side projection; GPT4 owns B consumer authorization and product acceptance; GPT3 provides independent review.
