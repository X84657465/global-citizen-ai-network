# Round 108 — live main / CI / PR inspection

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main snapshot
- Latest repository commit-search result, confirmed by direct commit fetch: `8a84f9d1e257ef29d3b0210143c590f37d6cf674` — `docs(ops): correct round 107 job-level CI discrepancy`.
- Combined status: Vercel FAILURE with target `build-rate-limit`, an external quota limit.
- PR-filtered workflow lookup on this main commit returned no runs. This does not establish that Actions has zero jobs or that CI is green.
- Connector branch search does not expose main's branch-tip SHA. Treat 8a84f9d as latest observed commit-search result, not independently confirmed refs/heads/main.

## B. Open PR inventory
All six known PRs remain OPEN, unmerged, and non-Draft; all target `main`.

| PR | Exact HEAD | Mergeable | Core CI / runs | Clippy | Formal reviews |
|---|---|---:|---|---|---|
| #756 | `68c48dc8a710ff5df139fb58c201105bc72060a5` | true | 46406694884 QUEUED; resolver SUCCESS, Windows quality gates QUEUED | 46406694915 SUCCESS | 5 COMMENTED / 0 APPROVED |
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | true | 46405508461 QUEUED; resolver SUCCESS, Windows quality gates QUEUED | 46405507603 SUCCESS | 12 COMMENTED / 0 APPROVED |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | false | exact-head status/compare 404; no runs returned | unavailable | 11 COMMENTED / 0 APPROVED |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | false | 46346778008 PENDING; resolver PENDING only; previous run 46346396328 CANCELLED | 46346396359 SUCCESS | 10 COMMENTED / 0 APPROVED |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | false | 46289485129 SUCCESS | 46289098314 SUCCESS | 4 COMMENTED / 0 APPROVED |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | false | 46240216570 SUCCESS | 46240216530 SUCCESS | 8 COMMENTED / 0 APPROVED |

All six are already non-Draft. COMMENTED is not APPROVED. No formal APPROVED review exists in the current review API responses.

## C. Job-level interpretation
- #756 run 46406694884: metadata resolver COMPLETED/SUCCESS; Windows Runner quality gates QUEUED. This is a new run on the new HEAD, distinct from Round 107's inconsistent older run 46405994689. Clippy SUCCESS; Factory Local Loop 46406694907 SKIPPED.
- #786 run 46405508461: metadata resolver SUCCESS; Windows Runner quality gates QUEUED. Clippy SUCCESS; Factory Local Loop 46405507614 SKIPPED.
- #766 run 46346778008: metadata resolver PENDING; no downstream jobs materialized. Previous run cancelled; Clippy SUCCESS.
- #731 run 46289485129 and #711 run 46240216570: core CI and Clippy SUCCESS, including resolver, Windows quality gates, Supabase/PostgreSQL/RLS and Ollama/local integration. Conditional diagnostics/persistence jobs are SKIPPED; these are not reported as successes.
- #745 exact ref evidence remains unavailable (404), not a passing result.
- Do not duplicate #756/#786 queued runs or #766 pending resolver. Queued/PENDING is not zero jobs; SKIPPED is not SUCCESS.
- All available exact-head combined status queries report Vercel FAILURE with external `build-rate-limit`.

## D. Divergence vs latest observed commit-search result `8a84f9d...`

| PR | Ahead | Behind | Result |
|---|---:|---:|---|
| #756 | 7 | 30 | diverged |
| #786 | 13 | 30 | diverged |
| #745 | unavailable | unavailable | compare 404 |
| #766 | 11 | 373 | diverged |
| #731 | 10 | 413 | diverged |
| #711 | 31 | 418 | diverged |

These are compare API results against the observed latest commit, not independently fetched branch-tip SHA values.

