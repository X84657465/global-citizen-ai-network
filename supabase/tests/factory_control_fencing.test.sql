begin;
select plan(41);

create temporary table factory_publication_transition_fixture (
  regression_to_failed_rejected boolean,
  identity_replacement_rejected boolean,
  same_state_replay_accepted boolean,
  published_to_reconciled_accepted boolean,
  reconciled_regression_rejected boolean,
  branch_checkpoint_accepted boolean,
  branch_commit_replacement_rejected boolean,
  complete_identity_persisted boolean
) on commit drop;

create temporary table factory_publication_null_fixture (
  null_scope_rejected boolean,
  null_owner_rejected boolean,
  null_request_rejected boolean,
  null_token_rejected boolean,
  null_fence_rejected boolean,
  null_idempotency_rejected boolean,
  unchanged boolean
) on commit drop;

create temporary table factory_fencing_fixture (
  initial_token uuid, initial_fence bigint, competitor_denied boolean,
  initial_state_version bigint, takeover_token uuid, takeover_fence bigint,
  stale_assert_rejected boolean, stale_write_rejected boolean,
  takeover_state_version bigint, publication_reserved boolean,
  publication_recorded boolean, released boolean
) on commit drop;

create temporary table factory_state_replay_fixture (
  expired_replay_rejected boolean,
  stale_replay_rejected boolean,
  missing_token_rejected boolean,
  takeover_replay_accepted boolean,
  changed_payload_rejected boolean,
  original_and_latest_preserved boolean
) on commit drop;

create temporary table factory_outbox_order_fixture (
  delayed_recorded boolean,
  newer_projection_preserved boolean,
  next_version_monotonic boolean,
  current_terminal_projected boolean,
  delayed_replay_unchanged boolean,
  changed_identity_rejected boolean,
  non_running_predecessor_rejected boolean,
  other_scope_rejected boolean
) on commit drop;

create temporary table factory_start_recovery_fixture (
  current_start_projected boolean,
  obsolete_start_history_only boolean,
  obsolete_replay_unchanged boolean,
  obsolete_terminal_history_only boolean,
  invalid_started_fences_rejected boolean
) on commit drop;

do $test$
declare
  v_initial record;
  v_competitor record;
  v_state record;
  v_takeover record;
  v_publication record;
  v_stale_assert boolean;
  v_stale_write boolean;
  v_recorded boolean;
  v_released boolean;
  v_regression_to_failed_rejected boolean := false;
  v_identity_replacement_rejected boolean := false;
  v_same_state_replay_accepted boolean := false;
  v_published_to_reconciled_accepted boolean := false;
  v_reconciled_regression_rejected boolean := false;
  v_branch_checkpoint_accepted boolean := false;
  v_branch_commit_replacement_rejected boolean := false;
  v_complete_identity_persisted boolean := false;
  v_expired_replay_rejected boolean := false;
  v_stale_replay_rejected boolean := false;
  v_missing_token_rejected boolean := false;
  v_takeover_replay_accepted boolean;
  v_changed_payload_rejected boolean := false;
  v_original_and_latest_preserved boolean;
  v_initial_event_snapshot jsonb;
  v_latest_state_snapshot jsonb;
  v_event_id uuid := 'd1000000-0000-4000-8000-000000000001';
  v_request_a uuid := 'd2000000-0000-4000-8000-000000000001';
  v_request_b uuid := 'd2000000-0000-4000-8000-000000000002';
  v_token_a uuid;
  v_token_b uuid;
  v_fence_a bigint;
  v_fence_b bigint;
  v_version_a bigint;
  v_version_b bigint;
  v_error text;
