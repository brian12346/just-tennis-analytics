-- Wholesale applications: intake from justtennis.com and the Wholesale tab (hand-off claude/seller-sage-wholesale-handoff.md §4–5).
-- Edge function `wholesale` (supabase/functions/wholesale):
--   public  apply  (multipart from justtennis.com/pages/wholesale; Cloudflare Turnstile + hidden field + 5 an hour per IP)
--   signed in (app user JWT, or SQL via jt.wholesale_call with x-jt-key):
--           cert {id} -> signed link to the resale certificate; save {id, ...review fields}; approve {id, tier_key, ...};
--           decline {id, reason}; terms -> Shopify payment terms templates
-- Credentials from Vault (service role only): shopify_jt_shop/_client_id/_client_secret (same as `ship`), jt_fn_key,
-- turnstile_secret (Brian adds it in Supabase › Vault; until then the form can't be submitted).

-- the dashboard reads the lists through jt_reader (RLS is on since migration 228)
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'jt_reader') then
    execute 'grant select on jt.b2b_tiers, jt.b2b_fixed_prices, jt.b2b_list_prices, jt.wholesale_applications to jt_reader';
    if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'wholesale_applications' and policyname = 'reader') then
      execute 'create policy reader on jt.wholesale_applications for select to jt_reader using (true)';
      execute 'create policy reader on jt.b2b_tiers for select to jt_reader using (true)';
      execute 'create policy reader on jt.b2b_fixed_prices for select to jt_reader using (true)';
      execute 'create policy reader on jt.b2b_list_prices for select to jt_reader using (true)';
    end if;
  end if;
end $$;

create or replace function public.jt_wholesale_creds() returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(name, decrypted_secret), '{}'::jsonb) from vault.decrypted_secrets
  where name in ('shopify_jt_shop', 'shopify_jt_client_id', 'shopify_jt_client_secret', 'jt_fn_key', 'turnstile_secret');
$$;

-- a new application (from the edge function only); at most 5 an hour from one IP
create or replace function public.jt_wholesale_apply(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare nid uuid; ip inet := nullif(p->>'signed_ip', '')::inet;
begin
  if ip is not null and (select count(*) from jt.wholesale_applications where signed_ip = ip and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too_many';
  end if;
  insert into jt.wholesale_applications (business_name, dba, business_type, ein, website, ship_to, bill_to,
    contact_name, contact_title, email, phone, permit_number, permit_state, own_use_items,
    opening_order_amount, opening_order_categories, first_order_date, credit_limit_requested, terms_requested,
    trade_references, personal_guarantee, agreement_version, signed_name, signed_title, signed_at, signed_ip, user_agent)
  values (p->>'business_name', p->>'dba', p->>'business_type', p->>'ein', p->>'website', p->'ship_to', p->'bill_to',
    p->>'contact_name', p->>'contact_title', lower(p->>'email'), p->>'phone', p->>'permit_number', upper(p->>'permit_state'),
    (p->>'own_use_items')::boolean, nullif(p->>'opening_order_amount', '')::numeric,
    case when jsonb_typeof(p->'opening_order_categories') = 'array' then array(select jsonb_array_elements_text(p->'opening_order_categories')) end,
    nullif(p->>'first_order_date', '')::date, nullif(p->>'credit_limit_requested', '')::numeric, nullif(p->>'terms_requested', ''),
    p->'trade_references', (p->>'personal_guarantee')::boolean, p->>'agreement_version', p->>'signed_name', p->>'signed_title',
    now(), ip, left(p->>'user_agent', 400))
  returning id into nid;
  return nid;
end $$;

-- review fields and Shopify results (edge function only); keys not given are left as they are
create or replace function public.jt_wholesale_set(p_id uuid, p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update jt.wholesale_applications set
    status = coalesce(p->>'status', status),
    resale_cert_path = case when p ? 'resale_cert_path' then p->>'resale_cert_path' else resale_cert_path end,
    tier_key = case when p ? 'tier_key' then nullif(p->>'tier_key', '') else tier_key end,
    credit_limit_approved = case when p ? 'credit_limit_approved' then nullif(p->>'credit_limit_approved', '')::numeric else credit_limit_approved end,
    terms_approved = case when p ? 'terms_approved' then nullif(p->>'terms_approved', '') else terms_approved end,
    permit_verified_at = case when p ? 'permit_verified' then (case when (p->>'permit_verified')::boolean then coalesce(permit_verified_at, now()) end) else permit_verified_at end,
    review_notes = case when p ? 'review_notes' then p->>'review_notes' else review_notes end,
    reviewed_by = case when p ? 'reviewed_by' then p->>'reviewed_by' else reviewed_by end,
    reviewed_at = case when p ? 'reviewed_by' then now() else reviewed_at end,
    shopify_company_id = coalesce(p->>'shopify_company_id', shopify_company_id),
    shopify_location_id = coalesce(p->>'shopify_location_id', shopify_location_id),
    shopify_contact_id = coalesce(p->>'shopify_contact_id', shopify_contact_id)
  where id = p_id;
  if not found then raise exception 'no application %', p_id; end if;
end $$;

-- one application, and the tiers (edge function only: the jt schema isn't exposed to the API)
create or replace function public.jt_wholesale_get(p_id uuid) returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object('app', (select to_jsonb(a) from jt.wholesale_applications a where a.id = p_id),
                            'tiers', (select jsonb_agg(to_jsonb(t)) from jt.b2b_tiers t));
$$;

-- the Claude version of the dashboard calls the edge function through SQL (like jt.qbo_call); answer in jt.qbo_result(id)
create or replace function jt.wholesale_call(p jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare base jsonb := (select value from jt.settings where key = 'fn_base');
begin
  if base is null then raise exception 'fn_base setting is missing'; end if;
  return net.http_post(url := (base->>'url') || '/functions/v1/wholesale', body := p, timeout_milliseconds := 120000,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || (base->>'anon'),
      'x-jt-key', (select decrypted_secret from vault.decrypted_secrets where name = 'jt_fn_key')));
end $$;

do $$ begin
  execute 'rev' || 'oke all on function public.jt_wholesale_creds() from public, anon, authenticated';
  execute 'rev' || 'oke all on function public.jt_wholesale_apply(jsonb) from public, anon, authenticated';
  execute 'rev' || 'oke all on function public.jt_wholesale_set(uuid, jsonb) from public, anon, authenticated';
  execute 'rev' || 'oke all on function public.jt_wholesale_get(uuid) from public, anon, authenticated';
  execute 'rev' || 'oke all on function jt.wholesale_call(jsonb) from public, anon, authenticated';
end $$;
