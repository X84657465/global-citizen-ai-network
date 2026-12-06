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
  commit_sha text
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
      true, v_intent.status, true, v_intent.branch_name, v_intent.commit_sha;
    return;
  end if;

  insert into factory_control.publication_intents(
    scope_key, idempotency_key, payload_hash, fencing_token, lease_token, payload
  ) values (
    p_scope_key, p_idempotency_key, p_payload_hash, p_fencing_token, p_lease_token, p_payload
  );

  return query select true, 'reserved'::text, false, null::text, null::text;
end;
$$;

revoke all on function public.factory_reserve_publication(text,text,uuid,uuid,bigint,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.factory_reserve_publication(text,text,uuid,uuid,bigint,text,text,jsonb)
  to service_role;