begin
  select * into v_initial from public.factory_acquire_lease(
    'test/repo/factory-worker', 'worker-a', v_request_a, 60000
  );
  if not v_initial.acquired or v_initial.fencing_token <> 1 or v_initial.lease_token is null then
    raise exception 'initial lease acquisition failed';
  end if;
  v_token_a := v_initial.lease_token;
  v_fence_a := v_initial.fencing_token;

  select * into v_competitor from public.factory_acquire_lease(
    'test/repo/factory-worker', 'worker-b', v_request_b, 60000
  );
  if v_competitor.acquired or v_competitor.reason <> 'lease_held' then
    raise exception 'active lease was not exclusive';
  end if;

  if not public.factory_assert_lease('test/repo/factory-worker','worker-a',v_request_a,v_token_a,v_fence_a) then
    raise exception 'current lease assertion failed';
  end if;

  select * into v_state from public.factory_persist_task_state(
    'test/repo/factory-worker','worker-a',v_request_a,v_token_a,v_fence_a,
    v_event_id,'{"stage":"intake","status":"queued"}'::jsonb
  );
  if not v_state.persisted or v_state.version <> 1 or v_state.replayed then
    raise exception 'initial durable state write failed';
  end if;
  v_version_a := v_state.version;
  select to_jsonb(e) into v_initial_event_snapshot
    from factory_control.task_state_events e
    where e.scope_key = 'test/repo/factory-worker' and e.event_id = v_event_id;

  update factory_control.leases
  set expires_at = clock_timestamp() - interval '1 second'
  where scope_key = 'test/repo/factory-worker';

  begin
    perform * from public.factory_persist_task_state(
      'test/repo/factory-worker','worker-a',v_request_a,v_token_a,v_fence_a,
      v_event_id,'{"stage":"intake","status":"queued"}'::jsonb
    );
  exception when sqlstate '55000' then
    v_expired_replay_rejected := true;
  end;

  select * into v_takeover from public.factory_acquire_lease(
    'test/repo/factory-worker', 'worker-b', v_request_b, 60000
  );
  if not v_takeover.acquired or v_takeover.fencing_token <> v_fence_a + 1 then
    raise exception 'expired lease takeover did not advance the fencing token';
  end if;
  v_token_b := v_takeover.lease_token;
  v_fence_b := v_takeover.fencing_token;

  v_stale_assert := not public.factory_assert_lease(
    'test/repo/factory-worker','worker-a',v_request_a,v_token_a,v_fence_a
  );

  begin
    perform * from public.factory_persist_task_state(
      'test/repo/factory-worker','worker-a',v_request_a,v_token_a,v_fence_a,
      'd1000000-0000-4000-8000-000000000002','{"stage":"stale","status":"must_reject"}'::jsonb
    );
  exception when sqlstate '55000' then
    v_stale_write := true;
  end;
  if not coalesce(v_stale_write,false) then
    raise exception 'stale fencing token was allowed to write task state';
  end if;

  select * into v_state from public.factory_persist_task_state(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    'd1000000-0000-4000-8000-000000000003','{"stage":"recovered","status":"running"}'::jsonb
  );
  if not v_state.persisted or v_state.version <> 2 then
    raise exception 'new fencing generation could not persist state';
  end if;
  v_version_b := v_state.version;

  select to_jsonb(s) into v_latest_state_snapshot
    from factory_control.task_state s
    where s.scope_key = 'test/repo/factory-worker';

  begin
    perform * from public.factory_persist_task_state(
      'test/repo/factory-worker','worker-a',v_request_a,v_token_a,v_fence_a,
      v_event_id,'{"stage":"intake","status":"queued"}'::jsonb
    );
  exception when sqlstate '55000' then
    v_stale_replay_rejected := true;
  end;
  begin
    perform * from public.factory_persist_task_state(
      'test/repo/factory-worker','worker-b',v_request_b,null,v_fence_b,
      v_event_id,'{"stage":"intake","status":"queued"}'::jsonb
    );
  exception when sqlstate '55000' then
    v_missing_token_rejected := true;
  end;

  select * into v_state from public.factory_persist_task_state(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    v_event_id,'{"status":"queued","stage":"intake"}'::jsonb
  );
  v_takeover_replay_accepted := v_state.persisted and v_state.replayed and v_state.version = v_version_a;
  begin
    perform * from public.factory_persist_task_state(
      'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
      v_event_id,'{"stage":"intake","status":"changed"}'::jsonb
    );
  exception when sqlstate '23505' then
    v_changed_payload_rejected := true;
  end;

  v_original_and_latest_preserved :=
    v_initial_event_snapshot = (
      select to_jsonb(e) from factory_control.task_state_events e
      where e.scope_key = 'test/repo/factory-worker' and e.event_id = v_event_id
    ) and v_latest_state_snapshot = (
      select to_jsonb(s) from factory_control.task_state s
      where s.scope_key = 'test/repo/factory-worker'
    ) and (
      select count(*) = 2 from factory_control.task_state_events e
      where e.scope_key = 'test/repo/factory-worker'
    );
  insert into factory_state_replay_fixture values (
    v_expired_replay_rejected, v_stale_replay_rejected, v_missing_token_rejected,
    v_takeover_replay_accepted, v_changed_payload_rejected, v_original_and_latest_preserved
  );

  select * into v_publication from public.factory_reserve_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('a',64),repeat('b',64),'{"branch":"factory/local-task/test"}'::jsonb
  );
  if not v_publication.reserved or v_publication.status <> 'reserved' then
    raise exception 'publication intent reservation failed';
  end if;

  v_branch_checkpoint_accepted := public.factory_record_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('a',64),'branch_created','factory/local-task/test',null,repeat('c',40),null
  );
  if not v_branch_checkpoint_accepted then raise exception 'branch checkpoint was not persisted'; end if;

  select * into v_publication from public.factory_reserve_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('a',64),repeat('b',64),'{"branch":"factory/local-task/test"}'::jsonb
  );
  if not v_publication.reserved or not v_publication.replayed
     or v_publication.status <> 'branch_created'
     or v_publication.branch_name <> 'factory/local-task/test'
     or v_publication.commit_sha <> repeat('c',40) then
    raise exception 'publication replay did not return the immutable branch checkpoint identity';
  end if;

  begin
    perform public.factory_record_publication(
      'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
      repeat('a',64),'branch_created','factory/local-task/test',null,repeat('d',40),null
    );
  exception when sqlstate '55000' then
    v_branch_commit_replacement_rejected := true;
  end;

  v_recorded := public.factory_record_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('a',64),'published','factory/local-task/test',683,repeat('c',40),
    'https://github.com/X84657465/global-citizen-ai-network/pull/683'
  );
  if not v_recorded then raise exception 'publication result was not persisted'; end if;

  select commit_sha = repeat('c',40) and
         pull_request_url = 'https://github.com/X84657465/global-citizen-ai-network/pull/683'
    into v_complete_identity_persisted
  from factory_control.publication_intents
  where scope_key = 'test/repo/factory-worker' and idempotency_key = repeat('a',64);

  begin
    perform public.factory_record_publication(
      'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
      repeat('a',64),'failed'
    );
  exception when sqlstate '55000' then
    v_regression_to_failed_rejected := true;
  end;

  begin
    perform public.factory_record_publication(
      'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
      repeat('a',64),'published','factory/local-task/replaced',683,repeat('c',40),
      'https://github.com/X84657465/global-citizen-ai-network/pull/683'
    );
  exception when sqlstate '55000' then
    v_identity_replacement_rejected := true;
  end;

  v_same_state_replay_accepted := public.factory_record_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('a',64),'published','factory/local-task/test',683,repeat('c',40),
    'https://github.com/X84657465/global-citizen-ai-network/pull/683'
  );

  v_published_to_reconciled_accepted := public.factory_record_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('a',64),'reconciled','factory/local-task/test',683,repeat('c',40),
    'https://github.com/X84657465/global-citizen-ai-network/pull/683'
  );

  begin
    perform public.factory_record_publication(
      'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
      repeat('a',64),'published','factory/local-task/test',683,repeat('c',40),
      'https://github.com/X84657465/global-citizen-ai-network/pull/683'
    );
  exception when sqlstate '55000' then
    v_reconciled_regression_rejected := true;
  end;

  insert into factory_publication_transition_fixture values (
    v_regression_to_failed_rejected, v_identity_replacement_rejected,
    v_same_state_replay_accepted, v_published_to_reconciled_accepted,
    v_reconciled_regression_rejected, v_branch_checkpoint_accepted,
    v_branch_commit_replacement_rejected, v_complete_identity_persisted
  );

  -- A branch checkpoint survives a failed publication and a lost acknowledgement.
  select * into v_publication from public.factory_reserve_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('e',64),repeat('f',64),'{"branch":"factory/local-task/failed-replay"}'::jsonb
  );
  if not v_publication.reserved then raise exception 'failure replay intent not reserved'; end if;
  if not public.factory_record_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('e',64),'branch_created','factory/local-task/failed-replay',null,repeat('c',40),null
  ) then raise exception 'failure replay branch not recorded'; end if;
  if not public.factory_record_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('e',64),'failed'
  ) then raise exception 'failure transition not recorded'; end if;
  if not public.factory_record_publication(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
    repeat('e',64),'failed'
  ) then raise exception 'identical failure replay rejected'; end if;
  if not exists (
    select 1 from factory_control.publication_intents
    where scope_key = 'test/repo/factory-worker' and idempotency_key = repeat('e',64)
      and status = 'failed' and branch_name = 'factory/local-task/failed-replay'
      and commit_sha = repeat('c',40) and pull_request_number is null and pull_request_url is null
  ) then raise exception 'failure replay changed immutable identity'; end if;
  begin
    perform public.factory_record_publication(
      'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b,
      repeat('e',64),'failed','factory/local-task/replaced',null,repeat('d',40),null
    );
    raise exception 'conflicting failure replay unexpectedly accepted';
  exception when sqlstate '55000' then null;
  end;

  v_released := public.factory_release_lease(
    'test/repo/factory-worker','worker-b',v_request_b,v_token_b,v_fence_b
  );
  if not v_released then raise exception 'current lease release failed'; end if;

  insert into factory_fencing_fixture values (
    v_token_a,v_fence_a,not v_competitor.acquired,v_version_a,v_token_b,v_fence_b,
    v_stale_assert,v_stale_write,v_version_b,v_publication.reserved,v_recorded,v_released
  );