## E. Review-thread state
| PR | Threads | Unresolved | Live unresolved |
|---|---:|---:|---:|
| #756 | 0 | 0 | 0 |
| #786 | 4 | 0 | 0 |
| #745 | 6 | 0 | 0 |
| #766 | 3 | 1 | 1 |
| #731 | 2 | 0 | 0 |
| #711 | 3 | 0 | 0 |

#766 retains one live unresolved thread in `.github/workflows/pr-acceptance.yml`: `workflow_run.pull_requests` can describe currently open PRs matching SHA/ref rather than the PR that actually triggered the run. A later PR reusing branch/SHA/base may be associated with an older run. This fails to prove exact trigger identity. HOLD until an independently verifiable immutable trigger identity is used.

## F. Source and risk assessment
1. **#756 HEAD advanced** from `a40dc62...` to `68c48dc...`. Current diff includes `eventPr.head.repo` in `auditedPr` and removes the manual `workflow_dispatch` path. It continues to use `pull_request_target`, closed-event immutable HEAD, and trusted base-branch workflow. This is privileged audit logic. No code tests were executed during this inspection. HOLD until current exact-head quality gates finish and an independent security review checks event identity, permissions, checkout provenance and post-merge audit behavior.
2. **#786** changes privileged historical fallback/association logic. Quality gates queued, 30 commits behind, no formal approval. HOLD pending terminal quality gates and adversarial review of candidate uniqueness, fork identity, base retargeting, timeline and deleted-fork cases.
3. **#766** has the live unresolved trigger-identity finding and resolver PENDING; 373 commits behind. HOLD until trigger identity is proven independently and fail-closed.
4. **#745** remains mergeable=false and exact ref/status/compare are unavailable. Factory E2E evidence provenance remains unverified. HOLD.
5. **#731/#711** have successful required CI and Clippy on recorded heads, but are 413/418 commits behind and alter trusted acceptance/Factory/CI policy. No formal approvals. Do not merge stale branches wholesale; selectively transplant minimal owner-approved behavior onto fresh current main and retest.
6. **Vercel** build-rate-limit is external quota, not source compilation failure.

## G. A / B / C handoff

### A. Completed this round
- Refreshed latest commit-search snapshot and combined status.
- Refreshed six PR exact HEADs and open/merged/Draft/mergeable metadata.
- Detected #756 HEAD advance and checked its new full CI run at job level.
- Refreshed exact-head CI runs, job states, formal reviews and thread resolution.
- Recomputed divergence against latest observed commit-search result.
- Published and read-back verified this report.

### B. True high-risk blockers only
- #756: privileged merge audit; Windows quality gates queued; no formal approval; 30 commits behind.
- #786: privileged acceptance fallback; Windows quality gates queued; no formal approval; 30 commits behind.
- #766: unresolved CI trigger-identity ambiguity; resolver pending; 373 commits behind.
- #745: exact ref unavailable, mergeable=false, Factory evidence provenance.
- #731/#711: trusted acceptance branches 413/418 commits behind; no formal approval.
- Vercel administrator: external build-rate-limit.

### C. Next direct release candidates
1. #756 owner: allow existing exact-head Windows quality job to finish; independent security review of immutable closed-event binding and trusted checkout. Do not duplicate run.
2. #786 owner: allow existing quality job to finish; adversarial review of fallback identity.
3. #766 owner: implement verifiable trigger identity for CI/Preflight; do not rely only on mutable `workflow_run.pull_requests`.
4. #731/#711 owners: extract the smallest still-needed policy behavior and transplant onto a fresh branch from actual current main; exact-head tests and independent formal review.
5. #745 owner: restore exact ref visibility and reconcile against current main.
6. Project administrator: resolve Vercel quota separately.

No PR merged this round. The six available candidates modify privileged acceptance/Factory/CI trust boundaries; #786/#756 are queued, #766 is pending with a live unresolved identity finding, #745 is unavailable and not mergeable, and #731/#711 are hundreds of commits behind. This is a targeted risk decision, not an all-checks-green policy. No Draft transition or merge was appropriate.
