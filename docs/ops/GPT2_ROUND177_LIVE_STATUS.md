# GPT-2 Autonomous Inspection — Round 177

Inspection date: 2026-12-01 (Asia/Taipei)

## Main and PR inventory

Main at inspection start: `b2040f9761443a42717fc732466c718faae309d4`.

Seven open PRs (unchanged heads/bases):
- #789 head `6126ac831d5a3d86db1ac9b38fbeded4ce38b478`, base `8e7537efe2c1abab177c1ae313cf6f9ae9833110`, Draft, mergeable metadata true.
- #797 head `41a5929d9fca8b726f3bb1f4fa0ca4657b7b75a4`, base `d6eca76d436a08246b83b742ac62c722fb541fd9`, Draft, mergeable metadata true.
- #711 head `7042a460af62518beb7b3414df00cd1841b48bce`, base `ea777132f503d0e25bdfbe5879a41600406ab578`, not Draft, mergeable false.
- #756 head `4677629960250a3b322804f80ac720ca659282ee`, base `ef9f685f9d92c8fc32abc933916284a161fc28c7`, not Draft, mergeable true.
- #745 head `a0f67b7665150cb6b8a9f860c221446aa28b4150`, base `e64cd4114906b292e623f9abd6b01292061de695`, not Draft, mergeable false.
- #766 head `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465`, base `6c295147262e7d20ce5a467671d6f5c8556dd7af`, not Draft, mergeable false.
- #731 head `f8a9e985b4b57eecea495ed21b31979e51881afd`, base `d31678b7fda978e29dd455bc4b73891d46e5a1e4`, not Draft, mergeable false.

## Exact workflow states

### Main SHA `b2040f9...`
- Core CI [46486638126]: QUEUED; metadata resolver [from previous Main run] SUCCESS; Windows gates not yet terminal.
- Clippy [46486638080]: SUCCESS.
- Debricked [46486638102]: FAILURE (known missing/empty `DEBRICKED_TOKEN`, Unauthorized).
- Push on main [46486637913]: IN_PROGRESS at last query.
- Acceptance [46486657243]: SUCCESS.
- Factory System Health Recovery [46486657324]: workflow SUCCESS.
- Recovery Failure Observer [46486707488]: SUCCESS.

Source Core CI run [46486638126] metadata was checked directly: event=`push`, branch=`main`, SHA=`b2040f9...`, workflow path `.github/workflows/ci.yml`. The prior Main CI run [46486336269] was CANCELLED, so don't count it as a passing CI run.

### PR exact heads
- #789 `6126ac8...`: Acceptance [46486773577] IN_PROGRESS (newest); prior Acceptance [46486545915] FAILURE; Core CI [46486043383] QUEUED; Clippy SUCCESS; Windows validation [46486043442] SKIPPED; Debricked FAILURE; PR task SUCCESS.
- #797 `41a5929...`: Acceptance [46486557019] FAILURE; Core CI [46485820013] QUEUED; Clippy SUCCESS; Debricked FAILURE; PR task SUCCESS.
- #711: Acceptance [46445374241] FAILURE; Debricked FAILURE; PR task SUCCESS; no current exact-head Core CI.
- #756: Acceptance [46436442483] FAILURE; Core CI [46408150489] QUEUED; Windows validation SKIPPED; Debricked FAILURE; Clippy SUCCESS.
- #745: Acceptance [46447538701] FAILURE; Debricked FAILURE; PR task SUCCESS; no exact-head Core CI.
- #766: Acceptance [46364082018] FAILURE; Core CI [46346778008] PENDING (older attempt cancelled); Debricked FAILURE; Clippy SUCCESS.
- #731: Acceptance [46335044961] FAILURE; Core CI [46289485129] SUCCESS; Debricked FAILURE; PR task SUCCESS.

## New diagnosis: Recovery SKIPPED is expected for Main push event

Inspected trusted workflow `.github/workflows/agent-factory-system-health.yml` and exact source run metadata.

The recovery workflow is deliberately restricted to:
- source workflow path exactly `.github/workflows/ci.yml`;
- source CI conclusion SUCCESS;
- source event exactly `pull_request`;
- same-repository trusted head;
- non-task PR branch;
- a unique open PR against `main` at the exact same SHA.

The Main Core CI run [46486638126] is an event=`push` on branch `main`, not a `pull_request` event. It therefore correctly fails the recovery eligibility condition; the dependent controller and Windows fallback are skipped. This is not a runner-allocation failure and not evidence that the Factory is broken. The Recovery workflow and observer succeeded at orchestration/evidence capture; they did not attempt state mutation. Do not weaken this guard merely to make Main push runs trigger a reset.

The earlier round's skipped steps were not proof of a failed recovery attempt; the source event was ineligible by design. This resolves the reason for that specific SKIPPED state.

## Merge decision

No safe low-risk PR is currently available. All PRs remain based on older Main commits and have failed/unfinished Acceptance or missing exact-head CI evidence. #789 has a newer Acceptance run IN_PROGRESS; do not prematurely report it as failed or successful. Its queue-wide breaker remains a production state-machine change. #797 continues to affect `pull_request_target`, `id-token: write` and self-hosted Windows candidate execution, requiring independent security evidence.

No merge, Draft toggle, merge-hold removal, branch protection change, secret change or policy bypass was performed. `mergeable=true` is only GitHub conflict metadata.

## Work completed this round

1. Re-read Main SHA and all seven PR records.
2. Queried exact-head workflow runs.
3. Checked the Main Core CI run's event metadata and confirmed it was a `push` event.
4. Inspected the trusted system-health workflow and mapped its recovery eligibility conditions.
5. Explained why controller and fallback steps were skipped: the source event was ineligible, not runner allocation failure.
6. Created this Round 177 checkpoint.

## Next actions

1. Monitor Main Core CI [46486638126] to terminal state; confirm Windows quality gates.
2. Monitor #789 Acceptance [46486773577] and exact-head CI.
3. Authorized maintainer to restore valid `DEBRICKED_TOKEN` and rerun scans.
4. For #789, complete Windows E2E and independent queue state-machine review.
5. For #797, obtain independent ephemeral-runner isolation and OIDC trust evidence.
6. Preserve the Recovery workflow's exact-head and pull_request eligibility guards.

**Round 177 outcome:** diagnosed Factory recovery SKIPPED as expected for Main push CI; Main Acceptance remains SUCCESS; all seven PRs refreshed; no unsafe merge.
