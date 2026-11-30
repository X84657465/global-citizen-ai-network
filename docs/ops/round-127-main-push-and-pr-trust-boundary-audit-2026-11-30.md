# Round 127 — Main push verification and PR trust-boundary review

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main HEAD

Audit HEAD: `ada613cca8f085d7fe03ad6a846bcfa03e2a4e8e`
Commit: `docs(ops): append main push CI evidence to round 125 audit`

The SHA was fetched again immediately before recording this report and remained unchanged.

## 1. Main exact-head workflow state

Latest Main push workflow inventory:
- Main CI `46416551474`: QUEUED.
  - Resolve exact candidate PR metadata `141840614187`: COMPLETED / SUCCESS.
  - Windows Runner quality gates `141840751292`: QUEUED.
- Rust Clippy `46416551460`: COMPLETED / SUCCESS.
- Debricked Scan `46416551419`: IN_PROGRESS at run inventory time; its Vulnerabilities scan job `141840603080` later completed FAILURE.
- Push on main CodeQL `46416551405`: IN_PROGRESS.
  - JavaScript/TypeScript: IN_PROGRESS.
  - Actions: COMPLETED / SUCCESS.
- PR Acceptance Gate `46416565173`: COMPLETED / SUCCESS.
- Agent Factory Recovery Failure Observer `46416605472`: COMPLETED / SUCCESS.
- Agent Factory System Health Recovery `46416565369`: COMPLETED / SUCCESS at workflow level.
  - Resolve completed exact-head CI: SUCCESS.
  - Verify completed exact-head CI: SKIPPED.
  - Verify hosted allocation failure / Windows Runner recovery: SKIPPED.

The skipped recovery subjobs are not PASS and no successful hosted-runner recovery is claimed.

## 2. External service failures re-confirmed

### Debricked
Latest Main job log `141840603080` again explicitly reports:
`Failed to initialize a scan for package-lock.json. Got the following error: Unauthorized. Specify access token.`
It also reports enterprise billing-plan validation connection failure and that fingerprint analysis will not run without a verified enterprise SCA subscription.

No vulnerability scan result was produced. This is a service authentication/entitlement blocker, not a clean scan and not a confirmed vulnerability finding.

### Vercel
Combined status for Main still reports Vercel FAILURE and links to the provider build-rate-limit page. No fresh provider error description was returned this round. Prior exact detail was a 24-hour deployment rate limit; whether the cooldown has elapsed is unverified.

## 3. Open PR inventory and exact-head comparison

Six OPEN, non-Draft PRs remain. Each was compared directly with the audited Main SHA:

| PR | Ahead / behind | Mergeable | Latest exact-head run state | Decision |
|---|---:|---|---|---|
| #786 | 14 / 7 | true | CI QUEUED; Factory Windows validation SKIPPED; Clippy SUCCESS; PR Acceptance Gate FAILURE; Debricked FAILURE | HOLD |
| #766 | 11 / 397 | false | CI PENDING; repeated Acceptance Gate FAILURE; Clippy SUCCESS; Debricked FAILURE | HOLD |
| #756 | 8 / 54 | true | CI QUEUED; Factory Windows validation SKIPPED; Clippy SUCCESS; PR Acceptance Gate FAILURE; Debricked FAILURE | HOLD |
| #745 | 47 / 430 | false | CI PENDING; previous attempt CANCELLED; Acceptance Gate FAILURE; Clippy SUCCESS; Debricked FAILURE | HOLD |
| #731 | 10 / 437 | false | CI SUCCESS; Acceptance Gate FAILURE; Clippy SUCCESS; Debricked FAILURE | HOLD |
| #711 | 31 / 442 | false | CI SUCCESS; Acceptance Gate FAILURE; Clippy SUCCESS; Debricked FAILURE | HOLD |

All six are divergent from current Main. None is a documentation-only or low-coupling maintenance PR. No Draft PR is present in this six-PR inventory.

## 4. Current review blockers (fresh thread retrieval)

- #786: four material trust-boundary concerns remain visible:
  1. Fallback uniqueness is not scoped equivalently to workflow-run lookup across forks.
  2. Historical base at run time cannot be proven from current PR base alone.
  3. Candidate uniqueness uses current heads and can omit other historical candidates.
  4. Merge audit history evidence uses a timeline endpoint that does not provide the required `base_ref_changed` event.
- #766: unresolved trigger-causality gap remains: matching SHA/branch/base and current open PR association does not prove the CI/Preflight run was triggered by this PR. Additional comments flag API schema assumptions and null-vs-false behavior.
- #756: Windows test passes a URL pathname such as `/C:/...` instead of a native filesystem path; Windows validation remains SKIPPED/QUEUED, so the fix is unproven.
- #745: major issues remain, including missing `factory.jobs` default (possible TypeError), missing publisher entrypoint in Factory classifier, undefined `normalizeWorkflowPath`, incorrect merge-head provenance assumptions, a security/privacy concern, and an over-escaped test regex.
- #731: Factory E2E applicability and workflow event/trigger-contract findings remain.
- #711: acceptance workflow/test contract mismatch and manual-dispatch policy-version compatibility concern remain.

Formal review submissions fetched for #786 and #756 remain COMMENTED; no formal APPROVED review was returned.

## 5. Merge decision

No PR was merged and no Draft/merge-hold state was changed.

Reason: all six PRs modify acceptance, factory evidence, identity binding, or merge-audit trust boundaries. #786 and #756 show mergeable=true but their Acceptance Gate runs fail and material findings remain. The remaining PRs are stale/diverged or have unresolved identity/evidence correctness issues. Treating queued/skipped checks as green or bypassing these acceptance failures would undermine the exact-head gate.

## 6. Work completed this round

1. Re-fetched Main and all six OPEN PR metadata.
2. Retrieved the latest Main push workflow inventory and exact job states.
3. Compared each PR HEAD directly with current Main.
4. Re-fetched review threads for #786, #766, #756, and #745; checked formal reviews for #786/#756.
5. Downloaded the newest Main Debricked job log and re-confirmed Unauthorized / missing access token.
6. Rechecked Vercel combined status and separated provider failure from code CI.
7. Recorded the recovery workflow's skipped conditional jobs without counting them as successful validation.

## 7. Next actions

- Repository owner: restore a valid Debricked repository-scoped token and verified SCA entitlement; then rerun scan. Never expose secret values.
- Vercel owner: inspect project build quota / plan or wait for provider cooldown; avoid retry loops.
- Main CI: recheck Windows quality and JavaScript/TypeScript CodeQL at terminal state.
- Factory/Acceptance DRI: resolve #786 fallback identity/history evidence and #766 causal run-to-PR binding with adversarial replay tests.
- #756 owner: fix native Windows path handling and obtain a real Windows validation result.
- #745/#731/#711 owners: reconcile changes against current Main and rerun acceptance before requesting merge.

## Evidence limits

Workflow-run and job endpoints return first-page snapshots; the statuses above are the returned exact-head records, not proof of no other historical run. QUEUED/PENDING/IN_PROGRESS may change after the snapshot. Billing settings and secret values are not accessible through this audit.
