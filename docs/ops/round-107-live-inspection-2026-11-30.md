# Round 107 — live main / exact PR / CI inspection

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main snapshot
- Latest repository commit-search result at inspection: `a3a20b2d30f5cd6b67581643fb0ea6f75e65ed0e`, `docs(ops): correct round 106 latest main snapshot`.
- Direct commit fetch confirms SHA and message.
- Combined status: Vercel FAILURE, external `build-rate-limit`.
- PR-triggered workflow lookup returned 0 runs. The connector endpoint is PR-run filtered; this is not evidence of globally zero Actions jobs or green CI.
- Branch search lists `main` but does not return its commit SHA. Thus `a3a20b2...` is the latest observed repository commit-search result, not an independently confirmed refs/heads/main SHA.

## B. Open PR inventory
All six known PRs remain OPEN, unmerged, and non-Draft. No additional open PR appeared in the latest repository-scoped open-PR search.

| PR | Current HEAD | Mergeable | Exact-head Core CI | Clippy | Formal reviews | Threads |
|---|---|---:|---|---|---|---|
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | true | 46405508461 QUEUED; resolver SUCCESS, Windows quality gates QUEUED | 46405507603 SUCCESS | 12 COMMENTED / 0 APPROVED | 0 unresolved / 1 live resolved |
| #756 | `a40dc62cc68ea4e8c7f82b13ee628a75153042bf` | true | 46405994689 QUEUED; resolver SUCCESS, Windows quality gates QUEUED | 46405994690 SUCCESS | 5 COMMENTED / 0 APPROVED | 0 |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | false | status/compare 404; no runs | unavailable | 11 COMMENTED / 0 APPROVED | 0 unresolved / 4 live resolved |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | false | 46346778008 PENDING; resolver PENDING only | 46346396359 SUCCESS | 10 COMMENTED / 0 APPROVED | 1 unresolved / 2 live |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | false | 46289485129 SUCCESS | 46289098314 SUCCESS | 4 COMMENTED / 0 APPROVED | 0 unresolved / 0 live |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | false | 46240216570 SUCCESS | 46240216530 SUCCESS | 8 COMMENTED / 0 APPROVED | 0 unresolved / 1 live resolved |

COMMENTED reviews are not APPROVED reviews. No PR has a formal APPROVED review in the current review API response. No Draft transition is required because all six are already non-Draft.

## C. Exact workflow/job findings
- #786 run 46405508461: metadata resolver COMPLETED/SUCCESS; Windows Runner quality gates QUEUED. Factory Local Loop 46405507614 SKIPPED. Vercel FAILURE from external `build-rate-limit`.
- #756 run 46405994689: metadata resolver COMPLETED/SUCCESS; Windows Runner quality gates QUEUED. A new metadata-only CI run 46406284402 is COMPLETED/SKIPPED; Factory Local Loop 46405994757 SKIPPED. Clippy SUCCESS. Vercel FAILURE from external `build-rate-limit`.
- #766 run 46346778008: metadata resolver PENDING, no downstream job yet; previous Core CI attempt 46346396328 CANCELLED; Clippy SUCCESS. Vercel FAILURE from external `build-rate-limit`.
- #731 run 46289485129: metadata resolver, Windows quality gates, Supabase/PostgreSQL/RLS integration, and Ollama/local integration COMPLETED/SUCCESS; conditional diagnostics/persistence jobs SKIPPED; Clippy SUCCESS.
- #711 run 46240216570: metadata resolver, Windows quality gates, Supabase/PostgreSQL/RLS integration, and Ollama/local integration COMPLETED/SUCCESS; conditional diagnostics/persistence jobs SKIPPED; Clippy SUCCESS.
- #745 exact status and compare API return 404. This is unavailable evidence, not success.
- Do not duplicate #786/#756 queued jobs or #766 pending resolver attempt. Queued/PENDING is not 0 jobs; SKIPPED is not SUCCESS.

## D. Divergence against latest observed repository commit-search result a3a20b2
| PR | Ahead | Behind | Changed paths |
|---|---:|---:|---|
| #786 | 13 | 28 | main-merge-audit workflow; acceptance policy; two acceptance tests |
| #756 | 6 | 28 | main-merge-audit workflow; acceptance policy test |
| #745 | unavailable | unavailable | compare API 404 |
| #766 | 11 | 371 | PR acceptance workflow; acceptance policy; acceptance policy test |
| #731 | 10 | 411 | preflight, main-merge-audit, PR acceptance, policy and tests |
| #711 | 31 | 416 | PR acceptance workflow, policy and tests |

These counts are compare results against the observed latest commit, not a replacement for a live branch-ref SHA lookup. All six branches are diverged; #731/#711 are particularly stale.

