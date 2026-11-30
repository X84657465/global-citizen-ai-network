# Round 125 — live main / PR / CI audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main

- Latest observed main commit before this report: `f5dacfbbccf1af7ec085168a5e79b98d6dd54bfe` (`docs(ops): record round 124 live main and PR audit`).
- Combined status: Vercel FAILURE, target identifies `build-rate-limit`.
- The commit-workflow connector filters to pull_request-triggered runs and returned 0 runs for main. Main push workflow health is UNKNOWN, not PASS.
- This report is an operations evidence artifact only; no application or Acceptance policy was changed.

## B. Live open PR inventory

All six PRs are OPEN, non-Draft, unmerged. GitHub currently reports mergeable=false for each.

| PR | Current HEAD | Base SHA | GitHub mergeable | Ahead / behind current main |
|---|---|---|---|---|
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | `ea777132f503d0e25bdfbe5879a41600406ab578` | false | 31 / 438 |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | `d31678b7fda978e29dd455bc4b73891d46e5a1e4` | false | 10 / 433 |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | `e64cd4114906b292e623f9abd6b01292061de695` | false | compare API 404 |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | false | 8 / 50 |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | `6c295147262e7d20ce5a467671d6f5c8556dd7af` | false | 11 / 393 |
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | `bb8e3ace6836d01e8edd3731ad14943345e0ce92` | false | 14 / 3 |

## C. Exact-head workflow evidence

- #711: Core CI run `46240216570` COMPLETED/SUCCESS; Clippy `46240216530` COMPLETED/SUCCESS. Latest review raises cross-PR CI identity association concern; 8 COMMENTED, 0 APPROVED.
- #731: latest Core CI run `46289485129` COMPLETED/SUCCESS; Clippy `46289098314` COMPLETED/SUCCESS; an older CI attempt `46289098328` CANCELLED. Privileged Factory acceptance bootstrap remains high risk; 4 COMMENTED, 0 APPROVED. Current threads returned no unresolved items, but no formal approval.
- #745: exact-head combined status lookup returns 404 and exact-head workflow lookup returns no runs. Do not reuse prior-head PENDING or Clippy results as current evidence. 11 COMMENTED, 0 APPROVED. Prior review records identify merge-time HEAD binding and trusted Factory workflow provenance / bootstrap as high-risk concerns; compare API also returned 404.
- #756: Core CI run `46408150489` remains QUEUED; resolver job `141811770610` COMPLETED/SUCCESS; Windows quality job `141811932658` QUEUED. Factory Windows validation run `46408150497` COMPLETED/SKIPPED; Clippy `46408150501` COMPLETED/SUCCESS. Independent isolated test evidence reports 94 passed / 0 failed / 0 skipped, but is a COMMENT, not formal APPROVED. 8 COMMENTED, 0 APPROVED.
- #766: Core CI `46346778008` PENDING with resolver job `141610793466` PENDING; prior Core CI `46346396328` CANCELLED; Clippy `46346396359` COMPLETED/SUCCESS. One live unresolved Minor thread says `pull_requests` association plus SHA/ref/base matching does not prove which PR actually triggered the run when a branch/SHA/base is reused. 10 COMMENTED, 0 APPROVED.
- #786: Core CI `46415073389` QUEUED; resolver job `141835581382` COMPLETED/SUCCESS; Windows quality job `141835725772` QUEUED. Factory Windows validation `46415073341` COMPLETED/SKIPPED; Clippy `46415073297` COMPLETED/SUCCESS. Scoped isolated retest reported 8/8 assertions passed, but this is not full repository CI or E2E and not formal APPROVED. 13 COMMENTED, 0 APPROVED.

Combined status context Vercel is FAILURE with `build-rate-limit` for #711/#731/#756/#766; #786 Vercel is SUCCESS. Vercel is separate from GitHub Actions. #745 combined status is 404.

## D. Decisions

- No PR merged in this round.
- No Draft transition, label/hold change, branch-protection change, or security-policy change was made.
- None of the six is currently a low-risk independent change: all touch Acceptance / CI identity / privileged audit paths; all have mergeable=false and no formal APPROVED review.
- #711/#731/#745/#756/#766/#786 remain HOLD for their own reasons; do not treat Clippy success or resolved threads as approval.
- The latest PR search returned exactly these six open candidates; it did not expose any independent docs-only PR to merge.

## E. Next executable actions

1. #786: let Windows quality job `141835725772` finish; do not rerun while queued. Then obtain independent formal security review and reconcile its 3-commit main drift.
2. #756: let Windows quality job `141811932658` finish; verify the previously reported Windows path issue at exact HEAD; coordinate overlapping Acceptance edits with #786 before integrating.
3. #766: resolve the causal PR-trigger identity issue with a regression that reuses branch/SHA/base across PR numbers; retain fail-closed behavior.
4. #745: recover the exact PR head/compare evidence from the PR endpoint before relying on any prior-head workflow status; assign an owner for provenance/bootstrap redesign.
5. #711/#731: do not stack overlapping Acceptance policy changes; reconcile their intended changes into one owner-controlled current-main candidate after the trust/identity contracts are agreed.
6. Vercel: deployment admin to inspect quota/provider details; do not repeatedly trigger builds or equate quota failure with code failure.

## F. Governance / evidence limitations

- The current coordination document states GPT5 is the coordination/support seat; GPT1 owns Factory core, GPT3 independent QA, GPT4 B Product. Proposed governance text remains PROPOSED and does not supersede approved policy.
- GPT role names do not prove another GPT has been started, assigned, or has approved a PR. Only recorded GitHub evidence counts.
- Workflow-run lookup filters to PR-triggered events and first page; it cannot establish complete main push workflow health.
- Statuses are exact-head only where explicitly stated. PENDING, QUEUED, SKIPPED, CANCELLED, SUCCESS, FAILURE, and NOT FOUND remain distinct.


## G. Main push CI evidence surfaced during this round

A separate main-push diagnosis artifact was committed immediately before this report at `cd4bd5eb5991e4941419a2a1078ea67aaf08f1af`, and its underlying log evidence identifies the prior main HEAD `f5dacfbbccf1af7ec085168a5e79b98d6dd54bfe`:

- Main push run `46415777547`: Main CI QUEUED; Windows quality QUEUED; JavaScript/TypeScript CodeQL IN_PROGRESS.
- Debricked Scan job `141837973898`: COMPLETED / FAILURE. Decoded log says scan initialization failed with `Unauthorized. Specify access token.` and enterprise SCA entitlement could not be verified. No vulnerability finding/count was returned. This is a credential/service-entitlement blocker, not a clean scan and not evidence of a discovered vulnerability.
- Vercel exact status description: `Deployment rate limited — retry in 24 hours.` Do not retry during cooldown.
- PR Acceptance Gate and Agent Factory Recovery Failure Observer completed SUCCESS. Rust Clippy workflow completed SUCCESS but its Clippy job was SKIPPED; two conditional recovery subjobs were also SKIPPED.

This evidence is for the exact prior main HEAD `f5dacf...`, not automatically for the later audit-document commit `eadf6b...`. The latter's Vercel combined status remains FAILURE; its full push check inventory has not been retrieved here. Keep current main push health UNKNOWN until checks for the current SHA reach terminal states.