end;
$test$;

do $test$
declare
  v_scope text := 'test/repo/factory-outbox';
  v_other_scope text := 'test/repo/factory-outbox-alternate';
  v_request uuid := gen_random_uuid();
  v_running_a uuid := gen_random_uuid();
  v_running_b uuid := gen_random_uuid();
  v_finished_a uuid := gen_random_uuid();
  v_finished_b uuid := gen_random_uuid();
  v_active_a jsonb := '{"task_id":"task-a","attempts":1,"worker_id":"worker-a","status":"running"}';
  v_active_b jsonb := '{"task_id":"task-b","attempts":1,"worker_id":"worker-b","status":"running"}';
  v_terminal_a jsonb;
  v_terminal_b jsonb;
  v_lease record;
  v_other_lease record;
  v_state record;
  v_projection record;
  v_delayed_recorded boolean;
  v_newer_projection_preserved boolean;
  v_next_version_monotonic boolean;
  v_current_terminal_projected boolean;
  v_delayed_replay_unchanged boolean;
  v_changed_identity_rejected boolean := false;
  v_non_running_predecessor_rejected boolean := false;
  v_other_scope_rejected boolean := false;
begin
  select * into v_lease from public.factory_acquire_lease(v_scope, 'worker-a', v_request, 60000);
  perform * from public.factory_persist_task_state(
    v_scope, 'worker-a', v_request, v_lease.lease_token, v_lease.fencing_token, v_running_a, v_active_a
  );
  perform * from public.factory_persist_task_state(
    v_scope, 'worker-a', v_request, v_lease.lease_token, v_lease.fencing_token, v_running_b, v_active_b
  );

  v_terminal_a := v_active_a || jsonb_build_object('status', 'failed', 'predecessor_event_id', v_running_a);
  v_terminal_b := v_active_b || jsonb_build_object('status', 'succeeded', 'predecessor_event_id', v_running_b);
  select * into v_state from public.factory_persist_task_state(
    v_scope, 'worker-a', v_request, v_lease.lease_token, v_lease.fencing_token, v_finished_a, v_terminal_a
  );
  select * into v_projection from factory_control.task_state where scope_key = v_scope;
  v_delayed_recorded := v_state.persisted and not v_state.replayed and v_state.version = 3 and exists (
    select 1 from factory_control.task_state_events e
    where e.scope_key = v_scope and e.event_id = v_finished_a and e.state = v_terminal_a
  );
  v_newer_projection_preserved := v_projection.last_event_id = v_running_b and v_projection.version = 2;

  select * into v_state from public.factory_persist_task_state(
    v_scope, 'worker-a', v_request, v_lease.lease_token, v_lease.fencing_token, v_finished_b, v_terminal_b
  );
  v_next_version_monotonic := v_state.persisted and v_state.version = 4;
  select * into v_projection from factory_control.task_state where scope_key = v_scope;
  v_current_terminal_projected := v_projection.last_event_id = v_finished_b and v_projection.state = v_terminal_b;

  select * into v_state from public.factory_persist_task_state(
    v_scope, 'worker-a', v_request, v_lease.lease_token, v_lease.fencing_token, v_finished_a, v_terminal_a
  );
  select * into v_projection from factory_control.task_state where scope_key = v_scope;
  v_delayed_replay_unchanged := v_state.replayed and v_state.version = 3
    and v_projection.last_event_id = v_finished_b and v_projection.version = 4;

  begin
    perform * from public.factory_persist_task_state(
      v_scope, 'worker-a', v_request, v_lease.lease_token, v_lease.fencing_token, gen_random_uuid(),
      v_terminal_a || '{"attempts":2}'::jsonb
    );
  exception when sqlstate '22023' then
    v_changed_identity_rejected := true;
  end;
  begin
    perform * from public.factory_persist_task_state(
      v_scope, 'worker-a', v_request, v_lease.lease_token, v_lease.fencing_token, gen_random_uuid(),
      v_terminal_a || jsonb_build_object('predecessor_event_id', v_finished_a)
    );
  exception when sqlstate '22023' then
    v_non_running_predecessor_rejected := true;
  end;
  select * into v_other_lease from public.factory_acquire_lease(v_other_scope, 'worker-a', v_request, 60000);
  begin
    perform * from public.factory_persist_task_state(
      v_other_scope, 'worker-a', v_request, v_other_lease.lease_token, v_other_lease.fencing_token, gen_random_uuid(),
      v_terminal_a
    );
  exception when sqlstate '22023' then
    v_other_scope_rejected := true;
  end;

  insert into factory_outbox_order_fixture values (
    v_delayed_recorded, v_newer_projection_preserved, v_next_version_monotonic,
    v_current_terminal_projected, v_delayed_replay_unchanged, v_changed_identity_rejected,
    v_non_running_predecessor_rejected, v_other_scope_rejected
  );
