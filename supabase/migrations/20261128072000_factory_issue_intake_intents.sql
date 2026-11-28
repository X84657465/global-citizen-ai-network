-- Immutable shared Issue intake intent, using the existing Factory lease.
-- This is a recoverable reservation, not proof that a worker was dispatched.
create table factory_control.issue_intake_intents (
  scope_key text not null references factory_control.leases(scope_key),
  issue_number bigint not null check (issue_number between 1 and 9007199254740991),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 1048576),
  initial_fencing_token bigint not null check (initial_fencing_token > 0),
  created_at timestamptz not null default clock_timestamp(),
  primary key (scope_key, issue_number)
);
alter table factory_control.issue_intake_intents enable row level security;
revoke all on table factory_control.issue_intake_intents from public, anon, authenticated;
grant select, insert on table factory_control.issue_intake_intents to service_role;

create or replace function public.factory_issue_intake_intent(
  p_scope_key text, p_owner_id text, p_request_id uuid, p_lease_token uuid,
  p_fencing_token bigint, p_issue_number bigint, p_payload jsonb
)
returns table(reserved boolean, replayed boolean, payload jsonb)
language plpgsql security definer set search_path = ''
as $$
declare
  v_lease factory_control.leases%rowtype;
  v_intent factory_control.issue_intake_intents%rowtype;
  v_source jsonb;
  v_repository text;
  v_updated_at timestamptz;
  v_oracle jsonb;
  v_target jsonb;
