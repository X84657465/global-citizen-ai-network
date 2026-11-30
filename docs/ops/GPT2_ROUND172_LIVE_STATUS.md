# GPT-2 Autonomous Inspection — Round 172

Inspection date: 2026-12-01 (Asia/Taipei)

## Main snapshot

Main HEAD at inspection: `fb26e900e3766e51dca0de6f9b5b4ce9a04a29a0`.

Exact-head workflow runs queried for that SHA:

| Workflow | Run | State |
|---|---:|---|
| Core CI | [46484947715](https://github.com/X84657465/global-citizen-ai-network/actions/runs/46484947715) | QUEUED |
| Clippy | [46484947564](https://github.com/X84657465/global-citizen-ai-network/actions/runs/46484947564) | SUCCESS (Clippy analysis step SKIPPED because no Rust manifest) |
| Debricked | [46484947553](https://github.com/X84657465/global-citizen-ai-network/actions/runs/46484947553) | FAILURE |
| Push on main | [46484948070](https://github.com/X84657465/global-citizen-ai-network/actions/runs/46484948070) | IN_PROGRESS at last query |
| PR Acceptance Gate | [46484966993](https://github.com/X84657465/global-citizen-ai-network/actions/runs/46484966993) | SUCCESS |
| Agent Factory System Health Recovery | [46484966595](https://github.com/X84657465/global-citizen-ai-network/actions/runs/46484966595) | SUCCESS |
| Agent Factory Recovery Failure Observer | [46485037484](https://github.com/X84657465/global-citizen-ai-network/actions/runs/46485037484) | SUCCESS |

The Core CI run [46484947715] has metadata resolver success and Windows quality gates still queued (job [142080558525] from prior round's exact SHA context is not reused; this current run's job must be inspected after it progresses). Debricked failure is already root-caused in Round 171: the secret environment variable `DEBRICKED_TOKEN` is empty and scan returns Unauthorized. This remains a maintainer secret-configuration action.

## Open PRs — current exact heads

| PR | Head SHA | Base SHA | Draft | Mergeable metadata | Exact-head workflows |
|---|---|---|---:|---:|---|
| #797 | `4ee55f71892a2b948b940eb35691a3e02f7f43c5` | `d6eca76d436a08246b83b742ac62c722fb541fd9` | Yes | true | Core CI [46484933991] QUEUED; Clippy [46484933998] SUCCESS; Acceptance [46484929155] FAILURE; Debricked [46484921051] FAILURE; PR task [46484922784] IN_PROGRESS. |
| #789 | `0fb88a8521c2d2eaecdf45e86be989c1da8b483d` | `fbcc0a53165232c2b20e801390b8ba0455bf1b17` | Yes | true | Core CI [46484844278] QUEUED; Clippy [46484844402] SUCCESS; Factory Windows validation [46484844460] SKIPPED; Acceptance [46484840810] FAILURE; Debricked [46484834549] FAILURE; PR task [46484836560] SUCCESS. |
| #711 | `7042a460af62518beb7b3414df00cd1841b48bce` | `ea777132f503d0e25bdfbe5879a41600406ab578` | No | false | No Core CI run on current exact head; Acceptance [46445374241] FAILURE; Debricked [46445359249] FAILURE; PR task [46445362991] SUCCESS. |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | No | true | Core CI [46408150489] QUEUED; Clippy [46408150501] SUCCESS; Factory Windows validation [46408150497] SKIPPED; Acceptance [46436442483] FAILURE; Debricked [46408138521] FAILURE. |
| #745 | `a0f67b7665150cb6b8a9f860c221446aa28b4150` | `e64cd4114906b292e623f9abd6b01292061de695` | No | false | No Core CI run on current exact head; Acceptance [46447538701] FAILURE; Debricked [46447529512] FAILURE; PR task [46447532843] SUCCESS. |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | `6c295147262e7d20ce5a467671d6f5c8556dd7af` | No | false | Core CI [46346778008] PENDING (prior run [46346396328] CANCELLED); Clippy [46346396359] SUCCESS; Acceptance [46364082018] FAILURE; Debricked [46346391588] FAILURE. |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | `d31678b7fda978e29dd455bc4b73891d46e5a1e4` | No | false | Core CI [46289485129] SUCCESS; Clippy [46289098314] SUCCESS; Acceptance [46335044961] FAILURE; Debricked [46289095476] FAILURE. |

PR #789 is now based on `fbcc0a5...`, one Main documentation commit behind current Main `fb26e90...`. Other PRs have older base SHAs. GitHub `mergeable` is conflict metadata only and does not establish policy acceptance. All runs above are tied to the listed current PR head SHA; older successful runs are not substituted for current-head terminal results.

## Deep inspection: PR #789 and #797

### #789 — persistent queue-wide system breaker

Current patch changes `lib/agent-factory-local-queue.mjs`, adds a singleton durable SQLite breaker, gates claims inside `BEGIN IMMEDIATE`, changes system failure cooldown/reset behavior, and adds 345 lines of regression tests for backoff, restart and cross-process behavior. It also adds a contract document.

Exact-head Factory Windows validation is SKIPPED, not passed. Core CI is queued, and Acceptance failed. The patch's own contract says independent architecture review and exact-head tests remain outstanding. This is production queue scheduling and durable state behavior, not a documentation-only change. Keep Draft and hold.

### #797 — privileged Windows runner admission / trust-boundary change

Current patch changes:
- workflow trigger from `pull_request` to `pull_request_target`;
- grants `id-token: write`;
- runs on a self-hosted Windows runner;
- admits only PR #789 at a hard-coded exact SHA and only when `GCAN_FACTORY_WINDOWS_RUNNER_ISOLATED == 'true'`;
- first checks out trusted workflow code, then checks out the PR candidate SHA and runs candidate test/syntax steps;
- changes merge-audit workflow to `pull_request_target` and immutable closed-event HEAD;
- changes the acceptance policy and OIDC coordinator authorization tests.

The explicit isolation variable is fail-closed, and the workflow comment states it must remain false/unset until the runner is ephemeral and isolated. Nevertheless, the candidate revision is subsequently executed in a workflow context granting OIDC token issuance. Before this can be enabled or merged, independently verify the runner is genuinely ephemeral/isolated, that candidate-controlled code cannot obtain a privileged OIDC token or access privileged services, and that trust policy binds the workflow identity and candidate claims correctly. Do not set the isolation variable or enable the self-hosted run based only on the workflow's own comment or test assertions. This is a critical trust-boundary change; keep Draft and hold.

## Decisions

No PR merged and no Draft/hold state changed.

- #789: high risk — durable queue state machine; exact-head Core CI queued, Factory validation skipped, Acceptance failure.
- #797: critical risk — self-hosted runner plus `pull_request_target`, `id-token: write`, candidate execution; isolation/OIDC trust evidence not independently verified.
- #711, #756, #745, #766, #731: acceptance-policy/CI evidence changes; Acceptance failure and/or stale/conflicting base and missing current-head terminal Core CI. Not eligible for blind merge.

No low-risk PR candidate was found in the seven currently open PRs. No acceptance bypass or secret manipulation was attempted.

## Work completed this round

1. Refreshed Main SHA and all seven PR current head/base SHAs, Draft flags and mergeability metadata.
2. Queried exact-head Actions runs for all seven PRs and Main.
3. Inspected current #789 and #797 patch contents, including the Windows workflow admission and checkout sequence.
4. Inspected current queued Core CI jobs for #789 and #797: metadata resolver succeeded; Windows quality-gates jobs remain queued.
5. Confirmed #789 Windows Factory E2E is SKIPPED and not valid evidence of successful E2E.
6. Identified a specific security review requirement for #797: OIDC token issuance and candidate-code execution on a self-hosted runner.
7. Recorded the Main Debricked credential blocker already proven by job logs in Round 171.
8. Committed this documentation-only operational checkpoint; no application code, workflows, permissions, runner variables, secrets, branch protection or acceptance policy were modified.

## Next actions

1. Maintainer: repair `DEBRICKED_TOKEN` secret; rerun security scans.
2. Maintainer/security reviewer: independently validate #797's ephemeral runner isolation, OIDC audience/subject trust, candidate execution and privileged-service reachability before setting `GCAN_FACTORY_WINDOWS_RUNNER_ISOLATED=true`.
3. Wait for exact-head Core CI Windows quality gates on #789/#797 and inspect all job results.
4. Obtain independent review and targeted concurrency/restart/migration tests for #789.
5. Rebase stale PRs onto current Main only after reviewing conflicts and preserving security invariants.

**Round 172 outcome:** Main and all seven PR heads revalidated; #789 persistent queue behavior and #797 OIDC/self-hosted-runner trust boundary deeply inspected; no unsafe merge or privilege enablement; new audit checkpoint committed.
