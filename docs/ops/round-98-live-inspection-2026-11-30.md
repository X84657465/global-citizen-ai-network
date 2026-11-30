# GCAN Agent Factory — Round 98 live inspection
Date: 2026-11-30
Repository: X84657465/global-citizen-ai-network

## Main snapshot
- Current main verified by comparing prior commit with ref main: `d85cdb9e5557c9557935a27ec1292f1b96bbb130` (IDENTICAL; ahead 0 / behind 0).
- Combined status on this exact SHA: Vercel FAILURE; target indicates external build-rate-limit.
- Exact-SHA workflow-run wrapper previously returned 0 PR-triggered runs; this query is filtered and must not be interpreted as proof that no Actions workflows ran.
- Repository integration reports admin/maintain/push permission. Effective branch-protection/ruleset configuration remains unverified.

## Current open PRs (fresh PR API reads)
All six remain OPEN, unmerged, and non-draft.

| PR | HEAD SHA | Base SHA | Mergeable | Exact-head PR workflow evidence |
|---|---|---|---:|---|
| #786 | 2495f0eadb324028ed191fe927f3af3c672aceec | ef9f685f9d92c8fc32abc933916284a161fc28c7 | true | Core CI 46396576413 QUEUED; Clippy 46396576474 SUCCESS; Factory Local Loop 46396576356 SKIPPED |
| #756 | 956fac1fd68927b769df7c5a9ca931deab015d28 | ef9f685f9d92c8fc32abc933916284a161fc28c7 | true | Core CI 46385123118 QUEUED; Clippy 46385123268 SUCCESS; Factory Local Loop 46385123231 SKIPPED; metadata-only run 46385327241 SKIPPED |
| #711 | 17137923cd59da3a841c259a90bcc811160213a1 | ea777132f503d0e25bdfbe5879a41600406ab578 | false | Core CI 46240216570 SUCCESS; Clippy 46240216530 SUCCESS |
| #766 | 409be9339ec01da85bdf6c6f2ca1cbaa4f8da465 | 6c295147262e7d20ce5a467671d6f5c8556dd7af | false | Core CI 46346778008 PENDING; prior 46346396328 CANCELLED; Clippy 46346396359 SUCCESS |
| #745 | 3e994b7873a753af5ec23730804e02a67fb54be | e64cd4114906b292e623f9abd6b01292061de695 | false | No exact-head PR-triggered run returned |
| #731 | f8a9e985b4b57eecea495ed21b31979e51881afd | d31678b7fda978e29dd455bc4b73891d46e5a1e4 | false | Core CI 46289485129 SUCCESS; prior 46289098328 CANCELLED; Clippy 46289098314 SUCCESS |

## Review and scope
- Formal review submissions: #786 9 COMMENTED / 0 APPROVED; #756 5 / 0; #711 8 / 0; #766 10 / 0; #745 11 / 0; #731 4 / 0. Total 47 COMMENTED, 0 APPROVED.
- Inline review threads (using actual `is_resolved` field): #786 4 total / 1 unresolved; #756 0 / 0; #711 3 / 0; #766 3 / 1; #745 6 / 0; #731 2 / 0.
- #786 unresolved Major: fallback cannot establish the run-time base from current PR snapshot/history; require trusted evidence of the base at run execution and fail closed when unavailable.
- #766 unresolved Minor: `pull_requests` association, SHA, branch and base do not prove which PR actually triggered a run; same branch/SHA/base reused by a later PR can be misattributed. Require a trusted trigger identity source or fail closed.
- #756 has no inline thread, but still 0 formal approvals and Core CI QUEUED.
- Changed paths remain exclusively acceptance/CI policy workflows, shared policy helper, and policy tests. No documentation-only or isolated low-risk PR exists among these six.

## Base drift
Latest prior comparisons against main showed: #786/#756 base 14 commits behind; #711 402; #766 357; #745 390; #731 397. The latter four branches include broad intervening Factory, workflow, migration and test changes. Treat them as stale-base rebuilds, not merge-ready candidates. #786/#756 have smaller drift but remain security-boundary changes.

## (A) Completed this round
- Re-read repo permissions, main identity, six PR states/heads/base/mergeability, exact-head run records, formal review counts, unresolved thread states and changed-file inventories.
- Confirmed main SHA and Vercel external build-rate-limit status.
- Correctly counted unresolved threads via `is_resolved`, not a camelCase field.
- Added this round's evidence and prioritized handoff to main.

## (B) Genuine HOLDs and owners
- #786 — unresolved Major historical-base provenance issue, Core CI QUEUED, no APPROVED. Owner: acceptance-policy maintainer + independent security reviewer.
- #756 — immutable merged-event HEAD policy, Core CI QUEUED, Factory Local Loop SKIPPED, no APPROVED. Owner: merge-audit maintainer + independent reviewer.
- #766 — unresolved Minor trigger-identity issue, Core CI PENDING, non-mergeable, no APPROVED. Owner: acceptance maintainer + Windows CI owner + independent reviewer.
- #711 — Core CI SUCCESS but non-mergeable, no APPROVED, 402-commit base drift. Owner: CI-policy maintainer to rebase/rebuild + independent reviewer.
- #745 — no exact-head run, non-mergeable, no APPROVED, 390-commit base drift. Owner: Factory/acceptance maintainer.
- #731 — Core CI SUCCESS but non-mergeable, no APPROVED, 397-commit base drift. Owner: acceptance maintainer.
- Platform owner: investigate Vercel build-rate-limit; it is not evidence of a source-code test failure.
- Branch protection/ruleset configuration: unverified.

## (C) Next-round queue
1. #786: resolve the Major runtime-base provenance finding with regression coverage and reviewer disposition; then wait for exact-head Core CI terminal result.
2. #756: let queued exact-head Core CI finish; obtain independent review of immutable closed-event HEAD binding.
3. #766: solve actual trigger-PR identity, not merely currently-open PR association; then rerun/validate exact-head CI.
4. #711/#731/#745: rebase or reconstruct from current main and inspect the new narrow diff before any merge decision.
5. Find an isolated low-risk implementation/test task outside the acceptance trust boundary; current six PRs do not qualify.

## Merge decision
No merge this round. This is a narrow risk-based hold, not a blanket all-checks-green policy: all six PRs change trusted acceptance/CI identity boundaries; none has formal APPROVED review; #786/#766 have unresolved material review findings; #786/#756 have queued Core CI; #711/#731/#745 are non-mergeable and stale-base. All six are already non-draft, so no draft transition was needed. Do not repeatedly rerun queued/pending jobs or count SKIPPED as success.
