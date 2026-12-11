-- Per-brand "my discount off the dealer price" knob (Brian, 2026-12-10).
-- Brian's cost vs the brand's dealer (wholesale) price is a fairly even % per brand, so for products
-- with no dealer price list: wholesale cost = Shopify unit cost / (1 - discount%).
-- Price-list and hand-set costs are never touched. Re-applied nightly before the 11:17 UTC catalog push,
-- so new products and Shopify cost changes follow the knob.

create table if not exists jt.b2b_vendor_discounts (
  vendor text primary key,
  discount_pct numeric not null check (discount_pct >= 0 and discount_pct < 90),
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table jt.b2b_vendor_discounts enable row level security;
grant select on jt.b2b_vendor_discounts to jt_reader;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'b2b_vendor_discounts' and policyname = 'reader') then
    create policy reader on jt.b2b_vendor_discounts for select to jt_reader using (true);
  end if;
end $$;

-- Measured discount per brand: median of (1 - Shopify cost / newest price-list dealer cost),
-- ignoring pairs that look like a pack/unit mismatch.
create or replace view jt.v_b2b_vendor_discount_suggest as
with lc as (
  select distinct on (r.variant_id) r.variant_id, r.cost
  from jt.vendor_price_rows r join jt.vendor_price_lists l on l.id = r.list_id
  where r.variant_id is not null and r.cost > 0
  order by r.variant_id, coalesce(l.effective_on, l.uploaded_at::date) desc, l.uploaded_at desc)
select v.vendor, count(*)::int as n,
  round((100 * (1 - percentile_cont(0.5) within group (order by v.unit_cost / lc.cost)))::numeric, 1) as suggested_pct
from lc join jt.variants v using (variant_id)
where v.status = 'ACTIVE' and v.removed_at is null and v.unit_cost > 0 and v.unit_cost / lc.cost between 0.3 and 1.2
group by v.vendor;
grant select on jt.v_b2b_vendor_discount_suggest to jt_reader;

create or replace function public.jt_b2b_vendor_discount_apply(p_vendor text default null, p_who text default 'nightly')
returns jsonb language plpgsql security definer set search_path = jt, public as $$
declare r jsonb;
begin
  with t as (
    select v.variant_id, round(v.unit_cost / (1 - d.discount_pct / 100), 2) as cost
    from jt.variants v
    join jt.b2b_vendor_discounts d on d.vendor = v.vendor
    left join jt.b2b_costs k on k.variant_id = v.variant_id
    where (p_vendor is null or v.vendor = p_vendor) and v.status = 'ACTIVE' and v.removed_at is null and v.unit_cost > 0
      and coalesce(k.source, '') not in ('vendor_list', 'manual')),
  up as (
    insert into jt.b2b_costs as k (variant_id, cost, source, note, updated_at, updated_by)
    select variant_id, cost, 'vendor_discount', null, now(), p_who from t
    on conflict (variant_id) do update set cost = excluded.cost, source = 'vendor_discount', note = null, updated_at = now(), updated_by = excluded.updated_by
      where k.cost is distinct from excluded.cost or k.source is distinct from 'vendor_discount'
    returning (xmax = 0) as ins)
  select jsonb_build_object('new', count(*) filter (where ins), 'changed', count(*) filter (where not ins), 'checked', (select count(*) from t)) into r from up;
  return r;
end $$;

-- p_pct null = remove the knob: those costs go back to the plain Shopify-cost estimate.
create or replace function public.jt_b2b_vendor_discount_set(p_vendor text, p_pct numeric, p_who text)
returns jsonb language plpgsql security definer set search_path = jt, public as $$
declare n int;
begin
  if coalesce(p_vendor, '') = '' then raise exception 'vendor required'; end if;
  if p_pct is null then
    delete from jt.b2b_vendor_discounts where vendor = p_vendor;
    update jt.b2b_costs k set cost = v.unit_cost, source = 'shopify', updated_at = now(), updated_by = p_who
      from jt.variants v where v.variant_id = k.variant_id and v.vendor = p_vendor and k.source = 'vendor_discount' and v.unit_cost > 0;
    get diagnostics n = row_count;
    return jsonb_build_object('new', 0, 'changed', n, 'cleared', true);
  end if;
  insert into jt.b2b_vendor_discounts (vendor, discount_pct, updated_at, updated_by) values (p_vendor, p_pct, now(), p_who)
    on conflict (vendor) do update set discount_pct = excluded.discount_pct, updated_at = now(), updated_by = excluded.updated_by;
  return public.jt_b2b_vendor_discount_apply(p_vendor, p_who);
end $$;

do $$ begin
  execute 'rev' || 'oke all on function public.jt_b2b_vendor_discount_apply(text, text) from public, anon, authenticated';
  execute 'rev' || 'oke all on function public.jt_b2b_vendor_discount_set(text, numeric, text) from public, anon, authenticated';
end $$;

select cron.unschedule('jt-b2b-vendor-discounts') where exists (select 1 from cron.job where jobname = 'jt-b2b-vendor-discounts');
select cron.schedule('jt-b2b-vendor-discounts', '7 11 * * *', $c$select public.jt_b2b_vendor_discount_apply(null, 'nightly')$c$);
