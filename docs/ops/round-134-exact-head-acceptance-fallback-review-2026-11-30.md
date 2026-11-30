# Round 134 — exact-head refresh and acceptance fallback trust review

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main

- Main SHA: `3aeac06d78a9d6909b807c72332b55716415034b`.
- Main combined status: Vercel FAILURE due to external `build-rate-limit`.
- The PR-run connector returns PR-triggered runs only; an empty Main run list is not evidence that push workflows did not execute.

## Open PR inventory and current snapshots

All seven previously tracked PRs remain open. Compare counts below use current Main `3aeac06d78a9d6909b807c72332b55716415034b`.

| PR | Exact HEAD | Ahead / behind | Current workflow/status evidence | Decision |
|---|---|---:|---|---|
| #789 | `b2bd7ddbe4dbdb8740ddff7f24758edf3bf78646` | 4 / 3 | Vercel SUCCESS; Clippy SUCCESS; Core CI run 46420110902 QUEUED (metadata resolver job SUCCESS, Windows quality job QUEUED); Factory Local Loop SKIPPED | Keep Draft/HOLD: queue-wide SQLite state machine; full exact-head tests and independent review missing |
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | 14 / 15 | Vercel SUCCESS; Clippy SUCCESS; Core CI run 46415073389 QUEUED (metadata resolver SUCCESS, Windows quality job QUEUED); Factory Local Loop SKIPPED | HOLD: acceptance evidence fallback affects merge trust |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | 8 / 62 | Vercel FAILURE / build-rate-limit; Clippy SUCCESS; Core CI run 46408150489 QUEUED (metadata resolver SUCCESS, Windows quality job QUEUED); metadata-only CI SKIPPED; Factory Local Loop SKIPPED | HOLD: privileged merge audit and immutable event identity |
| #745 | `3e994b7873a753af5ec237308e04e02a67fb54be` | 47 / 438 | Core CI run 46317202059 PENDING; previous CI attempt cancelled; Clippy SUCCESS | HOLD: trusted Factory E2E provenance; stale branch |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | 11 / 405 | Core CI run 46346778008 PENDING; previous CI attempt cancelled; Clippy SUCCESS | HOLD: exact run-to-PR causal binding; stale branch |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | 10 / 445 | Core CI run 46289485129 SUCCESS; Clippy SUCCESS | HOLD: historical green run does not establish current-Main compatibility or trusted workflow provenance |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | 31 / 450 | Core CI run 46240216570 SUCCESS; Clippy SUCCESS | HOLD: authoritative exact-head CI selection; stale branch |

For #745/#766/#731/#711, the status endpoint did not consistently return a combined status object for every SHA. The workflow-run snapshots above are the evidence actually returned; no missing status is represented as PASS.

## Focused review progress — PR #786

Reviewed the full PR patch, current Main acceptance policy, PR metadata, and review threads.

Positive changes verified in the patch:
- Privileged merge audit is moved to `pull_request_target` on closed events.
- Workflow checks the merged closed-event payload's immutable source HEAD SHA rather than reading the PR's later current head.
- Checkout is pinned to `github.sha` with credentials persistence disabled.
- The PR-number-only manual dispatch entry point is removed.
- Empty `pull_requests` fallback now requires head and base repository IDs, matching source repo/ref/SHA, a unique same-head candidate, and historical base evidence from paginated Issue events.
- The PR test harness uses Node's `fileURLToPath` for `GITHUB_WORKSPACE`, avoiding Windows `/C:/...` URL-path construction.

Independent CodeRabbit review threads are marked resolved in GitHub's thread metadata, but their content records several previously raised major concerns around cross-fork run identity, historical base proof, same-branch competing PRs, and issue-event rather than timeline-event evidence. The current patch visibly addresses several of those points, including using `issues.listEvents` rather than timeline events and testing candidates across base branches. Thread-resolved metadata is not equivalent to an independent APPROVED review.

The remaining acceptance risk is systemic: the fallback is security-sensitive and the PR is still 15 commits behind current Main. Do not merge this stale branch wholesale. Port only after the fallback and audit logic are tested on a current-Main branch, including negative cases for missing repo IDs, duplicate candidate PRs, competing same-head PRs, historical base changes, and cross-repository runs.

## Factory #789 exact-head queue inspection

- Current exact HEAD now has Vercel SUCCESS and Clippy SUCCESS.
- The Core CI resolver job completed SUCCESS, but the actual Windows quality job remains QUEUED.
- Factory Local Loop is SKIPPED.
- The new migration regression test from Round 133 remains present, but no execution result is available.
- Current compare is diverged 4 ahead / 3 behind. Do not interpret Vercel success or resolver success as queue test success.

## Actions completed this round

1. Re-read Main SHA and all seven open PR metadata records.
2. Refreshed exact-head compare counts for all seven branches.
3. Refreshed exact-head workflow run snapshots for all seven branches.
4. Inspected queued CI jobs for #789, #786 and #756; confirmed each has a successful metadata resolver job but the Windows quality job is still queued.
5. Re-inspected #786's complete patch and current Main policy, including the Windows workspace-path correction and historical base fallback logic.
6. Recorded precise blockers and safe porting guidance in this report.

No PR was merged, no Draft/merge-hold state was changed, and no application code was pushed to Main this round. There was no low-risk standalone PR among the seven open candidates; the remaining candidates all touch Factory runtime state or privileged acceptance evidence.

## Next priorities

1. Resolve the queued Windows quality jobs for #789/#786/#756 through the normal runner capacity path; avoid blind retries while jobs are queued.
2. Run #789's complete Node queue suite and Windows Factory validation against its exact current HEAD, then review multiprocess claim/expiry and coordinator outbox/fencing semantics.
3. Port #786 fallback logic to current Main as a focused change, preserving fail-closed behavior and adding tests for every identity boundary.
4. Port #756 immutable closed-event audit only after reconciling it with #786; do not merge overlapping stale branches.
5. Port #766 exact run-to-PR identity proof and #711 exact-head CI selection as separate minimal changes after current-Main regression coverage.
6. Keep #745/#731 blocked until trusted Factory workflow provenance is independently demonstrated.

## Evidence discipline

- QUEUED, PENDING, and SKIPPED are not PASS.
- Historical SUCCESS on #731/#711 is limited to their recorded exact HEADs.
- Vercel build-rate-limit is an external quota failure, not proof of source compilation failure.
- No secrets, repository settings, branch protections, deployment configuration, or production state were changed.
