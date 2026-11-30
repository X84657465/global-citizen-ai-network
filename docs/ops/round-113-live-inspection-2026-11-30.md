# Round 113 — live main / CI / PR inspection

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main and repository state
- Confirmed `refs/heads/main` directly through the GitHub commits endpoint: `a586fcdeba15920aa79a8871ed5445de4b525b5c`.
- Latest main commit: `docs(ops): record round 112 live inspection`, authored 2026-11-30 11:22 UTC.
- Repository permissions: Admin, Maintain, Push = true.
- Main combined status: external Vercel `FAILURE`, target `build-rate-limit`. This is not GitHub Actions source CI.
- The PR-triggered workflow-run lookup for the main commit returned an empty list. This endpoint is PR-event filtered; this does not establish that the repository has zero jobs or zero non-PR workflows.
- Six OPEN PRs found; no additional open PR returned by the repository-scoped search.

## B. Exact-head PR evidence

| PR | Exact HEAD | PR state / Draft | mergeable | Exact-head Actions |
|---|---|---|---:|---|
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | OPEN / Ready | true (metadata) | Core CI 46405508461 QUEUED; resolver SUCCESS, Windows quality job QUEUED; Clippy workflow SUCCESS; Factory Local Loop SKIPPED |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | OPEN / Ready | true (metadata) | Core CI 46408150489 QUEUED; resolver SUCCESS, Windows quality job QUEUED; Clippy workflow SUCCESS; Factory Local Loop SKIPPED; metadata-only run 46408389457 SKIPPED |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | OPEN / Ready | false | Core CI 46346778008 PENDING; only metadata resolver job PENDING; prior run CANCELLED; Clippy SUCCESS |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | OPEN / Ready | false | Exact-head workflow lookup empty; combined status and compare API return 404 / Ref not found |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | OPEN / Ready | false | Core CI 46289485129 SUCCESS; Clippy SUCCESS; another CI attempt CANCELLED |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | OPEN / Ready | false | Core CI 46240216570 SUCCESS; Clippy SUCCESS |

- Review API inventory: all six PRs have 0 formal APPROVED reviews; COMMENTED reviews are not approvals.
- Compare results against current main (PR branch ahead / behind main): #786 13 / 38; #756 8 / 38; #766 11 / 381; #745 compare 404; #731 10 / 421; #711 31 / 426. These are diverged branches, not cleanly current-main branches.
- All six exact-head combined statuses show external Vercel `FAILURE` / `build-rate-limit`; do not conflate this external quota status with GitHub Actions.
- #786's three historical fallback findings are resolved/outdated and its current workflow thread is marked resolved, but the latest scoped QA review at 11:24 UTC explicitly found the privileged audit workflow still uses `pull_request` closed, mutable `ref: main` / `pr.head.sha`, and `workflow_dispatch`. It has no formal approval; Core CI is queued. The scoped 8-assertion harness is not full CI or E2E.
- #756's Windows path finding is resolved on the exact head. Its latest review still flags missing audit backfill and issue-ownership guarantees; Core CI is queued, Factory Local Loop is skipped, and formal approval is absent. The PR itself identifies this as R3 security-sensitive.
- #766 retains the exact PR/run identity acceptance concern and a pending resolver; mergeable=false.
- #745 remains unavailable by exact ref (404) and retains security-sensitive Factory provenance/acceptance requirements.
- #731 and #711 are hundreds of commits divergent from main; their old success results do not make these branches safe to merge wholesale.

## C. Merge disposition
- No PR was merged or undrafted. This is intentional, not a blanket CI-green requirement: every open candidate changes privileged acceptance, CI evidence selection, or Factory trust-boundary behavior; none is a low-risk isolated docs/test/local repair.
- #786 and #756 are not releasable despite `mergeable=true`: their security-sensitive scope, absent formal approval, queued required Windows quality job, and stale/diverged base prevent safe merge.
- #766/#745/#731/#711 remain HOLD due to pending/unavailable evidence, non-mergeable state, unresolved acceptance/security concerns, or severe divergence.
- No checks were rerun and no queued resolver was duplicated; avoid adding concurrency pressure to the serialized Windows runner queue.
- No workflow permissions, trust policy, branch protection, or review requirements were weakened.

## D. A / B / C handoff

### A. Completed / verified this round
- Refreshed exact main SHA and repository permissions.
- Re-listed all open PRs; refreshed six exact heads, mergeability, exact-head Actions runs, job states, combined statuses, reviews, and selected review threads.
- Confirmed current #786 repository-ID fallback regression retest passed 8/8 scoped assertions, while separating that narrow test from full CI/E2E.
- Added this live inspection report to main.

### B. Genuine blockers
- #786 — acceptance workflow maintainer: replace PR-controlled privileged audit trigger/policy with trusted workflow provenance and immutable closed-event identity; obtain exact-head Core CI terminal success and independent formal approval.
- #756 — acceptance workflow maintainer: address backfill recovery and bot-owned incident issue selection; complete exact-head Windows quality gate and independent security approval.
- #766 — acceptance workflow maintainer: resolve run-to-PR identity evidence and pending exact-head resolver; branch is not mergeable.
- #745 — acceptance/Factory owner: restore/repair missing ref, complete trusted workflow provenance and exact-head evidence.
- #731/#711 — respective owners: selectively transplant still-required changes onto fresh branches from current main; do not merge hundreds-commit divergent branches.
- Vercel/project administrator: resolve external `build-rate-limit` separately; it is not a GitHub Actions pass/fail substitute.

### C. Next direct release candidates
1. #786: trusted-workflow redesign plus exact-head CI terminal evidence and independent approval.
2. #756: finish queued Windows quality job, close security review items, obtain independent approval.
3. #766: repair exact PR/run identity binding and rerun against current main.
4. #745: recover exact branch ref and revalidate Factory provenance.
5. #731/#711: fresh-main selective cherry-pick/transplant, then re-run current-head CI.

## E. Reporting integrity
- No merge is claimed.
- QUEUED, PENDING, SKIPPED, CANCELLED, missing/404 evidence, and external rate-limit failures remain non-success states.
- A GitHub `mergeable=true` field is metadata only; it is not acceptance or security authorization.
