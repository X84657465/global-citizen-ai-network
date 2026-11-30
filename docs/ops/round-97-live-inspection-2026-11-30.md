# GCAN Agent Factory — Round 97 live inspection
Date: 2026-11-30
Repository: X84657465/global-citizen-ai-network
Default branch: main

## Verified main
- Main resolves to `76e75d23a9d8e8d2ac779a9a556fac9b43db0b7e`; comparing this SHA to `main` returned IDENTICAL (ahead 0 / behind 0).
- Combined status: Vercel FAILURE; target is the external build-rate-limit page.
- The commit workflow-runs wrapper returned 0 PR-triggered runs. The wrapper filters to pull_request events and first page; this does not establish that no other Actions workflow ran.
- Repository connector reports admin/maintain/push permissions. This does not prove branch-protection/ruleset configuration.

## Current six open PRs
All six remain OPEN and unmerged; all are non-draft. Exact current heads and base metadata were refreshed through get_pr_info.

| PR | HEAD | Base SHA reported by PR API | Mergeable | Exact-head CI |
|---|---|---|---:|---|
| #786 | 2495f0eadb324028ed191fe927f3af3c672aceec | ef9f685f9d92c8fc32abc933916284a161fc28c7 | true | Core CI 46396576413 QUEUED; Clippy 46396576474 SUCCESS; Factory Local Loop 46396576356 SKIPPED |
| #756 | 956fac1fd68927b769df7c5a9ca931deab015d28 | ef9f685f9d92c8fc32abc933916284a161fc28c7 | true | Core CI 46385123118 QUEUED; Clippy 46385123268 SUCCESS; Factory Local Loop 46385123231 SKIPPED; metadata-only run 46385327241 SKIPPED |
| #711 | 17137923cd59da3a841c259a90bcc811160213a1 | ea777132f503d0e25bdfbe5879a41600406ab578 | false | Core CI 46240216570 SUCCESS; Clippy 46240216530 SUCCESS |
| #766 | 409be9339ec01da85bdf6c6f2ca1cbaa4f8da465 | 6c295147262e7d20ce5a467671d6f5c8556dd7af | false | Core CI 46346778008 PENDING; prior 46346396328 CANCELLED; Clippy 46346396359 SUCCESS |
| #745 | 3e994b7873a753af5ec23730804e02a67fb54be | e64cd4114906b292e623f9abd6b01292061de695 | false | No exact-head PR-triggered run returned |
| #731 | f8a9e985b4b57eecea495ed21b31979e51881afd | d31678b7fda978e29dd455bc4b73891d46e5a1e4 | false | Core CI 46289485129 SUCCESS; prior 46289098328 CANCELLED; Clippy 46289098314 SUCCESS |

All six PRs touch workflow/policy code or tests at the trusted acceptance / CI evidence boundary. None is a documentation-only or isolated low-risk candidate.

## Review evidence (fresh reads)
- Formal reviews: #786 9 COMMENTED / 0 APPROVED; #756 5 / 0; #711 8 / 0; #766 10 / 0; #745 11 / 0; #731 4 / 0. Total: 47 COMMENTED, 0 APPROVED.
- Inline threads, using the API's `is_resolved` field: #786 4 total / 1 unresolved; #756 0 / 0; #711 3 / 0; #766 3 / 1; #745 6 / 0; #731 2 / 0.
- #786's unresolved thread is marked outdated and raises a Major concern that empty-association fallback cannot establish the run-time base from the PR's current snapshot. Current patch now uses paginated issue events and rejects base-ref changes after run creation; however, the thread remains formally unresolved and no independent approval exists. Treat as unaccepted pending reviewer confirmation.
- #766's unresolved thread is marked Minor and questions whether `pull_requests` proves the actual triggering PR rather than a currently open PR sharing the same branch/SHA/base. Current diff checks a unique association but does not itself prove trigger provenance; retain HOLD pending a verified resolution.
- #756 has no inline threads, but has no formal approval and exact-head Core CI remains QUEUED.

## Base drift check
Compared each PR-reported base SHA to current main:
- #786 and #756: main is 14 commits ahead of their base; compare lists only the round-94/95/96 ops documents and AGENT_HANDOFF.
- #711: main is 402 commits ahead of reported base.
- #766: main is 357 commits ahead.
- #745: main is 390 commits ahead.
- #731: main is 397 commits ahead.
The four older-base PRs have extensive intervening mainline changes across Factory implementation, workflows, migrations, and tests. Do not merge them without rebasing/rebuilding and revalidating their actual diff. Even #786/#756 are security-sensitive despite comparatively small docs-only base drift.

## (A) Completed this round
- Refreshed repository permissions, main identity/status, all six PR heads/base refs/mergeability, exact-head PR-triggered runs, changed filenames, formal review counts, and inline-thread states.
- Inspected current #786 acceptance-policy fallback, #766 PR-acceptance association logic, and #745 merge-audit diff.
- Corrected the prior round's thread-counting pitfall by using the API's actual `is_resolved` field (snake_case); counts above reflect that field.
- Wrote this live inspection handoff to main.

## (B) Genuine HOLDs and ownership
- #786: Major historical-base provenance concern remains formally unresolved; Core CI QUEUED; 0 approvals. Owner: acceptance-policy maintainer + independent security reviewer.
- #756: immutable closed-event HEAD change; Core CI QUEUED, Factory Local Loop SKIPPED, 0 approvals. Owner: merge-audit maintainer + independent reviewer.
- #711: Core CI success, but PR non-mergeable and 0 approvals; old base has 402 commits of mainline drift. Owner: CI-policy maintainer to rebuild/rebase and independent reviewer.
- #766: Core CI PENDING, PR non-mergeable, one unresolved Minor trigger-provenance thread, 0 approvals; old base has 357 commits of drift. Owner: acceptance maintainer + Windows CI owner + independent reviewer.
- #745: no exact-head run, PR non-mergeable, 0 approvals; old base has 390 commits of drift. Owner: Factory/acceptance maintainer.
- #731: Core CI success, PR non-mergeable, 0 approvals; old base has 397 commits of drift. Owner: acceptance maintainer.
- Platform owner: investigate Vercel build-rate-limit; not a source-code test failure.
- Branch-protection/ruleset state remains unverified.

## (C) Next action queue
1. #786 — obtain reviewer disposition on the remaining Major historical-base finding; finish exact-head Core CI; validate fallback fail-closed cases.
2. #756 — let queued exact-head Core CI finish; obtain independent review of immutable closed-event HEAD binding.
3. #766 — resolve actual-trigger provenance finding and restore exact-head terminal CI; do not accept a currently-open-PR association as proof of trigger identity without evidence.
4. #711 / #731 / #745 — treat as stale-base rebuilds, not quick merges; compare their current diffs after rebasing before review.
5. Prefer new, isolated low-risk work if available; current six candidates are all trusted-boundary changes.

## Merge decision
No merge this round. This is not a blanket all-green policy: the candidates are acceptance/CI trust-boundary changes, none has formal APPROVED review, two have active exact-head Core CI queue/pending states, and four have hundreds of mainline commits of base drift. #786/#756 being mergeable in GitHub metadata is not sufficient authorization. No Draft transition was needed because all six are already non-draft.
