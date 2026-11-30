# Round 126 — exact-head PR gate diagnosis and live main recheck

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main HEAD

Audit start: `cd4bd5eb5991e4941419a2a1078ea67aaf08f1af`
Commit: `docs(ops): diagnose main deployment and SCA blockers round 125`

## Main workflow state (exact HEAD)

Actions workflow-runs query returned:
- Agent Factory Recovery Failure Observer `46416168621`: COMPLETED / SUCCESS.
- Agent Factory System Health Recovery `46416118079`: COMPLETED / SUCCESS.
- PR Acceptance Gate `46416118055`: COMPLETED / SUCCESS.
- Main CI `46416104439`: QUEUED.
- Rust Clippy workflow `46416104569`: COMPLETED / SUCCESS.
- Push CodeQL `46416104276`: IN_PROGRESS.
- Debricked Scan `46416104383`: COMPLETED / FAILURE.

Exact job checks:
- Windows Runner quality gates `141839283611`: QUEUED.
- Resolve exact candidate PR metadata `141839080922`: SUCCESS.
- Debricked Vulnerabilities scan `141839073157`: FAILURE.
- PR Acceptance Gate `141839121078`: SUCCESS.
- Recovery evidence observer `141839292942`: SUCCESS.

The current Main commit combined status still reports Vercel FAILURE. Previous exact status detail from Round 125 was `Deployment rate limited — retry in 24 hours.`; this round's combined-status wrapper returned only context/state and target URL, not a new description. Do not claim the cooldown has elapsed.

Debricked was rechecked on this new exact HEAD. Its current log again says:
`Failed to initialize a scan for package-lock.json. Got the following error: Unauthorized. Specify access token.`
It also reports enterprise billing-plan validation connection failure. No vulnerability findings were produced; this is not a clean scan.

## Exact-head PR review

All six OPEN PRs are non-Draft. Their head SHAs are unchanged from Round 125. All compare as diverged from current Main:

| PR | Ahead / behind | Mergeable | Latest exact-head evidence | Blocking evidence |
|---|---:|---|---|---|
| #786 | 14 / 4 | true | CI QUEUED; Factory validation SKIPPED; Clippy SUCCESS; PR Acceptance Gate FAILURE; Debricked FAILURE | Acceptance failure: CI_NOT_SUCCESS, REQUIRED_JOB_NOT_SUCCESS, 3 REQUIRED_JOB_MISSING, APPROVAL_MISSING. Four current major review concerns include ambiguity across multiple candidate PRs, historic base proof, immutable candidate identity, and merge-audit history evidence. |
| #766 | 11 / 394 | false | CI PENDING; multiple Acceptance Gate failures; Clippy SUCCESS; Debricked FAILURE | Current review finding: CI/Preflight run association does not prove the run was triggered by this PR if a closed PR's branch/SHA/base is reused. Other comments identify null-vs-false strict assertion behavior and an association schema assumption. |
| #756 | 8 / 51 | true | CI QUEUED; Factory Local Loop Windows Validation SKIPPED; Clippy SUCCESS; Acceptance Gate FAILURE; Debricked FAILURE | Current Windows path test concern remains: URL pathname is not a native Windows filesystem path. Privileged merge-audit change; validation not complete. |
| #745 | 47 / 427 | false | CI PENDING; prior CI attempt CANCELLED; Clippy SUCCESS; Acceptance Gate FAILURE; Debricked FAILURE | Multiple major functional/security findings: missing factory.jobs default can TypeError, publisher entrypoint omitted from Factory classifier, undefined normalizeWorkflowPath, merge-head provenance mismatch, security/privacy concern, test regex issue. |
| #731 | 10 / 434 | false | CI SUCCESS; Clippy SUCCESS; Acceptance Gate FAILURE; Debricked FAILURE | Factory E2E applicability and event-type/trigger-contract findings remain; extremely stale base. |
| #711 | 31 / 439 | false | CI SUCCESS; Clippy SUCCESS; Acceptance Gate FAILURE; Debricked FAILURE | Workflow/test contract mismatch and manual dispatch policy-version compatibility concern; extremely stale base. |

### Direct log confirmation for #786

PR Acceptance Gate job `141835562826` completed with:
`PR #786 evaluated at exact SHA bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7: HOLD`

Failure codes:
- `CI_NOT_SUCCESS`
- `REQUIRED_JOB_NOT_SUCCESS`
- `REQUIRED_JOB_MISSING` (3)
- `APPROVAL_MISSING`

This means mergeable=true is not equivalent to acceptance. The exact-head gate itself currently holds #786.

## Merge decision

No PR was merged. No Draft or merge-hold labels were changed. No check, branch protection, approval, security gate, or external service was bypassed.

Reason: all six PRs modify Acceptance / Factory / merge-audit trust boundaries or are stale/conflicted; there is no documentation-only or otherwise low-risk candidate in the current six-PR inventory. In particular, #786 and #756 are marked mergeable but their exact-head acceptance gates fail and substantive review concerns remain.

## Work completed this round

1. Re-fetched Main SHA and current open PR inventory.
2. Queried exact-head workflow runs for all six PR heads and compared every PR against current Main.
3. Refetched review threads and formal review submissions.
4. Downloaded #786 Acceptance Gate job log and confirmed its explicit HOLD failure codes.
5. Rechecked new Main Debricked log and confirmed the same Unauthorized access-token cause.
6. Rechecked Main Recovery Observer, PR Acceptance Gate, Windows quality, CodeQL, CI, and Vercel state.

## External / next-owner actions

- Debricked: owner must restore a valid repository-scoped access token and confirm SCA entitlement. Do not expose secret values.
- Vercel: owner must inspect quota/plan or wait for provider cooldown; no repeated retry loop.
- Main CI: recheck Windows quality and CodeQL after they reach terminal states.
- PR #786: resolve the multiple-candidate and historic-base/immutable-identity concerns, then rerun exact-head acceptance.
- PR #756: correct and prove Windows-native path behavior, then rerun exact-head Windows validation.
- PR #766: bind CI/Preflight run identity causally to the triggering PR and test replay/reused branch+SHA cases.
- #745/#731/#711: rebase or retarget only after their acceptance policy changes are reconciled with current Main; do not merge the old divergent heads.

## Evidence limitations

The workflow-run and job endpoints are paginated/first-page snapshots; the listed current exact-head runs are the returned results, not proof that no older run exists. Queued and pending checks may change after this snapshot. Vercel billing and GitHub secret values are not accessible from this audit.
