# Round 106 — live main / exact PR state / correction handoff

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Work completed
- Requeried all open PRs and fetched each PR's authoritative metadata (current head SHA, base SHA, draft, mergeable, open/merged state).
- Refreshed combined status and PR-triggered workflow runs for every available exact PR HEAD; inspected job-level states for queued/pending runs and successful #731/#711 Core CI.
- Refreshed formal review submissions and review-thread state for all six PRs.
- Compared all six current PR heads against the latest repository commit-search result `c65813f95f5721aa79fd7f4cb45a7cb6e5ecad39`.
- Re-read the mainline `scripts/pr-acceptance-policy.cjs` and the current #756 diff. Corrected the prior Round 104 false-positive: the mainline `matchesPullRequestRun` helper does not require `head.repo.id`, `base.repo.id`, or `head.repo.full_name`; it checks event, top-level head SHA, head branch, PR number, head ref, and base ref. Therefore the prior claim that #756's `auditedPr.head` omission of `eventPr.head.repo` necessarily makes matching fail was unsupported and is withdrawn. #756 remains HOLD for the actual reasons below, not that alleged defect.
- No application source, Factory core, security policy, branch protection, secrets, review state, labels, or PR merge state was modified. Published this Round 106 report on main.

## B. Latest main snapshot
- Latest repository commit search result at inspection: `c65813f95f5721aa79fd7f4cb45a7cb6e5ecad39`, message `docs(ops): correct round 105 base snapshot`.
- Combined status: Vercel FAILURE, external target `build-rate-limit`.
- PR-triggered workflow lookup for this commit returned 0 runs. This endpoint filters PR-triggered runs; it does not establish global 0 Actions jobs or green CI.
- Branch search confirms `main` exists, but the branch-search response does not include the branch SHA. Accordingly this report labels c65813f as the latest repository commit-search result, not an independently returned refs/heads/main SHA.

## C. Current PR metadata and exact-head run evidence

| PR | Current exact HEAD | Draft / mergeable | Core CI | Clippy | Formal reviews | Threads | Compare vs c65813f |
|---|---|---|---|---|---|---|---|
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | Ready / true | 46405508461 QUEUED; resolver SUCCESS; Windows quality gates QUEUED | 46405507603 SUCCESS | 12 COMMENTED / 0 APPROVED | 0 unresolved / 1 live resolved | 13 ahead / 26 behind |
| #756 | `a40dc62cc68ea4e8c7f82b13ee628a75153042bf` | Ready / true | 46405994689 QUEUED; resolver SUCCESS; Windows quality gates QUEUED | 46405994690 SUCCESS | 5 COMMENTED / 0 APPROVED | 0 | 6 ahead / 26 behind |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | Ready / false | status/compare 404; no runs returned | unavailable | 11 COMMENTED / 0 APPROVED | 0 unresolved / 4 live resolved | unavailable |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | Ready / false | 46346778008 PENDING; resolver PENDING, downstream job not materialized | 46346396359 SUCCESS | 10 COMMENTED / 0 APPROVED | 1 unresolved / 2 live | 11 ahead / 369 behind |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | Ready / false | 46289485129 SUCCESS | 46289098314 SUCCESS | 4 COMMENTED / 0 APPROVED | 0 unresolved / 0 live | 10 ahead / 409 behind |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | Ready / false | 46240216570 SUCCESS | 46240216530 SUCCESS | 8 COMMENTED / 0 APPROVED | 0 unresolved / 1 live resolved | 31 ahead / 414 behind |

All six are open and unmerged. COMMENTED is not APPROVED. All six have zero formal APPROVED reviews. All six PRs are not Draft; no Draft transition was needed.

## D. Exact job-level evidence
- #786 Core CI run 46405508461: resolver COMPLETED/SUCCESS; Windows Runner quality gates QUEUED. Clippy SUCCESS. Factory Local Loop run 46405507614 SKIPPED. Vercel FAILURE due to external `build-rate-limit`.
- #756 Core CI run 46405994689: resolver COMPLETED/SUCCESS; Windows Runner quality gates QUEUED. Clippy SUCCESS. Factory Local Loop run 46405994757 SKIPPED. Vercel FAILURE due to external `build-rate-limit` (current exact-head combined status; do not reuse older Vercel SUCCESS).
- #766 Core CI run 46346778008: resolver PENDING only; no downstream job yet. Prior Core CI 46346396328 CANCELLED. Clippy SUCCESS. Vercel FAILURE due to external `build-rate-limit`.
- #731 Core CI run 46289485129: resolver, Windows quality gates, Supabase/PostgreSQL/RLS integration, and Ollama/local integration all COMPLETED/SUCCESS. Diagnostics and persistence jobs were SKIPPED (conditional/non-core evidence); Clippy SUCCESS.
- #711 Core CI run 46240216570: resolver, Windows quality gates, Supabase/PostgreSQL/RLS integration, and Ollama/local integration all COMPLETED/SUCCESS. Diagnostics and persistence jobs were SKIPPED (conditional/non-core evidence); Clippy SUCCESS.
- #745 exact ref lookup returns 404. This is unavailable evidence, not a pass.
- SKIPPED jobs are not described as successful. Queued/pending jobs are not treated as 0-job runs. Avoid duplicate reruns while current resolver/quality jobs remain queued or pending.

