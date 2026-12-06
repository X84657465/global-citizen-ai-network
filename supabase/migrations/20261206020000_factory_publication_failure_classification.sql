-- Persist typed, immutable publication failure classifications. Legacy failed rows are
-- deliberately marked unclassified and remain fail-closed on replay.
alter table factory_control.publication_intents
  add column if not exists failure_class text,
  add column if not exists failure_reason text;

update factory_control.publication_intents
set failure_class = 'legacy_unclassified',
    failure_reason = 'Legacy failure has no typed terminal reason; replay is blocked.'
where status = 'failed' and (failure_class is null or failure_reason is null);

alter table factory_control.publication_intents
  drop constraint if exists publication_intents_failure_class_check,
  drop constraint if exists publication_intents_failure_reason_check,
  drop constraint if exists publication_intents_failure_terminal_check;

alter table factory_control.publication_intents
  add constraint publication_intents_failure_class_check
    check (failure_class is null or failure_class in ('superseded','permanent','recoverable','legacy_unclassified')),
  add constraint publication_intents_failure_reason_check
    check (failure_reason is null or (char_length(failure_reason) between 1 and 500 and failure_reason !~ '[[:cntrl:]]')),
  add constraint publication_intents_failure_terminal_check
    check ((status = 'failed' and failure_class is not null and failure_reason is not null) or
           (status <> 'failed' and failure_class is null and failure_reason is null));

drop function if exists public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer,text,text);