## E. Review risks and decisions
1. **#766 — true unresolved issue.** One live unresolved review thread in `.github/workflows/pr-acceptance.yml` warns that `workflow_run.pull_requests` may describe currently open PRs matching SHA/ref, not necessarily the PR that triggered the run. Reusing branch/SHA/base can therefore misattribute an old run to a later PR. This undermines the stated exact PR identity guarantee. HOLD.
2. **#756 — privileged audit.** `pull_request_target` and immutable closed-event HEAD handling alter a trusted post-merge workflow. Exact-head Core CI still queued, no formal approval, and branch is 28 commits behind. The earlier Round 104 missing-`head.repo` defect claim was already withdrawn in Round 106 and is not revived. HOLD for privileged workflow review, queued CI, and divergence.
3. **#786 — acceptance fallback.** Changes privileged main merge audit and historical fallback association logic; exact-head quality job remains queued, no formal approval, 28 commits behind. HOLD pending terminal CI and independent adversarial review of candidate uniqueness, fork identity, retargeting, timeline and deleted-fork cases.
4. **#745 — unavailable ref and trust provenance.** Mergeable=false, exact status/compare unavailable, no runs surfaced. Security-sensitive Factory E2E provenance. HOLD.
5. **#731/#711 — successful old-head CI, not safe wholesale merges.** Their recorded exact-head core CI and Clippy are successful, including Supabase/RLS and Ollama/local integration. But they are 411/416 commits behind and modify acceptance/Factory policy. No formal APPROVED reviews. Prefer minimal selective transplant to a fresh current-main branch, then exact-head validation and review; do not merge stale branches wholesale.
6. **Vercel admin** — all available exact-head combined status queries report external `build-rate-limit`. This is separate from source CI and needs project/admin quota remediation.

## F. A / B / C handoff

### A. Completed this round
- Refreshed latest repository commit-search snapshot and main-commit status.
- Refreshed all six PR exact HEADs, open/merged/draft/mergeable metadata.
- Refreshed exact-head workflow run statuses, plus job-level states for queued/pending and successful runs.
- Refreshed review counts and resolved/unresolved thread state.
- Recomputed divergence against `a3a20b2...`.
- No low-risk independent PR exists in the current six-item open inventory. No Draft transition or merge was appropriate.

### B. True high-risk blockers
- #766: unresolved PR-trigger identity ambiguity.
- #756: privileged post-merge audit + queued Core CI + no formal approval + 28 commits behind.
- #786: privileged fallback association + queued Core CI + no formal approval + 28 commits behind.
- #745: exact ref unavailable, mergeable=false, Factory evidence provenance.
- #731/#711: acceptance policy branches are 411/416 commits behind; no formal approval.
- Vercel admin: external build-rate-limit.

### C. Next direct release candidates
1. #731/#711 owner: identify the smallest still-required policy behavior and transplant it onto a new branch from the actual latest main ref; validate exact new HEAD and obtain independent formal review.
2. #756/#786 owners: allow existing queued quality jobs to complete; perform independent security review without creating duplicate runs.
3. #766 owner: replace mutable `workflow_run.pull_requests` association as proof of trigger identity with a verifiable immutable trigger identity; keep fail-closed behavior.
4. #745 owner: restore exact ref visibility and rebase/reconcile against current main before further acceptance.
5. Project administrator: resolve Vercel build-rate-limit separately.

No PR was merged this round: the six available candidates all modify privileged acceptance/Factory/CI trust boundaries; #786/#756 are queued, #766 is pending with a live unresolved identity finding, #745 has unavailable ref evidence and mergeable=false, while #731/#711 are hundreds of commits behind. This is a targeted per-PR risk decision, not a requirement that every optional check be green.


## G. Follow-up correction — #756 job-level status conflicts with queued summary

A direct job-level read of workflow run `46405994689` after the report was initially written returned:
- Metadata resolver: COMPLETED / SUCCESS.
- Windows Runner quality gates: COMPLETED / CANCELLED.
- Failure persistence: COMPLETED / CANCELLED.
- Supabase/PostgreSQL/RLS integration: COMPLETED / CANCELLED.
- Exact-SHA diagnostics: COMPLETED / CANCELLED.
- Ollama/local integration: COMPLETED / CANCELLED.
- Success persistence: COMPLETED / CANCELLED.

This conflicts with the run summary and earlier job snapshot that still show the Windows quality-gates job QUEUED. Treat #756 run 46405994689 as **inconsistent / not validated**, not as a currently healthy queued run or successful CI. The metadata-only run 46406284402 is SKIPPED and does not replace the full CI. Do not trigger a duplicate run until the run-attempt state is reconciled. The other PR states and main snapshot were not changed by this correction.
