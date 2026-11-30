# Round 140 — Main CI queue and exact-head PR patrol

Date: 2026-12-01 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main

Main branch ref at patrol start:
`4dc60a1fe563b6c46fd3c698f95a6ba1b69f2c2e`
Commit: `docs(ops): record round 139 live Main and PR patrol`.

Workflow runs on this exact SHA:
- Agent Factory Recovery Failure Observer — SUCCESS, run 46509200865.
- Agent Factory System Health Recovery — SUCCESS, run 46509134863.
- PR Acceptance Gate — SUCCESS, run 46509134615.
- Rust Clippy — SUCCESS, run 46509120931.
- Main Core CI — QUEUED, run 46509121010.
- Debricked Scan — FAILURE, run 46509120943.
- Push on main — IN_PROGRESS at observation, run 46509120595.

Main Core CI job inspection:
- Resolve exact candidate PR metadata — SUCCESS, job 142167360717.
- Windows Runner quality gates — QUEUED, job 142167528300; no runner assigned.
This is a queue/runner availability blockage, not a confirmed compile failure.

## Open PRs and exact HEAD conclusions

Seven open PRs remain. Live PR metadata confirms the same exact HEAD SHAs as the previous patrol; each check-run list below was queried against that exact SHA.

| PR | Exact HEAD | Draft | Mergeability | Material exact-head results |
|---|---|---|---|---|
| #797 | `0905409c60b58fb158259222edf596676257bad2` | yes | mergeable=true, unstable | Acceptance FAILURE; Windows quality QUEUED; vulnerabilities FAILURE; CodeQL SUCCESS; Clippy SKIPPED; Linux offline fixture SUCCESS. |
| #789 | `5f8be8bf8d654fc0c46446ad18f6fdc706bb1ca9` | yes | mergeable=true, unstable | Acceptance FAILURE; Windows quality QUEUED; Windows local queue/worker/SQLite read-back SKIPPED; vulnerabilities FAILURE; CodeQL SUCCESS; Clippy SKIPPED. |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | no | dirty / non-mergeable | Repeated Acceptance FAILURE; resolver PENDING; Windows quality/integration jobs CANCELLED; vulnerabilities FAILURE; CodeQL SUCCESS. |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | no | mergeable=true, unstable | Acceptance FAILURE; Windows quality QUEUED; Factory local queue/worker/SQLite and several integration checks SKIPPED; vulnerabilities FAILURE; CodeQL SUCCESS. |
| #745 | `a0f67b7665150cb6b8a9f860c221446aa28b4150` | no | dirty / non-mergeable | Acceptance FAILURE; vulnerabilities FAILURE; CodeQL SUCCESS; CodeRabbit SKIPPED. |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | no | dirty / non-mergeable | Acceptance FAILURE; vulnerabilities FAILURE; CodeQL SUCCESS; Windows quality, Supabase/RLS and Ollama integration have successful exact-head runs; duplicate attempts CANCELLED. |
| #711 | `7042a460af62518beb7b3414df00cd1841b48bce` | no | dirty / non-mergeable | Acceptance FAILURE; vulnerabilities FAILURE; CodeQL SUCCESS; CodeRabbit SKIPPED. |

All seven carry `merge-hold`. #797/#789/#756 have unstable mergeability despite no reported content conflict; #766/#745/#731/#711 are dirty.

## Runner queue diagnosis

Job-level API inspection:
- Main Core CI Windows quality gates job 142167528300: QUEUED, no runner assigned.
- PR #789 Windows quality gates job 142163686693: QUEUED, no runner assigned.
- PR #797 Windows quality gates job 142154289150: QUEUED, no runner assigned.
The metadata resolver jobs for each inspected run completed successfully. This isolates a shared Windows runner scheduling/availability bottleneck; it does not establish that the code fails to compile. No duplicate workflows were dispatched.

## Merge and risk decision

No PR is safe to merge in this round:
- #797 changes trusted Windows E2E admission, OIDC identity, Coordinator authorization and PR acceptance workflow.
- #789 changes Factory-wide SQLite queue and breaker state machine; its dedicated Windows queue/worker/read-back test is SKIPPED, and acceptance fails.
- #766/#756/#745/#731/#711 change exact-PR evidence binding, merge-event provenance, or privileged Factory E2E admission. Acceptance failures and dirty branches are substantive, not merely optional skipped checks.
- No low-risk docs-only, isolated configuration, or low-coupling repair PR exists in the current open set.

No draft status, labels, branches, workflow permissions, or repository security settings were modified. No PR was merged. This is a risk-based hold, not a blanket requirement that every optional check be green.

## Completed work this round

1. Refreshed Main SHA, open PR inventory and workflow runs.
2. Queried exact-head check-runs for all seven open PRs.
3. Inspected job-level runner assignment for Main Core CI, #789 and #797.
4. Confirmed the Windows quality-gate queue has no runner assigned across Main and two PRs; avoid duplicate dispatch.
5. Recorded current handoff and focused remediation targets.

## Next actions

1. Operations: restore/inspect the Windows self-hosted runner pool, labels, online status and concurrency capacity; do not bypass the quality gates.
2. Poll Main job 142167528300 and PR jobs 142163686693 / 142154289150 after runner recovery.
3. GPT1: finish #789 deterministic multi-process SQLite breaker cooldown/expiry regression; ensure the local queue/worker/read-back test executes, not SKIPS.
4. GPT3: independently review the synchronized #789 HEAD and queue invariants.
5. Acceptance maintainers: rebuild exact-PR evidence and immutable merge provenance fixes from current Main instead of merging stale dirty branches.
6. Security administrator: diagnose Debricked integration credentials/entitlement and restore scan success without disabling scanning or exposing secrets.

## Limits

- API-only patrol; no local build/tests executed.
- Main CI is QUEUED, not passed.
- Debricked scan is FAILURE; no clean dependency-security result asserted.
- The queued Windows jobs have no assigned runner at the time of inspection.
- No secrets, branch protection, rulesets, workflow permissions, production data, PR branches, draft states or labels were changed.