## E. Risk and release decisions
1. **#756** is a privileged post-merge audit change using `pull_request_target` and immutable closed-event HEAD. Current Core CI remains queued, there is no formal APPROVED review, and the branch is 26 commits behind the latest observed repository commit. HOLD is based on privileged workflow/security boundary, incomplete exact-head CI, lack of independent approval, and divergence — not the withdrawn Round 104 alleged missing-repository-field defect.
2. **#786** changes acceptance fallback evidence selection and main-merge-audit behavior. It is 26 commits behind; Core CI Windows quality gates remain queued; 0 formal approvals. HOLD pending terminal exact-head CI and independent adversarial review of unique candidate, fork identity, base-retarget, timeline, and deleted-fork cases.
3. **#766** has a current unresolved review thread: `workflow_run.pull_requests` may identify currently open PRs matching SHA/ref rather than the PR that triggered the run. Same branch/SHA/base reuse can therefore misattribute an older run. This is a material evidence-identity concern; 369 commits behind and Core CI resolver PENDING. HOLD.
4. **#745** has unavailable exact ref/status/compare evidence and security-sensitive Factory E2E provenance changes. HOLD until ref access restored, two historical Major findings independently revalidated, current-main rebased, and exact-head CI plus formal approval available.
5. **#731** and **#711** have successful Core CI and Clippy on their recorded exact heads, including core quality, Supabase/RLS, and Ollama/local jobs. However, they are 409/414 commits behind, modify trusted Factory/acceptance policy, and have no formal APPROVED review. Their success is useful evidence but not sufficient authorization to merge stale policy branches wholesale. Prefer selective transplant onto a current-main branch after owner review.
6. Main Vercel `build-rate-limit` is an external deployment/quota failure and is not treated as source compilation failure.

## F. A / B / C handoff

### A. Completed this round
- Six PR metadata snapshots and exact HEADs refreshed.
- Exact-head workflow runs and job-level queued/pending/success states refreshed.
- Review counts and live/unresolved thread state refreshed.
- Main Vercel status and PR-triggered run lookup refreshed.
- Round 104 false-positive #756 code finding corrected by checking the actual mainline helper contract.
- Round 106 operational report committed to main.

### B. True high-risk blockers only
- #756: privileged closed-event audit + queued Core CI + no independent APPROVED + 26 commits behind.
- #786: privileged acceptance fallback + queued Core CI + no independent APPROVED + 26 commits behind.
- #766: unresolved run-trigger identity concern + pending resolver + no independent APPROVED + 369 commits behind.
- #745: exact ref/status unavailable + Factory workflow provenance concerns + no independent APPROVED.
- #731/#711: stale security-policy branches + no independent APPROVED; CI success is recorded but does not authorize wholesale merge.
- Vercel admin: external `build-rate-limit`.

### C. Next direct release candidates
- #731/#711: acceptance-policy owner to identify minimal still-required behavior and transplant only those changes onto a fresh branch from current main; run exact-head tests and request independent formal review.
- #756: let queued Windows quality job finish; independently review closed-event identity, permissions, and audit behavior.
- #786: let queued quality job finish; independently adversarial-test fallback ambiguity and timeline evidence.
- #766: resolve trigger identity without relying solely on mutable `workflow_run.pull_requests` association; preserve fail-closed behavior.
- #745: restore exact ref visibility and reconcile current main before any further acceptance.
- Vercel admin: resolve deployment quota independently from source CI.

No PR was merged this round because the remaining six are all high-risk acceptance/Factory/CI trust-policy changes and none has a formal APPROVED review; #786/#756 CI is queued, #766 pending, #745 evidence unavailable, and #731/#711 are extremely stale. This is a per-PR risk hold, not a blanket all-checks-green requirement. No Draft transition or merge-hold removal was made.


## G. Follow-up correction — latest main advanced during this inspection

A concurrent main update occurred after Section B's initial snapshot and before this report could be finalized. Direct commit fetch and latest commit search now confirm:
- Latest observed repository commit: `f33ba2f1aed96e53915b95196f2e4471606f4174`.
- Message: `docs(ops): record round 106 live PR states and correction`.
- Combined status: Vercel FAILURE with external `build-rate-limit`.
- PR-triggered workflow lookup for this commit was not independently re-run in this follow-up; no global CI conclusion is made.
- Recomputed divergence against `f33ba2f...`: #756 6 ahead / 27 behind; #786 13 / 27; #766 11 / 370; #745 exact compare still 404; #731 10 / 410; #711 31 / 415.
- Therefore Section C's behind counts are one commit behind and are superseded by these values. The six PR heads, job states, review counts, and risk decisions above were not changed by this base-snapshot correction.
- The current report content was read back from main before this correction. This addendum is the authoritative latest-main correction.
