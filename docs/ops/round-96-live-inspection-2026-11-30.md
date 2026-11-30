# GCAN Agent Factory — Round 96 live inspection
Date: 2026-11-30 (live GitHub refresh)
Repository: X84657465/global-citizen-ai-network
Default branch: main

## Main snapshot
- Main SHA verified by comparing prior known SHA with ref main: b7b5b25b76a736b4c820370be78e559c377ed37b (identical; ahead 0, behind 0).
- Combined status for this exact SHA: Vercel FAILURE, target indicates build-rate-limit.
- Exact-SHA workflow-run wrapper returned 0 PR-triggered workflow runs. The wrapper filters to pull_request events and first page; this does not prove all Actions workflows are absent.
- Main status and PR CI are reported separately; external Vercel rate limiting is not a source-code test failure.

## Open PR snapshot
All six candidates are OPEN, unmerged, and non-draft. The six changed-file inventories all touch trusted acceptance/CI policy paths; none is a documentation-only or isolated low-risk PR.

| PR | HEAD SHA | Base SHA | Mergeable | Exact-head workflow state |
|---|---|---|---:|---|
| #786 | 2495f0eadb324028ed191fe927f3af3c672aceec | ef9f685f9d92c8fc32abc933916284a161fc28c7 | true | Core CI 46396576413 QUEUED; Clippy 46396576474 SUCCESS; Factory Local Loop 46396576356 SKIPPED |
| #756 | 956fac1fd68927b769df7c5a9ca931deab015d28 | ef9f685f9d92c8fc32abc933916284a161fc28c7 | true | Core CI 46385123118 QUEUED; Clippy 46385123268 SUCCESS; Factory Local Loop 46385123231 SKIPPED; metadata-only run 46385327241 SKIPPED |
| #711 | 17137923cd59da3a841c259a90bcc811160213a1 | ea777132f503d0e25bdfbe5879a41600406ab578 | false | Core CI 46240216570 COMPLETED/SUCCESS; Clippy 46240216530 SUCCESS |
| #766 | 409be9339ec01da85bdf6c6f2ca1cbaa4f8da465 | 6c295147262e7d20ce5a467671d6f5c8556dd7af | false | Core CI 46346778008 PENDING; previous 46346396328 CANCELLED; Clippy 46346396359 SUCCESS |
| #745 | 3e994b7873a753af5ec23730804e02a67fb54be | e64cd4114906b292e623f9abd6b01292061de695 | false | No exact-head PR-triggered workflow run returned |
| #731 | f8a9e985b4b57eecea495ed21b31979e51881afd | d31678b7fda978e29dd455bc4b73891d46e5a1e4 | false | Core CI 46289485129 COMPLETED/SUCCESS; previous 46289098328 CANCELLED; Clippy 46289098314 SUCCESS |

## Scope and review
Changed files:
- #786: main-merge-audit workflow, acceptance policy helper, and two policy/association test files.
- #756: main-merge-audit workflow and acceptance policy tests.
- #711 / #766: PR acceptance workflow, acceptance policy helper, and tests.
- #745: merge audit workflow, PR acceptance workflow, policy helper, and tests.
- #731: agent preflight, merge audit, PR acceptance workflows, policy helper, and tests.

Formal review submissions (fresh API reads): #786 9 COMMENTED/0 APPROVED; #756 5/0; #711 8/0; #766 10/0; #745 11/0; #731 4/0. Total 47 COMMENTED, 0 APPROVED. No formal approval exists for any candidate. These are acceptance/CI trust-boundary changes, so lack of independent review is material rather than a generic checkbox.

## (A) Completed this round
- Refreshed repo permissions, current main, six PR metadata snapshots, exact-head PR-triggered workflow runs, formal review inventories, changed-file lists, and patches for #786/#756.
- Confirmed current main is still exactly b7b5b25b76a736b4c820370be78e559c377ed37b; Vercel reports FAILURE with external build-rate-limit target.
- Confirmed no low-risk/documentation-only candidate exists among the six open PRs. No Draft PR was found among them.
- Recorded this current-state handoff on main.

## (B) Genuine high-risk HOLDs and owners
- #786: new HEAD 2495f0e; adds empty PR-association fallback based on exact fork identity, unique same-head PR candidate, and historical base-ref events. Core CI QUEUED and Factory Local Loop SKIPPED; 0 formal APPROVED. Owner: acceptance-policy maintainer + Windows CI owner + independent security reviewer.
- #756: binds audit to immutable closed-event HEAD and removes manual dispatch. Core CI QUEUED, Factory Local Loop SKIPPED; 0 formal APPROVED. Owner: merge-audit maintainer + Windows CI owner + independent reviewer.
- #711: authoritative exact-head CI selection; CI success but PR non-mergeable and 0 approvals. Owner: CI-policy maintainer to resolve mergeability/base drift + independent reviewer.
- #766: exact PR identity enforcement; CI PENDING (previous attempt CANCELLED), non-mergeable, 0 approvals. Owner: acceptance maintainer + Windows CI owner + independent reviewer.
- #745: trusted Factory E2E provenance; no exact-head run returned, non-mergeable, 0 approvals. Owner: Factory/acceptance maintainer + independent reviewer.
- #731: trusted Factory E2E gate bootstrap; CI success but non-mergeable, 0 approvals. Owner: acceptance maintainer + independent reviewer.
- Platform owner: investigate Vercel build-rate-limit; do not classify it as code CI failure.
- Branch-protection/ruleset effective configuration was not verified in this round.

## (C) Next release queue
1. #786 — let exact-head Core CI finish; independently validate fork identity, candidate uniqueness across base branches, historical base-ref event ordering, and deleted-fork fail-closed behavior.
2. #756 — let exact-head Core CI finish; independently validate immutable closed-event HEAD binding and historical evidence selection.
3. #711 / #731 — resolve mergeability/base drift and obtain independent review.
4. #766 — obtain terminal exact-head Core CI and resolve mergeability.
5. #745 — restore exact-head CI evidence and validate trusted workflow-definition provenance.

## Merge decision
No merge this round. All six PRs modify trusted acceptance, CI identity, immutable merge evidence, or Factory E2E enforcement. #786 and #756 are mergeable according to GitHub metadata, but their current exact-head Core CI is QUEUED and neither has formal approval; the other four are non-mergeable or lack exact-head CI evidence. This is a narrowly scoped security HOLD, not a blanket all-green requirement. Do not rerun queued/pending jobs merely to refresh status; avoid increasing runner queue pressure.
