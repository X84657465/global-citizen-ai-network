begin;
select plan(7);

do $test$
declare
  v_lease record;
  v_intent record;
  v_replay record;
  v_reason text := 'An open task PR superseded this candidate branch.';
  v_mismatch_rejected boolean := false;
  v_invalid_class_rejected boolean := false;
  v_invalid_reason_rejected boolean := false;
begin
  select * into v_lease from public.factory_acquire_lease(
    'test/repo/publication-failure','worker-a',gen_random_uuid(),60000
  );
  select * into v_intent from public.factory_reserve_publication(
    'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token,
    repeat('a',64),repeat('b',64),'{"candidate":"superseded"}'::jsonb
  );
  if not v_intent.reserved then raise exception 'publication failure fixture reservation failed'; end if;
  if not public.factory_record_publication(
    'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token,
    repeat('a',64),'failed',null,null,null,null,'superseded',v_reason
  ) then raise exception 'typed superseded failure was not persisted'; end if;
  select * into v_replay from public.factory_reserve_publication(
    'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token,
    repeat('a',64),repeat('b',64),'{"candidate":"superseded"}'::jsonb
  );
  if not v_replay.replayed or v_replay.status <> 'failed' or
     v_replay.failure_class <> 'superseded' or v_replay.failure_reason <> v_reason then
    raise exception 'typed failure was not returned on idempotent replay';
  end if;
  begin
    perform public.factory_record_publication(
      'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token,
      repeat('a',64),'failed',null,null,null,null,'permanent','Changed failure classification'
    );
  exception when sqlstate '55000' then v_mismatch_rejected := true;
  end;
  begin
    perform public.factory_record_publication(
      'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token,
      repeat('a',64),'failed',null,null,null,null,'unknown','Invalid classification'
    );
  exception when sqlstate '22023' then v_invalid_class_rejected := true;
  end;
  select * into v_intent from public.factory_reserve_publication(
    'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token,
    repeat('c',64),repeat('d',64),'{"candidate":"bad-reason"}'::jsonb
  );
  begin
    perform public.factory_record_publication(
      'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token,
      repeat('c',64),'failed',null,null,null,null,'recoverable',''
    );
  exception when sqlstate '22023' then v_invalid_reason_rejected := true;
  end;
  perform public.factory_release_lease(
    'test/repo/publication-failure','worker-a',v_lease.request_id,v_lease.lease_token,v_lease.fencing_token
  );
  create temporary table publication_failure_results(
    replay_class text, replay_reason text, changed_class_rejected boolean,
    invalid_class_rejected boolean, invalid_reason_rejected boolean
  ) on commit drop;
  insert into publication_failure_results values(
    v_replay.failure_class,v_replay.failure_reason,v_mismatch_rejected,
    v_invalid_class_rejected,v_invalid_reason_rejected
  );
end;
$test$;

select is((select replay_class from publication_failure_results),'superseded','failure class survives replay');
select is((select replay_reason from publication_failure_results),'An open task PR superseded this candidate branch.','failure reason survives replay');
select ok((select changed_class_rejected from publication_failure_results),'failure classification is immutable');
select ok((select invalid_class_rejected from publication_failure_results),'unknown failure classes are rejected');
select ok((select invalid_reason_rejected from publication_failure_results),'empty failure reasons are rejected');
select is((select count(*) from factory_control.publication_intents where scope_key='test/repo/publication-failure' and status='failed'),1::bigint,'only the valid failed intent is terminal');
select ok((select failure_class='superseded' and failure_reason='An open task PR superseded this candidate branch.' from factory_control.publication_intents where scope_key='test/repo/publication-failure' and idempotency_key=repeat('a',64)),'durable row binds typed failure to immutable intent');
rollback;
