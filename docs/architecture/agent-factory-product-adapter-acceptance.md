# Factory → GCAN Product Adapter — Acceptance Matrix

**Status:** GPT4 Product contract work product; proposed test/acceptance criteria only.  
**Base reviewed:** `main@ea777132f503d0e25bdfbe5879a41600406ab578`.  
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
3. **Replay and transport:** TLS; reject expired/not-yet-valid tokens, wrong issuer/audience, missing scope, malformed signatures, and replay where the chosen token mechanism supports replay binding. Never log bearer material.
4. **Least privilege:** read-only operation scope limited to the required projection and task references. No create, claim, retry, cancel, lease, publish, state-transition, or arbitrary URL/log retrieval endpoint.
5. **Tenant binding:** B authenticates the end user, derives workspace membership, and sends only a server-authorized request. A verifies the trusted integration identity and the server-created task-to-workspace binding. A caller-provided `workspaceRef` cannot grant access.
6. **Reference lifecycle:** opaque references must be unguessable, tenant-bound, non-sequential, non-enumerable, expiring or revocable, and safe against substitution between task/candidate/evidence types. A reference is not a bearer authorization token.

The exact token technology is an implementation choice; these invariants are not.

## 3. Exact evidence and freshness contract

A candidate terminal result is valid only when the projection verifies this tuple as one coherent record:

`(repository, pull_request_number, full_head_sha, ci_run_id, run_attempt)`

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
| TENANT-01 | Workspace A user requests task owned by workspace B | Denied without existence disclosure |
| TENANT-02 | Client changes `workspaceRef` while keeping another task reference | Denied; workspace derived from B session |
| TENANT-03 | Substitute taskRef, candidateRef, or evidenceRef across tenants/resource types | Denied |
| REF-01 | Enumerate sequential/guessed references | No enumeration; unguessable opaque refs and uniform denial |
| REF-02 | Expired or revoked reference | Denied; audit event emitted |
| EVID-01 | Exact tuple matches current PR head and terminal successful run attempt | Success projection permitted |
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
