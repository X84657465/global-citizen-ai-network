# Round 129 — Live Main and PR merge-safety audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main identity

- Latest verified Main HEAD at the latest audit checkpoint: `77ed5c6020b7895b147f5a128912b24574daa8f6`.
- The newer audit-record commit `ffca23a0a8a7eaa8aafa11a62100362095fed774` records this Main SHA; it is not treated as a new Main SHA.
- Main CI run `46416859699`: QUEUED; resolver job `141841659202` SUCCESS, Windows quality-gates job `141841861420` QUEUED.
- Main Rust Clippy run `46416859286`: SUCCESS.
- Main Debricked run `46416859313`: FAILURE; job `141841647575` reports Unauthorized / missing Debricked access token and entitlement connection failure. No vulnerability scan result was produced.
- Main CodeQL push run `46416858478`: JavaScript/TypeScript SUCCESS; Actions SUCCESS.
- Main PR Acceptance Gate `46416873563`: SUCCESS.
- Main Factory Recovery Failure Observer `46416930448`: SUCCESS.
- Main System Health Recovery workflow `46416873570`: workflow SUCCESS; conditional recovery subjobs must not be inferred as successful recovery without inspecting their own terminal states.
- Main combined status includes external Vercel `build-rate-limit` FAILURE. This is a provider quota failure, not a source-code test result.

## Current open PR inventory

The latest retrieved inventory contains six OPEN, non-Draft PRs. HEADs and metadata were refreshed from GitHub during this round; exact run states below are from the latest available round-128 exact-HEAD evidence.

| PR | Current HEAD | Ahead / behind Main | Mergeable metadata | Exact-head evidence | Decision |
|---|---|---:|---|---|---|
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | 14 / 8 | true | CI QUEUED; Factory Windows SKIPPED; Clippy SUCCESS; Acceptance FAILURE; Debricked FAILURE | HOLD |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | 11 / 398 | false | CI PENDING; Acceptance FAILURE; Clippy SUCCESS | HOLD |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | 8 / 55 | true | CI QUEUED; Factory Windows SKIPPED; Clippy SUCCESS; Acceptance FAILURE; Debricked FAILURE | HOLD |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | 47 / 431 | false | CI PENDING; previous attempt CANCELLED; Acceptance FAILURE; Clippy SUCCESS | HOLD |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | 10 / 438 | false | CI SUCCESS; Acceptance FAILURE; Clippy SUCCESS | HOLD |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | 31 / 443 | false | CI SUCCESS; Acceptance FAILURE; Clippy SUCCESS | HOLD |

## Risk classification and blockers

All six PRs change acceptance policy, Factory E2E evidence, PR/run identity binding, or merge-audit trust boundaries. None is a documentation-only or low-coupling maintenance PR.

- #786: material fallback provenance and identity concerns remain: fork scoping, historical base reconstruction, candidate uniqueness across historical PRs, and unsupported timeline evidence for base-ref changes.
- #766: run-to-PR trigger causality is not established by matching SHA/branch/base/current-open-PR metadata alone; API schema and null-vs-false contract findings also remain.
- #756: Windows path handling test defect remains unproven because Windows validation was skipped/queued; exact-head Acceptance failed.
- #745: prior major findings include missing Factory job defaults, missing publisher classifier entrypoint, undefined workflow-path normalization, merge-head provenance, security/privacy, and test-regex concerns.
- #731: Factory E2E applicability and workflow event/trigger-contract findings remain.
- #711: acceptance workflow/test contract mismatch and manual-dispatch policy-version compatibility findings remain.

For #786 and #756, `mergeable=true` is only GitHub's mergeability calculation. It does not override failed Acceptance, skipped Windows validation, or outstanding trust-boundary defects. No formal APPROVED review is established by the latest available review evidence.

## Actions taken this round

1. Reconnected to the repository and confirmed Admin / Maintain / Push permissions and the `main` default branch.
2. Retrieved the latest open-PR inventory and refreshed exact metadata for all six PRs.
3. Retrieved the latest audit commit and reconciled its recorded Main SHA and exact-head CI evidence.
4. Classified every current PR by changed subsystem and acceptance/security risk.
5. Confirmed there is no low-risk PR in the current six-item inventory that can safely be merged or have `merge-hold` removed.

## Merge decision

No PR was merged; no Draft state or `merge-hold` label was changed. Bypassing the failed acceptance gates on these trust-boundary changes would risk corrupting the evidence used to authorize future merges.

## External blockers and next safe work

- Restore a valid repository-scoped Debricked token and verified SCA entitlement; then rerun the scan. Do not expose or rewrite secret values during diagnosis.
- Complete the queued Main Windows quality-gates job.
- Resolve #786 fallback identity/history proof and #766 causal run-to-PR binding with adversarial regression tests.
- Fix #756 native Windows path handling and obtain a non-skipped Windows result.
- Reconcile #745, #731, and #711 against current Main, close their review findings, and rerun exact-head acceptance.
- Verify Main branch protection/ruleset using an authorized route; the prior branch-protection API request returned 403, so server-side enforcement remains unverified.

## Evidence limits

Workflow and job states are point-in-time snapshots. QUEUED, PENDING, and SKIPPED are not PASS. The Debricked failure produced no vulnerability scan result. Branch-protection/ruleset state remains unverified. No secret values were accessed or changed.
