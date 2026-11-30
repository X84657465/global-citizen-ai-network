# Factory Global System Breaker Contract

## Purpose

Prevent a shared infrastructure or dependency failure from causing the local Factory queue to immediately claim unrelated work. A system-scoped failure pauses the queue as a whole; it does not consume the task's bounded task-failure budget.

## Durable state

The SQLite singleton `factory_local_system_breaker` stores:

- `failure_count`: consecutive queue-wide system failures since the last qualifying recovery signal.
- `cooldown_until`: absolute Unix timestamp in milliseconds. A claim is blocked while this value is greater than the queue's current clock.
- `last_error`: bounded diagnostic summary from the most recent system failure.
- `updated_at`: state update timestamp.

The row is created idempotently when the queue opens. Existing task databases are upgraded additively by `CREATE TABLE IF NOT EXISTS`; existing task, event, lease, coordinator, and publication records are not rewritten.

## State transitions

1. `fail(scope: "system")` increments both the task's diagnostic `system_failures` and the singleton global `failure_count`, but does not increment task `failures`.
2. The global cooldown uses bounded exponential backoff: `min(maxSystemRetryDelayMs, systemRetryDelayMs * 2^(failure_count - 1))`.
3. `claim()` checks the persisted deadline within the existing SQLite `BEGIN IMMEDIATE` transaction, after lease recovery and before selecting any queued task. This makes the gate shared and serialized across processes using the same database.
4. `fail(scope: "task")` does not modify the global breaker.
5. A successful task completion resets the singleton breaker only when the persisted cooldown has already expired at the completion transaction's clock. A task that was already in flight when a system failure occurred may finish during the active cooldown, but that unrelated success is not proof that the shared dependency recovered and must not clear the breaker.
6. Cooldown expiry permits a new claim but does not itself erase failure history; a successful completion after expiry is the recovery signal that resets the failure count, deadline, and last error atomically with task completion.

## Acceptance invariants

- While `cooldown_until > now()`, no unrelated queued task can be claimed by any process sharing the SQLite database.
- An unrelated in-flight task completing during an active cooldown cannot bypass or clear that cooldown.
- System failures do not consume the task-level retry/quarantine budget.
- Task-scoped failures do not pause unrelated tasks.
- The deadline and failure count survive process restart.
- Existing lease ownership, fencing tokens, coordinator outbox ordering, and task quarantine semantics remain authoritative.
- CI must execute the targeted Node regression tests; a SKIPPED Windows Factory validation job is not a pass.

## Current delivery state

- Implementation and regression tests are in Draft PR #789.
- GPT-1 has not claimed local test execution or acceptance.
- GPT-3 independent architecture review and exact-head test evidence remain required before the PR can be marked ready or merged.
