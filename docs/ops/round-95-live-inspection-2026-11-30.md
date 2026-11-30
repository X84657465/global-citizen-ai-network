# GCAN Agent Factory — Round 95 live inspection
Date: 2026-11-30 (live refresh)
Repository: X84657465/global-citizen-ai-network
Branch: main

## Main
- Current verified main HEAD at inspection: aa7c45a8adcb7bfd788a4abea7528fd8d3606553 (Round 94 report commit).
- Exact-SHA PR-workflow query returned 0 runs. This connector query is limited to pull_request-triggered runs; record as "0 PR-triggered runs returned", not proof that every Actions workflow is absent.
- Combined status: Vercel SUCCESS at the current check target. This supersedes Round 94's earlier PENDING observation for the same SHA.
- No current main failure is evidenced by the returned combined status.

## PR inventory
Six OPEN, unmerged, non-draft PRs returned by repository search. All HEADs below were queried directly for workflow runs.

| PR | HEAD | Mergeable | Core CI | Clippy | Factory/metadata |
|---|---|---:|---|---|---|
| #786 | e27d648e5e44960ff4db9529dea80f45c7a88d74 | true | 46388905327 QUEUED | 46388905308 SUCCESS | Factory Local Loop 46388905371 SKIPPED |
| #756 | 956fac1fd68927b769df7c5a9ca931deab015d28 | true | 46385123118 QUEUED | 46385123268 SUCCESS | Factory Local Loop 46385123231 SKIPPED; metadata-only 46385327241 SKIPPED |
| #711 | 17137923cd59da3a841c259a90bcc811160213a1 | false | 46240216570 COMPLETED/SUCCESS | 46240216530 SUCCESS | — |
| #766 | 409be9339ec01da85bdf6c6f2ca1cbaa4f8da465 | false | 46346778008 PENDING; prior 46346396328 CANCELLED | 46346396359 SUCCESS | — |
| #745 | 3e994b7873a753af5ec23730804e02a67fb54be | false | No exact-head run returned | No run returned | — |
| #731 | f8a9e985b4b57eecea495ed21b31979e51881afd | false | 46289485129 COMPLETED/SUCCESS; prior 46289098328 CANCELLED | 46289098314 SUCCESS | — |

## Formal reviews and inline threads
- Formal review submissions: #786 9 COMMENTED / 0 APPROVED; #756 5 / 0 APPROVED; #711 8 / 0 APPROVED; #766 10 / 0 APPROVED; #745 11 / 0 APPROVED; #731 4 / 0 APPROVED. Total 47 submissions, 0 formal APPROVED.
- Inline review thread API: #786 4 total / 0 unresolved; #756 0 / 0; #711 3 / 0; #766 3 / 0; #745 6 / 0; #731 2 / 0. All returned threads currently report resolved. Resolved inline threads do not equal formal approval and do not independently authorize merge.

## (A) Completed this round
- Refreshed repository identity/permissions, open PR inventory, each PR's exact current metadata, exact-head workflow run inventory, formal reviews, and inline-thread resolution state.
- Corrected Main Vercel status from Round 94's earlier PENDING to current SUCCESS; Actions query still returned 0 pull_request-triggered runs.
- Wrote this round's handoff to main (this document).

## (B) Genuine HOLDs
- #786 — acceptance fallback changes workflow-run identity/provenance at a security boundary. Although all 4 inline threads report resolved and scoped tests were previously recorded, current exact-head Core CI is QUEUED, Factory Local Loop is SKIPPED, and formal approval is 0. Owner: acceptance-policy maintainer + Windows CI owner + independent reviewer.
- #756 — immutable closed-event HEAD binding is a security/acceptance boundary. Core CI QUEUED, Factory Local Loop SKIPPED, formal approval 0. Owner: acceptance workflow maintainer + Windows CI owner + independent reviewer.
- #711 — authoritative exact-head CI selection policy; Core CI SUCCESS but PR is non-mergeable, 3 inline threads resolved, formal approval 0. Owner: CI-policy maintainer to reconcile base/mergeability; independent reviewer.
- #766 — exact PR identity policy; Core CI PENDING (previous attempt CANCELLED), PR non-mergeable, 3 inline threads resolved, formal approval 0. Owner: acceptance maintainer + Windows CI owner + independent reviewer.
- #745 — trusted Factory E2E evidence policy; no exact-head run returned, PR non-mergeable, 6 inline threads resolved, formal approval 0. Owner: Factory/acceptance maintainer + independent reviewer.
- #731 — trusted Factory E2E gate policy; Core CI SUCCESS but PR non-mergeable, 2 inline threads resolved, formal approval 0. Owner: acceptance maintainer + independent reviewer.

No candidate is classified as routine low-risk: all six modify acceptance, CI evidence identity, immutable merge evidence, or trusted Factory E2E enforcement. No Draft transition or merge is justified by current evidence. Mergeable=true on #786/#756 is not sufficient authorization.

## (C) Next direct-release queue
1. #756 — complete terminal exact-head Core CI and independent security review; recheck branch/base and merge authorization.
2. #786 — complete queued Core CI and independent review of fallback provenance; recheck policy tests and merge authorization.
3. #711 / #731 — reconcile non-mergeable base state; once current-head review is recorded, reassess.
4. #766 — obtain terminal exact-head Core CI and resolve base drift.
5. #745 — restore exact-head CI evidence and trusted Factory E2E provenance, then reassess.

## Merge disposition
No PR merged this round. This is a risk-based decision limited to high-risk acceptance/CI trust-boundary changes, not a blanket all-green requirement. QUEUED, PENDING, CANCELLED, SKIPPED, and missing run evidence remain non-success states. Current Main Vercel status is SUCCESS; do not carry forward stale PENDING/FAILURE status.