end;
$test$;

do $test$
declare
  v_scope text := 'test/repo/factory-start-recovery';
  v_previous_request uuid := gen_random_uuid();
  v_request uuid := gen_random_uuid();
  v_current_event uuid := gen_random_uuid();
  v_obsolete_event uuid := gen_random_uuid();
  v_expiry_event uuid := gen_random_uuid();
  v_current_start jsonb;
  v_obsolete_start jsonb;
  v_invalid_start jsonb;
  v_expiry jsonb;
  v_previous record;
  v_lease record;
  v_state record;
  v_projection jsonb;
  v_current_start_projected boolean;
  v_obsolete_start_history_only boolean;
  v_obsolete_replay_unchanged boolean;
  v_obsolete_terminal_history_only boolean;
  v_rejected integer := 0;
begin
  select * into v_previous from public.factory_acquire_lease(v_scope, 'worker-a', v_previous_request, 60000);
  update factory_control.leases set expires_at = clock_timestamp() - interval '1 second'
    where scope_key = v_scope;
  select * into v_lease from public.factory_acquire_lease(v_scope, 'worker-b', v_request, 60000);

  v_current_start := jsonb_build_object(
    'task_id', 'task-new', 'attempts', 1, 'worker_id', 'worker-b',
    'status', 'running', 'started_fencing_token', v_lease.fencing_token
  );
  select * into v_state from public.factory_persist_task_state(
    v_scope, 'worker-b', v_request, v_lease.lease_token, v_lease.fencing_token, v_current_event, v_current_start
  );
  select to_jsonb(s) into v_projection from factory_control.task_state s where s.scope_key = v_scope;
  v_current_start_projected := v_state.persisted and v_state.version = 1
    and (v_projection ->> 'last_event_id')::uuid = v_current_event;

  v_obsolete_start := jsonb_build_object(
    'task_id', 'task-old', 'attempts', 1, 'worker_id', 'worker-a',
    'status', 'running', 'started_fencing_token', v_previous.fencing_token
  );
  select * into v_state from public.factory_persist_task_state(
    v_scope, 'worker-b', v_request, v_lease.lease_token, v_lease.fencing_token, v_obsolete_event, v_obsolete_start
  );
  v_obsolete_start_history_only := v_state.persisted and not v_state.replayed and v_state.version = 2
    and exists (
      select 1 from factory_control.task_state_events e
      where e.scope_key = v_scope and e.event_id = v_obsolete_event and e.state = v_obsolete_start
    )
    and v_projection = (select to_jsonb(s) from factory_control.task_state s where s.scope_key = v_scope);

  select * into v_state from public.factory_persist_task_state(
    v_scope, 'worker-b', v_request, v_lease.lease_token, v_lease.fencing_token, v_obsolete_event, v_obsolete_start
  );
  v_obsolete_replay_unchanged := v_state.replayed and v_state.version = 2
    and v_projection = (select to_jsonb(s) from factory_control.task_state s where s.scope_key = v_scope);

  v_expiry := (v_obsolete_start - 'started_fencing_token')
    || jsonb_build_object('status', 'failed', 'predecessor_event_id', v_obsolete_event);
  select * into v_state from public.factory_persist_task_state(
    v_scope, 'worker-b', v_request, v_lease.lease_token, v_lease.fencing_token, v_expiry_event, v_expiry
  );
  v_obsolete_terminal_history_only := v_state.persisted and not v_state.replayed and v_state.version = 3
    and v_projection = (select to_jsonb(s) from factory_control.task_state s where s.scope_key = v_scope);

  for v_invalid_start in select value from jsonb_array_elements(jsonb_build_array(
    v_current_start || '{"started_fencing_token":0}',
    v_current_start || '{"started_fencing_token":1.5}',
    v_current_start || '{"started_fencing_token":"1"}',
    v_current_start || jsonb_build_object('started_fencing_token', v_lease.fencing_token + 1),
    v_current_start || '{"status":"failed"}'
  )) loop
    begin
      perform * from public.factory_persist_task_state(
        v_scope, 'worker-b', v_request, v_lease.lease_token, v_lease.fencing_token,
        gen_random_uuid(), v_invalid_start
      );
    exception when sqlstate '22023' then
      v_rejected := v_rejected + 1;
    end;
  end loop;

  insert into factory_start_recovery_fixture values (
    v_current_start_projected, v_obsolete_start_history_only, v_obsolete_replay_unchanged,
    v_obsolete_terminal_history_only, v_rejected = 5 and (
      select count(*) = 3 from factory_control.task_state_events e where e.scope_key = v_scope
    )
  );