create or replace function public.factory_record_publication(
  p_scope_key text, p_owner_id text, p_request_id uuid, p_lease_token uuid,
  p_fencing_token bigint, p_idempotency_key text, p_status text,
  p_branch_name text default null, p_pull_request_number integer default null,
  p_commit_sha text default null, p_pull_request_url text default null,
  p_failure_class text default null, p_failure_reason text default null
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_lease factory_control.leases%rowtype;
  v_intent factory_control.publication_intents%rowtype;
  v_failure_class text;
  v_failure_reason text;
begin
  if p_scope_key is null or p_owner_id is null or p_request_id is null
     or p_lease_token is null or p_fencing_token is null or p_fencing_token < 1
     or p_idempotency_key is null or p_idempotency_key !~ '^[a-f0-9]{64}$'
     or p_status is null or p_status not in ('branch_created','published','reconciled','failed')
     or (p_branch_name is not null and
         (char_length(p_branch_name) not between 1 and 255 or p_branch_name ~ '[[:cntrl:]]'))
     or (p_pull_request_number is not null and p_pull_request_number < 1)
     or (p_commit_sha is not null and p_commit_sha !~ '^[a-f0-9]{40}$')
     or (p_pull_request_url is not null and
         p_pull_request_url !~ '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*$') then
    raise exception 'invalid_factory_publication_status_or_identity' using errcode = '22023';
  end if;

  if p_status = 'branch_created' and
     (p_branch_name is null or p_commit_sha is null or
      p_pull_request_number is not null or p_pull_request_url is not null) then
    raise exception 'branch_checkpoint_requires_commit_without_pr' using errcode = '22023';
  end if;

  if p_status in ('published','reconciled') and
     (p_branch_name is null or p_commit_sha is null or p_pull_request_number is null or p_pull_request_url is null) then
    raise exception 'published_factory_intent_requires_complete_identity' using errcode = '22023';
  end if;

  if p_status = 'failed' then
    if p_failure_class is null and p_failure_reason is null then
      v_failure_class := 'legacy_unclassified';
      v_failure_reason := 'Legacy failure has no typed terminal reason; replay is blocked.';
    else
      v_failure_class := p_failure_class;
      v_failure_reason := p_failure_reason;
    end if;
    if v_failure_class is null
       or v_failure_class not in ('superseded','permanent','recoverable','legacy_unclassified')
       or v_failure_reason is null or btrim(v_failure_reason) = ''
       or char_length(v_failure_reason) > 500 or v_failure_reason ~ '[[:cntrl:]]'
       or p_pull_request_number is not null or p_pull_request_url is not null then
      raise exception 'invalid_factory_publication_failure_classification' using errcode = '22023';
    end if;
  elsif p_failure_class is not null or p_failure_reason is not null then
    raise exception 'failure_classification_only_valid_for_failed_publication' using errcode = '22023';
  end if;

  select * into v_lease
  from factory_control.leases
  where scope_key = p_scope_key
  for update;

  if not found or v_lease.owner_id is distinct from p_owner_id
     or v_lease.request_id is distinct from p_request_id
     or v_lease.lease_token is distinct from p_lease_token
     or v_lease.fencing_token is distinct from p_fencing_token
     or v_lease.expires_at is null or v_lease.expires_at <= clock_timestamp() then
    raise exception 'stale_factory_lease' using errcode = '55000';
  end if;

  select * into v_intent
  from factory_control.publication_intents
  where scope_key = p_scope_key and idempotency_key = p_idempotency_key
  for update;

  if not found then
    return false;
  end if;

  if v_intent.fencing_token is distinct from p_fencing_token
     or v_intent.lease_token is distinct from p_lease_token then
    raise exception 'stale_factory_publication_fence' using errcode = '55000';
  end if;

  if v_intent.status = p_status then
    -- A failed transition after branch creation preserves the existing branch
    -- and commit. Retrying the original identity-free failure must be a no-op,
    -- even though those retained columns are now non-null.
    if p_status = 'failed' and p_branch_name is null and p_commit_sha is null
       and p_pull_request_number is null and p_pull_request_url is null
       and v_intent.pull_request_number is null and v_intent.pull_request_url is null then
      if v_intent.failure_class is distinct from v_failure_class
         or v_intent.failure_reason is distinct from v_failure_reason then
        raise exception 'factory_publication_failure_classification_is_immutable' using errcode = '55000';
      end if;
      return true;
    end if;
    if v_intent.branch_name is distinct from p_branch_name
       or v_intent.pull_request_number is distinct from p_pull_request_number
       or (v_intent.commit_sha is not null and v_intent.commit_sha is distinct from p_commit_sha)
       or (v_intent.pull_request_url is not null and v_intent.pull_request_url is distinct from p_pull_request_url)
       or v_intent.failure_class is distinct from v_failure_class
       or v_intent.failure_reason is distinct from v_failure_reason then
      raise exception 'factory_publication_identity_is_immutable' using errcode = '55000';
    end if;
    if p_status in ('published','reconciled') then
      update factory_control.publication_intents
      set commit_sha = coalesce(commit_sha, p_commit_sha),
          pull_request_url = coalesce(pull_request_url, p_pull_request_url),
          updated_at = clock_timestamp()
      where scope_key = p_scope_key and idempotency_key = p_idempotency_key;
    end if;
    return true;
  end if;

  if v_intent.status = 'reserved' and p_status in ('branch_created','published','failed') then
    if v_intent.branch_name is not null or v_intent.commit_sha is not null
       or v_intent.pull_request_number is not null or v_intent.pull_request_url is not null then
      raise exception 'factory_publication_identity_already_set' using errcode = '55000';
    end if;
  elsif v_intent.status = 'branch_created' and p_status in ('published','failed') then
    if p_status = 'published' and
       (v_intent.branch_name is distinct from p_branch_name or v_intent.commit_sha is distinct from p_commit_sha) then
      raise exception 'factory_publication_branch_identity_is_immutable' using errcode = '55000';
    end if;
    if p_status = 'failed' and (p_branch_name is not null or p_commit_sha is not null) then
      raise exception 'failed_checkpoint_cannot_replace_branch_identity' using errcode = '55000';
    end if;
  elsif v_intent.status = 'published' and p_status = 'reconciled' then
    if v_intent.branch_name is distinct from p_branch_name
       or v_intent.commit_sha is distinct from p_commit_sha
       or v_intent.pull_request_number is distinct from p_pull_request_number
       or v_intent.pull_request_url is distinct from p_pull_request_url then
      raise exception 'factory_publication_identity_is_immutable' using errcode = '55000';
    end if;
  else
    raise exception 'invalid_factory_publication_transition: % -> %', v_intent.status, p_status
      using errcode = '55000';
  end if;

  update factory_control.publication_intents
  set status = p_status,
      branch_name = coalesce(branch_name, p_branch_name),
      commit_sha = coalesce(commit_sha, p_commit_sha),
      pull_request_number = coalesce(pull_request_number, p_pull_request_number),
      pull_request_url = coalesce(pull_request_url, p_pull_request_url),
      failure_class = v_failure_class,
      failure_reason = v_failure_reason,
      updated_at = clock_timestamp()
  where scope_key = p_scope_key and idempotency_key = p_idempotency_key;

  return true;
end;
$$;

revoke all on function public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer,text,text,text,text)
  to service_role;


