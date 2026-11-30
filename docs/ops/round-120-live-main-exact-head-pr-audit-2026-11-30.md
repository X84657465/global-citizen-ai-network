# Round 120 — live main and exact-head PR release audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Snapshot

- Main HEAD at inspection: `361b3e5245ad49e7b660956dca31c3d5ad6c580a` (round-119 report commit).
- Six open PRs remain: #711, #731, #745, #756, #766, #786. All OPEN, non-Draft, none merged.
- Current PR HEADs remain:
  - #711 `17137923cd59da3a841c259a90bcc811160213a1`
  - #731 `f8a9e985b4b57eecea495ed21b31979e51881afd`
  - #745 `3e994b7873a753af5ec23730804e02a67fb54be`
  - #756 `4677629960250a3b322804f80ac720ca659282ee`
  - #766 `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465`
  - #786 `e502bc3a64c7eb727fb54048a5f10b65d32fbe48`
- Mergeability metadata: #756 and #786 true; other four false. This metadata is not acceptance/merge authorization.

## B. Main exact-SHA status

For main SHA `361b3e5245ad49e7b660956dca31c3d5ad6c580a`:
- PR Acceptance Gate SUCCESS (run 46411117555).
- System Health Recovery resolver SUCCESS (run 46411117492); independent Recovery evidence capture SUCCESS (run 46411170557).
- Windows Runner quality QUEUED (run 46411105712).
- JavaScript/TypeScript CodeQL IN_PROGRESS (run 46411105684); Actions analysis SUCCESS.
- Rust Clippy SKIPPED (run 46411105623).
- Debricked Vulnerabilities scan FAILURE (run 46411105664).
- Two recovery verification jobs SKIPPED.
- Main exact-head required Windows work is not terminal-success; do not describe main CI as all green.

## C. PR exact-head evidence and decision

| PR | Latest exact-head evidence | Decision |
|---|---|---|
| #711 | Core run 46240216570: resolver, Windows quality, Ollama/local, Supabase/RLS SUCCESS; Clippy/CodeQL SUCCESS. Acceptance Gate failures 46334519910 and 46240214949; Debricked failure 46240213327. | HOLD — exact-head acceptance selector/policy gate still fails. |
| #731 | Core run 46289485129: resolver, Windows quality, Ollama/local, Supabase/RLS SUCCESS; CodeQL SUCCESS. Multiple Acceptance Gate failures, latest 46335044961; Debricked failure 46289095476. | HOLD — trusted acceptance bootstrap not accepted. |
| #745 | Checks API returns HTTP 422: no commit found for SHA `3e994b...`; base `e64cd4114906b292e623f9abd6b01292061de695`; PR body documents merge-time HEAD and trusted workflow-definition provenance findings. | HOLD — unresolvable commit SHA and security provenance remain unresolved. |
| #756 | Acceptance Gate FAILURE 46409940321; Windows quality QUEUED 46408150489; Debricked failure 46408138521; CodeQL SUCCESS. Other integration jobs were SKIPPED in a separate attempt. | HOLD — privileged `pull_request_target` and immutable closed-event HEAD boundary. |
| #766 | Resolver PENDING 46346778008; downstream jobs CANCELLED; repeated Acceptance Gate failures; Debricked failure 46346391588; CodeQL SUCCESS. | HOLD — no terminal successful exact-PR identity resolver evidence. |
| #786 | Acceptance Gate FAILURE 46409003808; Windows quality QUEUED 46405508461; Clippy/local verification SKIPPED; Debricked failure 46405492671; CodeQL SUCCESS. | HOLD — identity fallback and historical-base proof remain security-sensitive. |

## D. Review / risk assessment

- Six PRs remain OPEN and Ready (not Draft); no PR state transition or new head was observed.
- Latest known formal review inventory remains 54 COMMENTED and 0 APPROVED (last full review inventory in round 118; this round did not re-fetch review objects, so treat that count as last-observed rather than newly reconfirmed).
- #745's 422 response is a missing/unresolvable commit, not a successful or ordinary pending check.
- Debricked action failures do not alone prove a vulnerability; nevertheless they remain failed checks.
- These are acceptance/security-policy changes, not docs-only or isolated low-risk fixes. Current exact-head evidence does not justify bypassing the acceptance gate. No Draft PR needs to be marked Ready.

## E. A / B / C handoff

### A. Completed this round
- Refreshed main SHA, all six PR states, current exact HEADs, mergeability metadata, and exact-head check-runs.
- Reconfirmed main's successful acceptance/recovery jobs separately from queued, in-progress, skipped, and failed checks.
- Revalidated the #745 SHA lookup failure and the outstanding PR acceptance failures.
- Committed this round-120 report to main.

### B. Genuine blockers / ownership
- #756: acceptance workflow/security maintainer — prove immutable closed-event HEAD binding and privileged event permissions; repair exact-head gate.
- #786/#766: acceptance-policy maintainer — prove unique PR identity fallback; #766 additionally needs terminal resolver evidence.
- #711/#731: CI/acceptance maintainer — resolve repeated acceptance failures and refresh branches on current main.
- #745: branch owner + acceptance maintainer — restore resolvable SHA, rebase, close provenance findings, and rerun exact-head validation.
- Main CI/security owner — diagnose Debricked action; allow Windows quality and CodeQL to finish without duplicate queue pressure.

### C. Next direct release candidates
1. #756 and #786 after exact-head acceptance and trust-boundary evidence succeeds.
2. #711 and #731 after gate fixes and branch refresh.
3. #766 after resolver produces terminal, unique identity evidence.
4. #745 after SHA restoration and trusted provenance fixes.

## F. Integrity

- No PR merged or undrafted; no current candidate meets low-risk independent-merge criteria.
- No branch protection, required check, or security gate was weakened.
- QUEUED, PENDING, SKIPPED, CANCELLED, neutral, HTTP 422, and Debricked FAILURE are not represented as success.
- This is a per-request inspection and report commit; no background daily monitoring is claimed.
