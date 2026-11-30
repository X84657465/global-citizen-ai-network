# Round 125 — main CI failure diagnosis and PR audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main HEAD

Audit start HEAD: `f5dacfbbccf1af7ec085168a5e79b98d6dd54bfe`
Commit: `docs(ops): record round 124 live main and PR audit`

## 1. Main status: two external service failures identified

### Vercel
Commit status `Vercel` is FAILURE with exact description:

> Deployment rate limited — retry in 24 hours.

Target: Vercel project page with `upgradeToPro=build-rate-limit`.
This is a provider quota / plan limit, not a source compile failure. Do not repeatedly retry deployment during the stated 24-hour cooldown; an owner with Vercel project billing access must decide whether to wait or change plan. This audit did not change billing or deployment settings.

### Debricked
Main push run `46415777547` / job `141837973898` (Debricked Scan) completed FAILURE. Decoded job log identifies the direct cause:

`Failed to initialize a scan for package-lock.json. Got the following error: Unauthorized. Specify access token.`

The log also reports enterprise billing-plan validation connection error and says fingerprint analysis will not run without a verified enterprise SCA subscription. This is a missing/invalid credential / service entitlement issue, not evidence that a vulnerability was found. No vulnerability count or package finding was returned. Do not disable the scan or mark it passed. Repository owner must restore the correct Debricked access token/entitlement in GitHub Actions secrets or service settings; secret values must not be exposed in logs or commits.

## 2. Main Actions checks (exact HEAD)

The direct GitHub API check-runs query returned 12 checks:
- PR Acceptance Gate: COMPLETED / SUCCESS.
- Resolve exact candidate PR metadata: COMPLETED / SUCCESS.
- Resolve completed exact-head CI before resetting system breaker: COMPLETED / SUCCESS.
- Agent Factory Recovery Failure Observer: COMPLETED / SUCCESS; its evidence-capture job completed and uploaded diagnostic evidence.
- Windows Runner quality gates: QUEUED.
- Vulnerabilities scan (Debricked): COMPLETED / FAILURE, due to missing/unauthorized access token as above.
- JavaScript/TypeScript CodeQL analysis: IN_PROGRESS at the time queried.
- Actions CodeQL analysis: COMPLETED / SUCCESS.
- Rust Clippy run: workflow completed SUCCESS; individual Rust Clippy job was SKIPPED.
- Two System Health Recovery subjobs were SKIPPED (hosted allocation recovery and breaker reset verification); do not treat these as passed.
- Rust manifest detection: SUCCESS.

The full workflow-runs endpoint for this push returned seven runs:
- Agent Factory Recovery Failure Observer: SUCCESS.
- PR Acceptance Gate: SUCCESS.
- Agent Factory System Health Recovery: SUCCESS (but two conditional subjobs SKIPPED).
- Main CI: QUEUED.
- Rust Clippy: SUCCESS.
- Debricked Scan: FAILURE.
- Push on main CodeQL: IN_PROGRESS.

No assertion that Main CI is fully green is warranted while Windows quality is QUEUED and CodeQL is still in progress.

## 3. Open PR inventory and current decision

Six open, non-Draft PRs remain:

| PR | Head | Mergeable | Exact-head latest workflow evidence | Decision |
|---|---|---|---|---|
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | true | CI QUEUED; resolver SUCCESS; Windows quality QUEUED; Factory validation SKIPPED; Clippy SUCCESS | HOLD — privileged acceptance / identity evidence |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | false | CI PENDING; previous attempt CANCELLED; Clippy SUCCESS | HOLD — unresolved PR-trigger identity/replay finding |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | true | CI QUEUED; resolver SUCCESS; Windows quality QUEUED; Factory E2E SKIPPED; Clippy SUCCESS | HOLD — privileged merge audit, Windows fix unproven |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | false | CI PENDING; previous attempt CANCELLED; Clippy SUCCESS | HOLD — privileged merge audit, large divergence |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | false | CI SUCCESS; Clippy SUCCESS | HOLD — trusted Factory acceptance bootstrap, stale base |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | false | CI SUCCESS; Clippy SUCCESS | HOLD — acceptance policy, stale base |

No formal APPROVED review was returned for the six PRs; review submissions are COMMENTED only. The unresolved #766 finding remains substantive. #786 and #756 reporting mergeable=true does not neutralize their privileged trust-boundary changes or queued validation. No low-risk PR candidate was present.

## 4. Work and decisions

Completed this round:
1. Re-read Main HEAD and all six open PRs.
2. Queried direct GitHub commit status, check-runs, workflow-runs and job-level evidence for Main.
3. Downloaded and inspected Debricked job logs; isolated the exact Unauthorized / access-token cause.
4. Confirmed Vercel's explicit 24-hour deployment rate-limit message.
5. Verified Factory Recovery Failure Observer and PR Acceptance Gate completed successfully.
6. Recorded which conditional recovery jobs were skipped and which Main jobs remain queued/in progress.

No PR merged. No checks, vulnerability scanning, merge-hold labels, branch protection, billing or secrets were bypassed or weakened. No credentials were written or exposed.

## 5. Owner-required external actions

- Vercel: wait for the stated 24-hour cooldown or have the project owner review plan/build quota. Avoid retry loops.
- Debricked: restore a valid repository-scoped access token and verify the required SCA entitlement. Do not paste secrets into issues or reports.
- Main CI: let Windows quality and CodeQL finish, then re-read exact-head terminal states.
- PR #786/#756: wait for Windows quality and independent security review; #766 requires a real causal run-to-PR identity binding and replay tests.

## Evidence limits

Workflow-run wrapper is PR-event filtered and first-page only; Main's broader push/dynamic workflow inventory was retrieved separately from GitHub Actions runs and check-runs endpoints. The 12 check-run snapshot was taken while some checks were still queued/in progress; statuses can change after this audit. External Vercel/Debricked project settings and secret values are not visible to this connection.
