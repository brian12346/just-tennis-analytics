-- Wholesale screens in Seller Sage (Dec 10, 2026): Sales › Wholesale › Costs and Catalogs.
-- Builds on the per-customer catalog tables made in the Shopify session (jt.b2b_costs, b2b_catalogs, b2b_overrides,
-- b2b_pushed, v_b2b_target; edge function jt-pricelist pushes them to Shopify). Writes go through the `wholesale`
-- edge function (signed-in users, or SQL via jt.wholesale_call); the page reads with jt_reader.

-- the page reads these (RLS is on with no policy, so jt_reader saw nothing)
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'jt_reader') then
    execute 'grant select on jt.b2b_costs, jt.b2b_overrides, jt.b2b_pushed, jt.b2b_catalogs, jt.v_b2b_target, jt.vendor_price_lists, jt.vendor_price_rows to jt_reader';
    if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'b2b_costs' and policyname = 'reader') then
      execute 'create policy reader on jt.b2b_costs for select to jt_reader using (true)';
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'b2b_overrides' and policyname = 'reader') then
      execute 'create policy reader on jt.b2b_overrides for select to jt_reader using (true)';
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'b2b_pushed' and policyname = 'reader') then
      execute 'create policy reader on jt.b2b_pushed for select to jt_reader using (true)';
    end if;
  end if;
end $$;

-- a catalog's rule, filters and flags (keys not given stay as they are)
create or replace function public.jt_b2b_catalog_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p ->> 'mode' is not null and p ->> 'mode' not in ('pct', 'cost') then raise exception 'mode must be pct or cost'; end if;
  update jt.b2b_catalogs c set
    title = coalesce(nullif(p ->> 'title', ''), c.title),
    mode = coalesce(p ->> 'mode', c.mode),
    value = coalesce((p ->> 'value')::numeric, c.value),
    vendors = case when p ? 'vendors' then (case when jsonb_typeof(p -> 'vendors') = 'array' and jsonb_array_length(p -> 'vendors') > 0
                                                 then array(select jsonb_array_elements_text(p -> 'vendors')) end) else c.vendors end,
    product_types = case when p ? 'product_types' then (case when jsonb_typeof(p -> 'product_types') = 'array' and jsonb_array_length(p -> 'product_types') > 0
                                                 then array(select jsonb_array_elements_text(p -> 'product_types')) end) else c.product_types end,
    cap_at_retail = coalesce((p ->> 'cap_at_retail')::boolean, c.cap_at_retail),
    limit_products = coalesce((p ->> 'limit_products')::boolean, c.limit_products),
    active = coalesce((p ->> 'active')::boolean, c.active)
  where c.catalog_id = p ->> 'catalog_id';
  if not found then raise exception 'unknown catalog %', p ->> 'catalog_id'; end if;
end $$;

-- wholesale cost = the brand's dealer price from the newest uploaded vendor price list that has the product
-- (Discontinued › Vendor pricelists). Products not on any list keep what they had.
create or replace function public.jt_b2b_costs_from_lists(p_vendor text, p_who text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n_new int; n_changed int; n_same int;
begin
  drop table if exists _lc;
  create temp table _lc on commit drop as
  select distinct on (r.variant_id) r.variant_id, r.cost, l.name, coalesce(l.effective_on, l.uploaded_at::date) as d
  from jt.vendor_price_rows r join jt.vendor_price_lists l on l.id = r.list_id join jt.variants v on v.variant_id = r.variant_id
  where r.variant_id is not null and r.cost > 0 and (p_vendor is null or l.vendor = p_vendor or v.vendor = p_vendor)
  order by r.variant_id, coalesce(l.effective_on, l.uploaded_at::date) desc, l.uploaded_at desc;
  select count(*) filter (where k.variant_id is null), count(*) filter (where k.variant_id is not null and k.cost <> round(x.cost, 2)),
         count(*) filter (where k.cost = round(x.cost, 2))
    into n_new, n_changed, n_same from _lc x left join jt.b2b_costs k using (variant_id);
  insert into jt.b2b_costs (variant_id, cost, source, note, updated_at, updated_by)
  select x.variant_id, round(x.cost, 2), 'vendor_list', left(x.name || ' (' || x.d || ')', 200), now(), p_who from _lc x
  on conflict (variant_id) do update set cost = excluded.cost, source = 'vendor_list', note = excluded.note, updated_at = now(), updated_by = excluded.updated_by
  where jt.b2b_costs.cost is distinct from excluded.cost or jt.b2b_costs.source is distinct from 'vendor_list';
  return jsonb_build_object('on_lists', n_new + n_changed + n_same, 'new', n_new, 'changed', n_changed, 'same', n_same);
end $$;

do $$ begin
  execute 'rev' || 'oke all on function public.jt_b2b_catalog_update(jsonb), public.jt_b2b_costs_from_lists(text, text) from public, anon, authenticated';
end $$;
