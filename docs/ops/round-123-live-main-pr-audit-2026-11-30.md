# Round 123 — live main / PR delta audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main

- Current main HEAD at start of this round: `ea3e71609031e42840608a52604ca1444f80950a`.
- Commit: `docs(ops): record round 122 live exact-head PR audit`.
- Main HEAD has one Vercel combined-status context in prior/current available evidence; do not infer complete GitHub Actions health from that single context.
- This round's audit report is committed directly to main as an operations artifact, not as an application-code change.

## B. Current open PR inventory

The live open-PR query returned six entries, all OPEN and non-Draft:

| PR | Current head | Current base | Mergeable |
|---|---|---|---|
| #786 | `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7` | `bb8e3ace6836d01e8edd3731ad14943345e0ce92` | true |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | `6c295147262e7d20ce5a467671d6f5c8556dd7af` | false |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | true |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | `e64cd4114906b292e623f9abd6b01292061de695` | false |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | `d31678b7fda978e29dd455bc4b73891d46e5a1e4` | false |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | `ea777132f503d0e25bdfbe5879a41600406ab578` | false |

#786 is the only PR with a changed head since Round 122. It has been refreshed onto base SHA `bb8e3ace...`, which was the main HEAD at the time it was based. It is still 1 commit behind current main `ea3e716...` (the report-only commit).

## C. #786 exact-head delta

Current head: `bc5e84f40849a3e4d5d32e02e684bd08faa1d1d7`.

Changed files:
- `.github/workflows/main-merge-audit.yml`
- `scripts/pr-acceptance-policy.cjs`
- `tests/pr-acceptance-policy.test.mjs`
- `tests/main-merge-audit.test.mjs`

This is a privileged Acceptance / merge-audit policy change, not a low-risk change. Review of the current diff shows:
- workflow uses `pull_request_target` and checks out trusted `github.sha`;
- merged event HEAD is taken from the immutable closed-event payload;
- empty PR association fallback requires repository identity, unique head/ref candidates, and historical base evidence;
- historical base evidence is obtained using `github.rest.issues.listEvents`, not timeline events;
- tests add coverage for immutable merge-event identity, fallback uniqueness, cross-repository identity, and historical base changes.

Latest exact-head workflow results returned:
- CI run `46415073389`: QUEUED.
  - Resolver job `141835581382`: COMPLETED / SUCCESS; all substantive steps SUCCESS, failure-evidence upload SKIPPED as expected.
  - Windows quality job `141835725772`: QUEUED; no conclusion yet.
- Factory Windows validation run `46415073341`: COMPLETED / SKIPPED.
- Rust Clippy run `46415073297`: COMPLETED / SUCCESS.
- Combined status: Vercel SUCCESS (only reported status context).

The current non-outdated review thread on `.github/workflows/main-merge-audit.yml` had requested issue-events rather than timeline evidence. The current diff uses `github.rest.issues.listEvents`, so the source-level change appears to address that specific finding; however the exact-head Windows job remains QUEUED, Factory E2E is SKIPPED, and the formal review inventory contains COMMENTED submissions only, no APPROVED review. Do not merge on source inspection alone.

## D. Other PRs

No new head SHA was returned for #711, #731, #745, #756, or #766 in the live PR listing. Their previous exact-head evidence remains:
- #711/#731: CI and Clippy success on their old heads, but acceptance-policy changes and extreme main divergence; no merge.
- #745: resolver PENDING and compare/status 404 on its recorded head; recover exact head before relying on status.
- #756: privileged merge-audit identity change; Windows quality QUEUED and Factory E2E SKIPPED on its recorded head.
- #766: privileged workflow identity fallback; resolver PENDING and one unresolved Major review finding on its recorded head.

Their current workflow runs were not independently re-fetched in this round. Treat the above as last-known evidence, not a fresh terminal state. Current labels were not surfaced by the normalized PR listing.

## E. Merge decision

- No PR was merged.
- #786 is mergeable according to GitHub metadata, but this is not a merge authorization: it changes the trusted Acceptance boundary, Windows quality is QUEUED, Factory validation is SKIPPED, and independent approval is absent.
- #756 also reports mergeable=true but remains a privileged audit change with incomplete validation.
- No low-risk docs-only/config-only PR exists in the six-entry open inventory.
- No Draft/merge-hold/branch-protection changes were made.

## F. Work completed and next action

Completed:
1. Re-read main and all six live open PR heads/bases/draft/mergeability.
2. Identified #786's new head and verified its exact-head workflow runs and job-level terminal states.
3. Inspected #786's complete diff and current review-thread evidence for the previously reported historical-base finding.
4. Recorded this delta report on main.

Next:
1. Let #786 Windows quality job `141835725772` reach a terminal state; do not blind-rerun while queued.
2. Have an independent reviewer validate the fallback historical identity proof and tests.
3. Re-fetch #756/#766 exact-head statuses after their queued/pending work changes.
4. Recover #745's 404 head identity before further assessment.

## G. Integrity and limitations

- QUEUED, PENDING, SKIPPED, CANCELLED and SUCCESS remain distinct.
- Main workflow inventory is not fully exposed by the available PR-event-filtered workflow-run connector.
- This round did not re-fetch workflow runs for the five unchanged PR heads; those are explicitly marked last-known, not fresh.
- No PR was merged, and no acceptance/security guard was weakened.