begin
  if p_issue_number is null or p_issue_number not between 1 and 9007199254740991 then
    raise exception 'invalid_factory_issue_number' using errcode = '22023';
  end if;
  select * into v_lease from factory_control.leases l where l.scope_key = p_scope_key for update;
  if not found or v_lease.owner_id is distinct from p_owner_id
     or v_lease.request_id is distinct from p_request_id
     or v_lease.lease_token is distinct from p_lease_token
     or v_lease.fencing_token is distinct from p_fencing_token
     or v_lease.expires_at <= clock_timestamp() then
    raise exception 'stale_factory_lease' using errcode = '55000';
  end if;

  select * into v_intent from factory_control.issue_intake_intents i
    where i.scope_key = p_scope_key and i.issue_number = p_issue_number;
  if found then
    if p_payload is not null and v_intent.payload is distinct from p_payload then
      raise exception 'factory_issue_intake_idempotency_conflict' using errcode = '23505';
    end if;
    return query select true, true, v_intent.payload;
    return;
  end if;
  -- Null is a fenced read, never an instruction to enqueue or overwrite.
  if p_payload is null then
    return query select false, false, null::jsonb;
    return;
  end if;

  v_source := p_payload -> 'source_envelope';
  v_repository := v_source ->> 'repository';
  if jsonb_typeof(p_payload) is distinct from 'object'
     or pg_column_size(p_payload) > 1048576
     or (p_payload -> 'schema_version') is distinct from '1'::jsonb
     or (p_payload ->> 'kind') is distinct from 'local-agent-task'
     or (p_payload ->> 'task_id') is distinct from ('github-issue-' || p_issue_number)
     or jsonb_typeof(v_source) is distinct from 'object'
     or (v_source -> 'schema_version') is distinct from '1'::jsonb
     or (v_source ->> 'kind') is distinct from 'github-issue-source'
     or v_repository is null or v_repository !~ '^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$'
     or p_scope_key is distinct from ('repo/' || v_repository || '/factory-worker')
     or (v_source -> 'issue_number') is distinct from to_jsonb(p_issue_number)
     or (v_source ->> 'canonical_url') is distinct from ('https://github.com/' || v_repository || '/issues/' || p_issue_number)
     or (v_source ->> 'stable_dedupe_key') is distinct from pg_catalog.encode(
       pg_catalog.sha256(pg_catalog.convert_to(lower(v_repository) || '#' || p_issue_number, 'UTF8')), 'hex')
     or coalesce(v_source ->> 'issue_body_sha256', '') !~ '^[a-f0-9]{64}$'
     or jsonb_typeof(p_payload -> 'task') is distinct from 'object'
     or jsonb_typeof(p_payload -> 'trusted_oracle_contract') is distinct from 'object'
     or jsonb_typeof(p_payload -> 'publication_target') is distinct from 'object'
     or (p_payload -> 'task' ->> 'repository') is distinct from v_repository
     or jsonb_typeof(p_payload -> 'task' -> 'issue') is distinct from 'object'
     or (p_payload -> 'task' -> 'issue' -> 'number') is distinct from to_jsonb(p_issue_number)
     or jsonb_typeof(p_payload -> 'task' -> 'issue' -> 'title') is distinct from 'string'
     or length(btrim(p_payload -> 'task' -> 'issue' ->> 'title')) = 0
     or length(p_payload -> 'task' -> 'issue' ->> 'title') > 300
     or jsonb_typeof(v_source -> 'source_state_version') is distinct from 'number'
     or coalesce(v_source ->> 'source_state_version', '') !~ '^(0|[1-9][0-9]{0,15})$'
     or length(v_source ->> 'source_state_version') > 16
     or (length(v_source ->> 'source_state_version') = 16 and v_source ->> 'source_state_version' > '9007199254740991')
     or jsonb_typeof(v_source -> 'updated_at') is distinct from 'string'
     or coalesce(v_source ->> 'updated_at', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-]((0[0-9]|1[0-3]):[0-5][0-9]|14:00))$' then
    raise exception 'invalid_factory_issue_intake_payload' using errcode = '22023';
  end if;
  begin
    v_updated_at := (v_source ->> 'updated_at')::timestamptz;
  exception when others then
    raise exception 'invalid_factory_issue_intake_payload' using errcode = '22023';
  end;
  -- Bind both immutable contracts to the authenticated Issue before the first insert.
  v_oracle := p_payload -> 'trusted_oracle_contract';
  v_target := p_payload -> 'publication_target';
  if (v_oracle -> 'schema_version') is distinct from '2'::jsonb
     or (v_oracle ->> 'kind') is distinct from 'trusted-acceptance-oracle'
     or (v_oracle ->> 'task_id') is distinct from (p_payload ->> 'task_id')
     or jsonb_typeof(v_oracle -> 'base_sha') is distinct from 'string'
     or coalesce(v_oracle ->> 'base_sha', '') !~ '^[a-f0-9]{40}
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;

     or jsonb_typeof(v_oracle -> 'oracle_sha256') is distinct from 'string'
     or coalesce(v_oracle ->> 'oracle_sha256', '') !~ '^[a-f0-9]{64}
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;

     or jsonb_typeof(v_oracle -> 'contract_sha256') is distinct from 'string'
     or coalesce(v_oracle ->> 'contract_sha256', '') !~ '^[a-f0-9]{64}
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;

     or jsonb_typeof(v_oracle -> 'files') is distinct from 'array'
     or jsonb_typeof(v_oracle -> 'worker_allowed_paths') is distinct from 'array'
     or jsonb_typeof(p_payload -> 'task' -> 'allowed_paths') is distinct from 'array'
     or (v_target -> 'schema_version') is distinct from '1'::jsonb
     or (v_target ->> 'task_id') is distinct from (p_payload ->> 'task_id')
     or (v_target ->> 'repository') is distinct from v_repository
     or (v_target ->> 'base_sha') is distinct from (v_oracle ->> 'base_sha')
     or (v_target ->> 'contract_sha256') is distinct from (v_oracle ->> 'contract_sha256')
     or jsonb_typeof(v_target -> 'base_branch') is distinct from 'string'
     or coalesce(v_target ->> 'base_branch', '') !~ '^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;

     or jsonb_typeof(v_target -> 'target_sha256') is distinct from 'string'
     or coalesce(v_target ->> 'target_sha256', '') !~ '^[a-f0-9]{64}
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;
 then
    raise exception 'invalid_factory_issue_intake_contract_identity' using errcode = '22023';
  end if;
  if jsonb_array_length(v_oracle -> 'files') not between 1 and 32
     or jsonb_array_length(v_oracle -> 'worker_allowed_paths') > 20
     or jsonb_array_length(p_payload -> 'task' -> 'allowed_paths') > 20
     or exists (
       select 1 from jsonb_array_elements(v_oracle -> 'files') as f(item)
       where jsonb_typeof(f.item) is distinct from 'object'
          or jsonb_typeof(f.item -> 'path') is distinct from 'string'
          or coalesce(f.item ->> 'path', '') !~ '^tests/([a-zA-Z0-9._-]+/)*[a-zA-Z0-9._-]+[.]test[.]mjs
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;

          or jsonb_typeof(f.item -> 'git_blob_sha') is distinct from 'string'
          or coalesce(f.item ->> 'git_blob_sha', '') !~ '^[a-f0-9]{40}
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;

          or jsonb_typeof(f.item -> 'sha256') is distinct from 'string'
          or coalesce(f.item ->> 'sha256', '') !~ '^[a-f0-9]{64}
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;

     )
     or exists (
       select 1 from jsonb_array_elements(v_oracle -> 'worker_allowed_paths') as w(item)
       where jsonb_typeof(w.item) is distinct from 'string'
     )
     or exists (
       select 1 from jsonb_array_elements(p_payload -> 'task' -> 'allowed_paths') as w(item)
       where jsonb_typeof(w.item) is distinct from 'string'
     )
     or (select jsonb_agg(w.item order by w.item) from jsonb_array_elements(v_oracle -> 'worker_allowed_paths') as w(item))
        is distinct from
        (select jsonb_agg(w.item order by w.item) from jsonb_array_elements(p_payload -> 'task' -> 'allowed_paths') as w(item)) then
    raise exception 'invalid_factory_issue_intake_contract_shape' using errcode = '22023';
  end if;
  -- Full canonical Oracle digest and exact Git blob verification remain client-side.
  insert into factory_control.issue_intake_intents(scope_key,issue_number,payload,initial_fencing_token)
    values(p_scope_key,p_issue_number,p_payload,p_fencing_token);
  return query select true, false, p_payload;
end;
$$;
revoke all on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_issue_intake_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;
