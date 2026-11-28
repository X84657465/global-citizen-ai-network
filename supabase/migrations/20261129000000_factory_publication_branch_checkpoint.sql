-- Persist every externally visible publication checkpoint in the shared coordinator.
-- The remote branch checkpoint must survive a crash before SQLite records it or before a Draft PR exists.
alter table factory_control.publication_intents
  add column if not exists commit_sha text,
  add column if not exists pull_request_url text;

alter table factory_control.publication_intents
  drop constraint if exists publication_intents_status_check,
  drop constraint if exists publication_intents_commit_sha_check,
  drop constraint if exists publication_intents_pull_request_url_check;

alter table factory_control.publication_intents
  add constraint publication_intents_status_check
    check (status in ('reserved','branch_created','published','reconciled','failed')),
  add constraint publication_intents_commit_sha_check
    check (commit_sha is null or commit_sha ~ '^[a-f0-9]{40}$'),
  add constraint publication_intents_pull_request_url_check
    check (pull_request_url is null or
      pull_request_url ~ '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*$');

drop function if exists public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer);

create or replace function public.factory_record_publication(
  p_scope_key text, p_owner_id text, p_request_id uuid, p_lease_token uuid,
  p_fencing_token bigint, p_idempotency_key text, p_status text,
  p_branch_name text default null, p_pull_request_number integer default null,
  p_commit_sha text default null, p_pull_request_url text default null
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_lease factory_control.leases%rowtype;
  v_intent factory_control.publication_intents%rowtype;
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

  if p_status = 'failed' and (p_pull_request_number is not null or p_pull_request_url is not null) then
    raise exception 'failed_factory_intent_cannot_claim_pr_identity' using errcode = '22023';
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
      return true;
    end if;
    if v_intent.branch_name is distinct from p_branch_name
       or v_intent.pull_request_number is distinct from p_pull_request_number
       or (v_intent.commit_sha is not null and v_intent.commit_sha is distinct from p_commit_sha)
       or (v_intent.pull_request_url is not null and v_intent.pull_request_url is distinct from p_pull_request_url) then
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
      updated_at = clock_timestamp()
  where scope_key = p_scope_key and idempotency_key = p_idempotency_key;

  return true;
end;
$$;

revoke all on function public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer,text,text)
  from public, anon, authenticated;
grant execute on function public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer,text,text)
  to service_role;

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

  if p_status = 'failed' and (p_pull_request_number is not null or p_pull_request_url is not null) then
    raise exception 'failed_factory_intent_cannot_claim_pr_identity' using errcode = '22023';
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

  if not found then
    return false;
  end if;

  if v_intent.fencing_token <> p_fencing_token or v_intent.lease_token <> p_lease_token then
    raise exception 'stale_factory_publication_fence' using errcode = '55000';
  end if;

  if v_intent.status = p_status then
    -- A failed transition after branch creation preserves the existing branch
    -- and commit. Retrying the original identity-free failure must be a no-op,
    -- even though those retained columns are now non-null.
    if p_status = 'failed' and p_branch_name is null and p_commit_sha is null
       and p_pull_request_number is null and p_pull_request_url is null
       and v_intent.pull_request_number is null and v_intent.pull_request_url is null then
      return true;
    end if;
    if v_intent.branch_name is distinct from p_branch_name
       or v_intent.pull_request_number is distinct from p_pull_request_number
       or (v_intent.commit_sha is not null and v_intent.commit_sha is distinct from p_commit_sha)
       or (v_intent.pull_request_url is not null and v_intent.pull_request_url is distinct from p_pull_request_url) then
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
      updated_at = clock_timestamp()
  where scope_key = p_scope_key and idempotency_key = p_idempotency_key;

  return true;
end;
$$;

revoke all on function public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer,text,text)
  from public, anon, authenticated;
grant execute on function public.factory_record_publication(text,text,uuid,uuid,bigint,text,text,text,integer,text,text)
  to service_role;
