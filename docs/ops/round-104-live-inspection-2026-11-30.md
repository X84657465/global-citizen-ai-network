# Round 104 — live main / PR inspection and code-level blockers

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Work completed
- Queried the open PR inventory again (6 PRs: #786, #756, #745, #766, #731, #711), re-read current PR diffs, enumerated changed files, and refreshed review submissions and inline review threads.
- Verified current main by reading commit `b2eb8f56b1b8c13965a5d251ad66829d2d0615ed` directly. Its combined status still contains Vercel FAILURE with external `build-rate-limit`; commit-workflow lookup returns 0 PR-triggered runs. Neither fact proves all main Actions jobs are green or that there are globally zero jobs.
- Refreshed the known workflow runs for the previously recorded PR SHAs. #786/#756 Core CI remain QUEUED; #766 resolver remains PENDING; #731/#711 recorded Core CI runs are SUCCESS. Important: PR search/diff APIs in this connector do not expose current `head_sha` or current PR state/draft/mergeable metadata. The refreshed diffs show changed content and #756 body contains a different historical candidate SHA than the previously recorded head. Therefore those run IDs are explicitly last-known-head evidence, not certified current-head terminal states.
- Performed a source-level cross-check of #756 and found a deterministic identity-field omission in its current diff (details below). No tests were executed against the PR branch; this is a static finding, not a claimed test failure.
- No PR was merged or made Ready. No Factory core, acceptance policy, secrets, branch protection, review state, or labels were changed.

## B. Main
- Latest verified main HEAD: `b2eb8f56b1b8c13965a5d251ad66829d2d0615ed`.
- Commit message: `docs(ops): refresh round 103 with latest main and exact PR states`.
- Combined status: Vercel FAILURE; target is external `build-rate-limit`.
- Workflow runs associated with this commit via the PR-triggered commit-run endpoint: 0 returned. This endpoint filters PR-triggered runs only; do not describe this as global 0 jobs or green CI.

## C. Current open PR inventory and source scope
| PR | Current changed paths (from PR diff) | Reviews | Current review threads | Risk / disposition |
|---|---|---:|---|---|
| #786 | main-merge-audit workflow, acceptance policy, policy and run-association tests | 12 COMMENTED / 0 APPROVED | 0 unresolved; 1 non-outdated resolved | HOLD — high-risk empty-association fallback / historical base proof |
| #756 | main-merge-audit workflow and acceptance policy tests | 5 COMMENTED / 0 APPROVED | 0 | HOLD — privileged merge audit; static identity omission found |
| #745 | main-merge-audit workflow, PR acceptance workflow, policy and tests | 11 COMMENTED / 0 APPROVED | 0 unresolved; 4 non-outdated resolved | HOLD — pull_request_target and privileged Factory evidence provenance |
| #766 | PR acceptance workflow, acceptance policy and tests | 10 COMMENTED / 0 APPROVED | 1 unresolved of 3; 2 non-outdated | HOLD — unresolved run-trigger identity proof |
| #731 | Preflight, main-merge-audit, PR acceptance workflows, policy and tests | 4 COMMENTED / 0 APPROVED | 0 unresolved; 0 non-outdated | HOLD — trusted Factory E2E acceptance boundary |
| #711 | PR acceptance workflow, policy and tests | 8 COMMENTED / 0 APPROVED | 0 unresolved; 1 non-outdated resolved | HOLD — authoritative CI run selection policy |

COMMENTED is not APPROVED. Resolved threads are not independent formal approval.

## D. New source-level finding — PR #756
Current diff constructs:
`auditedPr = { number: prNumber, head: { sha: headSha, ref: eventPr.head.ref }, base: eventPr.base }`

It then passes `auditedPr` to `matchesPullRequestRun`. The updated policy helper requires `pull.head.repo.id` and `pull.base.repo.id` for explicit associations, and requires `pull.head.repo.full_name` for its empty-association fallback. The constructed `auditedPr.head` omits `eventPr.head.repo`, so both paths lack the required head repository identity and return false. The added test fixture also constructs `eventPr.head` with only SHA/ref, so the intended success assertion appears inconsistent with the updated helper contract.

- Classification: likely functional blocker in the privileged post-merge audit.
- Evidence: current PR #756 diff, workflow construction of `auditedPr`, helper identity checks, and the new event-HEAD test fixture.
- Validation status: static source analysis only; test suite was not executed.
- Owner: PR #756 author / acceptance-workflow maintainer.
- Required repair: preserve the immutable event HEAD while also passing the event's head repository identity (and ensure base repo identity is present); update the test fixture to model actual GitHub closed-event payload; run targeted policy tests and exact-head CI. Do not weaken identity checks.

## E. Other high-risk findings
1. **#766 — unresolved trigger identity issue.** Current live CodeRabbit thread says `workflow_run.pull_requests` describes open PRs matching SHA/ref, not necessarily the PR that triggered the run. A closed PR's old run can become associated with a later PR sharing branch, SHA, and base. Current helper compares association, SHA and base, which may not prove triggering PR identity. Owner: acceptance-policy maintainer. Must supply a separately verifiable trigger identity or fail closed.
2. **#745 — privileged event and workflow provenance.** Current diff changes the merge audit to `pull_request_target`, retains `workflow_dispatch` with required `expected_head_sha`, and adds trusted Factory workflow-definition logic. This is security-sensitive. Verify checkout/ref, permissions, dispatch authorization, trusted workflow blob provenance, and immutable merge-event binding before acceptance. Resolved review threads do not equal formal approval.
3. **#786 — historical empty-association fallback.** Current diff queries issue events for `base_ref_changed` and uses candidate PR head repository/ref/time evidence. This addresses a previous timeline-event source concern, but the fallback remains a high-risk trust-boundary mechanism requiring independent adversarial review and exact-head execution.
4. **#731 — Factory E2E coverage.** Diff expands Factory path classifiers and acceptance triggers. Keep HOLD until trusted workflow provenance, path coverage, and exact-head CI are independently validated.
5. **#711 — CI selector.** Diff filters metadata-only runs and preserves incomplete real attempts for fail-closed evaluation. Current review inventory has no APPROVED; recorded prior exact-head CI success is not proof for an unexposed newer head.

## F. Last-known workflow snapshots (not certified current heads)
These runs were refreshed for the previously recorded SHAs only:

| PR | Previously recorded SHA | Last-known Core CI | Clippy | Notes |
|---|---|---|---|---|
| #786 | `2495f0eadb324028ed191fe927f3af3c672aceec` | QUEUED, run 46396576413; resolver success, Windows quality job queued | SUCCESS 46396576474 | Factory Local Loop 46396576356 SKIPPED |
| #756 | `956fac1fd68927b769df7c5a9ca931deab015d28` | QUEUED, run 46385123118; resolver success, Windows quality job queued | SUCCESS 46385123268 | Factory Local Loop 46385123231 SKIPPED; metadata-only run 46385327241 SKIPPED |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | PENDING, run 46346778008; resolver only | SUCCESS 46346396359 | Prior CI 46346396328 CANCELLED |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | SUCCESS 46289485129 | SUCCESS 46289098314 | diagnostics/persistence jobs SKIPPED |
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | SUCCESS 46240216570 | SUCCESS 46240216530 | diagnostics/persistence jobs SKIPPED |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | no exact-head run returned | no exact-head run returned | status/compare endpoint previously returned 404 |

Do not use these last-known SHAs as current-head claims. The connector did not expose current PR head SHA/draft/mergeable metadata in the latest search result, so exact current-head terminal state remains unverified this round.

## G. Round 104 disposition and next direct actions
- A. Completed: main status refresh, all six PR diff/path review, current review/thread counts, and a concrete static finding for #756.
- B. HOLD only: all six are acceptance/Factory security-policy changes; #756 has a likely functional defect; #766 has unresolved trigger-identity evidence; #745/#786 are privileged trust-boundary changes. No routine low-risk open PR was identified.
- C. Next release candidates:
  - #756: fix missing event head repository identity; run policy tests and exact-head CI.
  - #766: resolve trigger identity without relying solely on current `pull_requests` association.
  - #786: adversarially validate fallback against same-ref PR reuse, base changes, deleted forks, and ambiguous candidates.
  - #745: independently verify pull_request_target permissions and trusted Factory workflow provenance.
  - #711/#731: reassess only after refreshed exact current-head SHA, current CI terminal evidence, and formal independent review.
- Owners: acceptance-workflow maintainer for #756/#745/#786; acceptance-policy maintainer for #711/#766; Factory policy owner for #731; GPT-3 independent reviewer for final security review; Vercel administrator for external build-rate-limit.
- No merge, Draft/Ready transition, label removal, or approval was performed. This is a targeted high-risk hold, not a global all-checks-green requirement.
