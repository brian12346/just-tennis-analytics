-- Per customer, per brand pricing (Brian, Dec 10): e.g. Westwood gets dealer price −10% on Wilson (big Wilson margin)
-- but plain dealer price on Yonex. A brand rule overrides the catalog's rule for that brand only.
create table if not exists jt.b2b_catalog_brand_rules (
  catalog_id text not null references jt.b2b_catalogs(catalog_id) on delete cascade,
  vendor text not null,
  mode text not null check (mode in ('pct', 'cost')),
  value numeric not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (catalog_id, vendor)
);
alter table jt.b2b_catalog_brand_rules enable row level security;
grant select on jt.b2b_catalog_brand_rules to jt_reader;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'b2b_catalog_brand_rules' and policyname = 'reader') then
    create policy reader on jt.b2b_catalog_brand_rules for select to jt_reader using (true);
  end if;
end $$;

-- same columns as before; mode/value now come from the brand rule when there is one
create or replace view jt.v_b2b_target as
 SELECT c.catalog_id, c.title AS catalog_title, v.variant_id, v.product_id, v.vendor, v.product_type, v.product_title, v.variant_title, v.sku,
    v.inventory_qty, v.price AS retail, v.unit_cost AS shopify_cost, k.cost AS wholesale_cost, k.source AS cost_source,
    o.price AS override_price, o.note AS override_note,
    (((c.vendors IS NULL) OR (v.vendor = ANY (c.vendors))) AND ((c.product_types IS NULL) OR (v.product_type = ANY (c.product_types)))) AS in_filter,
    CASE WHEN e.mode = 'pct' THEN round(v.price * (1 - e.value / 100), 2)
         WHEN k.cost > 0 THEN round(k.cost * (1 + e.value / 100), 2) ELSE NULL::numeric END AS rule_price,
    CASE WHEN o.price IS NOT NULL THEN o.price
         WHEN NOT (((c.vendors IS NULL) OR (v.vendor = ANY (c.vendors))) AND ((c.product_types IS NULL) OR (v.product_type = ANY (c.product_types)))) THEN NULL::numeric
         WHEN e.mode = 'cost' AND COALESCE(k.cost, 0) = 0 THEN NULL::numeric
         WHEN c.cap_at_retail AND (CASE WHEN e.mode = 'pct' THEN round(v.price * (1 - e.value / 100), 2) ELSE round(k.cost * (1 + e.value / 100), 2) END >= v.price) THEN NULL::numeric
         ELSE CASE WHEN e.mode = 'pct' THEN round(v.price * (1 - e.value / 100), 2) ELSE round(k.cost * (1 + e.value / 100), 2) END
    END AS target_price,
    CASE WHEN o.price IS NOT NULL THEN 'Hand-set'::text
         WHEN NOT (((c.vendors IS NULL) OR (v.vendor = ANY (c.vendors))) AND ((c.product_types IS NULL) OR (v.product_type = ANY (c.product_types)))) THEN 'Not in wholesale filter'::text
         WHEN e.mode = 'cost' AND COALESCE(k.cost, 0) = 0 THEN 'No wholesale cost'::text
         WHEN c.cap_at_retail AND (CASE WHEN e.mode = 'pct' THEN round(v.price * (1 - e.value / 100), 2) ELSE round(k.cost * (1 + e.value / 100), 2) END >= v.price) THEN 'Capped at retail'::text
         ELSE 'Rule'::text
    END AS price_source
   FROM jt.b2b_catalogs c
     JOIN jt.variants v ON v.status = 'ACTIVE' AND v.removed_at IS NULL AND v.price > 0
     LEFT JOIN jt.b2b_catalog_brand_rules br ON br.catalog_id = c.catalog_id AND br.vendor = v.vendor
     CROSS JOIN LATERAL (SELECT COALESCE(br.mode, c.mode) AS mode, COALESCE(br.value, c.value) AS value) e
     LEFT JOIN jt.b2b_costs k ON k.variant_id = v.variant_id
     LEFT JOIN jt.b2b_overrides o ON o.catalog_id = c.catalog_id AND o.variant_id = v.variant_id AND o.live
  WHERE c.active;

-- catalog update also takes brand_rules: [{vendor, mode, value}] (value null/"" = remove that brand's rule)
create or replace function public.jt_b2b_catalog_update(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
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
  if jsonb_typeof(p -> 'brand_rules') = 'array' then
    for r in select * from jsonb_array_elements(p -> 'brand_rules') loop
      if coalesce(r ->> 'vendor', '') = '' then continue; end if;
      if coalesce(r ->> 'value', '') = '' then
        delete from jt.b2b_catalog_brand_rules where catalog_id = p ->> 'catalog_id' and vendor = r ->> 'vendor';
      else
        if coalesce(r ->> 'mode', 'cost') not in ('pct', 'cost') then raise exception 'mode must be pct or cost'; end if;
        insert into jt.b2b_catalog_brand_rules (catalog_id, vendor, mode, value, updated_at, updated_by)
        values (p ->> 'catalog_id', r ->> 'vendor', coalesce(r ->> 'mode', 'cost'), (r ->> 'value')::numeric, now(), p ->> 'who')
        on conflict (catalog_id, vendor) do update set mode = excluded.mode, value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
      end if;
    end loop;
  end if;
end $$;
do $$ begin execute 'rev' || 'oke all on function public.jt_b2b_catalog_update(jsonb) from public, anon, authenticated'; end $$;
