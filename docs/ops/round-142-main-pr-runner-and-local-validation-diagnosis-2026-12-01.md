# Round 142 — Main / PR exact-head patrol and Windows runner-path diagnosis

Date: 2026-12-01 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Live Main

Main ref at patrol start:
`3cd1c98eb0cf2e2ad2a7f30828e4dda8112d7f13`
Commit: `docs(ops): record round 141 Main and PR patrol`.

Runs on this exact SHA:
- Agent Factory Recovery Failure Observer SUCCESS — 46509659674.
- PR Acceptance Gate SUCCESS — 46509602240.
- Agent Factory System Health Recovery SUCCESS — 46509602179.
- Rust Clippy SUCCESS — 46509588827.
- Main CI QUEUED — 46509588686.
- Debricked Scan IN_PROGRESS — 46509588679.
- Push on main IN_PROGRESS at observation — 46509588247.

The latest Main CI workflow was inspected at job level on the preceding exact Main SHA (round 141) and the queue shape remains consistent: Ubuntu metadata resolver completes, Windows quality job remains unassigned. Current run is queued; no claim is made about its eventual result.

## Exact-head PR inventory

Seven open PRs; HEADs remain unchanged. Current exact-head check-runs were fetched for all seven.

| PR | Exact HEAD | Draft | Material check state |
|---|---|---|---|
| #797 | `0905409c60b58fb158259222edf596676257bad2` | yes | Acceptance FAILURE; Windows quality QUEUED; vulnerabilities FAILURE; CodeQL SUCCESS; Clippy SKIPPED; Linux fixture SUCCESS. |
| #789 | `5f8be8bf8d654fc0c46446ad18f6fdc706bb1ca9` | yes | Acceptance FAILURE; Windows quality QUEUED; local queue/worker/SQLite read-back SKIPPED; vulnerabilities FAILURE; CodeQL SUCCESS; Clippy SKIPPED. |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | no | Repeated Acceptance FAILURE; resolver PENDING; Windows quality/integrations CANCELLED; vulnerabilities FAILURE; CodeQL SUCCESS. |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | no | Acceptance FAILURE; Windows quality QUEUED; local Factory and integrations SKIPPED; vulnerabilities FAILURE; CodeQL SUCCESS. |
| #745 | `a0f67b7665150cb6b8a9f860c221446aa28b4150` | no | Acceptance FAILURE; vulnerabilities FAILURE; CodeQL SUCCESS; CodeRabbit SKIPPED. |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | no | Acceptance FAILURE; vulnerabilities FAILURE; CodeQL SUCCESS; Windows quality, Supabase/RLS and Ollama integration SUCCESS; duplicate runs CANCELLED. |
| #711 | `7042a460af62518beb7b3414df00cd1841b48bce` | no | Acceptance FAILURE; vulnerabilities FAILURE; CodeQL SUCCESS; CodeRabbit SKIPPED. |

All seven still carry `merge-hold`. Base refs are behind Main. The current PR list response omitted mergeability values; this report does not reuse prior dirty/unstable values as if newly checked.

## New structural diagnosis — Windows runner path

Read the current Main versions of:
- `.github/workflows/ci.yml`
- `.github/workflows/factory-local-loop-windows-validation.yml`
- `.github/workflows/self-hosted-runner-smoke.yml`
- `.github/workflows/pr-acceptance.yml`
- `docs/k/runner-recovery-runbook.md`

Findings:
1. CI's `resolve-candidate` job explicitly runs on `ubuntu-latest`; it is read-only and resolver runs complete successfully.
2. CI's quality job explicitly requires labels `[self-hosted, Windows, X64]`. The queued quality jobs show no assigned runner. This is consistent with a Windows runner pool capacity/availability/label mismatch, not an Ubuntu resolver failure.
3. The workflow comments explicitly describe the Windows Factory Runner as scarce and intend native runner scheduling rather than a repository-wide concurrency lock. No safe evidence supports bypassing that runner requirement.
4. The dedicated Factory local-loop validation also requires `[self-hosted, Windows, X64]`, and its PR trigger currently limits eligible same-repository owner PRs to #706 or #710. Thus #789's check named “Windows local queue, worker and SQLite read-back” is skipped by workflow eligibility on its current PR number, independent of runner availability. This is a separate policy/trigger limitation from the runner queue.
5. The self-hosted runner smoke workflow is manual-dispatchable or triggered by a push touching that workflow. No workflow-dispatch connector action was available in this patrol; no dispatch was attempted.
6. The checked-in runner recovery runbook explicitly limits this workflow to read-only diagnosis and reserves machine-level runner recovery, registration, labels, credentials and workspace actions for the designated Runner administrator.

This separates two problems:
- Main CI / #797 / #789 / #756 Windows quality queue: runner scheduling/availability, no assigned runner.
- #789 dedicated local Factory E2E: its workflow's PR-number allowlist excludes #789, causing SKIPPED even if a runner were available. Do not misdiagnose this as only a runner-pool issue.

## Merge decision

No PR was merged, un-drafted or relabeled:
- #797 modifies trusted Windows admission, OIDC identity and Coordinator authorization.
- #789 modifies Factory global SQLite queue/breaker state and lacks its dedicated execution evidence; the local E2E workflow currently excludes its PR number.
- #766/#756/#745/#731/#711 alter exact-PR acceptance evidence, immutable merge-event provenance or privileged Factory E2E admission. Their Acceptance Gate failures are material; several are behind Main.
- No low-risk documentation/configuration/isolated repair PR is present in the open list.

This is risk-based and does not require every optional check to be green. It does require trustworthy exact-PR acceptance for privileged changes.

## Completed work

1. Refreshed Main SHA, workflow state, seven open PRs and all seven exact-head check-run lists.
2. Inspected the actual workflow source and the runner recovery runbook.
3. Identified a second, independent reason #789's dedicated local validation is skipped: PR-number allowlist only admits #706/#710.
4. Recorded a safe handoff separating runner administration from workflow-policy correction.

## Next actions

1. Runner administrator: use the approved read-only runbook to inspect Windows runner online state, labels and capacity; run the existing self-hosted smoke workflow only through an authorized dispatch path.
2. Workflow owner: review whether the Factory local-loop validation allowlist should admit #789 (or replace hard-coded PR numbers with a trusted task/label/branch policy). Make this change in a separate reviewed policy PR; do not silently bypass admission.
3. GPT1: complete deterministic multi-process SQLite breaker cooldown/expiry tests on #789 and provide exact-head evidence.
4. GPT3: independently review the queue state invariants and exact-head Factory evidence.
5. Security administrator: resolve Debricked scan status after current run completes; never disable scanning or disclose credentials.
6. Poll Main CI 46509588686 and Debricked 46509588679; do not duplicate-dispatch.

## Limits

API and source-inspection patrol only; no local build/tests executed and no runner machine access. No secrets, runner registration, labels, branch protection, rulesets, workflow permissions, production data, PR branches, labels or draft states were changed.