end;
$test$;

do $test$
declare
  v_scope text := 'test/repo/factory-publication-null';
  v_owner text := 'worker-null';
  v_request uuid := gen_random_uuid();
  v_lease record;
  v_null_scope_rejected boolean := false;
  v_null_owner_rejected boolean := false;
  v_null_request_rejected boolean := false;
  v_null_token_rejected boolean := false;
  v_null_fence_rejected boolean := false;
  v_null_idempotency_rejected boolean := false;
  v_unchanged boolean := false;
begin
  select * into v_lease from public.factory_acquire_lease(v_scope, v_owner, v_request, 60000);
  perform * from public.factory_reserve_publication(
    v_scope, v_owner, v_request, v_lease.lease_token, v_lease.fencing_token,
    repeat('1',64), repeat('2',64), '{"branch":"factory/local-task/null-fence"}'::jsonb
  );

  begin
    perform public.factory_record_publication(
      null, v_owner, v_request, v_lease.lease_token, v_lease.fencing_token,
      repeat('1',64), 'branch_created', 'factory/local-task/null-fence', null, repeat('c',40), null
    );
  exception when sqlstate '22023' then
    v_null_scope_rejected := true;
  end;

  begin
    perform public.factory_record_publication(
      v_scope, null, v_request, v_lease.lease_token, v_lease.fencing_token,
      repeat('1',64), 'branch_created', 'factory/local-task/null-fence', null, repeat('c',40), null
    );
  exception when sqlstate '22023' then
    v_null_owner_rejected := true;
  end;

  begin
    perform public.factory_record_publication(
      v_scope, v_owner, null, v_lease.lease_token, v_lease.fencing_token,
      repeat('1',64), 'branch_created', 'factory/local-task/null-fence', null, repeat('c',40), null
    );
  exception when sqlstate '22023' then
    v_null_request_rejected := true;
  end;

  begin
    perform public.factory_record_publication(
      v_scope, v_owner, v_request, null, v_lease.fencing_token,
      repeat('1',64), 'branch_created', 'factory/local-task/null-fence', null, repeat('c',40), null
    );
  exception when sqlstate '22023' then
    v_null_token_rejected := true;
  end;

  begin
    perform public.factory_record_publication(
      v_scope, v_owner, v_request, v_lease.lease_token, null,
      repeat('1',64), 'branch_created', 'factory/local-task/null-fence', null, repeat('c',40), null
    );
  exception when sqlstate '22023' then
    v_null_fence_rejected := true;
  end;

  begin
    perform public.factory_record_publication(
      v_scope, v_owner, v_request, v_lease.lease_token, v_lease.fencing_token,
      null, 'branch_created', 'factory/local-task/null-fence', null, repeat('c',40), null
    );
  exception when sqlstate '22023' then
    v_null_idempotency_rejected := true;
  end;

  select status = 'reserved' and branch_name is null and commit_sha is null
     and pull_request_number is null and pull_request_url is null
    into v_unchanged
  from factory_control.publication_intents
  where scope_key = v_scope and idempotency_key = repeat('1',64);

  insert into factory_publication_null_fixture values (
    v_null_scope_rejected, v_null_owner_rejected, v_null_request_rejected,
    v_null_token_rejected, v_null_fence_rejected, v_null_idempotency_rejected, v_unchanged
  );
