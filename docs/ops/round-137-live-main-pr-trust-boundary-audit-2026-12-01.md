# Round 137 — live Main / exact-head PR / trust-boundary patrol

Date: 2026-12-01 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main source of truth

Direct branch-ref read confirms `main` at:

`39a370201200d38fb0fe4b0db8577bdb3aef16bf`

Latest commit: `docs(ops): record GPT-2 live patrol round 104`.

Latest Main workflow runs observed:
- Agent Factory Recovery Failure Observer: SUCCESS, run 46508189121.
- PR Acceptance Gate: SUCCESS, run 46508135803.
- Agent Factory System Health Recovery: SUCCESS, run 46508135462.
- Rust Clippy: SUCCESS, run 46508121666.
- Debricked Scan: FAILURE, run 46508121716.
- Main Core CI: QUEUED, run 46508121633.
Main is not fully green. Debricked failure is not evidence of a source compile failure; Core CI is queued, not passed.

## Open PR inventory and exact current heads

Seven OPEN PRs were returned by the live repository API. PR #786 is CLOSED and NOT MERGED (not part of the open queue).

| PR | Exact HEAD | Draft | Mergeable metadata | Exact-head evidence / decision |
|---|---|---|---|---|
| #797 | `0905409c60b58fb158259222edf596676257bad2` | yes | true / unstable | Windows quality gates QUEUED; Acceptance Gate FAILURE; vulnerability scan FAILURE; Clippy SKIPPED. Security-sensitive workflow/OIDC/authorization changes. HOLD. |
| #789 | `5f8be8bf8d654fc0c46446ad18f6fdc706bb1ca9` | yes | true / unstable | Windows quality gates QUEUED; Factory Windows local queue/worker/SQLite read-back SKIPPED; Acceptance Gate FAILURE; vulnerability scan FAILURE; Clippy SKIPPED. Core SQLite queue state machine change. HOLD. |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | no | false / dirty | Acceptance Gate FAILURE (multiple attempts); resolver PENDING in latest visible run; vulnerability scan FAILURE; CodeQL and CodeRabbit SUCCESS. Exact PR identity/evidence policy change; dirty merge state. HOLD. |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | no | true / unstable | Windows quality gates QUEUED; Acceptance Gate FAILURE; Factory Windows local validation SKIPPED; vulnerability scan FAILURE; CodeQL SUCCESS. Immutable merge-event HEAD audit policy. HOLD. |
| #745 | `a0f67b7665150cb6b8a9f860c221446aa28b4150` | no | false / dirty | Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; no successful current exact-head Core CI evidence in returned checks. Merge-audit provenance policy. HOLD. |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | no | false / dirty | Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; prior Windows quality gates and Supabase/Ollama integration SUCCESS on this head, but acceptance remains failed. Trusted Factory E2E gate. HOLD. |
| #711 | `7042a460af62518beb7b3414df00cd1841b48bce` | no | false / dirty | Acceptance Gate FAILURE; vulnerability scan FAILURE; CodeQL SUCCESS; no current exact-head Core CI success in returned checks. CI evidence selection policy. HOLD. |

All seven PR base SHAs recorded by the API differ from current Main. Do not infer current-main compatibility from historical CI or mergeable metadata. #766/#745/#731/#711 are explicitly dirty/non-mergeable at this snapshot.

## Changed-path risk review

- #797 changes trusted workflows `factory-local-loop-windows-validation.yml`, `main-merge-audit.yml`, `pr-acceptance.yml`, acceptance policy, Coordinator OIDC identity, Supabase Coordinator authorization, and related tests. This is a security/trust-boundary change, not a low-risk CI tweak.
- #789 changes `lib/agent-factory-local-queue.mjs` and its regression tests, including global SQLite breaker / claim / failure behavior. This is Factory core state-machine behavior.
- #766, #756, #745, #731, and #711 all modify privileged PR acceptance or post-merge audit workflows/policy. They are security-sensitive even where the diff is small.
- No open PR is docs-only, configuration-only, or an isolated low-coupling repair.

## Merge / mutation decision

No PR was merged, un-drafted, or had `merge-hold` removed. This is not a blanket “all checks must be green” rule: the blockers are specific and material:
1. #797 changes candidate-code admission, OIDC identity, and privileged Coordinator authorization.
2. #789 changes the durable shared queue state machine and has not completed exact-head Windows/Factory validation.
3. #766/#756/#745/#731/#711 alter acceptance identity, trusted workflow provenance, or immutable merge-event audit behavior; several are dirty against the current base and their acceptance gates fail.

No low-risk PR qualifies for a safe fast merge. A mergeable=true API field is not a security review or acceptance result.

## Completed work this round

1. Read the live `main` branch ref and captured its exact SHA.
2. Enumerated all open PRs; separately verified #786 is closed, not merged.
3. Fetched each open PR's exact metadata, current changed-file list, and exact-head check runs.
4. Identified queued, pending, skipped, failed, and successful check conclusions without collapsing them into a single green/red label.
5. Classified each diff by its actual trust-boundary / Factory state-machine impact.
6. Recorded this round's reproducible checkpoint on Main.

## Next actions

1. Let existing #797/#789/#756 Windows quality-gate runs reach terminal states; avoid duplicate reruns while queued.
2. GPT1 continues the single Factory #789 implementation line and supplies committed deterministic multi-process SQLite cooldown tests plus exact-head non-skipped Windows/Factory evidence.
3. GPT3 independently reviews the synchronized #789 exact HEAD and reports APPROVED or BLOCKED with test evidence.
4. Acceptance maintainers consolidate the necessary #766/#756/#745/#731/#711 policy corrections on a fresh branch from actual Main; do not wholesale merge stale policy branches.
5. Authorized security maintainer investigates Debricked token/entitlement failure securely; do not expose or alter secrets in this patrol.
6. Re-check Main Core CI run 46508121633 after it leaves QUEUED.

## Evidence limits

- Main Core CI is QUEUED, not terminal.
- Debricked failed on Main and on multiple PR heads; this is a vulnerability-scan integration failure, not proof of a clean scan.
- #797/#789/#756 Windows quality gates remain QUEUED.
- #789 Factory Windows local queue/worker/SQLite validation is SKIPPED.
- Acceptance Gate is FAILURE on all seven current open PR heads in the returned exact-head checks.
- No local build or tests were run in this API-only patrol.
- No secrets, branch protection, workflow permissions, production state, PR draft state, merge-hold labels, or PR branches were modified.
