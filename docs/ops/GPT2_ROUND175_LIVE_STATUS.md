# GPT-2 Autonomous Inspection — Round 175

Inspection date: 2026-12-01 (Asia/Taipei)

## Main and PR inventory

Main at inspection start: `14237fd47040e6538f764e46424ade12777922be`.

Seven open PRs:
- #797 head `41a5929d9fca8b726f3bb1f4fa0ca4657b7b75a4`, base `d6eca76d436a08246b83b742ac62c722fb541fd9`, Draft, mergeable metadata true.
- #789 head `6126ac831d5a3d86db1ac9b38fbeded4ce38b478`, base `8e7537efe2c1abab177c1ae313cf6f9ae9833110`, Draft, mergeable metadata true.
- #711 head `7042a460af62518beb7b3414df00cd1841b48bce`, base `ea777132f503d0e25bdfbe5879a41600406ab578`, not Draft, mergeable false.
- #756 head `4677629960250a3b322804f80ac720ca659282ee`, base `ef9f685f9d92c8fc32abc933916284a161fc28c7`, not Draft, mergeable true.
- #745 head `a0f67b7665150cb6b8a9f860c221446aa28b4150`, base `e64cd4114906b292e623f9abd6b01292061de695`, not Draft, mergeable false.
- #766 head `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465`, base `6c295147262e7d20ce5a467671d6f5c8556dd7af`, not Draft, mergeable false.
- #731 head `f8a9e985b4b57eecea495ed21b31979e51881afd`, base `d31678b7fda978e29dd455bc4b73891d46e5a1e4`, not Draft, mergeable false.

## Exact workflow snapshot

### Main SHA `14237fd...`
- CI [46486019538]: QUEUED; metadata resolver [142085681923] SUCCESS; Windows quality gates [142085809219] QUEUED.
- Clippy [46486019517]: SUCCESS.
- Debricked [46486019556]: FAILURE.
- Push on main [46486018901]: IN_PROGRESS at inspection.
- Acceptance [46486085576]: FAILURE. Its job log explicitly evaluated PR #789 and reported `CI_NOT_SUCCESS`, `REQUIRED_JOB_NOT_SUCCESS`, missing required jobs, `APPROVAL_MISSING`, and `DRAFT_NOT_READY`.
- Factory recovery workflows: SUCCESS.

### PR exact heads
- #789 `6126ac8...`: Core CI [46486043383] QUEUED; Clippy SUCCESS; Factory Windows [46486043442] SKIPPED; Acceptance [46486034357] FAILURE; Debricked [46486024946] FAILURE; PR task [46486026259] IN_PROGRESS.
- #797 `41a5929...`: Core CI [46485820013] QUEUED; Clippy SUCCESS; Acceptance [46485819208] FAILURE; Debricked [46485813450] FAILURE; PR task [46485813361] SUCCESS.
- #711: Acceptance [46445374241] FAILURE; Debricked FAILURE; PR task SUCCESS; no current exact-head Core CI.
- #756: Acceptance [46436442483] FAILURE; Core CI [46408150489] QUEUED; Windows validation SKIPPED; Debricked FAILURE; Clippy SUCCESS.
- #745: Acceptance [46447538701] FAILURE; Debricked FAILURE; PR task SUCCESS; no current exact-head Core CI.
- #766: Acceptance [46364082018] FAILURE; Core CI [46346778008] PENDING (older attempt cancelled); Debricked FAILURE; Clippy SUCCESS.
- #731: Acceptance [46335044961] FAILURE; Core CI [46289485129] SUCCESS; Debricked FAILURE; PR task SUCCESS.

## New diagnostic finding: Acceptance gate failures are policy failures, not just pending checks

Inspected the actual job logs for:
- Main-triggered Acceptance run job [142085938403]
- PR #789 Acceptance job [142085784577]
- PR #797 Acceptance job [142085142428]

The logs show the acceptance workflow checks out trusted `main` and runs the repository's acceptance evaluator. For #789, the exact reported codes are:
`CI_NOT_SUCCESS`, `REQUIRED_JOB_NOT_SUCCESS`, `REQUIRED_JOB_MISSING` (multiple), `APPROVAL_MISSING`, `DRAFT_NOT_READY`.
For #797, the exact reported codes are:
`CI_NOT_SUCCESS`, `REQUIRED_JOB_NOT_SUCCESS`, `REQUIRED_JOB_MISSING` (multiple), `APPROVAL_MISSING`, `DRAFT_NOT_READY`.

This explains why the latest checks are red even though PR task and Clippy jobs can succeed: those are not substitutes for exact-head required CI jobs, current-head approval, and Ready-for-review state. Do not force-merge or edit the acceptance policy to silence these errors.

## Blockers and merge decision

- Debricked is still failing across Main and PR heads. Prior job logs confirmed missing/empty `DEBRICKED_TOKEN` and Unauthorized. Requires authorized maintainer secret administration; no secret was read or changed.
- Main Core CI Windows quality gates remain queued.
- #789 Windows E2E remains skipped, and its durable queue breaker is production queue state-machine behavior.
- #797 continues to modify `pull_request_target`, `id-token: write`, and self-hosted Windows candidate execution. Its trust-boundary risk requires independent runner isolation/OIDC review.
- The other five PRs concern acceptance/CI evidence and remain failed or stale.

No safe low-risk PR is present. No merge, Draft toggle, merge-hold removal, branch-protection change, secret change, or acceptance-policy bypass was performed. GitHub's `mergeable=true` field only describes merge-conflict metadata.

## Work completed this round

1. Re-read Main SHA and all seven PR records.
2. Captured exact-head workflows for all seven PRs and Main.
3. Inspected three failed Acceptance job logs and extracted the actual failure codes.
4. Distinguished policy prerequisites (required CI evidence, approval, Ready state) from non-required success signals such as Clippy or PR task.
5. Created this Round 175 operational report.

## Next actions

1. Authorized maintainer: restore valid `DEBRICKED_TOKEN`; rerun scans.
2. Wait for Main and PR Core CI Windows quality gates to reach terminal states.
3. Obtain current-head approval and mark the PR Ready only after authors complete review/readiness; do not automate these trust signals.
4. #789: validate transactional breaker behavior and Windows E2E on the exact current head.
5. #797: independently attest ephemeral runner isolation, OIDC trust restrictions and privileged service separation before any merge consideration.

**Round 175 outcome:** actual Acceptance failure codes identified for #789/#797 and Main; all seven PRs re-evaluated; no unsafe merge.