end;
$test$;

select ok(initial_token is not null and initial_fence = 1, 'first executor receives fencing generation one')
from factory_fencing_fixture;
select ok(competitor_denied, 'a second executor cannot acquire an unexpired lease')
from factory_fencing_fixture;
select ok(initial_state_version = 1, 'active lease can persist the first durable state event')
from factory_fencing_fixture;
select ok(takeover_token is not null and takeover_fence = initial_fence + 1, 'expired lease takeover increments the fencing token')
from factory_fencing_fixture;
select ok(stale_assert_rejected and stale_write_rejected, 'stale executor cannot assert or persist after takeover')
from factory_fencing_fixture;
select ok(takeover_state_version = 2 and publication_reserved and publication_recorded, 'new executor can persist recovered state and an idempotent publication record')
from factory_fencing_fixture;
select ok(released, 'current lease owner can release its lease')
from factory_fencing_fixture;

select ok(expired_replay_rejected, 'an expired lease cannot replay an exact committed event')
from factory_state_replay_fixture;
select ok(stale_replay_rejected, 'the previous executor cannot replay under a stale fence')
from factory_state_replay_fixture;
select ok(missing_token_rejected, 'the current executor cannot replay without its lease token')
from factory_state_replay_fixture;
select ok(takeover_replay_accepted, 'a current replacement lease can replay an exact event and receive its original version')
from factory_state_replay_fixture;
select ok(changed_payload_rejected, 'a replacement lease cannot replay the event ID with changed content')
from factory_state_replay_fixture;
select ok(original_and_latest_preserved, 'event replay preserves the original event and the later current state')
from factory_state_replay_fixture;

