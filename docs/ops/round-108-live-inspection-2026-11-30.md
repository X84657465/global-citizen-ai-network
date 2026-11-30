# Round 108 — live main / CI / PR inspection

Date: 2026-11-30 (Asia/Taipei)

## A. Main snapshot
- Latest repository commit-search result, confirmed by direct commit fetch: `8a84f9d1e257ef29d3b0210143c590f37d6cf674` — `docs(ops): correct round 107 job-level CI discrepancy`.
- Combined status: Vercel FAILURE with target `build-rate-limit`, an external quota limit.
- PR-filtered workflow lookup on this main commit returned no runs. This does not establish that Actions has zero jobs or that CI is green.
- The observed SHA is the latest repository commit-search result; connector branch search does not expose a branch tip SHA, so do not overstate it as independently fetched refs/heads/main.

## B. Open PR inventory
All six known PRs remain OPEN, unmerged, and non-Draft; all target `main`. #756 advanced since Round 107 and has a new exact HEAD.

| PR | Exact HEAD | Mergeable | Core CI / runs | Clippy | Other |
|---|---|---:|---|---|---|
| #756 | `68c48dc8a710ff5df139fb58c201105bc72060a5` | true | 46406694884 QUEUED; resolver SUCCESS, Windows quality gates QUEUED | 46406694915 SUCCESS | Factory Local Loop 46406694907 SKIPPED; Vercel build-rate-limit FAILURE |
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | true | 46405508461 QUEUED; resolver SUCCESS, Windows quality gates QUEUED | 46405507603 SUCCESS | Factory Local Loop 46405507614 SKIPPED; Vercel build-rate-limit FAILURE |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | false | exact-head status/compare 404; no workflow runs returned | unavailable | unavailable |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | false | 46346778008 PENDING; resolver PENDING only; previous run 46346396328 CANCELLED | 46346396359 SUCCESS | Vercel build-rate-limit FAILURE |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | false | 46289485129 SUCCESS | 46289098314 SUCCESS | conditional diagnostics/persistence SKIPPED; Vercel build-rate-limit FAILURE |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | false | 46240216570 SUCCESS | 46240216530 SUCCESS | conditional diagnostics/persistence SKIPPED; Vercel build-rate-limit FAILURE |

## C. Job-level interpretation
- #756 run 46406694884: metadata resolver COMPLETED/SUCCESS; Windows Runner quality gates QUEUED. This is a new run on the new HEAD, distinct from Round 107's inconsistent older run. No evidence yet that the required quality gate has completed.
- #786 run 46405508461: metadata resolver SUCCESS; Windows Runner quality gates QUEUED.
- #766 run 46346778008: metadata resolver PENDING; no downstream jobs materialized.
- #731 run 46289485129 and #711 run 46240216570: resolver, Windows quality gates, Supabase/PostgreSQL/RLS integration, and Ollama/local integration all SUCCESS. Conditional diagnostics and persistence jobs are SKIPPED; do not treat those optional conditional jobs as failed required checks or as SUCCESS.
- #745 exact ref evidence remains unavailable (404), not a passing result.
- Do not duplicate #756/#786 queued runs or #766 pending resolver while the current attempts remain active. #756's current new HEAD has no evidence of the old run's queued-vs-cancelled inconsistency; monitor the new attempt independently.

## D. Divergence vs observed latest main `8a84f9d1...`

| PR | Ahead | Behind |
|---|---:|---:|
| #756 | 7 | 30 |
| #786 | 13 | 30 |
| #745 | unavailable (404) | unavailable (404) |
| #766 | 11 | 373 |
| #731 | 10 | 413 |
| #711 | 31 | 418 |

These are compare API results against the observed latest commit, not independently fetched branch-tip SHA values.

## E. Formal reviews
| PR | COMMENTED | APPROVED |
|---|---:|---:|
| #756 | 5 | 0 |
| #786 | 12 | 0 |
| #745 | 11 | 0 |
| #766 | 10 | 0 |
| #731 | 4 | 0 |
| #711 | 8 | 0 |

Review-thread API returned 0 threads for #756, 4 for #786, 6 for #745, 3 for #766, 2 for #731, and 3 for #711. This connector response did not expose resolution flags in the returned thread objects; no claim is made about thread resolution. COMMENTED is not APPROVED.

## F. Risk and merge decisions
- #756: privileged post-merge audit identity binding using closed-event HEAD; current exact-head Core CI still queued, no formal approval, 30 commits behind. HOLD pending exact-head quality gates and independent security review.
- #786: acceptance fallback evidence association and main-merge-audit behavior; current Core CI queued, no formal approval, 30 commits behind. HOLD pending exact-head gates and adversarial review of fork identity, ambiguity, base retargeting and deleted-fork behavior.
- #766: exact PR/run identity association; resolver pending, 373 commits behind. Prior review identified a genuine trust concern: `workflow_run.pull_requests` may reflect currently open PR associations rather than immutable triggering PR identity. HOLD until immutable trigger identity is established.
- #745: exact ref/status/compare unavailable and mergeable=false; Factory E2E evidence provenance is security-sensitive. HOLD until ref restored and exact evidence verified.
- #731/#711: core required CI and Clippy successful on recorded old heads, but acceptance/Factory trust-policy branches are 413/418 commits behind. Do not merge stale branches wholesale; selectively transplant owner-approved minimal changes onto fresh current main.
- No low-risk docs/config/minor isolated PR appears in the current six-item open inventory. All are acceptance, audit, or Factory/CI trust-boundary changes. No PR merged; no hold label or branch protection altered. All are already non-Draft.
- Vercel build-rate-limit is an external quota issue, not a source compilation failure.

## G. Work completed this round
- Refreshed latest commit snapshot, Main status, all six PR metadata records and exact HEADs.
- Detected #756's new HEAD and independently checked its current CI rather than reusing the previous run's result.
- Retrieved exact-head combined statuses, workflow runs, job-level states and comparisons.
- Refreshed formal review counts.
- Distinguished optional SKIPPED jobs from required CI success on #731/#711.
- Recorded per-PR hold reasons; no unsafe merge or duplicate CI rerun initiated.
- Published this operational report on main.

## H. Next actions
1. Monitor #756's new run 46406694884 and #786 run 46405508461 until Windows quality gates reach terminal state.
2. Diagnose #766 resolver 46346778008 if it remains PENDING; do not treat pending resolver as completed evidence.
3. Restore #745 exact ref and compare evidence.
4. Ask #731/#711 owners to identify the smallest still-required policy behavior and transplant only that behavior to a fresh current-main branch.
5. Have the Vercel project administrator resolve build quota independently.
