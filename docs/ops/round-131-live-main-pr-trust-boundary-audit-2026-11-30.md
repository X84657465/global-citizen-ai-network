# Round 131 — Live Main / exact-HEAD PR and trust-boundary audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## Main checkpoint

- Resolved current `main` at audit start: `e53b0dea7f089cbfbad92aaefe71343aca5f48dc`.
- Commit: `docs(ops): record round 130 live main and exact-head PR refresh`.
- Combined status at this SHA: Vercel FAILURE with target `build-rate-limit`.
- Commit-workflow-run connector returned no PR-triggered workflow runs for this SHA. This connector filters to PR-triggered runs; empty output is not proof that no push workflow exists.
- No source CI terminal-success claim is made for this Main SHA.

## Open PR inventory and exact-head evidence

Repository-scoped search returned six OPEN, non-Draft PRs. All current PR metadata and HEAD SHAs were refreshed.

| PR | HEAD | Ahead / behind Main | Exact-head Actions | Clippy | Vercel | GitHub mergeable metadata |
|---|---|---:|---|---|---|---|
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | 14 / 11 | Core CI QUEUED; resolver SUCCESS; Windows quality job QUEUED; Factory Local Loop SKIPPED | SUCCESS | SUCCESS | true |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | 11 / 401 | Core CI PENDING (run 46346778008); prior run CANCELLED | SUCCESS | FAILURE / build-rate-limit | false |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | 8 / 58 | Core CI QUEUED; resolver SUCCESS; Windows quality job QUEUED; Factory Local Loop SKIPPED | SUCCESS | FAILURE / build-rate-limit | true in fetched PR snapshot |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | compare unavailable (GitHub ref lookup 404) | no workflow runs returned | unavailable | unavailable | false |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | 10 / 441 | Core CI SUCCESS (run 46289485129); previous attempt CANCELLED | SUCCESS | FAILURE / build-rate-limit | false |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | 31 / 446 | Core CI SUCCESS (run 46240216570) | SUCCESS | FAILURE / build-rate-limit | false |

For #786 and #756, the current Core CI run has completed the metadata resolver but its required Windows quality job remains QUEUED. Factory Local Loop validation is SKIPPED; it is not a pass. For #766, the newest returned Core CI is PENDING. #731/#711 successes are for old exact HEADs and do not validate their highly stale branches against current Main.

## Review state

Formal review inventory refreshed for all six PRs:

| PR | Formal review states | Inline threads | Unresolved |
|---|---|---:|---:|
| #786 | 13 COMMENTED / 0 APPROVED | 4 | 0 |
| #766 | 10 COMMENTED / 0 APPROVED | 3 | 1 |
| #756 | 8 COMMENTED / 0 APPROVED | 1 | 0 |
| #745 | 11 COMMENTED / 0 APPROVED | 6 | 0 |
| #731 | 4 COMMENTED / 0 APPROVED | 2 | 0 |
| #711 | 8 COMMENTED / 0 APPROVED | 3 | 0 |

Resolved inline threads do not constitute formal APPROVED review. No current formal APPROVED review is present in the retrieved review inventories.

## Risk classification

None of the six PRs is a low-risk documentation/configuration-only change. All six alter acceptance policy, workflow provenance, CI-to-PR identity binding, or privileged post-merge evidence. Do not bypass those trust boundaries based solely on GitHub `mergeable=true`.

- **#786:** strongest candidate for continued work, but still 11 commits behind Main. It adds empty-association fallback, fork/base repository identity checks, historical issue-event checks, immutable closed-event HEAD, and a base-controlled `pull_request_target` audit. Latest formal reviews remain COMMENTED only. Exact-head Core CI Windows job is queued; Factory Local Loop is skipped. The latest available independent scoped harness comments do not equal full CI, privileged integration validation, or formal approval.
- **#756:** security-sensitive immutable closed-event HEAD audit. It now uses `pull_request_target`, checks out trusted `github.sha`, disables persisted credentials, and has a Windows-safe `fileURLToPath` test setup. A 94-test isolated Node run was reported in a COMMENT, not a formal approval. Core CI is queued; Factory Local Loop is skipped. Latest reviews still identify audit backfill/recovery and incident-issue ownership concerns. This branch is 58 commits behind Main.
- **#766:** exact PR identity association policy, 401 commits behind Main; latest CI pending and one unresolved review thread. Needs minimal port onto current Main and proof that workflow-run association is causally tied to this PR, not merely matching mutable SHA/ref/base metadata.
- **#745:** pre-merge Factory E2E audit. Compare/ref lookup failed with 404 and no exact-head workflow run was returned. Review comments identify Factory trusted-workflow bootstrap/provenance and merge-time HEAD concerns. Missing evidence is not a pass.
- **#731:** trusted Factory E2E gate bootstrap, 441 commits behind Main. Historical CI/Clippy success does not resolve workflow-definition provenance: a privileged self-hosted runner must not accept a candidate-controlled Factory workflow as trusted evidence.
- **#711:** authoritative exact-head CI selection, 446 commits behind Main. Historical CI/Clippy success does not resolve missing run-to-PR association concerns.

## Actions completed this round

1. Resolved the current Main branch SHA directly.
2. Re-fetched all six open PR metadata records, exact HEAD SHAs, Draft state, mergeability, and changed-file comparisons where GitHub could resolve refs.
3. Refreshed exact-HEAD combined statuses and PR-triggered workflow runs for all resolvable PR HEADs.
4. Inspected exact queued job details for #786 and #756; confirmed resolver SUCCESS but required Windows quality job QUEUED.
5. Refreshed formal review counts and inline review-thread resolution for all six PRs.
6. Re-read #786's candidate workflow and policy source, including the base-controlled privileged trigger and fallback identity checks.
7. Re-read #756's candidate workflow/test source and confirmed its trusted `pull_request_target` trigger, immutable event HEAD selection, path normalization, and Windows-safe URL path conversion.
8. Classified all six PRs as trust-boundary changes; no low-risk PR was eligible for merge or hold removal.

## Merge decision

No PR merged; no Draft state or merge-hold label was changed. All six PRs are non-Draft already. The blockers are substantive: exact-head required Windows CI is queued for #786/#756, #766 CI is pending, #745 evidence lookup is unavailable, #731/#711 are hundreds of commits behind Main, and all formal review inventories show zero APPROVED. #786/#756 GitHub mergeable metadata does not override those security and evidence gaps.

## Next safe execution priorities

1. Port the smallest validated #786 fallback/identity changes onto the latest Main rather than merging its 11-commit stale branch wholesale; retain fail-closed behavior for missing or ambiguous repository IDs.
2. Consolidate #756's immutable event HEAD and #786's association fallback on one current-main branch; design a trusted, exact-event backfill/recovery path without restoring an unsafe PR-number-only dispatch.
3. Add a regression for incident ownership: only update an existing marker issue created by the trusted automation identity; otherwise create a new bot-owned incident rather than modifying an unrelated issue.
4. Fix #766's run-to-PR causal association in a minimal current-Main port.
5. Rebuild the Factory trusted-workflow bootstrap so the privileged self-hosted runner executes a base-controlled workflow definition.
6. Re-query #745's ref and workflow evidence before considering any further decision.
7. Diagnose the external Vercel build-rate-limit separately; do not rerun queued Windows jobs merely to refresh timestamps.

## Evidence limits

All status data is a point-in-time snapshot. QUEUED, PENDING, and SKIPPED are not PASS. Historical success on stale HEADs is not current-Main validation. The compare 404 and empty run list for #745 are evidence gaps. No secrets, branch protection, repository settings, PR labels, or Draft states were changed.
