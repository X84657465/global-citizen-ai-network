# Round 103 — live main / CI / PR inspection

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`
Inspection main HEAD: `cff6729c51037e0cdfbf1b46124ff5925c9e5819`

## A. Main
- Verified main HEAD from the Round 102 handoff and checked the commit directly.
- Combined status: Vercel FAILURE; target identifies external `build-rate-limit`.
- Commit workflow lookup returned 0 PR-triggered runs; this is not proof of zero Actions jobs or full CI success.
- No source compile failure was established for main.

## B. Exact current PR inventory

| PR | Current HEAD | Mergeable | Core CI | Clippy | Other exact-head evidence | Decision |
|---|---|---:|---|---|---|---|
| #786 | `2495f0eadb324028ed191fe927f3af3c672aceec` | true | QUEUED (run 46396576413; resolver success, Windows quality job queued) | SUCCESS (46396576474) | Factory Local Loop SKIPPED (46396576356); Acceptance Gate FAILURE (46398898847); Vercel build-rate-limit FAILURE | HOLD — acceptance fallback / historical identity boundary |
| #756 | `956fac1fd68927b769df7c5a9ca931deab015d28` | true | QUEUED (46385123118; resolver success, Windows quality job queued) | SUCCESS (46385123268) | Factory Local Loop SKIPPED (46385123231); metadata-only CI SKIPPED (46385327241); Vercel SUCCESS | HOLD — privileged merge-audit boundary |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | false | PENDING (46346778008; resolver pending) | SUCCESS (46346396359) | Previous Core CI 46346396328 CANCELLED; Vercel build-rate-limit FAILURE | HOLD — exact PR/run identity policy; 362 commits behind |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | false | No runs returned | No runs returned | Combined status and compare API return 404 for this SHA | HOLD — evidence unavailable; do not infer success |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | false | SUCCESS (46289485129) | SUCCESS (46289098314) | Earlier CI 46289098328 CANCELLED; Vercel build-rate-limit FAILURE | HOLD — trusted Factory acceptance policy; 402 commits behind |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | false | SUCCESS (46240216570) | SUCCESS (46240216530) | Vercel build-rate-limit FAILURE | HOLD — CI acceptance selector policy; 407 commits behind |

## C. Main-to-head divergence
- #786: 12 ahead / 19 behind; modifies `.github/workflows/main-merge-audit.yml`, `scripts/pr-acceptance-policy.cjs`, and acceptance tests.
- #756: 5 ahead / 19 behind; modifies privileged merge-audit workflow and policy tests.
- #766: 11 ahead / 362 behind; modifies PR acceptance workflow and identity policy.
- #745: compare API 404.
- #731: 10 ahead / 402 behind; modifies Preflight, merge-audit, acceptance workflow and policy tests.
- #711: 31 ahead / 407 behind; modifies acceptance workflow and policy tests.

## D. Review inventory
- #786: 11 COMMENTED / 0 APPROVED.
- #766: 10 COMMENTED / 0 APPROVED.
- #756: 5 COMMENTED / 0 APPROVED.
- #745: 11 COMMENTED / 0 APPROVED.
- #731: 4 COMMENTED / 0 APPROVED.
- #711: 8 COMMENTED / 0 APPROVED.
- COMMENTED reviews and resolved threads are not formal approval.

## E. Material verification
- #786 Acceptance Gate run 46398898847 is terminal FAILURE. Its job log says the gate checked out main at `b97c2e45fcbccfc964689c20ee348d551a957089` and rejected #786 with `CI_NOT_SUCCESS`, `REQUIRED_JOB_NOT_SUCCESS`, two `REQUIRED_JOB_MISSING` findings, and `APPROVAL_MISSING`. This evaluation predates the currently inspected main HEAD `cff6729...`; it is not a fresh evaluation against current main.
- #786's latest diff adds fallback matching for missing/empty GitHub `pull_requests` associations and reads issue events to establish historical base evidence. This is an acceptance trust-boundary change, not a routine low-risk patch.
- #786 review threads include Major findings concerning cross-fork run identity, historical base changes, same-branch competing PRs, and issue-event evidence. Threads are resolved/outdated in the retrieved snapshot, but formal review remains 0 APPROVED.
- #756 and #786 are both based on `ef9f685f9d92c8fc32abc933916284a161fc28c7`, 19 commits behind current main. Do not merge either stale branch wholesale.
- #766 resolver remains pending; do not dispatch repeated duplicate runs while it is queued/pending.
- Vercel build-rate-limit is external and must be handled by the Vercel project administrator. Do not treat it as a source-code compile failure.

## F. Round 103 disposition
- No PR merged; no Draft/Ready transition and no `merge-hold` label removed.
- This is a targeted safety hold: all six open PRs change acceptance selection, privileged merge audit, or trusted Factory policy; none is a routine low-risk candidate.
- No branch protection or security controls were weakened.
- Next actions: (1) acceptance maintainer to port only the necessary policy changes onto current main in a controlled sequence; (2) let #786/#756 queued Windows gates finish and diagnose #766 resolver queue; (3) obtain independent formal review of exact refreshed heads; (4) resolve Vercel quota and unavailable Debricked secret separately.