select ok(delayed_recorded, 'a delayed terminal is recorded in the immutable history')
from factory_outbox_order_fixture;
select ok(newer_projection_preserved, 'a delayed terminal does not replace a newer running projection')
from factory_outbox_order_fixture;
select ok(next_version_monotonic, 'new versions advance beyond history-only events')
from factory_outbox_order_fixture;
select ok(current_terminal_projected, 'a terminal replaces its matching latest running projection')
from factory_outbox_order_fixture;
select ok(delayed_replay_unchanged, 'replay of a history-only terminal leaves the latest state intact')
from factory_outbox_order_fixture;
select ok(changed_identity_rejected, 'a terminal cannot change the running attempt identity')
from factory_outbox_order_fixture;
select ok(non_running_predecessor_rejected, 'a terminal requires a running predecessor')
from factory_outbox_order_fixture;
select ok(other_scope_rejected, 'a terminal cannot reference a predecessor from another scope')
from factory_outbox_order_fixture;

select ok(current_start_projected, 'a start whose token matches the live fence is projected')
from factory_start_recovery_fixture;
select ok(obsolete_start_history_only, 'first delivery of an obsolete start adds history without replacing a newer running projection')
from factory_start_recovery_fixture;
select ok(obsolete_replay_unchanged, 'replaying an obsolete start returns its version without altering the projection')
from factory_start_recovery_fixture;
select ok(obsolete_terminal_history_only, 'an expiry can reference a recovered start without rewinding the projection')
from factory_start_recovery_fixture;
select ok(invalid_started_fences_rejected, 'invalid start tokens and use on other statuses are rejected')
from factory_start_recovery_fixture;

