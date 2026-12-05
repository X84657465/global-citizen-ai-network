# Factory → GCAN Product Read-Only Projection Contract

> **Owner:** GPT4 — B Product consumer requirements  
> **Producer owner:** GPT1 — Factory / A line  
> **Independent reviewer:** GPT3  
> **Status:** PROPOSED / NOT IMPLEMENTED / NOT ACCEPTED  
> **Contract version:** `gcan.factory-projection.v1` (draft identifier only)  
> **Repository baseline:** Use the live `main` SHA and evidence snapshot recorded in [`docs/B_PRODUCT_BASELINE_REPORT.md`](../B_PRODUCT_BASELINE_REPORT.md); this contract intentionally avoids embedding a volatile commit SHA. A baseline reference does not mean the proposed contract is implemented, independently reviewed, or accepted.  
> **Scope:** Consumer-side requirements for a future, explicitly approved, sanitized read-only projection. This document does not authorize a live connection or imply that a producer endpoint exists.

## 1. Purpose and hard boundary

B may consume only a deliberately published projection of Factory outcomes that are useful to a GCAN member or workspace. B must not inspect, query, import, mirror, or infer Factory private control-plane state.

The projection is a product-facing receipt, not a second task database, scheduler, event store, or operational dashboard. Factory remains the sole authority for its tasks and execution lifecycle. GPT1 owns any producer-side implementation. GPT4 owns B's consumer requirements. GPT3 independently reviews the security and contract boundary.

**Default is deny.** Until the producer, schema, identity model, authorization, tenant binding, revocation, tests, and independent review are accepted, B integration remains BLOCKED / PREPARATION ONLY.

## 2. Explicit non-goals

The projection must never expose or provide indirect access to:

- Issue intake internals, private Factory issue identifiers, leases, fencing tokens, worker identity, queue rows, scheduler state, retry counters, cooldowns, quarantine internals, or Runner/Sandbox controls.
- Raw prompts, model chain-of-thought, private agent messages, raw logs, stdout/stderr, patches, diffs, workspace paths, environment variables, hostnames, process IDs, or infrastructure metadata.
- Credentials, tokens, secrets, provider keys, internal URLs, database identifiers, or privileged control-plane actions.
- A command surface for starting, stopping, retrying, cancelling, approving, merging, publishing, deploying, or changing Factory tasks.
- A generic query, GraphQL, SQL, filesystem, artifact-download, or pass-through endpoint into Factory internals.

B must not import Factory packages, connect to Factory databases, read its filesystem, or subscribe to private internal event streams.

### 3.0 Draft machine-readable schema (not accepted)

