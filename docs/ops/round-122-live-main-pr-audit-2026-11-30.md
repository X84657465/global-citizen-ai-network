# Round 122 — live main / PR exact-head audit

Date: 2026-11-30 (Asia/Taipei)
Repository: `X84657465/global-citizen-ai-network`

## A. Main snapshot

- Main HEAD at inspection start: `bb8e3ace6836d01e8edd3731ad14943345e0ce92`.
- Commit: `docs(ops): record round 121 live main and PR audit`.
- Repository permissions returned by GitHub: admin/maintain/push = true.
- Main HEAD combined status: Vercel SUCCESS. This is one status context, not evidence that all Actions workflows or required jobs passed.
- The available commit-workflow-runs connector filters to pull_request-triggered runs and returns only the first page. It is not a complete main push-workflow inventory; no inference of absent workflows is made.

## B. Open PR inventory and exact-head workflow state

The live open-PR listing returned six PRs. All are OPEN and non-Draft.

| PR | Exact HEAD | Exact base | GitHub mergeable | Exact-head workflow state | Main divergence |
|---|---|---|---|---|---|
| #711 | `17137923cd59da3a841c259a90bcc811160213a1` | `ea777132f503d0e25bdfbe5879a41600406ab578` | false | Core CI run `46240216570` SUCCESS; Clippy `46240216530` SUCCESS. Latest inspected jobs include Windows quality, Supabase/RLS and Ollama/local SUCCESS. | 31 ahead / 435 behind |
| #731 | `f8a9e985b4b57eecea495ed21b31979e51881afd` | `d31678b7fda978e29dd455bc4b73891d46e5a1e4` | false | Core CI `46289485129` SUCCESS; Clippy `46289098314` SUCCESS. Windows quality, Supabase/RLS and Ollama/local jobs SUCCESS. | 10 ahead / 430 behind |
| #745 | `3e994b7873a753af5ec23730804e02a67fb54be` | `e64cd4114906b292e623f9abd6b01292061de695` | false | Latest Core CI `46317202059` PENDING; resolver job `141516719402` PENDING. Previous run `46316565968` CANCELLED; Clippy `46316565976` SUCCESS. Compare/status lookup for this head returns 404. | UNKNOWN (404) |
| #756 | `4677629960250a3b322804f80ac720ca659282ee` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | true | Core CI `46408150489` QUEUED; resolver job `141811770610` SUCCESS; Windows quality job `141811932658` QUEUED. Factory Windows E2E `46408150497` SKIPPED; Clippy `46408150501` SUCCESS. | 8 ahead / 47 behind |
| #766 | `409be9339ec01da85bdf6c6f2ca1cbaa4f8da465` | `6c295147262e7d20ce5a467671d6f5c8556dd7af` | false | Core CI `46346778008` PENDING; resolver job `141610793466` PENDING. Prior run `46346396328` CANCELLED; Clippy `46346396359` SUCCESS. | 11 ahead / 390 behind |
| #786 | `e502bc3a64c7eb727fb54048a5f10b65d32fbe48` | `ef9f685f9d92c8fc32abc933916284a161fc28c7` | true | Core CI `46405508461` QUEUED; resolver job `141802683854` SUCCESS; Windows quality job `141802831373` QUEUED. Factory Windows E2E `46405507614` SKIPPED; Clippy `46405507603` SUCCESS. | 13 ahead / 47 behind |

## C. Review threads and risk

- Formal review submissions for all six PRs remain COMMENTED only; no APPROVED submission was returned.
- #711: 3 review threads, 0 unresolved; one non-outdated finding remains represented in the thread inventory. CI passes, but this changes acceptance selection logic and is 435 commits behind current main.
- #731: 2 threads, 0 unresolved; acceptance / trusted Factory E2E policy change, 430 commits behind current main.
- #745: 6 threads, 0 unresolved; 4 threads are non-outdated. Existing findings include Factory classification and workflow execution correctness. Exact HEAD cannot be compared/status-resolved (404), and current resolver is pending.
- #756: 1 thread, 0 unresolved; non-outdated Major finding requests a Windows-safe native filesystem path in the test. Changes privileged post-merge audit identity; core Windows job is queued and Factory E2E skipped.
- #766: 3 threads, 1 unresolved, including a live Major issue: the current pull_requests association may not prove which PR actually triggered an old run when branch/SHA/base are reused. Additional concern: missing repository metadata can make boolean predicate tests fail. Exact-head resolver pending; 390 commits behind main.
- #786: 4 threads, 0 unresolved (3 outdated). The latest non-outdated Major issue says historical base proof must use issue events rather than timeline events; thread is marked resolved by CodeRabbit, but source/behavior still needs exact-head execution and independent validation. Core Windows job queued; Factory E2E skipped.
- All six PRs alter Acceptance, trusted workflow identity, Factory validation or adjacent security boundaries. They are not ordinary docs/config/low-coupling changes. GitHub mergeable=true on #756/#786 is not merge authorization.

## D. Merge and repair decision

- No PR is safe to bypass-merge in this round.
- #711/#731: CI success does not offset major base divergence, acceptance policy risk, or absent independent approval. Rebase/port only after owner review of overlapping policy changes.
- #745: recover a resolvable exact HEAD first; do not infer validation from 404 or a stale body.
- #756/#786: wait for current exact-head Windows quality jobs to reach terminal state; Factory E2E is SKIPPED and acceptance is not established. Resolve the Windows path issue on #756 and verify historical base evidence on #786.
- #766: resolve the live trigger-identity finding and obtain terminal resolver evidence; do not treat current open-PR association as proof of historical workflow trigger.
- No blind reruns, Draft changes, merge-hold removals, or branch-protection bypasses were performed.

## E. Substantive work completed

- Re-read current main, all six open PR exact heads/bases/draft/mergeability, exact-head workflow runs and job/step states.
- Compared each resolvable PR head directly with current main: #711 435 behind, #731 430 behind, #756 47 behind, #766 390 behind, #786 47 behind. #745 compare endpoint returned 404.
- Retrieved all six formal review inventories and inline review-thread states; found #766's unresolved Major finding and #756's non-outdated Windows path finding.
- Recorded this round's current evidence in this report. No CI status was promoted to success without evidence.

## F. Integrity and limitations

- PENDING, QUEUED, SKIPPED, CANCELLED, and 404 are distinct and are not treated as PASS.
- Main Vercel SUCCESS is only one combined-status context; it does not establish all required Actions jobs passed.
- Current labels were not available from the normalized open-PR listing; no claim is made that merge-hold is currently present or absent.
- The available workflow-run connector is PR-event filtered and first-page only; main push workflow inventory remains UNKNOWN.
- No PR was merged and no merge-hold label was changed.
