# GitHub Live Inspection — Round 87

Date: 2026-11-30
Repository: X84657465/global-citizen-ai-network
Base inspected: main @ 9c36e330976f66c049af296d3b1e35cddb124077

## Executive result

- No PR was merged in this round. All seven open PRs modify acceptance/CI workflow or evidence-selection policy; none qualifies as an isolated low-risk documentation or local-only change.
- The latest main commit has a Vercel failure status whose target identifies `build-rate-limit`. The PR-triggered workflow-run query for this main SHA returned no runs. Main CI is therefore not verified green.
- PR #787 and #786 have exact-head core CI queued. Their Windows quality job remains queued; Factory Local Loop validation is skipped on both. These are not terminal passes.
- PR #766, #756, and #745 have latest exact-head core CI runs pending; older attempts were cancelled.
- PR #731 and #711 have successful core CI runs, but both are heavily behind main and are marked non-mergeable by GitHub.
- Review evidence: #787 has zero unresolved inline threads but remains Draft; #786 has one unresolved thread and no APPROVED review (recorded reviews are COMMENTED).

## Current main

- SHA: `9c36e330976f66c049af296d3b1e35cddb124077`
- Combined status: Vercel = failure; target URL identifies Vercel `build-rate-limit`.
- Workflow runs returned by the commit-scoped PR-workflow query: none.
- Do not interpret this as a code-test failure or as a green CI result. The Vercel quota condition is external; the absence of returned workflow runs leaves main CI unverified.

## Open PR inventory

| PR | Exact head | Draft | GitHub mergeable | Ahead / behind main | Exact-head CI evidence |
|---|---|---:|---:|---:|---|
| #787 | `544ebcaefe10f46775439886848b4a4dad3afd9d` | yes | yes | 2 / 2 | Core CI queued; Windows quality queued; Clippy success; Factory E2E skipped; Vercel success |
| #786 | `fad7729adc69554864b38e3de68249de6138a953` | no | yes | 7 / 9 | Core CI queued; Windows quality queued; Clippy success; metadata CI and Factory E2E skipped; Vercel failure |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | no | no | 11 / 341 | Latest core CI pending; previous attempt cancelled; Clippy success; Vercel failure |
| #756 | `1fe1cc3cc7c650283035caa2fa26ce35c1d6f1d6` | no | no | 4 / 370 | Latest core CI pending; previous attempts cancelled; Clippy success; Vercel failure |
| #745 | `3e994b7873a753af5ec237308e04e02a67fb54be` | no | no | 47 / 374 | Latest core CI pending; previous attempt cancelled; Clippy success; Vercel failure |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | no | no | 10 / 381 | Core CI success; Clippy success; older core attempt cancelled; Vercel failure |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | no | no | 31 / 386 | Core CI success; Clippy success; Vercel failure |

Ahead/behind values compare each PR head to the inspected main SHA above. They are not claims that GitHub can merge the PR.

## Review and risk notes

- #787: no unresolved inline review threads; still Draft. Its patch changes `.github/workflows/pr-acceptance.yml` and an acceptance workflow test. This changes gate reporting semantics, so it is not treated as a documentation-only or harmless local change.
- #786: one unresolved inline review thread; review submissions are COMMENTED, not APPROVED. Its patch changes `.github/workflows/main-merge-audit.yml`, `scripts/pr-acceptance-policy.cjs`, and tests. It changes trusted PR identity fallback and merge-audit behavior.
- #766, #756, #745, #731, and #711 are acceptance/CI evidence and workflow changes with substantial main divergence and GitHub mergeable=false. They require deliberate synchronization and exact-head revalidation.

## Action decision

### A. Merged / accepted

- No PR merged.
- Round 87 inspection report committed to main as a durable operational handoff (see commit verification in the report's commit history).

### B. Genuine HOLD

- #787: acceptance-gate workflow change; Draft; core CI and Windows quality remain queued; Factory E2E skipped.
- #786: acceptance-policy / merge-audit change; one unresolved review thread; core CI and Windows quality queued; Factory E2E skipped; main divergence.
- #766, #756, #745: latest core CI pending, prior attempts cancelled, mergeable=false, severe base divergence.
- #731, #711: prior CI success is not enough to bypass mergeable=false and substantial base divergence; synchronize and rerun exact-head evidence before merge.
- Vercel `build-rate-limit`: external deployment quota owner/action; do not misreport as a code test failure.

### C. Next directly actionable candidates

1. Recheck #787 and #786 exact-head queued jobs; only reconsider Draft removal/merge after required quality jobs reach meaningful terminal results and skipped Factory E2E is explained or intentionally non-applicable.
2. Resolve #786's outstanding review thread and obtain a fresh exact-head review of its security-sensitive fallback.
3. For #731/#711, evaluate a controlled rebase/update onto current main, then rerun exact-head CI and review; do not merge stale green evidence.
4. For #766/#756/#745, first resolve pending runs and base conflicts; do not stack merges of competing acceptance-gate changes.

## Guardrails

No branch protection, required check, approval, secret, permission, runner, or production setting was bypassed. PENDING, QUEUED, SKIPPED, missing workflow runs, and external rate-limit failures were not treated as green.