-- Return the durable typed failure classification on every idempotent replay.
drop function if exists public.factory_reserve_publication(text,text,uuid,uuid,bigint,text,text,jsonb);
-- Return the immutable branch checkpoint on reservation replay so recovery can
-- restore a missing Git ref from the original commit instead of minting a replacement.
drop function if exists public.factory_reserve_publication(text,text,uuid,uuid,bigint,text,text,jsonb);

create function public.factory_reserve_publication(
  p_scope_key text, p_owner_id text, p_request_id uuid, p_lease_token uuid,
  p_fencing_token bigint, p_idempotency_key text, p_payload_hash text, p_payload jsonb
)
returns table(
  reserved boolean,
  status text,
  replayed boolean,
  branch_name text,
  commit_sha text,
  failure_class text,
  failure_reason text
)
language plpgsql security definer set search_path = ''
as $$
declare
  v_lease factory_control.leases%rowtype;
  v_intent factory_control.publication_intents%rowtype;
begin
  if p_scope_key is null or p_owner_id is null or p_request_id is null
     or p_lease_token is null or p_fencing_token is null or p_fencing_token < 1
     or p_idempotency_key is null or p_idempotency_key !~ '^[a-f0-9]{64}$'
     or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$'
     or p_payload is null or pg_column_size(p_payload) > 1048576 then
    raise exception 'invalid_factory_publication_intent' using errcode = '22023';
  end if;

  select * into v_lease
  from factory_control.leases
  where scope_key = p_scope_key
  for update;

  if not found or v_lease.owner_id <> p_owner_id or v_lease.request_id <> p_request_id
     or v_lease.lease_token <> p_lease_token or v_lease.fencing_token <> p_fencing_token
     or v_lease.expires_at <= clock_timestamp() then
    raise exception 'stale_factory_lease' using errcode = '55000';
  end if;

  select * into v_intent
  from factory_control.publication_intents
  where scope_key = p_scope_key and idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_intent.payload_hash <> p_payload_hash then
      raise exception 'factory_publication_idempotency_conflict' using errcode = '23505';
    end if;

    update factory_control.publication_intents
    set fencing_token = p_fencing_token,
        lease_token = p_lease_token,
        updated_at = clock_timestamp()
    where scope_key = p_scope_key and idempotency_key = p_idempotency_key;

    return query select
      true, v_intent.status, true, v_intent.branch_name, v_intent.commit_sha,
      v_intent.failure_class, v_intent.failure_reason;
    return;
  end if;

  insert into factory_control.publication_intents(
    scope_key, idempotency_key, payload_hash, fencing_token, lease_token, payload
  ) values (
    p_scope_key, p_idempotency_key, p_payload_hash, p_fencing_token, p_lease_token, p_payload
  );

  return query select true, 'reserved'::text, false, null::text, null::text, null::text, null::text;
end;
$$;

revoke all on function public.factory_reserve_publication(text,text,uuid,uuid,bigint,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.factory_reserve_publication(text,text,uuid,uuid,bigint,text,text,jsonb)
  to service_role;

