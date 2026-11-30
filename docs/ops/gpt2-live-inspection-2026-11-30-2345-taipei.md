# GPT-2 Live Repository Inspection — 2026-11-30 23:45 Asia/Taipei

## Scope and method

Read-only inspection of the repository default branch, open PR inventory, exact PR head workflow runs, latest available job states, review submissions, and commit divergence. No CI result was promoted from QUEUED/PENDING/SKIPPED/CANCELLED to success. No approval was inferred from COMMENTED reviews.

## Main

- Repository: `X84657465/global-citizen-ai-network`
- Default branch: `main`
- Observed main HEAD: `3a3cdb17e91e4b8466af19f3ed4073c1855f70c7`
- Main commit: `docs(b): refresh Factory adapter acceptance baseline`
- Combined status: Vercel FAILURE, target indicates external `build-rate-limit`.
- This status does not establish a source compilation failure.

## Open PR inventory

All eight PRs below were OPEN and unmerged at inspection time. Compare counts are relative to observed main HEAD above.

| PR | Exact HEAD | Ahead | Behind | mergeable | Draft | Latest observed workflow state |
|---|---|---:|---:|---|---|---|
| #797 | `5bc3ccc569e145e33564c587ad9be2c945a91880` | 18 | 7 | true | yes | Core CI QUEUED; Clippy SUCCESS; metadata-only CI SKIPPED |
| #789 | `7bf4d260622153033e77d0a5a3c2df270a8d1e35` | 8 | 8 | true | yes | Core CI QUEUED; Factory Local Loop Windows Validation SKIPPED; Clippy SUCCESS |
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | 14 | 27 | true | no | Core CI QUEUED; Factory Local Loop Windows Validation SKIPPED; Clippy SUCCESS |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | 11 | 417 | false | no | Core CI PENDING; prior run CANCELLED; Clippy SUCCESS |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | 8 | 74 | true | no | Core CI QUEUED; Factory Local Loop Windows Validation SKIPPED; Clippy SUCCESS; metadata-only CI SKIPPED |
| #745 | `a0f67b7665150cb6b8a9f860c221446aa28b4150` | 49 | 450 | false | no | No run returned by the exact-HEAD PR-workflow query |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | 10 | 457 | false | no | One Core CI run SUCCESS, another CANCELLED; Clippy SUCCESS |
| #711 | `7042a460af62518beb7b3414df00cd1841b48bce` | 33 | 462 | false | no | No run returned by the exact-HEAD PR-workflow query |

## Review inventory and risk disposition

The available review API returned COMMENTED submissions and no formal APPROVED review for each of these eight PRs. COMMENTED is not approval.

- #797 — HOLD: changes privileged Windows self-hosted runner admission using `pull_request_target`. The PR body itself requires Actions event-policy verification and runner isolation; exact-head Core CI remains queued. A GPT-3 review also recorded a concern that the main merge-audit acceptance call does not pass Factory evidence into its evaluator. Do not enable this privileged execution path until the workflow/evidence wiring and runner isolation are independently verified.
- #789 — HOLD: modifies the Factory local queue state machine and SQLite global breaker behavior. Extensive exact-HEAD runtime evidence is recorded in review comments, but Core CI is still queued and Windows Factory validation is skipped. This is not a documentation-only or low-risk change.
- #786 — HOLD: changes acceptance identity/fallback logic. Exact-HEAD targeted Node tests are reported in review comments as 49 PASS / 0 FAIL / 0 SKIP, but repository Core CI is queued, the branch is 27 commits behind main, and review comments raise a remaining distinction between audit-time uniqueness and run-time PR identity.
- #766 — HOLD: acceptance identity boundary change; mergeable=false and 417 commits behind main; Core CI pending.
- #756 — HOLD: post-merge audit security boundary. Targeted tests are reported in review comments, but the branch is 74 commits behind main and review comments identify workflow trust/permission concerns that require independent resolution.
- #745 — HOLD: mergeable=false, 450 commits behind main, and review history records multi-file reconciliation conflicts. No safe direct merge.
- #731 — HOLD: Factory E2E acceptance policy/provenance change, mergeable=false and 457 commits behind main. A review comment identifies missing workflow-definition provenance validation.
- #711 — HOLD: CI evidence-selection policy, mergeable=false and 462 commits behind main. Review history identifies PR-identity association concerns.

## Actions and decisions this round

- Refreshed the live main SHA and all eight open PR exact heads.
- Queried each exact PR HEAD's workflow runs and fetched jobs for the queued/pending Core CI runs.
- Compared all eight PR heads directly with current main.
- Confirmed no formal APPROVED reviews in the returned review inventories.
- No PR was merged, no Draft state was changed, and no merge-hold label was bypassed. The available candidates all affect privileged runner execution, Factory queue semantics, or acceptance/security evidence, or are materially stale/conflicted. The instruction to bypass nonessential checks does not justify merging these high-impact changes without their missing safety evidence.
- No CI reruns were initiated; existing queued/pending Windows resolver/quality work was preserved to avoid adding runner queue pressure.

## Next safe closed-loop work

1. Reconcile #789 against current main and rerun the exact-head Core CI/Windows Factory validation after the branch is synchronized.
2. For #797, verify the repository/org Actions event policy and self-hosted runner isolation; verify that Factory evidence is actually passed through the main acceptance evaluator.
3. For #786, close the run-time PR identity provenance gap with regression tests, then rebase onto current main.
4. Rebase/reconstruct #756 and #745 only after their trust-boundary findings and conflict resolution are explicitly verified.
5. Keep #766, #731, and #711 out of merge consideration until current-main rebase and exact-head acceptance evidence exist.

This record is an operational inspection snapshot, not a claim that the open PRs are accepted or that CI is green.
