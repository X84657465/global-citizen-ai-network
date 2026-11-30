# Round 121 — live main / PR exact-head audit

Date: 2026-11-30 (Asia/Taipei)
Inspection time: approximately 19:58 Asia/Taipei
Repository: `X84657465/global-citizen-ai-network`

## A. Main snapshot

- Current `main` HEAD read directly from GitHub: `420809aa7d2cc0655734ae1b36c0eb5e9723c381`.
- Latest main commit: `docs(ops): record round 120 exact-head PR audit`.
- Repository permissions: Admin, Maintain, Push = true.
- Current SHA combined status: Vercel = FAILURE (`build-rate-limit`, external quota/service signal).
- The commit-workflow-runs connector returns only pull_request-triggered runs; it returned no runs for the current main SHA. Do not infer that no push workflows exist.
- The preceding main snapshot recorded in round 120 was `361b3e5245ad49e7b660956dca31c3d5ad6c580a`. Its Windows Core CI run `46411105712` has resolver SUCCESS but Windows quality, Supabase/RLS, Ollama/local, and persistence/diagnostic jobs CANCELLED. CodeQL run `46411105684` SUCCESS; Debricked run `46411105664` FAILURE; Rust Clippy was SKIPPED. These are evidence for the preceding SHA, not proof of the current docs-only commit's full CI.

## B. Current open PR inventory

All six PRs are OPEN, Ready (not Draft), and unmerged. Current head SHA and base SHA are from the live PR listing.

| PR | Head SHA | Base SHA | Mergeable | Exact-head evidence / blocker |
|---|---|---|---|---|
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | `ea777132f503d0e25bdfbe5879a41600406ab578` | false | Core CI `46240216570` SUCCESS (resolver, Windows quality, Supabase/RLS, Ollama/local); Clippy `46240216530` SUCCESS. Acceptance `46334519910` FAILURE: `APPROVAL_MISSING`. |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | `d31678b7fda978e29dd455bc4b73891d46e5a1e4` | false | Core CI `46289485129` SUCCESS (resolver, Windows quality, Supabase/RLS, Ollama/local); Clippy `46289098314` SUCCESS. Acceptance `46335044961` FAILURE: `APPROVAL_MISSING`. |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | `e64cd4114906b292e623f9abd6b01292061de695` | false | No workflow runs returned for this head; commit status lookup returns 404 Ref not found. Existing PR record documents security/provenance concerns and stale base. |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | true | Core CI `46408150489`: resolver SUCCESS, Windows quality QUEUED. Factory E2E `46408150497` SKIPPED; Clippy `46408150501` SUCCESS. Acceptance `46409940321` FAILURE: `CI_NOT_SUCCESS`, `REQUIRED_JOB_NOT_SUCCESS`, two `REQUIRED_JOB_MISSING`, `APPROVAL_MISSING`. |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | `6c295147262e7d20ce5a467671d6f5c8556dd7af` | false | Core CI `46346778008` PENDING; only resolver job `141610793466` is PENDING. Previous attempt `46346396328` CANCELLED; Clippy `46346396359` SUCCESS. No current terminal resolver evidence. |
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | true | Core CI `46405508461`: resolver SUCCESS, Windows quality QUEUED. Factory E2E `46405507614` SKIPPED; Clippy `46405507603` SUCCESS. Acceptance `46409003808` FAILURE: `CI_NOT_SUCCESS`, `REQUIRED_JOB_NOT_SUCCESS`, two `REQUIRED_JOB_MISSING`, `APPROVAL_MISSING`. |

## C. Review and risk decision

- Re-fetched review submissions for all six PRs: no APPROVED review is present; submissions are COMMENTED only. Review counts are submissions, not distinct reviewers.
- #711 and #731 are acceptance/CI policy changes. Their CI success does not satisfy independent current-head approval.
- #756 changes the privileged post-merge audit and immutable event-HEAD binding; acceptance evidence is incomplete and Factory validation is skipped.
- #786 changes the empty PR-association fallback and historical identity proof in the trusted merge audit. Mergeable=true is only GitHub mergeability metadata, not an acceptance decision.
- #766 changes exact PR identity binding; the exact-head resolver remains pending and its base is stale.
- #745's head SHA is currently unresolvable by the status API (404), and its base is stale; no successful validation can be inferred.
- All six are acceptance/security-boundary changes, not isolated docs/config/low-coupling PRs. No safe PR qualifies for a bypass merge this round.

## D. Work completed this round

- Re-read repository permissions, current main SHA, complete open PR list, current PR heads/bases/draft/mergeability, all six review inventories, exact-head workflow runs, job-level outcomes, acceptance-gate job logs, and combined commit statuses.
- Retrieved the acceptance failure logs for #711, #731, #756, and #786. The first two are blocked specifically by missing independent approval; the latter two also lack required exact-head CI jobs/success.
- Recorded this round's live evidence in this file on main. No PR was merged, no review/acceptance policy was weakened, and no queued or skipped job was relabelled as success.

## E. Next actions / owners

1. #756/#786: acceptance-policy/security maintainer to resolve exact-head required CI and prove trusted merge-time identity; then rerun the gate.
2. #711/#731: obtain independent current-head APPROVED review; refresh onto current main and rerun exact-head acceptance.
3. #766: allow resolver to reach terminal state; rebase/refresh against current main before reassessment.
4. #745: restore a resolvable head commit, rebase, and close trusted provenance findings before rerunning checks.
5. Main CI/security owner: investigate Debricked authorization/config failure and cancelled Windows jobs; do not generate duplicate runner queue load.

## F. Integrity

- No PR merged and no Draft state changed.
- No bypass of Acceptance, branch protection, data-security, or trusted-workflow boundaries.
- QUEUED, PENDING, SKIPPED, CANCELLED, external Vercel failure, and 404 are not treated as success.
- This report records a per-request inspection; it does not claim autonomous background monitoring.
