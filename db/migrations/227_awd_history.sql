-- AWD units on a past day, rebuilt from shipments: start from the latest daily stock snapshot (jt.stock_daily, which has
-- AWD from Nov 2026) and walk back — take off what arrived at AWD since (AWD inbound shipments) and add back what AWD
-- sent to FBA since (FBA shipments whose ship-from is an AWD node). Checked against the real daily AWD numbers in
-- Nov 2026: within about 0.3% at Nov 5. AWD's shipment list starts mid-Jan 2025, so earlier months aren't rebuilt.
create or replace function jt.awd_units_at(p_day date)
returns table(variant_id bigint, units integer)
language sql stable security definer set search_path to '' as $function$
  with anchor as (select max(day) as day from jt.stock_daily where awd is not null),
  sk as (select c.sku, c.variant_id, coalesce(c.map_units, 1) as per from jt.mv_amz_sku_cost c where c.variant_id is not null),
  mv as (
    select (s.created_at at time zone 'America/Los_Angeles')::date as d, i.sku,
           coalesce(nullif(i.qty_received, 0), case when s.status in ('CLOSED', 'CANCELLED', 'DELETED') then 0 else i.qty_expected end) as q
    from jt.inbound_shipments s join jt.inbound_shipment_items i on i.shipment_id = s.id
    where s.kind = 'AWD' and s.status not in ('CANCELLED', 'DELETED')
    union all
    select (coalesce(s.created_at, to_timestamp(substring(s.name from '\((\d\d/\d\d/\d{4} \d\d:\d\d)\)'), 'MM/DD/YYYY HH24:MI'))
              at time zone 'America/Los_Angeles')::date, i.sku, -coalesce(nullif(i.qty_received, 0), i.qty_expected)
    from jt.inbound_shipments s join jt.inbound_shipment_items i on i.shipment_id = s.id
    where s.kind = 'FBA' and s.status not in ('CANCELLED', 'DELETED')
      and (s.raw->'ShipFromAddress'->>'Name' ~* '^IU[A-Z]{2}\M|AWD')
  ),
  after as (select sk.variant_id, sum(mv.q * sk.per) as q from mv join sk using (sku), anchor
            where mv.d > p_day and mv.d <= anchor.day group by 1),
  now as (select d.variant_id, d.awd from jt.stock_daily d, anchor where d.day = anchor.day)
  select v.variant_id, greatest(coalesce(n.awd, 0) - coalesce(a.q, 0), 0)::int
  from (select variant_id from now union select variant_id from after) v
  left join now n using (variant_id) left join after a using (variant_id)
  where p_day >= '2025-01-31' and greatest(coalesce(n.awd, 0) - coalesce(a.q, 0), 0) > 0
$function$;

-- Inventory value "Over time": a past month without a daily snapshot gets its AWD from jt.awd_units_at (month end).
create or replace function jt.stock_value_history(n integer default 13)
returns table(month date, vendor text, category text, store_u integer, store_v numeric, prep_u integer, prep_v numeric,
              fba_u integer, fba_v numeric, awd_u integer, awd_v numeric, has_store boolean, has_prep boolean, has_fba boolean, has_awd boolean)
language sql stable security definer set search_path to '' as $function$
  with t as (select (now() at time zone 'America/Los_Angeles')::date as today),
  m as (select (date_trunc('month', t.today) - make_interval(months => g))::date as month, g = 0 as cur from t, generate_series(0, greatest(n, 1) - 1) g),
  me as (select m.month, m.cur, ((m.month + interval '1 month')::timestamp at time zone 'America/Los_Angeles') as cut,
                (select max(d.day) from jt.stock_daily d where d.day >= m.month and d.day < (m.month + interval '1 month')::date) as snap,
                exists (select 1 from jt.fba_ledger_monthly l where l.month = m.month) as has_ledger,
                ((m.month + interval '1 month')::date - 1) as last_day
         from m),
  skus as (select c.sku, c.variant_id, coalesce(c.map_units, 1) as per from jt.mv_amz_sku_cost c where c.variant_id is not null),
  u as (
    select me.month, d.variant_id, d.store as su, d.prep as pu, d.fba as fu, d.awd as au from me join jt.stock_daily d on d.day = me.snap where me.cur
    union all
    select me.month, i.variant_id, greatest(i.end_units, 0), 0, 0, 0 from me join jt.inventory_monthly i on i.month = me.month where not me.cur and i.end_units > 0
    union all
    select me.month, x.variant_id, 0, x.q, 0, 0 from me cross join lateral (
        select p.variant_id, sum(p.qty_after)::int as q from (select distinct on (pm.variant_id, pm.amazon_sku) pm.variant_id, pm.qty_after
          from jt.prep_moves pm where pm.at < me.cut order by pm.variant_id, pm.amazon_sku, pm.at desc, pm.id desc) p group by 1 having sum(p.qty_after) > 0) x
      where not me.cur
    union all
    select me.month, s.variant_id, 0, 0, sum(l.end_units * s.per)::int, 0 from me join jt.fba_ledger_monthly l on l.month = me.month and l.disposition = 'SELLABLE'
      join skus s on s.sku = l.sku where not me.cur and me.has_ledger group by 1, 2
    union all
    select me.month, d.variant_id, 0, 0, d.fba, 0 from me join jt.stock_daily d on d.day = me.snap where not me.cur and not me.has_ledger and d.fba > 0
    union all
    select me.month, d.variant_id, 0, 0, 0, d.awd from me join jt.stock_daily d on d.day = me.snap where not me.cur and d.awd > 0
    union all
    -- no daily snapshot that month: AWD rebuilt from shipments at the month's last day
    select me.month, a.variant_id, 0, 0, 0, a.units from me cross join lateral jt.awd_units_at(me.last_day) a where not me.cur and me.snap is null
  )
  select me.month, coalesce(nullif(trim(v.vendor), ''), 'Unknown vendor'), coalesce(nullif(trim(v.product_type), ''), 'No category'),
    sum(u.su)::int, round(sum(u.su * coalesce(v.unit_cost, 0)), 2), sum(u.pu)::int, round(sum(u.pu * coalesce(v.unit_cost, 0)), 2),
    sum(u.fu)::int, round(sum(u.fu * coalesce(v.unit_cost, 0)), 2), sum(u.au)::int, round(sum(u.au * coalesce(v.unit_cost, 0)), 2),
    bool_or(me.cur and me.snap is not null) or bool_or(exists (select 1 from jt.inventory_monthly i where i.month = me.month)),
    bool_or(me.cur and me.snap is not null) or bool_or(exists (select 1 from jt.prep_moves p where p.at < me.cut)),
    bool_or(me.cur and me.snap is not null) or bool_or(me.has_ledger) or bool_or(me.snap is not null),
    bool_or(me.snap is not null) or bool_or(me.last_day >= '2025-01-31')
  from me join u on u.month = me.month left join jt.variants v on v.variant_id = u.variant_id
  group by 1, 2, 3
  order by 1, 2, 3
$function$;
