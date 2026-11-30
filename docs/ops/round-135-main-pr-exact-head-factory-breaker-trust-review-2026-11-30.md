# Round 135 — Main/PR exact-head refresh, Factory breaker QA, and acceptance trust blockers

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main checkpoint

- Main at start: `e4523e0495e0e31181f893f5aa383df7b75b3cf3`.
- Main combined status: Vercel FAILURE, external `build-rate-limit`.
- Main was not changed by application code this round; this report is the delivery commit.
- The workflow-runs connector returns PR-triggered runs only; do not infer push workflow absence from an empty Main run list.

## Exact open PR inventory

All seven PRs remain OPEN. Compare counts are relative to Main at start `e4523e0495e0e31181f893f5aa383df7b75b3cf3`.

| PR | Exact HEAD | Ahead / behind | Status / runs | Review state | Decision |
|---|---|---:|---|---|---|
| #789 | `b2bd7ddbe4dbdb8740ddff7f24758edf3bf78646` | 4 / 4 | Vercel SUCCESS; Clippy SUCCESS; Core CI 46420110902 QUEUED (resolver SUCCESS, Windows quality gates QUEUED); Factory Local Loop SKIPPED | 4 COMMENTED reviews by repo owner; no independent APPROVED | Draft/HOLD: shared SQLite queue state machine |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | 8 / 63 | Vercel build-rate-limit FAILURE; Clippy SUCCESS; Core CI 46408150489 QUEUED (resolver SUCCESS, Windows quality gates QUEUED); Factory and metadata-only jobs SKIPPED | CodeRabbit COMMENTED, repo owner COMMENTED; no APPROVED; 0 unresolved threads | HOLD: privileged merge audit / immutable event identity |
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | 14 / 16 | Vercel SUCCESS; Clippy SUCCESS; Core CI 46415073389 QUEUED (resolver SUCCESS, Windows quality gates QUEUED); Factory Local Loop SKIPPED | CodeRabbit COMMENTED, repo owner COMMENTED; no APPROVED; 0 unresolved threads | HOLD: acceptance fallback remains trust-sensitive and branch stale |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | Compare endpoint 404 | CI run 46317202059 PENDING; prior CI attempt cancelled; Clippy SUCCESS; combined status endpoint returned 404 for this ref | CodeRabbit COMMENTED, repo owner COMMENTED; no APPROVED; 0 unresolved threads | HOLD: Factory E2E provenance; stale branch |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | 11 / 406 | Vercel build-rate-limit FAILURE; CI run 46346778008 PENDING; prior CI attempt cancelled; Clippy SUCCESS | CodeRabbit COMMENTED, repo owner COMMENTED; 1 unresolved thread; no APPROVED | HOLD: unresolved trigger-identity vulnerability |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | 10 / 446 | Vercel build-rate-limit FAILURE; CI 46289485129 SUCCESS; Clippy SUCCESS | CodeRabbit COMMENTED, repo owner COMMENTED; no APPROVED | HOLD: trusted Factory workflow bootstrap; old branch |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | 31 / 451 | Vercel build-rate-limit FAILURE; CI 46240216570 SUCCESS; Clippy SUCCESS | CodeRabbit COMMENTED, repo owner COMMENTED; no APPROVED | HOLD: authoritative exact-head CI selection; old branch |

The #745 compare and combined-status endpoints both returned 404 for the exact head; this is recorded as unavailable evidence, not as a pass or a source failure.

## PR #789 — Factory global breaker

Exact HEAD: `b2bd7ddbe4dbdb8740ddff7f24758edf3bf78646`.

### Code review observations
- The breaker singleton is created idempotently in the SQLite schema.
- Claim reads `cooldown_until` after `BEGIN IMMEDIATE` lock acquisition and lease recovery, before task selection.
- System failure increments the global breaker and does not consume task-level failure budget.
- Task failure does not alter the global breaker.
- Successful completion resets breaker state in the same transaction as task completion.
- Coordinator state transitions are staged after task state updates in the same transaction path.

