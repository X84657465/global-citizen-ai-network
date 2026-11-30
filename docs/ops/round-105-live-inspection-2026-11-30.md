# Round 105 — live main / CI / PR inspection

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## 1. Main snapshot
- Latest repository commit search returns `3c77c8215d8579f509cf6bf43a38847bb95b540f` (`docs(ops): record round 104 live main and PR inspection`).
- Commit fetch confirms the SHA and message.
- Combined status on this SHA: Vercel FAILURE with external `build-rate-limit` target.
- Commit workflow lookup returned no PR-triggered runs. This endpoint result is not proof that main has no Actions runs or that all CI is green.
- No application source compile failure was established on main.

## 2. Current PR metadata and exact-head CI

| PR | Current HEAD | Draft / mergeable | Exact-head Core CI | Clippy | Other |
|---|---|---|---|---|---|
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | not draft / true | run 46405508461 QUEUED; resolver SUCCESS; Windows quality gates QUEUED | 46405507603 SUCCESS | Factory Local Loop 46405507614 SKIPPED; Vercel build-rate-limit FAILURE |
| #756 | `956fac1fd68927b769df7c5a9ca931deab015d28` | not draft / true | run 46385123118 QUEUED; resolver SUCCESS; Windows quality gates QUEUED | 46385123268 SUCCESS | Factory Local Loop 46385123231 SKIPPED; metadata-only run 46385327241 SKIPPED; Vercel SUCCESS |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | not draft / false | run 46346778008 PENDING; resolver job PENDING; no downstream job yet | 46346396359 SUCCESS | prior Core CI 46346396328 CANCELLED; Vercel build-rate-limit FAILURE |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | not draft / false | exact-head workflow/status/compare queries return 404 or no runs | unavailable | ref evidence unavailable |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | not draft / false | 46289485129 SUCCESS; prior 46289098328 CANCELLED | 46289098314 SUCCESS | Vercel build-rate-limit FAILURE |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | not draft / false | 46240216570 SUCCESS | 46240216530 SUCCESS | Vercel build-rate-limit FAILURE |

## 3. Current-main divergence
Compared against observed latest repository commit `3c77c8215d8579f509cf6bf43a38847bb95b540f`:

| PR | Ahead | Behind | Changed paths |
|---|---:|---:|---|
| #786 | 13 | 23 | main-merge-audit workflow; acceptance policy; two acceptance tests |
| #756 | 5 | 23 | main-merge-audit workflow; acceptance policy test |
| #766 | 11 | 366 | PR acceptance workflow; acceptance policy; acceptance policy test |
| #745 | unavailable | unavailable | exact ref/compare API 404 |
| #731 | 10 | 406 | preflight, main-merge-audit, PR acceptance, acceptance policy and tests |
| #711 | 31 | 411 | PR acceptance workflow, acceptance policy and tests |

Note: repository commit search provides the latest commit snapshot; it is not itself a direct branch-ref endpoint. PR base metadata also shows historical base SHAs. Divergence is reported against the observed latest commit and must not be treated as a substitute for confirming the live branch ref.

## 4. Queue diagnosis
- #786 run 46405508461 has two jobs: metadata resolver COMPLETED/SUCCESS and Windows quality gates QUEUED.
- #756 run 46385123118 has two jobs: metadata resolver COMPLETED/SUCCESS and Windows quality gates QUEUED.
- #766 run 46346778008 has one job: metadata resolver PENDING. Downstream quality job has not yet materialized.
- These are queued/pending jobs, not 0-job workflows. Avoid duplicate reruns that could amplify runner queue pressure or cancel superseded attempts.
- SKIPPED Factory Local Loop and metadata-only runs do not establish Core CI success.

## 5. Risk and merge decision
- #786 is now explicitly a mainline-port candidate, but its current diff still changes trusted acceptance policy and main-merge-audit workflow. It is 23 commits behind the observed latest repository commit and its Core CI is queued. Not a routine low-risk merge.
- #756 changes privileged post-merge audit identity to bind immutable closed-event HEAD. Its own PR body explicitly records NOT ACCEPTED / BLOCKED pending exact-head Core CI and independent behavioral/security review. Despite mergeable=true and Vercel SUCCESS, it must not merge on metadata alone.
- #766 changes exact PR identity/evidence matching, has pending resolver and 366 commits of divergence.
- #745 has unavailable exact-head evidence and should remain blocked until the ref is recoverable and independently reviewed.
- #731/#711 are acceptance policy changes, very stale relative to the observed latest repository commit, and not suitable for wholesale merge.
- No candidate in the current open inventory qualifies as a plain docs/config/isolated low-coupling PR. No PR merged; no Draft transition or merge-hold removal was made. This is a targeted trust-boundary hold, not a blanket requirement for every optional check to be green.

## 6. Round 105 completed work
- Re-read latest repository commit and current PR metadata.
- Detected #786 HEAD advancement from prior snapshot to `e502bc3...`.
- Refreshed exact-head workflow states and job-level queue states for #786/#756/#766.
- Recomputed divergence against the observed latest repository commit.
- Recorded why #756 remains blocked despite Vercel SUCCESS and mergeable=true.
- No branch protection, security policy, required check, secret, or merge-hold setting was modified.

## 7. Next actions
1. Let the existing #786 and #756 Windows quality-gates jobs finish; do not create duplicate runs while queued.
2. Diagnose #766's serialized metadata resolver queue and only rerun after the current run reaches a terminal state or is confirmed stuck.
3. Restore exact ref/evidence access for #745.
4. Have the acceptance-policy owner consolidate the smallest required fixes onto a fresh branch from the actual current main ref; avoid merging stale branches wholesale.
5. Obtain independent formal security review for any changes to PR/run identity, merge-event HEAD, or trusted Factory workflow provenance.
6. Resolve Vercel build-rate-limit with the project administrator separately from source CI.


## 8. Correction — latest pre-Round-105 commit snapshot

A follow-up top-commit search after the initial report write found an intervening repository commit that had not appeared in the earlier top-5 snapshot:
- Pre-report latest commit: `ea4d1a985948afcde12d5114a97ecfe684abd18d` — `docs(ops): refresh round 104 with code-level acceptance finding`.
- This commit was fetched directly. Its combined status is Vercel FAILURE with the external `build-rate-limit` target; its PR-triggered workflow lookup returned no runs.
- Recomputed PR divergence against `ea4d1a9...`: #786 13 ahead / 24 behind; #756 5 / 24; #766 11 / 367; #731 10 / 407; #711 31 / 412. #745 exact compare remains unavailable (404).
- Therefore the earlier Section 3 counts against `3c77c821...` are one commit behind and should be superseded by these counts. The high-risk disposition is unchanged.
- Round 105 report commit is `777eca9ae95790e85db0fd841c65cd4747b9d7e0`; latest top-commit search after writing confirms it is now the newest repository commit. Its Vercel status is still FAILURE due to `build-rate-limit`.