select ok(regression_to_failed_rejected, 'published publication cannot regress to failed')
from factory_publication_transition_fixture;
select ok(identity_replacement_rejected, 'published branch and pull request identity cannot be replaced')
from factory_publication_transition_fixture;
select ok(same_state_replay_accepted, 'an exact same-state publication replay is idempotently accepted')
from factory_publication_transition_fixture;
select ok(published_to_reconciled_accepted, 'published publication may advance to reconciled with the same immutable identity')
from factory_publication_transition_fixture;
select ok(reconciled_regression_rejected, 'reconciled publication is terminal and cannot regress')
from factory_publication_transition_fixture;
select ok(branch_checkpoint_accepted, 'branch commit checkpoint is durable before Draft PR creation')
from factory_publication_transition_fixture;
select ok(branch_commit_replacement_rejected, 'a branch checkpoint commit cannot be replaced during replay')
from factory_publication_transition_fixture;
select ok(complete_identity_persisted, 'published checkpoint stores the exact commit and canonical PR URL')
from factory_publication_transition_fixture;

select ok(null_scope_rejected, 'publication checkpoint rejects a NULL scope key')
from factory_publication_null_fixture;
select ok(null_owner_rejected, 'publication checkpoint rejects a NULL owner identity')
from factory_publication_null_fixture;
select ok(null_request_rejected, 'publication checkpoint rejects a NULL request identity')
from factory_publication_null_fixture;
select ok(null_token_rejected, 'publication checkpoint rejects a NULL lease token')
from factory_publication_null_fixture;
select ok(null_fence_rejected, 'publication checkpoint rejects a NULL fencing token')
from factory_publication_null_fixture;
select ok(null_idempotency_rejected, 'publication checkpoint rejects a NULL idempotency key')
from factory_publication_null_fixture;
select ok(unchanged, 'rejected NULL publication identities leave the reserved intent unchanged')
from factory_publication_null_fixture;

select * from finish();
rollback;