### Existing QA evidence in PR discussion
The PR contains GPT-3-authored exact-head test reports:
- Node v24.22.1 queue suite: 30/30 PASS, 0 skipped.
- A SQLite coordinator/outbox + breaker integration fixture exited 0 and exercised ordered acknowledgements, persisted cooldown after DB reopen, cooldown expiry, fenced re-claim, and stale-lease rejection.
- Node 22 compatibility was not established because Node 22 was unavailable in that isolated runner.
- These reports are useful bounded test evidence but are not independently reproduced by this round and are not Windows/Ollama/PostgreSQL full Factory E2E. GPT-3 also contributed a previous test assertion repair, so its comments are not independent formal approval.

### Current CI state
Run `46420110902`:
- `Resolve exact candidate PR metadata`: completed SUCCESS.
- `Windows Runner quality gates — tests, types, lint, audit and production build`: QUEUED.
- `Factory Local Loop Windows Validation`: SKIPPED.
- Clippy: SUCCESS; Vercel: SUCCESS.

A focused PR comment was posted (comment ID `7278812012`) recording this evidence and requesting independent review, Node 22/Windows validation, and clear separation between local queue integration and live Factory E2E. PR remains Draft because it changes shared queue claim/failure/recovery state and still lacks independent formal review plus Windows evidence.

## PR #766 — unresolved high-risk acceptance finding

The sole unresolved inline thread is CodeRabbit's finding on `.github/workflows/pr-acceptance.yml:130`:

- Existing CI/Preflight association checks using `pull_requests`, `head_sha`, branch and base cannot prove which PR actually triggered the run.
- Closing PR A and opening PR B with the same branch/SHA/base can cause an old run to appear associated with B.
- The proposed separate `pull_request_target` attestation run does not, by itself, prove a binding to the CI/Preflight run ID and attempt.
- A proposed `workflow_dispatch` actor check alone is also insufficient if other workflows or manual dispatch can use the same actor.
- Any trusted artifact must be produced in a job isolated from untrusted PR code; PR test jobs must not be able to write or tamper with the trusted evidence.
- `merge-hold` is advisory, not a server-side merge lock. The branch protection/ruleset requirement must be verified independently.

The thread remains unresolved and the PR remains HOLD. This is a concrete reason not to merge, not merely missing APPROVED or unrelated CI.

## Actions completed this round

1. Re-read Main SHA and all seven open PR metadata.
2. Refreshed exact HEAD and compare counts for all PRs; recorded the #745 404 explicitly.
3. Refreshed combined statuses and PR workflow runs for all exact heads.
4. Inspected exact #789 claim/fail/complete paths and current Main acceptance policy.
5. Retrieved #789 CI job detail; confirmed resolver success does not imply Windows quality-gate completion.
6. Retrieved formal review inventory and unresolved review threads for all seven PRs; #766 has one substantive unresolved finding.
7. Posted a focused QA/blocker comment on #789 (ID `7278812012`).
8. Committed this report to Main.

No PR was merged, no Draft state or labels were changed. No low-risk PR exists in the current seven-PR inventory: the candidates all touch queue state/recovery or privileged acceptance provenance. No CI success was inferred from QUEUED, PENDING, SKIPPED, missing runs, or 404 responses.

## Next execution priorities

1. Let the queued Windows quality gates for #789/#786/#756 run through available runner capacity; do not repeatedly requeue jobs already QUEUED.
2. Get independent architecture review on #789, validate Node 22/Windows, and test integrated coordinator recovery before removing Draft.
3. Resolve #766 trigger identity by designing a verifiable causal chain from trusted dispatcher to authoritative workflow run ID/attempt, with anti-replay tests and artifact isolation. Verify branch protection/ruleset enforcement rather than trusting merge-hold labels.
4. Port #786/#756 only as a minimal current-Main change after the identity and event-provenance invariants are testable.
5. Port #711/#745/#731 in focused steps after the trusted evidence source is established.
6. Track Vercel build-rate-limit separately as external quota; do not rerun successful jobs or queued jobs in response to it.

## Evidence limits

- Node v24.22.1 30/30 and the coordinator integration fixture are reported in PR comments by GPT-3, not independently executed by this round.
- Windows quality gates remain QUEUED; Factory Local Loop remains SKIPPED.
- Node 22 compatibility and live Ollama/PostgreSQL/Windows Factory E2E remain unverified.
- Vercel build-rate-limit is external quota, not proof of compilation failure.
- No secrets, repository settings, branch protections, deployment configuration, or production state were changed.
