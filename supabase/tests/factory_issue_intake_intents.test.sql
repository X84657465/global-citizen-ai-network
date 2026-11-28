begin;
select plan(3);

do $test$
declare
  v_scope text := 'repo/test/intake-fixture/factory-worker';
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_first record;
  v_second record;
  v_intent record;
  v_denied boolean := false;
  v_payload jsonb := jsonb_build_object(
    'schema_version',1,'kind','local-agent-task','task_id','github-issue-42',
    'source_envelope',jsonb_build_object(
      'schema_version',1,'kind','github-issue-source','repository','test/intake-fixture',
      'issue_number',42,'canonical_url','https://github.com/test/intake-fixture/issues/42',
      'updated_at','2026-11-28T00:00:00Z','source_state_version',7,
      'stable_dedupe_key',encode(sha256(convert_to('test/intake-fixture#42','UTF8')),'hex'),
      'issue_body_sha256',repeat('a',64)),
    'task',jsonb_build_object('repository','test/intake-fixture','issue',jsonb_build_object('number',42,'title','Fixture')) ,
    'trusted_oracle_contract','{}'::jsonb,'publication_target','{}'::jsonb);
begin
  select * into v_first from public.factory_acquire_lease(v_scope,'first',v_a,60000);
  select * into v_intent from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,null);
  if v_intent.reserved is distinct from false or v_intent.payload is not null then
    raise exception 'missing intent must be read-only';
  end if;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,43,v_payload);
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'detached Issue identity accepted'; end if;
  -- SQL must enforce the same source and nested task identity as the JS intake boundary.
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{source_envelope,updated_at}','"not-a-timestamp"'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'invalid Issue updated_at accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{source_envelope,updated_at}','"2026-11-28T24:00:00Z"'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'invalid Issue time boundary accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{source_envelope,updated_at}','"2026-11-28T00:00:60Z"'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'invalid Issue time boundary accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{source_envelope,updated_at}','"2026-11-28T00:00:00+14:01"'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'invalid Issue time boundary accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{source_envelope,updated_at}','"2026-11-28T00:00:00-16:00"'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'invalid Issue time boundary accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{source_envelope,source_state_version}','-1'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'negative source state version accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{task,repository}','"other/repo"'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'detached task repository accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{task,issue,number}','43'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'detached nested Issue number accepted'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{task,issue,title}','"  "'));
  exception when sqlstate '22023' then v_denied := true;
  end;
  if not v_denied then raise exception 'blank nested Issue title accepted'; end if;
  select * into v_intent from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,v_payload);
  if v_intent.reserved is distinct from true or v_intent.replayed is distinct from false or v_intent.payload is distinct from v_payload then
    raise exception 'reservation not persisted';
  end if;
  select * into v_intent from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,v_payload);
  if v_intent.replayed is distinct from true then raise exception 'replay not recognized'; end if;
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,
      jsonb_set(v_payload,'{task,title}','"changed"'));
  exception when sqlstate '23505' then v_denied := true;
  end;
  if not v_denied then raise exception 'changed intent accepted'; end if;
  perform public.factory_release_lease(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token);
  select * into v_second from public.factory_acquire_lease(v_scope,'second',v_b,60000);
  v_denied := false;
  begin
    perform * from public.factory_issue_intake_intent(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,null);
  exception when sqlstate '55000' then v_denied := true;
  end;
  if not v_denied then raise exception 'stale lease recovered intent'; end if;
  select * into v_intent from public.factory_issue_intake_intent(v_scope,'second',v_b,v_second.lease_token,v_second.fencing_token,42,null);
  if v_intent.reserved is distinct from true or v_intent.payload is distinct from v_payload then
    raise exception 'takeover failed to recover original payload';
  end if;
  if (select count(*) from factory_control.issue_intake_intents where scope_key=v_scope) <> 1 then
    raise exception 'duplicate or invalid intent persisted';
  end if;
end;
$test$;

select pass('immutable Issue intent survives replay and takeover; invalid or stale requests are rejected');
select ok(not has_function_privilege('anon','public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb)','EXECUTE'),'anon cannot invoke intake intent');
select ok(not has_function_privilege('authenticated','public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb)','EXECUTE'),'authenticated cannot invoke intake intent');
select * from finish();
rollback;
