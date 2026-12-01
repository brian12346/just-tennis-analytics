-- Inventory value "Over time": a past month's FBA came only from Amazon's monthly inventory ledger, which arrives days
-- after the month ends — so last month showed "no data". Until that month's ledger is in, use the daily stock snapshot
-- (jt.stock_daily) from the month's last day.
create or replace function jt.stock_value_history(n integer default 13)
returns table(month date, vendor text, category text, store_u integer, store_v numeric, prep_u integer, prep_v numeric,
              fba_u integer, fba_v numeric, awd_u integer, awd_v numeric, has_store boolean, has_prep boolean, has_fba boolean, has_awd boolean)
language sql stable security definer set search_path to '' as $function$
  with t as (select (now() at time zone 'America/Los_Angeles')::date as today),
  m as (select (date_trunc('month', t.today) - make_interval(months => g))::date as month, g = 0 as cur from t, generate_series(0, greatest(n, 1) - 1) g),
  me as (select m.month, m.cur, ((m.month + interval '1 month')::timestamp at time zone 'America/Los_Angeles') as cut,
                (select max(d.day) from jt.stock_daily d where d.day >= m.month and d.day < (m.month + interval '1 month')::date) as snap,
                exists (select 1 from jt.fba_ledger_monthly l where l.month = m.month) as has_ledger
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
    -- no ledger for that month yet: the last daily snapshot of the month
    select me.month, d.variant_id, 0, 0, d.fba, 0 from me join jt.stock_daily d on d.day = me.snap where not me.cur and not me.has_ledger and d.fba > 0
    union all
    select me.month, d.variant_id, 0, 0, 0, d.awd from me join jt.stock_daily d on d.day = me.snap where not me.cur and d.awd > 0
  )
  select me.month, coalesce(nullif(trim(v.vendor), ''), 'Unknown vendor'), coalesce(nullif(trim(v.product_type), ''), 'No category'),
    sum(u.su)::int, round(sum(u.su * coalesce(v.unit_cost, 0)), 2), sum(u.pu)::int, round(sum(u.pu * coalesce(v.unit_cost, 0)), 2),
    sum(u.fu)::int, round(sum(u.fu * coalesce(v.unit_cost, 0)), 2), sum(u.au)::int, round(sum(u.au * coalesce(v.unit_cost, 0)), 2),
    bool_or(me.cur and me.snap is not null) or bool_or(exists (select 1 from jt.inventory_monthly i where i.month = me.month)),
    bool_or(me.cur and me.snap is not null) or bool_or(exists (select 1 from jt.prep_moves p where p.at < me.cut)),
    bool_or(me.cur and me.snap is not null) or bool_or(me.has_ledger) or bool_or(me.snap is not null),
    bool_or(me.snap is not null)
  from me join u on u.month = me.month left join jt.variants v on v.variant_id = u.variant_id
  group by 1, 2, 3
  order by 1, 2, 3
$function$;
