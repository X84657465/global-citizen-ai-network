-- Preserve the existing fenced journal and reject duplicate authoritative Issue starts.
-- A reservation is not proof of dispatch. A missing terminal receipt requires reconciliation,
-- not an automatic reset of attempts on a different SQLite host.
create or replace function public.factory_persist_task_state(
  p_scope_key text, p_owner_id text, p_request_id uuid, p_lease_token uuid,
  p_fencing_token bigint, p_event_id uuid, p_state jsonb
)
returns table(persisted boolean, version bigint, replayed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  v_lease factory_control.leases%rowtype;
  v_existing factory_control.task_state_events%rowtype;
  v_predecessor factory_control.task_state_events%rowtype;
  v_predecessor_event_id uuid;
  v_started_fence numeric;
  v_project_start boolean := true;
  v_version bigint;
  v_hash text;
  v_issue_number bigint;
  v_attempt bigint;
  v_prior_start factory_control.task_state_events%rowtype;
begin
  select * into v_lease from factory_control.leases where scope_key = p_scope_key for update;
  if not found or v_lease.owner_id is distinct from p_owner_id
     or v_lease.request_id is distinct from p_request_id
     or v_lease.lease_token is distinct from p_lease_token
     or v_lease.fencing_token is distinct from p_fencing_token
     or v_lease.expires_at <= clock_timestamp() then
    raise exception 'stale_factory_lease' using errcode = '55000';
  end if;
  if p_event_id is null or p_state is null or pg_column_size(p_state) > 1048576 then
    raise exception 'invalid_factory_state_payload' using errcode = '22023';
  end if;

  v_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_state::text, 'UTF8')), 'hex');
  select * into v_existing from factory_control.task_state_events
    where scope_key = p_scope_key and event_id = p_event_id;
  if found then
    if v_existing.state_hash <> v_hash then
      raise exception 'factory_state_idempotency_conflict' using errcode = '23505';
    end if;
    -- Return the original version without changing the event or latest state.
    return query select true, v_existing.version, true;
    return;
  end if;

  if p_state ? 'started_fencing_token' then
    if (p_state ->> 'status') is distinct from 'running'
       or jsonb_typeof(p_state -> 'started_fencing_token') is distinct from 'number' then
      raise exception 'invalid_factory_state_started_fence' using errcode = '22023';
    end if;
    v_started_fence := (p_state ->> 'started_fencing_token')::numeric;
    if v_started_fence <= 0 or v_started_fence <> trunc(v_started_fence)
       or v_started_fence > p_fencing_token then
      raise exception 'invalid_factory_state_started_fence' using errcode = '22023';
    end if;
    -- The successor may recover the journal, while only a current start
    -- represents work owned by the live fence.
    v_project_start := v_started_fence = p_fencing_token;
  end if;

  if p_state ? 'predecessor_event_id' then
    if jsonb_typeof(p_state -> 'predecessor_event_id') is distinct from 'string'
       or (p_state ->> 'predecessor_event_id') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
       or coalesce(p_state ->> 'status', '') not in ('succeeded', 'failed')
       or jsonb_typeof(p_state -> 'task_id') is distinct from 'string'
       or jsonb_typeof(p_state -> 'attempts') is distinct from 'number'
       or jsonb_typeof(p_state -> 'worker_id') is distinct from 'string' then
      raise exception 'invalid_factory_state_predecessor' using errcode = '22023';
    end if;
    v_predecessor_event_id := (p_state ->> 'predecessor_event_id')::uuid;
    select * into v_predecessor from factory_control.task_state_events
      where scope_key = p_scope_key and event_id = v_predecessor_event_id;
    if not found
       or (v_predecessor.state ->> 'status') is distinct from 'running'
       or (v_predecessor.state -> 'task_id') is distinct from (p_state -> 'task_id')
       or (v_predecessor.state -> 'attempts') is distinct from (p_state -> 'attempts')
       or (v_predecessor.state -> 'worker_id') is distinct from (p_state -> 'worker_id') then
      raise exception 'invalid_factory_state_predecessor' using errcode = '22023';
    end if;
  end if;

  -- Only a live-fence start may authorize Issue execution. Older starts remain
  -- history-only for outbox recovery; exact event replay returned above.
  if (p_state ->> 'status') = 'running' and
     ((p_state ->> 'task_id') like 'github-issue-%' or
      (p_state -> 'source_issue_number') is not null and (p_state -> 'source_issue_number') <> 'null'::jsonb) then
    if not (p_state ? 'started_fencing_token')
       or jsonb_typeof(p_state -> 'source_issue_number') is distinct from 'number'
       or coalesce(p_state ->> 'source_issue_number','') !~ '^[1-9][0-9]{0,15}
  select coalesce(max(e.version), 0) + 1 into v_version
    from factory_control.task_state_events e where e.scope_key = p_scope_key;
  insert into factory_control.task_state_events(scope_key,event_id,version,fencing_token,state_hash,state)
    values(p_scope_key,p_event_id,v_version,p_fencing_token,v_hash,p_state);
  insert into factory_control.task_state(scope_key,version,fencing_token,state,last_event_id,updated_at)
    select p_scope_key,v_version,p_fencing_token,p_state,p_event_id,clock_timestamp()
    where v_project_start
      and (v_predecessor_event_id is null or exists (
        select 1 from factory_control.task_state s
        where s.scope_key = p_scope_key and s.last_event_id = v_predecessor_event_id
      ))
  on conflict(scope_key) do update set
    version = excluded.version, fencing_token = excluded.fencing_token,
    state = excluded.state, last_event_id = excluded.last_event_id, updated_at = excluded.updated_at
  where factory_control.task_state.fencing_token <= excluded.fencing_token
    and (v_predecessor_event_id is null or factory_control.task_state.last_event_id = v_predecessor_event_id);
  return query select true, v_version, false;
