# Round 138 — live Main / exact-head CI queue / PR disposition

Date: 2026-12-01 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main exact ref

At patrol start, direct `main` branch ref was:
`18d27cc47e66d70be7479835c6764344cb623310`
(`docs(ops): record round 137 live Main and PR audit`).

Exact SHA workflow snapshot:
- Factory Recovery Failure Observer: SUCCESS, run 46508669242.
- PR Acceptance Gate: SUCCESS, run 46508621606.
- Factory System Health Recovery: SUCCESS, run 46508621504.
- Main Core CI: QUEUED, run 46508600832. Resolver job 142165507628 SUCCESS; Windows quality-gates job 142165747426 QUEUED.
- Debricked Scan: FAILURE, run 46508600565.
- Rust Clippy: SUCCESS, run 46508600431.
- Dynamic Push on main: IN_PROGRESS, run 46508599821.
Do not describe Main as fully green. Core CI is queued; Debricked is failed.

## Exact open PR inventory

Live `pulls?state=open` returned seven PRs. Current heads and labels/draft states:

| PR | Exact HEAD | Draft | Label | Latest relevant exact-head findings |
|---|---|---|---|---|
| #797 | `0905409c60b58fb158259222edf596676257bad2` | yes | merge-hold | Windows quality gates QUEUED; Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; Clippy SKIPPED. |
| #789 | `5f8be8bf8d654fc0c46446ad18f6fdc706bb1ca9` | yes | merge-hold | Windows quality gates QUEUED; Factory local queue/worker/SQLite read-back SKIPPED; Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; Clippy SKIPPED. |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | no | merge-hold | Multiple Acceptance Gate FAILURE results; metadata resolver PENDING in run 46346778008; vulnerability scan FAILURE; CodeQL SUCCESS. |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | no | merge-hold | Windows quality gates QUEUED; Factory local validation SKIPPED; Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS. |
| #745 | `a0f67b7665150cb6b8a9f860c221446aa28b4150` | no | merge-hold | Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; CodeRabbit SKIPPED. |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | no | merge-hold | Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; previous exact-head Windows quality, Supabase/RLS and Ollama integration succeeded, but acceptance remains failed. |
| #711 | `7042a460af62518beb7b3414df00cd1841b48bce` | no | merge-hold | Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; CodeRabbit SKIPPED. |

All seven PR base SHAs are older than the current Main ref. #766, #745, #731, and #711 were previously reported non-mergeable/dirty; current live PR listing still does not establish a safe merge. The #797/#789/#756 Windows checks are still queued, not green.

## Queue diagnosis

For Main run 46508600832 and PR #789 run 46508053813, the workflow has exactly two jobs:
1. Resolve exact candidate PR metadata — SUCCESS.
2. Windows Runner quality gates — QUEUED.

PR #797 run 46505359634 and #756 run 46408150489 show the same resolver-success / Windows-job-queued shape. These are not zero-job workflows. Avoid duplicate reruns while their Windows job remains queued.

Attempted to fetch logs for the current #789 Acceptance Gate and Debricked jobs. GitHub log artifact endpoint returned 404 BlobNotFound for the temporary log blob. No conclusions about the detailed failure cause are inferred from unavailable logs; the visible check conclusion remains FAILURE.

## Risk-based merge disposition

No PR is safe for fast merge this round:
- #797 modifies privileged Factory Windows validation, main merge audit, PR acceptance, OIDC identity, Coordinator authorization, and tests.
- #789 modifies the SQLite global queue/breaker state machine and its tests. It lacks non-skipped Factory local queue/worker/read-back validation.
- #766/#756/#745/#731/#711 modify PR identity/evidence selection, merge-event audit provenance, or trusted Factory acceptance policy.
- Every open PR has a `merge-hold` label. No low-risk docs-only or isolated config-only PR exists in the live inventory.

No PR was merged, marked ready, or had `merge-hold` removed. This is based on concrete trust-boundary and core-state-machine risks plus failed acceptance gates, not a blanket demand that optional checks be green.

## Completed work this round

1. Re-read exact live Main branch ref.
2. Re-read all seven open PRs and exact HEAD SHAs.
3. Re-read exact-head check runs for all seven PRs.
4. Retrieved job-level state for Main Core CI and queued Windows gates on #797/#789/#756.
5. Confirmed #789 has a real queued Windows quality job and a separate SKIPPED Factory local validation job.
6. Attempted detailed job-log retrieval; GitHub temporary log artifact returned 404, recorded as evidence limitation.
7. Committed this report to Main.

## Next actions

1. Poll Main run 46508600832 and Windows job 142165747426 without duplicate dispatches.
2. Poll #789 run 46508053813 / job 142163686693; require non-skipped Factory validation and exact-head acceptance evidence.
3. GPT1: continue the single #789 Factory implementation line; provide committed deterministic multi-process SQLite cooldown/expiry regression.
4. GPT3: independently review the synchronized #789 exact HEAD and queue invariants before any release.
5. Acceptance maintainers: fix identity/provenance issues in a fresh branch from actual Main rather than merging stale branches wholesale.
6. Authorized security administrator: repair Debricked credential/entitlement failure securely; do not disable the scan or expose tokens.

## Safety / evidence limits

- No local build or tests were run by this API patrol.
- Main Core CI is QUEUED, not terminal.
- Debricked is FAILURE; no clean SCA result.
- Several exact-head PR checks are FAILURE, PENDING, QUEUED or SKIPPED.
- Detailed job logs could not be retrieved because the temporary GitHub log blob returned 404.
- No branch protection, rulesets, secrets, workflow permissions, production data, PR draft state, labels, or PR branches were changed.
