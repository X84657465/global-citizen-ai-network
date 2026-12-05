import { validateFactoryState } from "./agent-factory-state-machine.mjs";

const TASK_FIELDS = Object.freeze([
  "status", "attempts", "failures", "candidate_failures", "quarantined",
  "next_attempt_at", "last_success_at", "lease_id", "workflow_run_id",
  "run_attempt", "base_sha", "head_sha", "pull_request_number",
  "ci_run_id", "ci_run_attempt", "candidate_status", "candidate_created_at",
  "candidate_started_at", "candidate_dispatch_retry_at", "candidate_failed_at",
]);

/**
 * Build a deterministic, allow-listed operator projection from a validated
 * durable Factory state snapshot. This function is pure and never mutates state.
 * It deliberately omits raw error summaries, candidate patches, event keys,
 * lease-owner details, and recovery evidence payloads.
 */
export function projectFactoryTaskRecords(state) {
  validateFactoryState(state);
  const tasks = Object.entries(state.tasks)
    .map(([issueNumber, task]) => {
      const record = { issue_number: Number(issueNumber) };
      for (const field of TASK_FIELDS) {
        if (task[field] !== undefined) record[field] = task[field];
      }
      if (task.last_error) record.last_error_code = task.last_error.code;
      return Object.freeze(record);
    })
    .sort((a, b) => a.issue_number - b.issue_number);

  return Object.freeze({
    projection_schema_version: 1,
    state_schema_version: state.schema_version,
    state_version: state.state_version,
    updated_at: state.updated_at,
    active_task: state.active_task ? Object.freeze({
      issue_number: state.active_task.issue_number,
      state: state.active_task.state,
      attempt: state.active_task.attempt,
      workflow_run_id: state.active_task.workflow_run_id,
      run_attempt: state.active_task.run_attempt,
      base_sha: state.active_task.base_sha,
      lease_expires_at: state.active_task.lease_expires_at,
    }) : null,
    system: Object.freeze({
      consecutive_failures: state.system.consecutive_failures,
      cooldown_until: state.system.cooldown_until,
      last_error_code: state.system.last_error_code,
      last_failure_at: state.system.last_failure_at,
      last_success_at: state.system.last_success_at,
    }),
    task_count: tasks.length,
    tasks: Object.freeze(tasks),
  });
}
