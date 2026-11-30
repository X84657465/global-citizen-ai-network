# Round 114 — exact-head CI and release triage

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main snapshot
- Current `main`: `62ad5dd6b9e2d89324a83dcb9cbdbde685e282d2`.
- Previous main commit is the round-113 live inspection report.
- Repository permissions observed: Admin / Maintain / Push = true.
- Main combined status at last read: external Vercel `FAILURE`, target `build-rate-limit`. Treat separately from GitHub Actions.
- Open PR inventory: #786, #756, #766, #745, #731, #711 (six total).
- All six current PR metadata snapshots: OPEN, not merged, Ready (not Draft). #786/#756 report mergeable=true; #766/#745/#731/#711 report mergeable=false.
- Formal reviews refreshed this round: #786 13 COMMENTED / 0 APPROVED; #756 7 / 0; #766 10 / 0; #745 11 / 0; #731 4 / 0; #711 8 / 0. Comments do not constitute approval.

## B. Exact HEAD and CI

| PR | HEAD SHA | Latest relevant exact-head evidence | Current disposition |
|---|---|---|---|
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | Windows quality job QUEUED; resolver SUCCESS; Clippy SKIPPED; local queue/SQLite SKIPPED; CodeQL SUCCESS; PR Acceptance Gate FAILURE (run 46409003808); Vulnerabilities scan FAILURE (run 46405492671) | HOLD |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | Windows quality job QUEUED; resolver SUCCESS; Clippy SKIPPED; Factory Local Loop SKIPPED; metadata-only CI and dependent jobs SKIPPED; CodeQL SUCCESS; PR Acceptance Gate FAILURE (46408872493); Vulnerabilities scan FAILURE (46408138521) | HOLD |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | Latest resolver PENDING (run 46346778008); downstream quality jobs in superseded attempt CANCELLED; multiple PR Acceptance Gate failures; Vulnerabilities scan FAILURE (46346391588); Clippy SKIPPED | HOLD |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | GitHub check-runs API returns 422: no commit found for this SHA; earlier PR metadata still says OPEN but branch/ref evidence is unavailable | HOLD / REF UNAVAILABLE |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | Historical exact-head Core CI run 46289485129: resolver, Windows quality, Ollama/local, Supabase/RLS completed SUCCESS; diagnostic/persistence jobs SKIPPED; PR Acceptance Gate FAILURE; Vulnerabilities scan FAILURE (46289095476); Clippy SKIPPED | HOLD |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | Exact-head Core CI run 46240216570: resolver, Windows quality, Ollama/local, Supabase/RLS completed SUCCESS; diagnostic/persistence jobs SKIPPED; PR Acceptance Gate FAILURE (latest 46334519910); Vulnerabilities scan FAILURE (46240213327); Clippy SUCCESS | HOLD |

Notes:
- These are per-HEAD records, not a claim that every check is required by branch protection. QUEUED/PENDING/SKIPPED/CANCELLED and FAILURE remain non-success.
- #786's newest PR Acceptance Gate job failed specifically at `Evaluate exact-head acceptance policy`; checkout of trusted policy succeeded. Its Vulnerabilities scan failed at `debricked/actions@v4`. This establishes a scan action failure, not by itself a confirmed exploitable vulnerability.
- #756's newest Acceptance Gate likewise failed at `Evaluate exact-head acceptance policy`; its exact-head Windows quality job remains queued. CodeRabbit is completed/success but not an independent formal APPROVED review.
- #766 has no terminal successful authoritative CI evidence. Do not restart a pending resolver merely to manufacture another run.
- #745 is not merely pending: GitHub reports no commit found for the reported HEAD SHA on the checks endpoint. Restore a valid ref/commit before any release decision.
- #731 and #711 contain useful completed integration/quality job successes, but the acceptance gate and vulnerability scan failures remain; their mergeable=false metadata also prevents direct merge.
- A check-run API response of 422 on #745 must not be converted to a green or zero-job claim.

## C. Merge and repair decision
- No PR was merged or undrafted this round. This is not a blanket all-green rule: the six candidates all modify privileged acceptance, CI evidence selection, or Factory trust-boundary logic; none is a demonstrably low-risk isolated docs/test/local repair.
- #786 and #756 are not safe to merge despite mergeable=true. Both have failed Acceptance Gate, vulnerability-scan failure, missing formal APPROVED, and queued required Windows quality jobs. #786 also has Clippy/local-loop skips.
- #766 is blocked by pending resolver, cancelled downstream evidence, failed acceptance runs, and vulnerability scan failure.
- #745 has an unavailable commit SHA and remains security-sensitive.
- #731/#711 have completed selected quality/integration jobs, but Acceptance Gate and vulnerability scan failures remain, plus mergeable=false.
- No CI was re-run and no queued Windows resolver was duplicated. No policy, branch protection, or security gate was weakened.

## D. A / B / C handoff

### A. Completed / verified this round
- Refreshed main SHA, open PR metadata, all six current PR heads and mergeability.
- Retrieved exact-head check-runs for all six PRs; identified failed acceptance gates, vulnerability scans, queued/pending jobs, skipped jobs and the missing #745 commit.
- Refreshed formal review inventory: zero APPROVED across all six PRs.
- Added this round-114 inspection to main.

### B. True blockers and owners
- #786 — Acceptance workflow maintainer: resolve exact-head acceptance policy failure; finish Windows quality job; investigate Debricked action failure; obtain independent formal approval.
- #756 — Acceptance workflow maintainer: resolve acceptance policy failure and review findings; finish Windows quality job; investigate vulnerability-scan action failure; obtain independent formal approval.
- #766 — Acceptance workflow maintainer: resolve pending exact-PR identity evidence and failed acceptance/vulnerability checks; do not accept cancelled attempts.
- #745 — PR/branch owner: restore a resolvable commit/ref for reported HEAD, then re-run checks and complete independent security review.
- #731/#711 — acceptance/CI maintainers: resolve acceptance and vulnerability scan failures; preserve successful integration evidence but do not merge non-mergeable branches.

### C. Next direct release candidates
1. #786 and #756 after policy-gate diagnosis, terminal Windows quality result, vulnerability scan diagnosis and independent APPROVED.
2. #766 after resolver materializes exact required jobs and all current-head checks reach valid terminal outcomes.
3. #745 after the branch/commit is restored and exact-head provenance is re-established.
4. #731/#711 only after security/acceptance failures are repaired and branches are made mergeable against current main.

## E. Integrity
- No merge claimed; no false-green interpretation.
- Vulnerabilities scan FAILURE means scanner action failed; inspect its logs before asserting a confirmed vulnerability.
- Vercel build-rate-limit is an external provider failure, not a source-code CI pass.
- This report distinguishes completed successful individual jobs from the failed overall acceptance decision.
