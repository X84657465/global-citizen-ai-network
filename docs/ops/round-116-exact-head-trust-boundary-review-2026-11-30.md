# Round 116 — exact-head recheck and trust-boundary review

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Snapshot

- Main at start: `be597762b958b49f078e8e9f6196437d86b297b2`.
- Six open PRs remain: #711, #786, #756, #731, #745, #766. All Ready, none Draft, none merged.
- Mergeability: #786/#756 true; #711/#731/#745/#766 false.
- Formal review submissions remain COMMENTED only: #711 8, #786 13, #756 8, #731 4, #745 11, #766 10. No APPROVED review.

## B. Main exact-SHA status

Main SHA `be597762b958b49f078e8e9f6196437d86b297b2`:
- PR Acceptance Gate SUCCESS (run 46410058324).
- Resolver SUCCESS; Recovery evidence capture SUCCESS (run 46410103823).
- Windows Runner quality QUEUED (run 46410046204).
- JavaScript/TypeScript analysis IN_PROGRESS (run 46410046063).
- Vulnerabilities scan FAILURE (run 46410046262), failing step `debricked/actions@v4` after setup, image pull, and checkout succeeded. This is scanner-action failure, not a confirmed vulnerability finding.
- Clippy and recovery-verification jobs SKIPPED. No false-green interpretation.
- No rerun was started for queued Windows quality.

## C. PR exact-head status and code risk

| PR | HEAD | Current evidence | Risk / disposition |
|---|---|---|---|
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | Core Windows quality, Ollama/local, Supabase/RLS, resolver, Clippy and CodeQL succeeded; Acceptance Gate failed (46334519910); Vulnerabilities scan failed (46240213327) | HOLD — changes trusted PR acceptance workflow/policy selection |
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | Acceptance Gate failed (46409003808); scanner failed (46405492671); Windows quality queued (46405508461); CodeQL success | HOLD — modifies exact-PR identity fallback and historical-base proof |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | Newer Acceptance Gate failure 46409940321 (plus prior failures); scanner failed (46408138521); Windows quality queued (46408150489); CodeQL success | HOLD — changes workflow to privileged `pull_request_target` and uses event payload HEAD to write incident/audit records |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | Core Windows quality, Ollama/local, Supabase/RLS, resolver succeeded; Acceptance Gate failed (46335044961); scanner failed (46289095476); CodeQL success | HOLD — trusted acceptance bootstrap logic |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | Checks API still returns 422, no commit found for SHA; mergeable=false | HOLD — exact source commit unavailable; branch owner must restore/refetch |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | Resolver remains PENDING (46346778008); downstream cancelled; repeated Acceptance Gate failures; scanner failure (46346391588); CodeQL success | HOLD — exact PR identity evidence unresolved |

## D. Diagnostic evidence

- Main's failed vulnerability job run 46410046262: `debricked/actions@v4` is the failed step; setup, image pull, checkout and post steps succeeded.
- #756's latest Acceptance Gate run 46409940321: trusted-policy checkout succeeded; `Evaluate exact-head acceptance policy` failed.
- Patch review confirms #756 changes from `pull_request` to privileged `pull_request_target`, checks the closed-event merged payload, and uses event-provided immutable source HEAD. This is a security-sensitive event/permission boundary, not a documentation-only change.
- #786 changes fallback matching using repository IDs, candidate-head uniqueness, and historical issue events; this is also security-sensitive identity proof.
- #711 alters trusted workflow candidate-run selection and policy path normalization. It is not a local test-only change.
- No patch in this six-PR set qualifies as a demonstrably isolated low-risk merge.

## E. A / B / C handoff

### A. Completed this round
- Re-read main SHA, all six PR metadata, exact-head checks, and formal reviews.
- Inspected patches for #711/#756/#786 to classify trust-boundary impact.
- Retrieved exact failed job steps for main's scanner and #756's latest Acceptance Gate.
- Committed this round-116 triage report to main.

### B. Genuine blockers / owners
- #756: workflow/security maintainer — validate privileged `pull_request_target` threat model, token permissions, event payload trust, then repair Acceptance Gate and scanner.
- #786: acceptance-policy maintainer — prove uniqueness and historical-base fallback behavior; fix Acceptance Gate and scanner.
- #711/#731: acceptance/CI maintainers — repair exact-head gate and scanner failures while retaining successful integration results.
- #766: resolver/acceptance maintainer — resolve pending PR identity and produce terminal exact-head evidence.
- #745: branch owner — restore resolvable commit/ref and update branch against current main.
- Main CI/security owner — diagnose Debricked action failure and let queued Windows / in-progress analysis finish.

### C. Next direct candidates
1. #756 and #786 after privileged-event / identity fallback tests, exact-head acceptance, and scanner action are repaired.
2. #711 and #731 after exact-head acceptance/security failures are repaired and merge conflicts cleared.
3. #766 after resolver and downstream evidence reach terminal states.
4. #745 after commit/ref restoration and exact-head revalidation.

## F. Integrity
- No PR merged or undrafted. No isolated low-risk candidate was found; all six touch acceptance/security trust boundaries or lack verifiable source evidence.
- No branch protection or security gate was weakened; no queued work was duplicated.
- Main's passing Acceptance Gate is not conflated with queued Windows checks, in-progress analysis, skipped jobs, or failed scanner action.
