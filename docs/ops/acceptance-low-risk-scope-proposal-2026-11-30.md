# Proposal: Narrow Low-Risk Documentation Acceptance Class

**Status:** Proposal only — not active policy  
**Owner decision required:** repository owner / maintainers  
**Related incident:** [#811](https://github.com/X84657465/global-citizen-ai-network/issues/811)

## Problem

The current post-merge acceptance path applies the full CI-job and independent-approval requirements to every merged pull request. A narrowly scoped documentation-only change therefore cannot be represented as intentionally exempt from runtime CI or formal approval. The result is an acceptance breach even when the change does not touch executable or privileged material.

This proposal does not authorize bypassing current policy. Until the trusted policy and audit workflow are changed together, existing requirements remain in force.

## Proposed initial allowlist

Start with only additive or in-place edits to ordinary Markdown files under:

- `docs/ops/runbooks/**`
- `docs/notes/**`

The following are always out of scope, regardless of extension or directory:

- `.github/**`, workflow definitions, Actions configuration, CODEOWNERS, branch/ruleset policy
- `scripts/**`, `lib/**`, `src/**`, `tests/**`, package manifests and lockfiles
- runtime, build, deployment, infrastructure, environment, secret, permission, migration, schema, database, Factory, Runner, CI, or security configuration
- normative governance, security, acceptance, or policy documents
- symlinks, submodules, binary files, renames, copies, deletions, path changes, and any mixed-scope PR

A PR is eligible only when **every** changed file is independently verified to satisfy the allowlist. One ineligible file makes the entire PR use the normal acceptance path.

## Trusted classification requirements

The classifier must operate on GitHub's authoritative changed-file list and immutable commit objects, not PR title, labels, author text, or self-declared metadata.

1. Resolve the PR number, repository identity, base SHA, head SHA, and merge event identity from trusted GitHub event/API data.
2. Verify the candidate head is the exact head associated with the PR and that the audited merge commit contains that candidate revision according to the repository's merge strategy.
3. Enumerate all changed paths; normalize separators and reject absolute paths, traversal segments, case/Unicode ambiguities, renames, copies, symlinks, submodules, and unrecognized file modes.
4. Require a non-empty diff and require every path to match an explicit allowlist entry.
5. Fail closed on incomplete pagination, API errors, unavailable diff data, changed base/head identity, or ambiguous merge ancestry.
6. Recompute the classification during post-merge audit from immutable event/commit evidence. Never trust a pre-merge label or cached boolean alone.

## Explicit acceptance semantics

For this class only, the policy may record two explicit waivers:

- `RUNTIME_CI_WAIVED_DOCS_ONLY`: runtime build/test jobs are not required because the verified diff contains only allowlisted documentation.
- `INDEPENDENT_APPROVAL_WAIVED_DOCS_ONLY`: formal non-author approval is not required for this narrow class, subject to repository-owner authorization and any higher-level branch protection that cannot be bypassed by the workflow.

These are **waiver decisions**, not PASS results. The audit record must preserve the classifier version, allowlist version, exact PR/base/head/merge identities, complete changed-path digest, waiver reason, and decision timestamp. Existing CI evidence, if present, must still be recorded accurately.

All PRs outside this exact class retain the current requirements for exact-head CI, required jobs, security checks, and independent review. No generic "low risk" label or author assertion may weaken those requirements.

## Required regression coverage

### Positive cases

- Add or edit a Markdown runbook under `docs/ops/runbooks/**`.
- Add or edit a Markdown note under `docs/notes/**`.
- Verify the pre-merge evaluator and post-merge auditor produce the same explicit waiver decision for the same immutable change.

### Negative cases

- A mixed documentation + source/workflow/configuration change.
- Any workflow, script, test, package manifest, migration, schema, security, governance, or policy path.
- Rename, copy, delete, symlink, submodule, binary, executable mode, or unknown file mode.
- `../`, absolute paths, encoded traversal, path case/Unicode ambiguity.
- Missing/incomplete changed-file pages, API failure, mismatched PR/head/base/merge identity, or merge ancestry mismatch.
- A forged label, title, PR-body marker, or author-supplied classification claim.

Every negative case must fall back to the normal strict acceptance path or fail closed; it must never receive either waiver.

## Rollout and rollback

1. Implement the classifier as a pure, independently unit-tested module.
2. Add evaluator and audit integration tests before enabling the class.
3. Keep the feature disabled by default until owner authorization and trusted-main review.
4. Enable only the exact allowlist above; expand it only through a separately reviewed policy change.
5. Roll back by disabling the classifier branch and restoring unconditional strict acceptance. Preserve historical audit records and never rewrite prior decisions.

## Current disposition

This document is a design proposal, not an implementation, approval, or permission to merge under waived checks. Issue #811 remains the tracking record. The trusted evaluator and post-merge audit must be updated atomically and tested together before this proposal can become active.
