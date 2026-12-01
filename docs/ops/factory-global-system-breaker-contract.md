# Factory Global System Breaker Contract

## Purpose

Prevent a shared infrastructure or dependency failure from causing the local Factory queue to immediately claim unrelated work. A system-scoped failure pauses the queue as a whole; it does not consume the task's bounded task-failure budget.

## Durable state

The SQLite singleton `factory_local_system_breaker` stores:

- `failure_count`: consecutive queue-wide system failures since the last successful task completion observed at or after the active cooldown deadline.
- `cooldown_until`: a signed Unix timestamp in milliseconds, or `NULL` when no cooldown has been set. A claim is blocked while a stored deadline is greater than the queue's current clock.
- `last_error`: bounded diagnostic summary from the most recent system failure.
- `updated_at`: state update timestamp.

The row is created idempotently when the queue opens. Databases using the previous zero sentinel are upgraded in a transaction. The upgrade converts an idle zero to `NULL` and preserves recorded failure deadlines, including a deadline at the Unix epoch. Existing task, event, lease, coordinator, and publication records are not rewritten.

## State transitions

1. `fail(scope: "system")` increments both the task's diagnostic `system_failures` and the singleton global `failure_count`, but does not increment task `failures`.
2. The global cooldown uses bounded exponential backoff: `min(maxSystemRetryDelayMs, systemRetryDelayMs * 2^(failure_count - 1))`.
3. `claim()` checks the persisted deadline inside the existing SQLite `BEGIN IMMEDIATE` transaction, after lease recovery and before task selection. The same transaction also enforces the existing global single-running-task invariant. All processes sharing the database therefore serialize both the cooldown gate and task admission.
4. When the cooldown has expired, the existing single-running-task invariant admits at most one running task across all processes. That task occupies the existing worker lease; no second breaker table or separate probe lease is needed. Competing claims return `null` until the running task completes or its lease is recovered.
5. `fail(scope: "task")` does not modify the global breaker. Aggregate per-task compute budgets (including a shared multi-batch patch-generation budget exhausted before a later batch starts) are task-scoped; they describe the size or complexity of one task, not a shared dependency outage. A single Ollama request that fails or times out because the provider/service is unavailable remains system-scoped. This distinction prevents one oversized task from repeatedly pausing unrelated work.
6. A successful completion resets `failure_count`, `cooldown_until`, and `last_error` atomically only when there is no deadline or `cooldown_until <= completion time`. A task that was already running when a system failure opened an active cooldown may finish, but its success before the deadline does not prove the shared dependency has recovered and must not clear the breaker.
7. A successful completion at or after the deadline is the recovery signal and resets the breaker. A new system-scoped failure instead increments the global count and establishes the next bounded cooldown. Cooldown expiry alone does not erase failure history.
8. If the running worker crashes, the existing lease-expiry and recovery path remains authoritative; after recovery, the normal serialized claim path may admit the next task.

## Acceptance invariants

- While `cooldown_until > now()`, no queued task can be claimed by any process sharing the SQLite database.
- At or after cooldown expiry, no more than one task can be running across processes; the existing `BEGIN IMMEDIATE` transaction and single-running-task guard provide the atomic admission boundary.
- A successful completion before an active cooldown deadline cannot reset the global breaker; a successful completion at or after the deadline can reset it.
- System failures do not consume the task-level retry/quarantine budget.
- Task-scoped failures do not pause unrelated tasks.
- The deadline and failure count survive process restart.
- Existing lease ownership, fencing tokens, coordinator outbox ordering, and task quarantine semantics remain authoritative.
- CI must execute the targeted Node regression tests; a SKIPPED Windows Factory validation job is not a pass.

## Delivery boundary

- The implementation and regression coverage belong to the existing Draft PR #789 / Issue #682 line.
- This contract does not authorize a second Worker, Scheduler, SQLite state store, or Coordinator.
- Exact-head CI, real local queue/worker evidence, and independent architecture/security review remain required before acceptance.