A companion JSON Schema proposal is stored at [\`schemas/gcan.factory-projection.v1.schema.json\`](schemas/gcan.factory-projection.v1.schema.json). It mirrors the allowlist below and uses `additionalProperties: false`. The 2,000-character summary cap, 20-item artifact reference cap, and opaque-reference character set are **proposed bounds only**; GPT1 must confirm producer feasibility and GPT3 must independently review them before adoption. This schema is not evidence of a producer endpoint, consumer adapter, or live data flow. Any disagreement between this draft and the normative contract text must be resolved before implementation; do not silently treat this draft as accepted.

## 3. Proposed consumer-visible resource

The only proposed resource is a **published work receipt**. It represents an outcome intentionally released by Factory for a specific audience and purpose. It is not a mirror of the underlying Factory task.

A receipt may contain only the following allowlisted fields:

| Field | Type | Meaning / constraint |
|---|---|---|
| `contract_version` | string | Exact projection schema version. |
| `receipt_id` | opaque string | Random, non-enumerable public receipt identifier; not a task/issue/database ID. |
| `producer` | fixed enum | `agent-factory`; no host or service topology. |
| `publication_state` | enum | `published` or `withdrawn`; no internal execution states. |
| `outcome` | enum | `completed`, `partially_completed`, or `not_delivered`; only after explicit publication policy. |
| `summary` | bounded string | Human-readable sanitized outcome summary; no raw prompts, logs, paths, secrets, or personal data. |
| `artifact_refs` | array | Optional opaque references to separately authorized, sanitized product artifacts; no direct Factory storage URLs. |
| `published_at` | RFC 3339 timestamp | Time the receipt was published, not task execution telemetry. |
| `updated_at` | RFC 3339 timestamp | Time the public receipt representation last changed. |
| `expires_at` | RFC 3339 timestamp (required, non-null for `published`; prohibited for `withdrawn`) | Every published receipt has an explicit finite expiry. Its chronology must satisfy `published_at <= updated_at <= expires_at`, with the strict bound `published_at < expires_at`. `updated_at` must never precede `published_at` or exceed `expires_at`. Expired receipts are not served. v1 does not support indefinite or policy-inferred retention. A withdrawn tombstone omits `expires_at`. |
| `provenance` | optional object | Producer release identifier and exact source commit SHA, only when each member is explicitly approved for disclosure. Omission is valid and must not be interpreted as missing publication or execution evidence. |
| `audience` | enum | `member`, `workspace`, or `public`; audience is enforced server-side, never trusted from caller input. |

No other fields are implicitly allowed. Adding a field requires a versioned contract change, data-classification review, producer approval, GPT3 review, and consumer compatibility tests.

**Withdrawal tombstone rule (normative):** A withdrawn receipt is not a published work receipt and must never return its former summary, outcome, artifact references, publication timestamp, expiry, provenance, or audience. After the caller has successfully passed authorization for that exact receipt, the producer may return only a minimal tombstone containing `contract_version`, `receipt_id`, `producer`, `publication_state: "withdrawn"`, and `updated_at` (the withdrawal time). Before exact-receipt authorization, withdrawn, expired, unknown, absent, and out-of-audience private receipts remain indistinguishable as `NOT_AVAILABLE`. B must immediately purge any cached full receipt when it receives an authorized withdrawal tombstone and must never render the former content. This prevents a response marked `withdrawn` from accidentally carrying still-displayable content.

### 3.1 Fields expressly excluded

Never expose internal task IDs, GitHub Issue numbers, private branch names, PR drafts, worker/runner IDs, lease/fencing values, model prompts, generated patches, raw evidence, test logs, exact internal failure reasons, internal retry/backoff timing, billing credentials, or private user content.

A public-safe status must not reveal whether a private task exists. For unauthorized, unknown, expired, withdrawn, and out-of-audience receipts, use a consistent non-enumerating response.

## 4. Identity, audience, and tenant binding

1. B authenticates its own member and workspace context using B's established server-side session. Client-supplied `user_id`, `tenant_id`, `workspace_id`, audience, or role is never authoritative.
2. The producer authenticates the calling B service using a dedicated service identity with a narrow audience and read-only scope. Credentials remain server-side, are short-lived or rotatable, and can be revoked.
3. Every receipt is bound to an explicit publication audience and, where applicable, an opaque workspace binding. The binding is derived from trusted server-side authorization context, not request parameters alone.
4. Workspace-scoped receipts require both producer-side publication authorization and B-side membership authorization at read time. Removing a member or revoking a workspace grant takes effect without waiting for cache expiry.
5. A member-scoped receipt must not be discoverable by another member, even by guessing or enumerating receipt identifiers.
6. Public receipts require an explicit publication decision and must contain no private member/workspace data.
7. Service identity does not grant user impersonation, write access, or broader Factory access.

The service must reject missing, malformed, expired, revoked, wrong-audience, wrong-workspace, and insufficient-scope credentials. It must not fall back to anonymous access or a privileged shared database credential.

## 5. Read-only API behavior

The producer may later implement a narrowly scoped versioned read endpoint, for example:

- `GET /v1/published-receipts/{opaque_receipt_id}`
- Optionally, a separately approved, paginated listing endpoint scoped to the authenticated audience.

This is an illustrative shape, not an existing route or implementation commitment.

Requirements:

- GET only; no mutation methods and no generic query/filter language.
- Strict response schema with unknown fields rejected by contract tests.
- Bounded response size, pagination, request rate, and timeout.
- No redirect to internal storage or control-plane URLs.
- No caller-controlled tenant, workspace, owner, or audience override.
- Stable request correlation ID that is not a Factory task identifier.
- Consistent non-enumerating denial for absent and unauthorized resources.
- No caching of private responses in shared caches; cache keys must include the full authorization context.
- No stale response after expiry, withdrawal, membership revocation, or grant revocation.

## 6. Freshness, expiry, withdrawal, and caching

- A receipt is visible only after an explicit publication event; execution completion alone does not publish it.
- Every published receipt has an explicit, non-null `expires_at`; withdrawn tombstones omit `expires_at` and carry only the five allowlisted tombstone fields. v1 does not support indefinite retention or retention inferred from an external class. The producer must set `expires_at` later than `published_at`, keep `updated_at` at or after `published_at` and at or before `expires_at`, and enforce expiry server-side on every read.
- Withdrawal must invalidate subsequent reads immediately. B must independently revalidate the member/workspace membership grant against B's authoritative server-side authorization source on every read; the Factory producer must independently revalidate the B service identity and producer-side publication/grant authorization against its own authoritative source on every read. Once revocation is committed in either respective source, the next read must not serve the cached receipt. There is no stale-cache grace period after either commit. If either side cannot establish its required current authorization or revocation state, it must fail closed as `NOT_AVAILABLE`; B must purge the matching full-receipt cache entry. Any propagation delay before an authoritative source itself reflects a revocation is an upstream identity-system property, not permission for either B or the producer to serve stale content; each source's propagation behavior must be separately documented and tested before integration.
- B must treat timeout, producer unavailability, invalid schema, stale version, unknown status, expired receipt, and authorization uncertainty as unavailable; it must not reuse stale private data as if current.
- If caching is later approved, private cache entries must be audience-bound, short-lived, purgeable, and tested against cross-tenant leakage.
- B must display publication/update time where freshness matters and must not describe a withdrawn or expired receipt as current.

## 7. Error semantics

The external response must use a small, stable error vocabulary and must not leak internal failure details:

| Condition | Consumer behavior | Disclosure |
|---|---|---|
| `UNAUTHENTICATED` | Stop; re-authenticate service/user as applicable | No internal details |
| `FORBIDDEN` | Deny and do not retry automatically | Same outward behavior as non-enumerating absence where required |
| `NOT_AVAILABLE` | Treat as unavailable | Does not reveal whether a private receipt exists |
| `EXPIRED` | Stop using receipt and purge local cache | For private/member/workspace receipts, expose only after successful authorization to that exact receipt; otherwise normalize to `NOT_AVAILABLE` |
| `WITHDRAWN` | Stop using receipt and purge local cache | For private/member/workspace receipts, expose only after successful authorization to that exact receipt; otherwise normalize to `NOT_AVAILABLE` |
| `RATE_LIMITED` | Bounded backoff; preserve user-visible unavailable state | No quota internals |
| `TEMPORARY_FAILURE` | Bounded retry with jitter and request deadline | No raw logs or infrastructure detail |
| `INVALID_CONTRACT` | Fail closed, alert owner, no best-effort parsing | No silent field dropping |

**Non-enumeration rule (normative):** For a private, member-scoped, or workspace-scoped receipt, the producer must return the same externally observable status class and response shape for an unknown, absent, unauthorized, out-of-audience, expired, or withdrawn receipt until the caller has successfully passed authorization for that exact receipt. Before that authorization point, map all such cases to `NOT_AVAILABLE`; do not reveal existence through status code, response body, headers, timing, cache behavior, or logs exposed to the caller. Only after successful authorization may the consumer receive `EXPIRED` or `WITHDRAWN`. Explicitly public receipts may use public-safe expiry/withdrawal semantics because their existence is intentionally disclosed.

The consumer must not convert any error into an empty successful result if doing so would mislead the user. The UI may distinguish unavailable, no published result, permission denied, expired, and withdrawn only after the applicable disclosure authorization has succeeded.

## 8. Versioning and compatibility

- The version is explicit in the endpoint and payload.
- Within a major version, producers may add only fields that consumers are required to ignore safely; security-sensitive allowlists still reject unreviewed fields at the boundary.
- Removing, renaming, changing meaning, widening audience, changing authorization semantics, or relaxing privacy is a breaking change and requires a new major version.
- B pins supported versions and validates every response against a checked-in schema.
- Producer and consumer publish a compatibility matrix with exact schema digest and test results.
- Unknown major versions, invalid schema digests, and incompatible audience semantics fail closed.
- A producer must not silently reinterpret an old receipt under a new schema.

## 9. Audit and provenance

The consumer may retain only the minimum audit record needed to explain what it displayed:

- Opaque receipt ID and contract version.
- Producer release identifier and disclosed source commit SHA.
- B workspace/member authorization decision reference (non-secret, non-reusable).
- Read timestamp, publication timestamp, expiry, and response integrity digest.
- Final consumer disposition: displayed, denied, unavailable, expired, or withdrawn.

Do not persist service credentials, raw private response bodies, internal task identifiers, raw logs, prompts, patches, or unnecessary personal data in B audit records.

A source commit SHA proves provenance only; it does not prove that the receipt was authorized, tested, independently accepted, or safe to publish.

## 10. Required contract and security tests

Before any integration can be enabled, tests must use disposable non-production identities and data and demonstrate:

1. Valid service identity can read only explicitly published receipts within its granted audience.
2. User A cannot read User B's private receipt by direct ID, list query, pagination, cache hit, or timing side channel.
3. Workspace member removal and grant revocation prevent subsequent reads.
4. A caller cannot override owner, tenant, workspace, audience, or role using request parameters or headers.
5. Expired and withdrawn receipts are not served, including through caches. Every published v1 receipt must have a non-null, finite `expires_at`; missing or null expiry is rejected for published receipts, while withdrawn tombstones must omit expiry. For an expired receipt already present in the consumer's local cache, the read/validation path must delete the matching cache entry (not merely refuse to render the response); a regression test must assert that the entry is absent after validation and that a subsequent read cannot resurrect or serve the stale cached copy. Test natural expiry separately from withdrawal and authorization revocation, and assert each invalidation path independently.
6. Missing, malformed, expired, revoked, wrong-audience, and insufficient-scope credentials fail closed.
7. Unknown fields, unknown major versions, malformed timestamps, oversized payloads, and invalid provenance are rejected.
8. Producer outage, timeout, rate limiting, and malformed responses do not cause fallback to private Factory data or stale authorization.
9. No write method, generic query, internal URL, raw artifact, or private control-plane field is reachable.
10. Audit records contain only the approved minimal fields and no credentials or raw internal evidence.
11. The consumer validator asserts JSON Schema `format: date-time` (not annotation-only), rejects null `expires_at`, and enforces `published_at <= updated_at <= expires_at`, the strict inequality `published_at < expires_at`, and current time before expiry at read time. The acceptance suite must exercise the deployed validator configuration: reject an impossible date such as `2026-02-30T00:00:00Z` and a timestamp without a UTC offset, and accept a valid timestamp with an explicit offset. A configured format-checking switch alone is not evidence that the date-time checker is registered. If the consumer cannot verify that a strict date-time checker (or equivalent strict parser) is actually registered and active, validator initialization must fail closed; it must never silently downgrade `date-time` to annotation-only validation.

Tests must record exact producer and consumer commit SHAs, schema digest, test command, environment class, and terminal result. Mocks and source-text assertions are useful unit coverage but do not replace authorization integration tests.

## 11. Ownership and acceptance gates

| Work item | Owner | Required result |
|---|---|---|
| Producer projection and publication controls | GPT1 | Minimal sanitized projection; no private-state exposure; producer-side tests |
| Consumer requirements and B adapter expectations | GPT4 | This contract, B-side schema validation plan, and consumer failure behavior |
| Independent architecture/security review | GPT3 | Explicit PASS / FAIL / BLOCKED on exact contract and candidate SHAs |
| F–P security/observability advice | GPT2 | Advisory review when requested; no Factory or B ownership transfer |
| Product direction and risk acceptance | Project owner | Explicit approval for any live data flow or publication expansion |

Acceptance is blocked until all of the following are true:

- Producer implementation and publication policy exist on an exact candidate SHA.
- The schema and field allowlist are versioned and reviewed.
- Service identity, audience, workspace binding, revocation, and anti-enumeration are tested.
- Disposable two-user and two-workspace authorization tests pass.
- Expiry, withdrawal, cache invalidation, rate limit, and outage behavior are tested.
- GPT3 independently reviews the final exact SHAs and records an explicit disposition.
- The project owner approves enabling the data flow.

A document merge, successful mock, source-text assertion, or producer-side unit test alone cannot satisfy acceptance.

## 12. Current disposition and next handoff

- Contract: **PROPOSED / DOCUMENTED ON MAIN / NOT ACCEPTED**.
- Producer endpoint: **NOT IMPLEMENTED / NOT VERIFIED**.
- B consumer adapter: **NOT IMPLEMENTED**.
- Live data flow: **BLOCKED / NOT AUTHORIZED**.
- B Runtime: **BLOCKED / PREPARATION ONLY**.
- Required next action: GPT1 reviews the proposed minimal publication surface and either accepts it, returns a field-level change request, or documents why a producer capability is unavailable. GPT3 then independently reviews the agreed contract before any implementation is enabled.

This document defines a safe consumer boundary; it does not claim Factory readiness, B readiness, or a live integration.


## 13. B consumer product acceptance matrix

These cases define the minimum user-visible behavior for a future B adapter. They are acceptance requirements, not evidence that the adapter or UI currently exists.

| Scenario | Required server/consumer behavior | Required user-visible result | Forbidden behavior |
|---|---|---|---|
| Published receipt, authorized member | Validate service identity, member session, audience, workspace binding, schema, expiry, and publication state on every read | Show sanitized summary, publication time, and permitted artifact links | Show private Factory metadata or imply control over the Factory task |
| No receipt has been published | Return the stable no-publication/unavailable representation without querying private Factory state | Explain that no published result is available yet | Treat absence as a completed task or expose whether a private task exists |
| Unauthorized or cross-workspace receipt | Deny with the non-enumerating response | Show a generic unavailable/permission-safe state | Reveal another member, tenant, workspace, or receipt existence |
| Service credential invalid or revoked | Fail closed; do not fall back to a user credential or privileged database connection | Show service temporarily unavailable / access unavailable as appropriate | Retry with broader credentials or bypass authorization |
| Receipt expired or withdrawn | Reject and purge cached copy | Mark result unavailable or withdrawn without private reason | Continue rendering a cached summary as current |
| Producer timeout or rate limit | Bounded retry only within request deadline; preserve unavailable state | Show temporary unavailability and a safe retry affordance | Infinite retry, silent empty success, stale private fallback |
| Unknown schema major version or invalid payload | Reject response and record minimal diagnostic reference | Show unavailable state; alert owner through approved operational channel | Best-effort parse, silently drop unknown security fields, or render partial data |
| Sanitized artifact reference cannot be authorized | Do not follow or proxy the reference | Hide the artifact and retain only the safe receipt summary if still authorized | Expose raw storage URL or bypass artifact authorization |

### 13.1 Product-level acceptance assertions

A future B consumer is not accepted until automated tests demonstrate all of the following:

1. The same receipt rendered for an authorized user contains only the documented allowlist and has an explicit publication timestamp.
2. A second user and a non-member of the workspace cannot infer receipt existence from response body, status distinctions, pagination, cache behavior, or timing within the documented test tolerance.
3. Revoking workspace membership or the producer grant blocks the next read; a previously loaded client view is invalidated on refresh and cannot be used to retrieve protected artifacts.
4. Empty publication, permission denial, expiry, withdrawal, producer outage, rate limiting, and invalid schema produce distinct internal dispositions while preserving non-enumerating external behavior where required.
5. A retry never changes the authenticated identity, audience, workspace binding, or authorization scope.
6. The B UI never presents a published receipt as proof that a task was independently QA-approved, merged, deployed, or paid; those claims require separate evidence and separate product contracts.
7. Every rendered artifact reference is independently authorized and cannot redirect to Factory-private storage or control-plane endpoints.
8. Keyboard and mobile interaction expose the same permission and unavailable states without leaking hidden receipt metadata.

### 13.2 Documentation-only PR acceptance classification

PRs containing only this contract or other documentation must be evaluated against documentation-relevant checks (diff integrity, Markdown/link validation where configured, ownership/review, and repository policy). Runtime-specific Windows Worker, Ollama, Supabase migration, PostgreSQL/RLS, and production-build jobs are **NOT APPLICABLE** to a docs-only diff unless the repository explicitly documents a dependency requiring them.

This classification does not override branch protection or the repository's required-check configuration. If a required workflow incorrectly demands runtime jobs for a docs-only change, record the exact gate mismatch and route it to the workflow owner; do not mark missing jobs as PASS, skip a required protection rule, or merge around the gate.

For this PR, the verified diff remains documentation-only. Application tests are **NOT RUN**; Factory runtime jobs are **NOT APPLICABLE to the changed paths**, while any repository-enforced required checks and independent review remain separate acceptance gates.

### 13.3 Consumer validator acceptance vectors (normative; NOT YET IMPLEMENTED)

The following vectors make the temporal, withdrawal, and authorization rules directly testable. They are acceptance requirements for a future B consumer validator, not evidence that a validator, adapter, or test suite currently exists.

| Fixture | Input condition | Expected validator / consumer result |
|---|---|---|
| V-01 valid UTC publication | All required published fields; RFC 3339 timestamps with `Z`; `published_at < expires_at`; `updated_at <= expires_at`; injected read clock is before expiry | ACCEPT and permit display only after authorization |
| V-02 valid explicit offset | Same valid chronology, with timestamps carrying an explicit non-zero UTC offset | ACCEPT after parsing/normalizing instants; compare instants, not timestamp strings |
| V-03 impossible calendar date | Any date-time such as `2026-02-30T00:00:00Z` | REJECT; `format: date-time` must be asserted by a registered checker |
| V-04 missing UTC offset | Date-time without `Z` or an explicit numeric offset | REJECT |
| V-05 missing expiry | Published receipt omits `expires_at` | REJECT |
| V-06 null expiry | Published receipt supplies null `expires_at` | REJECT |
| V-07 publication at expiry | `published_at == expires_at` | REJECT; publication must precede expiry |
| V-08 update after expiry | `updated_at > expires_at` | REJECT |
| V-24 update predates publication | `updated_at < published_at`, with otherwise valid explicit-offset RFC 3339 timestamps and `published_at < expires_at` | REJECT; published receipt chronology cannot move backward before publication |
| V-25 update equals publication | `updated_at == published_at < expires_at`, with injected read clock before expiry | ACCEPT after authorization; equality is a valid initial published representation |
| V-09 update exactly at expiry, read at expiry | `updated_at == expires_at`, with `published_at < expires_at`; injected read time equals expiry | Chronology is valid, but return `EXPIRED` after exact-receipt authorization and purge matching cached content; otherwise return `NOT_AVAILABLE` |
| V-10 withdrawn authorized receipt | Exact-receipt authorization succeeds; payload contains only the five tombstone fields | ACCEPT tombstone, purge cached full receipt immediately, and never render former content |
| V-11 withdrawn receipt with former content | Tombstone includes any former content field, including `summary`, `outcome`, `artifact_refs`, `published_at`, `expires_at`, `provenance`, or `audience` | REJECT payload; never partially parse or render it |
| V-12 unauthorized tombstone probe | Caller has not passed authorization for the exact receipt | Return the same externally observable `NOT_AVAILABLE` class and response shape as absent/unknown/out-of-audience private receipts; do not disclose a tombstone |
| V-13 B membership revocation | Start with a cached workspace receipt; revoke the member's grant in B's authoritative membership source while producer authorization remains valid. | The next read after revocation commit returns `NOT_AVAILABLE`, blocks rendering, purges the matching full-receipt cache entry, and proves a subsequent read cannot serve or restore the stale copy. |
| V-17 Factory producer publication/grant revocation | Start with a cached workspace receipt; revoke its publication grant in the Factory producer's authoritative source while B membership remains valid. | The next read after revocation commit returns `NOT_AVAILABLE`, blocks rendering, purges the matching full-receipt cache entry, and proves a subsequent read cannot serve or restore the stale copy. |
| V-18 B authorization source unavailable | Start with a cached workspace receipt; make B's authoritative membership source unavailable while producer authorization remains valid. | The read fails closed as `NOT_AVAILABLE`, blocks rendering, purges the matching full-receipt cache entry, and proves a subsequent read cannot serve or restore the stale copy. |
| V-19 Factory producer authorization source unavailable | Start with a cached workspace receipt; make the producer's authoritative publication/grant source unavailable while B membership remains valid. | The read fails closed as `NOT_AVAILABLE`, blocks rendering, purges the matching full-receipt cache entry, and proves a subsequent read cannot serve or restore the stale copy. |
| V-20 already-rendered client view — B membership revoked | A workspace receipt is rendered; B membership is revoked while the tab is idle; the tab later resumes/focuses or an artifact is opened | Revalidate B membership before protected content is shown/opened; on revocation or uncertainty, block rendering, clear in-memory view/cache/artifact refs, and prove no stale resurrection. |
| V-21 already-rendered client view — Factory grant revoked | A workspace receipt is rendered; Factory producer publication/grant is revoked while the tab is idle; the tab later resumes/focuses or an artifact is opened | Revalidate Factory producer authorization before protected content is shown/opened; on revocation or uncertainty, block rendering, clear in-memory view/cache/artifact refs, and prove no stale resurrection. |
| V-22 already-rendered client view — B authority unavailable | A workspace receipt is rendered; B membership authority becomes unavailable while the tab is idle; the tab later resumes/focuses or an artifact is opened | Fail closed when B membership cannot be established; block rendering, clear in-memory view/cache/artifact refs, and prove no stale resurrection. |
| V-23 already-rendered client view — Factory authority unavailable | A workspace receipt is rendered; Factory producer authorization authority becomes unavailable while the tab is idle; the tab later resumes/focuses or an artifact is opened | Fail closed when Factory producer authorization cannot be established; block rendering, clear in-memory view/cache/artifact refs, and prove no stale resurrection. |

**Client-view guarantee boundary for V-20–V-23:** these vectors require revalidation on tab visibility/focus/resume and before every protected artifact open. They do not claim instant invalidation while a tab remains continuously visible; that stronger guarantee requires a separately specified and tested push/invalidation channel with a bounded propagation target.
| V-14 clock / offset normalization | Update and expiry represent the same instant with different offsets; lexical comparison would reject the receipt | ACCEPT before expiry after authorization; compare parsed instants |
| V-15 optional provenance | Producer omits provenance because no member was approved for disclosure | ACCEPT if all required fields pass; omission is not a publication failure |
| V-16 missing date-time checker | Format assertion is enabled but no strict date-time checker is registered | REJECT at initialization; no annotation-only fallback |

Implementation requirements:

1. Use a deterministic injected clock for boundary tests; do not make expiry tests depend on wall-clock sleeps.
2. Validate RFC 3339/date-time format with an actually registered format checker (or an equivalent strict parser); setting a generic format-validation flag without a registered checker is insufficient. If checker registration cannot be verified at validator initialization, fail closed before accepting any receipt; annotation-only fallback is forbidden.
3. Enforce the cross-field inequalities for published receipts in consumer validation: `published_at <= updated_at <= expires_at` and `published_at < expires_at`. Do not apply the published-receipt chronology rule to withdrawn tombstones, which omit `published_at` and retain only their withdrawal `updated_at`. Draft 2020-12 JSON Schema's ordinary `format` assertions do not compare values across properties; schema validity alone is not proof of these inequalities.
4. Compare parsed instants after offset normalization. Reject naive/local timestamps and impossible calendar dates.
5. Run expiry, withdrawal, and authorization-revocation invalidation as separate cases. Each must assert both that rendering is blocked and that the corresponding cached full-receipt entry is absent after invalidation.
6. For private receipts, authorization must precede any disclosure of `EXPIRED` or `WITHDRAWN`; before exact-receipt authorization, normalize to `NOT_AVAILABLE` without revealing receipt existence.
7. Record each vector's result against exact consumer SHA, exact schema digest, validator/library version, command, environment, and terminal exit status. A prose checklist or schema-only test is not implementation evidence.
8. On client tab visibility/focus/resume and before every protected artifact open, revalidate the applicable authorization authorities. If authorization is revoked or cannot be established, clear the rendered receipt, in-memory state, client cache, and artifact references. Do not claim immediate invalidation for a continuously visible tab unless a separate push/invalidation channel and bounded propagation target are implemented and tested.
