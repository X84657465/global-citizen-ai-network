# Round 124 — live main / PR / CI audit

Date: 2026-11-30 (Asia/Taipei)

## Main

- Main HEAD at audit start: `78a63a715c7f1fbf5358ef9fc86d6fc2e2885683`
- Commit: `docs(ops): record round 123 live PR delta audit`
- Combined commit status now reports **Vercel FAILURE** (the only status context returned). This is a regression from the prior round's Vercel SUCCESS and must be investigated; the connector does not expose the failing deployment details here.
- Do not treat this single status context as a complete inventory of GitHub Actions.

## Open PR inventory

Six open PRs were returned, all non-Draft:

| PR | Head | Base SHA | Mergeable | Ahead / behind current main |
|---|---|---|---|---|
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | `bb8e3ace6836d01e8edd3731ad14943345e0ce92` | true | 14 / 2 |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | `6c295147262e7d20ce5a467671d6f5c8556dd7af` | false | 11 / 392 |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | true | 8 / 49 |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | `e64cd4114906b292e623f9abd6b01292061de695` | false | 47 / 425 |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | `d31678b7fda978e29dd455bc4b73891d46e5a1e4` | false | 10 / 432 |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | `ea777132f503d0e25bdfbe5879a41600406ab578` | false | 31 / 437 |

Compare is relative to current main at audit start. #786 is newly ported and close to current main, but modifies privileged Acceptance / merge-audit policy.

## Exact-head CI and review blockers

### #786
- CI run `46415073389`: QUEUED.
- Resolver job `141835581382`: COMPLETED / SUCCESS.
- Windows quality job `141835725772`: QUEUED, still no terminal result.
- Factory Windows validation run `46415073341`: COMPLETED / SKIPPED.
- Clippy run `46415073297`: COMPLETED / SUCCESS.
- Current non-outdated review thread for historical base evidence is marked resolved; current diff uses Issue Events for historical base evidence. Nonetheless, this is a privileged trust-boundary change with no formal APPROVED review (review submissions returned COMMENTED only).
- GitHub reports mergeable=true; this does not override the security review or incomplete validation. HOLD.

### #766
- CI run `46346778008`: PENDING; prior run cancelled; Clippy SUCCESS.
- One unresolved review thread remains at `.github/workflows/pr-acceptance.yml:130`: current run association cannot prove which PR actually triggered it when PR identity is reused. No safe causal binding to CI/Preflight run ID + attempt has been proven. HOLD.
- Compare: 11 ahead / 392 behind. GitHub mergeable=false.

### #756
- CI run `46408150489`: QUEUED; resolver SUCCESS; Windows quality QUEUED; Factory E2E SKIPPED; Clippy SUCCESS.
- Resolved but substantive review finding at `tests/pr-acceptance-policy.test.mjs:399`: test must use native Windows path rather than URL pathname. The issue is marked resolved, but queued Windows quality has not demonstrated the fix.
- Privileged merge-audit policy change. HOLD despite mergeable=true.

### #745
- CI run `46317202059`: PENDING; previous run CANCELLED; Clippy SUCCESS.
- Current listed review threads are resolved, but this PR has large divergence (47 ahead / 425 behind), GitHub mergeable=false, and earlier source-level issues were in privileged merge-audit / acceptance workflow paths. HOLD.

### #731
- CI SUCCESS; Clippy SUCCESS; previous attempt CANCELLED.
- No live unresolved review thread returned, but this changes trusted Factory acceptance bootstrap and is 432 commits behind main. GitHub mergeable=false. HOLD.

### #711
- CI SUCCESS; Clippy SUCCESS.
- Review thread about outdated test expectations is resolved, but this is an Acceptance policy change and is 437 commits behind main. GitHub mergeable=false. HOLD.

No formal APPROVED review was returned for any of the six PRs in the current review submissions.

## Decisions and work

- No PR merged; no Draft or merge-hold labels changed.
- #786/#756 being marked mergeable is not sufficient to bypass the high-risk acceptance / merge-audit review.
- #766's unresolved identity proof is a genuine data-integrity gate.
- #745/#731/#711 are substantially stale and cannot be treated as simple low-risk changes.
- The main Vercel context changed to FAILURE. This is the most immediate new mainline alert; deployment details are not available through the status summary returned in this audit.

## Next actions

1. Inspect the Vercel failure's deployment/check details from GitHub/hosting UI; do not infer its cause from the generic status.
2. Allow #786 Windows quality job to leave QUEUED; do not start redundant runs while queued.
3. Resolve #766's CI/Preflight causal identity binding with replay/reused-PR tests before considering merge.
4. Revalidate #756's Windows path fix with completed Windows quality.
5. Require owners to rebase or retarget stale #711/#731/#745 before spending further review cycles.

## Evidence limitations

The workflow-run connector returns PR-triggered runs and only its first page. For unchanged PRs, returned run states are current connector results for their recorded HEAD, but no all-events main workflow inventory is available. Status context details for the Vercel FAILURE were not included. QUEUED, PENDING, SKIPPED, CANCELLED, SUCCESS, and FAILURE are not interchangeable.
