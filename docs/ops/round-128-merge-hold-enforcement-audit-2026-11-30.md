# Round 128 — Exact-head CI and merge-hold enforcement audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main HEAD

Verified Main HEAD: `77ed5c6020b7895b147f5a128912b24574daa8f6`
Commit: `docs(ops): record round 127 main and PR audit`

No Main SHA movement occurred during this audit.

## Main exact-head state

Latest Main push runs:
- CI run `46416859699`: QUEUED.
  - Resolve exact candidate PR metadata `141841659202`: SUCCESS.
  - Windows Runner quality gates `141841861420`: QUEUED.
- Rust Clippy `46416859286`: SUCCESS.
- Debricked Scan `46416859313`: FAILURE.
  - Job `141841647575`: Unauthorized; missing Debricked access token.
  - Enterprise billing-plan validation also failed due to connection error. No vulnerability result was produced.
- Push CodeQL run `46416858478`: completed; JavaScript/TypeScript SUCCESS and Actions SUCCESS.
- PR Acceptance Gate `46416873563`: SUCCESS.
- Agent Factory Recovery Failure Observer `46416930448`: SUCCESS.
- Agent Factory System Health Recovery `46416873570`: workflow SUCCESS. Conditional recovery jobs must still be evaluated individually; workflow-level success alone does not prove a runner was recovered.

Vercel build-rate-limit failure remains in the preceding exact Main combined status; no fresh Vercel terminal state was exposed in this pass.

## Open PRs compared to this exact Main

All six PRs remain OPEN and non-Draft. All are divergent:

| PR | Head SHA | Ahead / behind | Mergeable | Exact-head evidence | Decision |
|---|---|---:|---|---|---|
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | 14 / 8 | true | CI QUEUED; Factory Windows SKIPPED; Clippy SUCCESS; Acceptance FAILURE; Debricked FAILURE | HOLD |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | 11 / 398 | false | CI PENDING; Acceptance FAILURE; Clippy SUCCESS | HOLD |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | 8 / 55 | true | CI QUEUED; Factory Windows SKIPPED; Clippy SUCCESS; Acceptance FAILURE | HOLD |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | 47 / 431 | false | CI PENDING; previous attempt CANCELLED; Acceptance FAILURE; Clippy SUCCESS | HOLD |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | 10 / 438 | false | CI SUCCESS; Acceptance FAILURE; Clippy SUCCESS | HOLD |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | 31 / 443 | false | CI SUCCESS; Acceptance FAILURE; Clippy SUCCESS | HOLD |

## New operational finding: merge-hold is advisory, not an enforcement boundary

Fetched the current Main version of `.github/workflows/pr-acceptance.yml`:
- Trigger includes `pull_request_target` and `workflow_dispatch`.
- When acceptance is not satisfied, the workflow adds the `merge-hold` label.
- It explicitly states: without Branch Protection/Rulesets, this workflow cannot technically prevent a user with merge permission from bypassing it; a merge-hold label or Draft state is not a server-side merge lock.
- It deliberately keeps the PR Ready and does not mutate review state.

Confirmed #786 and #756 currently carry the `merge-hold` label. Attempt to inspect the branch protection endpoint returned HTTP 403 (integration lacks access). Therefore, this audit cannot prove whether Main is protected by a server-side required-check/ruleset. The workflow's own warning is actionable: label-only hold is not sufficient if branch protection is absent.

This is a repository governance/enforcement gap, not a reason to remove labels from PRs with failed acceptance. Do not claim branch protection is absent; its state is unverified.

## Review and merge decision

- #786 still has three unresolved material fallback provenance/identity concerns plus the historical base evidence concern.
- #766 still has the trigger-causality issue and API-schema / Boolean contract findings.
- #756 still has the Windows native-path test defect.
- #745/#731/#711 remain substantially behind Main with acceptance failures and prior review findings.
- Formal APPROVED review is not established by the fresh review evidence retrieved for #786; previous formal submissions are COMMENTED.
- No candidate is a documentation-only or low-coupling PR.

No PR merged. No merge-hold label or Draft state changed. Mergeability=true is only GitHub's mergeability calculation; it does not negate failing acceptance or outstanding trust-boundary defects.

## Work completed this round

1. Rechecked exact Main SHA and latest Main push jobs.
2. Rechecked all six open PR heads and comparisons against exact Main.
3. Confirmed CodeQL JS/TS and Actions jobs completed SUCCESS.
4. Re-fetched Debricked failure logs and isolated missing token / entitlement connection failure.
5. Read current acceptance workflow implementation and verified the explicit advisory-only merge-hold warning.
6. Confirmed #786 and #756 labels and attempted to inspect branch protection; endpoint denied access (403), so protection state remains unknown.

## Next actions

1. Repository administrator: verify Main branch ruleset/required checks using an authorized account. Require the exact-head PR Acceptance Gate (and appropriate CI) server-side if policy intends to block merges.
2. Restore Debricked token and SCA entitlement; rerun scan.
3. Complete Windows Runner quality gates on Main.
4. Resolve #786 fallback provenance and #766 causal trigger identity before considering either for merge.
5. Fix #756 Windows path handling and obtain a non-skipped Windows test result.
6. Rebase/refresh stale PRs before further review.

## Evidence limits

GitHub workflow/job queries are point-in-time snapshots. Branch protection endpoint returned 403, so ruleset state cannot be asserted. QUEUED/PENDING/SKIPPED/FAILURE are not treated as PASS. No secret values were accessed or changed.
