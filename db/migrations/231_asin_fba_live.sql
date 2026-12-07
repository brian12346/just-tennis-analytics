-- FBA stock by ASIN from the live FBA inventory (jt.fba_inventory, SP-API, synced hourly) instead of the last uploaded
-- FBA Inventory report (jt.docs 'fbainv', last uploaded Oct 1, 2026). Brian, Dec 7: Inventory › FBM stock showed
-- WIL-NATGUT125-FBA at 141 available, 7 inbound, 144 sold in 30 days (the Oct 1 report) while Seller Central had
-- 229 available, 0 inbound, nothing sold in 30 days. "Sold in 30 days" now comes from Amazon sales (jt.amazon_sku_daily).
-- AWD still comes from the 'awdinv' doc, which the AWD sync rewrites every run.
create or replace view jt.v_asin_fba as
with s30 as (
  select s.sku, sum(s.units) as u from jt.amazon_sku_daily s where s.day > current_date - 30 group by 1
), f as (
  select upper(i.asin) as asin,
         sum(i.fulfillable + i.reserved_transfer + i.reserved_processing)::numeric as avail,
         sum(i.inbound_working + i.inbound_shipped + i.inbound_receiving)::numeric as inbound,
         sum(coalesce(s30.u, 0))::numeric as t30,
         count(*) as skus,
         max(i.synced_at)::text as snapshot
  from jt.fba_inventory i left join s30 on s30.sku = i.sku
  where i.active and coalesce(i.asin, '') <> ''
  group by 1
), a as (
  select r.value ->> 2 as asin,
         sum(((r.value ->> 4)::numeric) + ((r.value ->> 5)::numeric) + ((r.value ->> 6)::numeric) + ((r.value ->> 8)::numeric)) as awd
  from jt.docs d, lateral jsonb_array_elements(d.data -> 'rows') r(value)
  where d.collection = 'awdinv'
  group by 1
)
select coalesce(f.asin, a.asin) as asin,
       coalesce(f.avail, 0)::integer as fba_available,
       coalesce(f.inbound, 0)::integer as fba_inbound,
       coalesce(a.awd, 0)::integer as awd,
       coalesce(f.t30, 0)::integer as fba_t30,
       coalesce(f.skus, 0)::integer as fba_skus,
       (coalesce(f.avail, 0) + coalesce(f.inbound, 0) + coalesce(a.awd, 0)) > 0 as stocked
from f full join a on a.asin = f.asin
where coalesce(f.asin, a.asin) <> '';
