# Round 115 — live main and exact-head release triage

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main snapshot

- Main at inspection start: `484d1c64bf2ff284af95d2a4650de2c3091308f0` (round-114 report commit).
- Repository permissions: Admin / Maintain / Push available.
- Open PR inventory: #756, #786, #711, #731, #745, #766 (six).
- All six are OPEN and Ready (not Draft), none merged. #756/#786 report mergeable=true; #711/#731/#745/#766 report mergeable=false.
- Formal review submissions: #756 7 COMMENTED / 0 APPROVED; #786 13 / 0; #711 8 / 0; #731 4 / 0; #745 11 / 0; #766 10 / 0. No formal approval among the six.

## B. Current main exact-SHA checks

For main SHA `484d1c64bf2ff284af95d2a4650de2c3091308f0`:

- PR Acceptance Gate: SUCCESS (run 46409744425).
- Resolver metadata job: SUCCESS (run 46409731821).
- Recovery evidence capture: SUCCESS (run 46409789183).
- Windows Runner quality gates: QUEUED (run 46409731821); not complete.
- JavaScript/TypeScript CodeQL analysis: IN_PROGRESS (run 46409731537); not complete.
- Vulnerabilities scan: FAILURE (run 46409731850); job step `debricked/actions@v4` failed after image pull and checkout succeeded. This proves scanner action failure, not a confirmed exploitable vulnerability.
- Rust Clippy and two recovery-verification jobs: SKIPPED. Do not count as passes.
- Main is therefore not fully green. No rerun was launched to duplicate the queued Windows work.

## C. PR exact-head disposition

| PR | Exact HEAD | Latest observed exact-head state | Decision |
|---|---|---|---|
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | Acceptance Gate FAILURE (latest 46408872493); Vulnerabilities scan FAILURE (46408138521); Windows quality QUEUED (46408150489); CodeQL SUCCESS; Clippy and local queue/SQLite SKIPPED | HOLD |
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | Acceptance Gate FAILURE (46409003808); Vulnerabilities scan FAILURE (46405492671); Windows quality QUEUED (46405508461); CodeQL SUCCESS; Clippy/local queue SKIPPED | HOLD |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | Core CI run 46240216570: Windows quality, Ollama/local, Supabase/RLS, resolver SUCCESS; Clippy SUCCESS; Acceptance Gate FAILURE (46334519910); Vulnerabilities scan FAILURE (46240213327) | HOLD |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | Core CI run 46289485129: Windows quality, Ollama/local, Supabase/RLS, resolver SUCCESS; Acceptance Gate FAILURE (46335044961); Vulnerabilities scan FAILURE (46289095476); Clippy SKIPPED | HOLD |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | Checks API returns HTTP 422: no commit found for this SHA; base is stale and mergeable=false | HOLD / REF UNAVAILABLE |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | Resolver PENDING (46346778008); downstream jobs in superseded run CANCELLED; multiple Acceptance Gate failures; Vulnerabilities scan FAILURE (46346391588); Clippy SKIPPED | HOLD |

Notes:
- A queued, pending, skipped, cancelled, or failed check is not a pass.
- #756 and #786 are marked mergeable by GitHub metadata, but both change acceptance/security policy and have failed acceptance and scanner jobs plus queued Windows quality. Mergeability is not authorization.
- #711/#731 have meaningful successful integration jobs, but their acceptance/security failures and non-mergeable state remain.
- #745's missing commit object/ref must be repaired by its branch owner before exact-head evidence can be trusted.
- #766's pending resolver and cancelled downstream jobs are not terminal success. Do not repeatedly enqueue the same resolver.

## D. A / B / C handoff

### A. Completed / verified this round
- Re-read latest main SHA and current six-PR inventory/metadata.
- Re-read exact-head checks for five resolvable PR heads; #745 returned an explicit 422 missing-commit response.
- Refreshed formal review submissions: zero APPROVED across all six PRs.
- Verified main's Acceptance Gate success while separately identifying queued Windows quality, in-progress analysis, skipped jobs, and failed Debricked scan action.
- Committed this round-115 live inspection report to main.

### B. True blockers and owners
- #786 — Acceptance workflow maintainer: repair exact-head acceptance failure; finish queued Windows quality; diagnose Debricked action; request independent formal review.
- #756 — Acceptance workflow maintainer: same, plus verify closed-event immutable HEAD behavior with independent security review.
- #766 — Acceptance workflow maintainer: resolve exact PR identity/resolver evidence and failed acceptance/scanner workflow; do not rely on cancelled attempts.
- #745 — PR branch owner: restore a resolvable commit/ref, rebase against current main, then regenerate exact-head evidence; security review still required.
- #731/#711 — acceptance/CI maintainers: fix acceptance and scanner action failures; preserve successful integration evidence, but do not merge non-mergeable stale branches.
- Main CI owner: diagnose Debricked action failure and allow queued Windows quality / in-progress analysis to reach terminal states.

### C. Next direct release candidates
1. #786 and #756: first candidates after acceptance-policy failure is resolved, Windows quality is terminal, scanner action failure is diagnosed, and independent approval is recorded.
2. #766: next after resolver and exact-identity acceptance evidence is terminal and valid.
3. #731/#711: only after policy/security failures are fixed and branches are updated to merge cleanly with main.
4. #745: only after branch/ref restoration and trusted merge-time evidence validation.

## E. Release integrity
- No PR was merged or undrafted: all six currently target security-sensitive acceptance/CI trust boundaries; none is a demonstrably isolated low-risk documentation/test repair.
- No policy, branch protection, or security gate was weakened. No pending/queued workflow was duplicated.
- Scanner failure is reported as an action failure, not mislabeled as a vulnerability finding.
- Main's successful Acceptance Gate is recorded separately from the still-queued Windows quality, in-progress analysis, skipped checks, and failed vulnerability scan.
