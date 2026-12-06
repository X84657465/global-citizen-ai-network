begin;
select plan(7);

do $test$
declare
  v_scope text := 'repo/X84657465/global-citizen-ai-network/factory-worker';
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_first record;
  v_second record;
  v_third record;
  v_claim record;
  v_payload jsonb := jsonb_build_object(
    'schema_version',1,'kind','v2-issue-reservation',
    'repository','X84657465/global-citizen-ai-network','issue_number',42);
  v_changed jsonb := jsonb_build_object(
    'schema_version',1,'kind','v2-issue-reservation',
    'repository','X84657465/global-citizen-ai-network','issue_number',42,'candidate','different');
  v_denied boolean := false;
begin
  select * into v_first from public.factory_acquire_lease(v_scope,'first',v_a,60000);
  select * into v_claim from public.factory_reserve_v2_issue_intent(
    v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,42,v_payload);
  if v_claim.reserved is distinct from true or v_claim.replayed is distinct from false
     or v_claim.payload is distinct from v_payload then
    raise exception 'initial V2 Issue claim was not durably committed';
  end if;
  perform public.factory_release_lease(v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token);

  select * into v_second from public.factory_acquire_lease(v_scope,'second',v_b,60000);
  select * into v_claim from public.factory_reserve_v2_issue_intent(
    v_scope,'second',v_b,v_second.lease_token,v_second.fencing_token,42,v_payload);
  if v_claim.reserved is distinct from true or v_claim.replayed is distinct from true
     or v_claim.payload is distinct from v_payload then
    raise exception 'successor could not replay the exact durable V2 Issue claim';
  end if;
  perform pass('V2 claim is durable and exactly replayable after lease takeover');

  v_denied := false;
  begin
    insert into factory_control.issue_intake_intents(scope_key,issue_number,payload,initial_fencing_token)
    values(v_scope,42,jsonb_build_object('kind','local-agent-task'),v_second.fencing_token);
  exception when sqlstate '23505' then v_denied := true;
  end;
  if not v_denied then raise exception 'local intake overwrote a durable V2 Issue claim'; end if;
  if exists(select 1 from factory_control.issue_intake_intents where scope_key=v_scope and issue_number=42) then
    raise exception 'conflicting local intake row was committed';
  end if;
  perform pass('local intake cannot commit over a durable V2 Issue claim');

  v_denied := false;
  begin
    perform * from public.factory_reserve_v2_issue_intent(
      v_scope,'second',v_b,v_second.lease_token,v_second.fencing_token,42,v_changed);
  exception when sqlstate '23505' then v_denied := true;
  end;
  if not v_denied then raise exception 'changed V2 candidate identity replay was accepted'; end if;
  perform pass('conflicting V2 candidate identity is rejected');

  perform public.factory_release_lease(v_scope,'second',v_b,v_second.lease_token,v_second.fencing_token);
  select * into v_third from public.factory_acquire_lease(v_scope,'third',gen_random_uuid(),60000);
  v_denied := false;
  begin
    perform * from public.factory_reserve_v2_issue_intent(
      v_scope,'first',v_a,v_first.lease_token,v_first.fencing_token,43,
      jsonb_build_object('schema_version',1,'kind','v2-issue-reservation',
        'repository','X84657465/global-citizen-ai-network','issue_number',43));
  exception when sqlstate '55000' then v_denied := true;
  end;
  if not v_denied then raise exception 'expired fencing token committed a V2 Issue claim'; end if;
  perform pass('expired worker fencing token cannot create a new V2 Issue claim');

  -- Local-first reservations are backfilled into the same unique claim namespace by the trigger.
  insert into factory_control.issue_intake_intents(scope_key,issue_number,payload,initial_fencing_token)
  values(v_scope,43,jsonb_build_object('kind','local-agent-task'),v_third.fencing_token);
  v_denied := false;
  begin
    perform * from public.factory_reserve_v2_issue_intent(
      v_scope,'third',v_third.request_id,v_third.lease_token,v_third.fencing_token,43,
      jsonb_build_object('schema_version',1,'kind','v2-issue-reservation',
        'repository','X84657465/global-citizen-ai-network','issue_number',43));
  exception when sqlstate '23505' then v_denied := true;
  end;
  if not v_denied then raise exception 'V2 reservation overwrote a local Issue claim'; end if;
  perform pass('V2 reservation cannot overwrite a local Issue claim');

  if (select count(*) from factory_control.issue_reservation_claims where scope_key=v_scope) <> 2 then
    raise exception 'expected exactly two immutable Issue claims';
  end if;
end;
$test$;

select ok(not has_function_privilege('anon','public.factory_reserve_v2_issue_intent(text,text,uuid,uuid,bigint,bigint,jsonb)','EXECUTE'),
  'anon cannot invoke V2 Issue reservation');
select ok(not has_function_privilege('authenticated','public.factory_reserve_v2_issue_intent(text,text,uuid,uuid,bigint,bigint,jsonb)','EXECUTE'),
  'authenticated cannot invoke V2 Issue reservation');
select * from finish();
rollback;
