-- Durable Issue-unique claims serialize V2 GitHub reservation with local intake.
-- The claim is committed under the shared worker lease row lock and survives lease expiry.
create table factory_control.issue_reservation_claims (
  scope_key text not null references factory_control.leases(scope_key),
  issue_number bigint not null check (issue_number between 1 and 9007199254740991),
  claim_kind text not null check (claim_kind in ('local', 'v2')),
  reservation_key text not null check (reservation_key ~ '^[a-f0-9]{64}$'),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 1048576),
  initial_fencing_token bigint not null check (initial_fencing_token > 0),
  created_at timestamptz not null default clock_timestamp(),
  primary key (scope_key, issue_number)
);
alter table factory_control.issue_reservation_claims enable row level security;
revoke all on table factory_control.issue_reservation_claims from public, anon, authenticated;
grant select, insert on table factory_control.issue_reservation_claims to service_role;

-- Backfill every existing local intent before enabling the cross-kind uniqueness gate.
insert into factory_control.issue_reservation_claims(
  scope_key, issue_number, claim_kind, reservation_key, payload, initial_fencing_token
)
select i.scope_key, i.issue_number, 'local',
  pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(i.payload::text, 'UTF8')), 'hex'),
  i.payload, i.initial_fencing_token
from factory_control.issue_intake_intents i
on conflict (scope_key, issue_number) do nothing;

create or replace function factory_control.claim_local_issue_intake()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim factory_control.issue_reservation_claims%rowtype;
  v_key text;
begin
  v_key := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(NEW.payload::text, 'UTF8')), 'hex');
  insert into factory_control.issue_reservation_claims(
    scope_key, issue_number, claim_kind, reservation_key, payload, initial_fencing_token
  ) values (
    NEW.scope_key, NEW.issue_number, 'local', v_key, NEW.payload, NEW.initial_fencing_token
  ) on conflict (scope_key, issue_number) do nothing;

  select * into v_claim from factory_control.issue_reservation_claims c
    where c.scope_key = NEW.scope_key and c.issue_number = NEW.issue_number;
  if not found or v_claim.claim_kind is distinct from 'local'
     or v_claim.reservation_key is distinct from v_key
     or v_claim.payload is distinct from NEW.payload then
    raise exception 'factory_issue_reservation_conflict' using errcode = '23505';
  end if;
  return NEW;
end;
$$;
revoke all on function factory_control.claim_local_issue_intake() from public, anon, authenticated;
create trigger issue_intake_claim_guard
before insert on factory_control.issue_intake_intents
for each row execute function factory_control.claim_local_issue_intake();

create or replace function public.factory_reserve_v2_issue_intent(
  p_scope_key text, p_owner_id text, p_request_id uuid, p_lease_token uuid,
  p_fencing_token bigint, p_issue_number bigint, p_payload jsonb
)
returns table(reserved boolean, replayed boolean, payload jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lease factory_control.leases%rowtype;
  v_claim factory_control.issue_reservation_claims%rowtype;
  v_key text;
  v_inserted integer;
begin
  if p_issue_number is null or p_issue_number not between 1 and 9007199254740991
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_payload -> 'schema_version') is distinct from '1'::jsonb
     or (p_payload ->> 'kind') is distinct from 'v2-issue-reservation'
     or (p_payload ->> 'repository') is distinct from 'X84657465/global-citizen-ai-network'
     or p_scope_key is distinct from 'repo/X84657465/global-citizen-ai-network/factory-worker'
     or (p_payload -> 'issue_number') is distinct from to_jsonb(p_issue_number)
     or pg_column_size(p_payload) > 1048576 then
    raise exception 'invalid_factory_v2_issue_reservation' using errcode = '22023';
  end if;

  -- Serialize both local and V2 claims with the exact same fenced lease row.
  select * into v_lease from factory_control.leases l where l.scope_key = p_scope_key for update;
  if not found or v_lease.owner_id is distinct from p_owner_id
     or v_lease.request_id is distinct from p_request_id
     or v_lease.lease_token is distinct from p_lease_token
     or v_lease.fencing_token is distinct from p_fencing_token
     or v_lease.expires_at <= clock_timestamp() then
    raise exception 'stale_factory_lease' using errcode = '55000';
  end if;

  -- Legacy rows are protected too, even if they predate the claim-table backfill.
  if exists (
    select 1 from factory_control.issue_intake_intents i
    where i.scope_key = p_scope_key and i.issue_number = p_issue_number
  ) then
    raise exception 'factory_issue_reservation_conflict' using errcode = '23505';
  end if;

  v_key := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_payload::text, 'UTF8')), 'hex');
  insert into factory_control.issue_reservation_claims(
    scope_key, issue_number, claim_kind, reservation_key, payload, initial_fencing_token
  ) values (p_scope_key, p_issue_number, 'v2', v_key, p_payload, p_fencing_token)
  on conflict (scope_key, issue_number) do nothing;
  get diagnostics v_inserted = row_count;

  select * into v_claim from factory_control.issue_reservation_claims c
    where c.scope_key = p_scope_key and c.issue_number = p_issue_number;
  if not found or v_claim.claim_kind is distinct from 'v2'
     or v_claim.reservation_key is distinct from v_key
     or v_claim.payload is distinct from p_payload then
    raise exception 'factory_issue_reservation_conflict' using errcode = '23505';
  end if;
  return query select true, (v_inserted = 0), v_claim.payload;
end;
$$;
revoke all on function public.factory_reserve_v2_issue_intent(text,text,uuid,uuid,bigint,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.factory_reserve_v2_issue_intent(text,text,uuid,uuid,bigint,bigint,jsonb) to service_role;