end;
$$;

       or jsonb_typeof(p_state -> 'attempts') is distinct from 'number'
       or coalesce(p_state ->> 'attempts','') !~ '^[1-9][0-9]{0,15}
  select coalesce(max(e.version), 0) + 1 into v_version
    from factory_control.task_state_events e where e.scope_key = p_scope_key;
  insert into factory_control.task_state_events(scope_key,event_id,version,fencing_token,state_hash,state)
    values(p_scope_key,p_event_id,v_version,p_fencing_token,v_hash,p_state);
  insert into factory_control.task_state(scope_key,version,fencing_token,state,last_event_id,updated_at)
    select p_scope_key,v_version,p_fencing_token,p_state,p_event_id,clock_timestamp()
    where v_project_start
      and (v_predecessor_event_id is null or exists (
        select 1 from factory_control.task_state s
        where s.scope_key = p_scope_key and s.last_event_id = v_predecessor_event_id
      ))
  on conflict(scope_key) do update set
    version = excluded.version, fencing_token = excluded.fencing_token,
    state = excluded.state, last_event_id = excluded.last_event_id, updated_at = excluded.updated_at
  where factory_control.task_state.fencing_token <= excluded.fencing_token
    and (v_predecessor_event_id is null or factory_control.task_state.last_event_id = v_predecessor_event_id);
  return query select true, v_version, false;
end;
$$;
 then
      raise exception 'invalid_factory_issue_dispatch_identity' using errcode = '22023';
    end if;
    v_issue_number := (p_state ->> 'source_issue_number')::bigint;
    v_attempt := (p_state ->> 'attempts')::bigint;
    if v_issue_number > 9007199254740991 or v_attempt > 9007199254740991
       or (p_state ->> 'task_id') is distinct from ('github-issue-' || v_issue_number)
       or not exists (
         select 1 from factory_control.issue_intake_intents i
         where i.scope_key = p_scope_key and i.issue_number = v_issue_number
       ) then
      raise exception 'invalid_factory_issue_dispatch_identity' using errcode = '22023';
    end if;
    if v_project_start then
      -- Per-task history matters: the scope's latest projection may be for
      -- another Issue. The scope lease row is locked for this whole decision.
      if exists (
        select 1 from factory_control.task_state_events e
        where e.scope_key = p_scope_key and e.state ->> 'task_id' = p_state ->> 'task_id'
          and e.state ->> 'status' = 'succeeded'
      ) then
        raise exception 'factory_issue_dispatch_already_succeeded' using errcode = '55000';
      end if;
      select * into v_prior_start from factory_control.task_state_events e
        where e.scope_key = p_scope_key and e.state ->> 'task_id' = p_state ->> 'task_id'
          and e.state ->> 'status' = 'running'
          and e.state ->> 'started_fencing_token' = e.fencing_token::text
        order by e.version desc limit 1;
      if found then
        if (v_prior_start.state ->> 'attempts')::numeric + 1 <> v_attempt
           or not exists (
             select 1 from factory_control.task_state_events e
             where e.scope_key = p_scope_key and e.state ->> 'status' = 'failed'
               and e.state ->> 'predecessor_event_id' = v_prior_start.event_id::text
           ) then
          raise exception 'factory_issue_dispatch_requires_reconciliation' using errcode = '55000';
        end if;
      elsif v_attempt <> 1 then
        raise exception 'factory_issue_dispatch_requires_reconciliation' using errcode = '55000';
      end if;
    end if;
  end if;

  -- History-only events still consume a version under the same scope lease.
  select coalesce(max(e.version), 0) + 1 into v_version
    from factory_control.task_state_events e where e.scope_key = p_scope_key;
  insert into factory_control.task_state_events(scope_key,event_id,version,fencing_token,state_hash,state)
    values(p_scope_key,p_event_id,v_version,p_fencing_token,v_hash,p_state);
  insert into factory_control.task_state(scope_key,version,fencing_token,state,last_event_id,updated_at)
    select p_scope_key,v_version,p_fencing_token,p_state,p_event_id,clock_timestamp()
    where v_project_start
      and (v_predecessor_event_id is null or exists (
        select 1 from factory_control.task_state s
        where s.scope_key = p_scope_key and s.last_event_id = v_predecessor_event_id
      ))
  on conflict(scope_key) do update set
    version = excluded.version, fencing_token = excluded.fencing_token,
    state = excluded.state, last_event_id = excluded.last_event_id, updated_at = excluded.updated_at
  where factory_control.task_state.fencing_token <= excluded.fencing_token
    and (v_predecessor_event_id is null or factory_control.task_state.last_event_id = v_predecessor_event_id);
  return query select true, v_version, false;
end;
$$;
