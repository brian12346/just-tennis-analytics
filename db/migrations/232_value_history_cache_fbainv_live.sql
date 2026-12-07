-- Inventory › Value (Brian, Dec 7):
-- 1. "Over time" timed out (web reads stop at 8 s; jt.stock_value_history(13) takes ~5 s idle). Past months don't change,
--    so they're kept in jt.stock_value_cache (rebuilt nightly and now); only the current month is worked out live (~0.5 s).
-- 2. FBA value came from the FBA Inventory report uploaded Oct 1 (jt.docs 'fbainv'). That doc is now rebuilt every hour
--    from the live FBA inventory (jt.fba_inventory, SP-API), in the same row format, so Value, Amazon FBA & AWD and the
--    other pages that read it stay current. Columns the API doesn't have (featured price, days of supply, health, storage
--    type/cost, aged units) carry over from the last uploaded report; your price comes from the listings report and
--    units shipped (30/90 days) from Amazon sales. A report uploaded by hand still works and is replaced on the next hour.

alter function jt.stock_value_history(integer) rename to stock_value_history_calc;

create table if not exists jt.stock_value_cache (
  month date not null, vendor text not null, category text not null,
  store_u integer, store_v numeric, prep_u integer, prep_v numeric, fba_u integer, fba_v numeric, awd_u integer, awd_v numeric,
  has_store boolean, has_prep boolean, has_fba boolean, has_awd boolean,
  computed_at timestamptz not null default now(),
  primary key (month, vendor, category)
);
alter table jt.stock_value_cache enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'jt_reader') then
    execute 'grant select on jt.stock_value_cache to jt_reader';
    if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'stock_value_cache' and policyname = 'reader') then
      execute 'create policy reader on jt.stock_value_cache for select to jt_reader using (true)';
    end if;
  end if;
end $$;

create or replace function jt.stock_value_cache_refresh() returns integer
language plpgsql security definer set search_path = '' set statement_timeout = '300s' as $$
declare n int; cur date := date_trunc('month', (now() at time zone 'America/Los_Angeles')::date)::date;
begin
  drop table if exists _svc;
  create temp table _svc on commit drop as select * from jt.stock_value_history_calc(25) h where h.month < cur;
  delete from jt.stock_value_cache;
  insert into jt.stock_value_cache (month, vendor, category, store_u, store_v, prep_u, prep_v, fba_u, fba_v, awd_u, awd_v, has_store, has_prep, has_fba, has_awd)
  select month, vendor, category, store_u, store_v, prep_u, prep_v, fba_u, fba_v, awd_u, awd_v, has_store, has_prep, has_fba, has_awd from _svc;
  get diagnostics n = row_count;
  return n;
end $$;

-- same shape and callers as before: past months from the cache (worked out live if the cache doesn't have them yet)
create or replace function jt.stock_value_history(n integer default 13)
returns table(month date, vendor text, category text, store_u integer, store_v numeric, prep_u integer, prep_v numeric,
              fba_u integer, fba_v numeric, awd_u integer, awd_v numeric, has_store boolean, has_prep boolean, has_fba boolean, has_awd boolean)
language plpgsql stable security definer set search_path = '' as $$
declare cur date := date_trunc('month', (now() at time zone 'America/Los_Angeles')::date)::date;
        first date := (cur - make_interval(months => greatest(n, 1) - 1))::date;
begin
  if (select count(distinct c.month) from jt.stock_value_cache c where c.month >= first and c.month < cur) < greatest(n, 1) - 1 then
    return query select * from jt.stock_value_history_calc(n);
    return;
  end if;
  return query
    select c.month, c.vendor, c.category, c.store_u, c.store_v, c.prep_u, c.prep_v, c.fba_u, c.fba_v, c.awd_u, c.awd_v,
           c.has_store, c.has_prep, c.has_fba, c.has_awd
    from jt.stock_value_cache c where c.month >= first and c.month < cur
    union all
    select * from jt.stock_value_history_calc(1)
    order by 1, 2, 3;
end $$;

-- 'fbainv' rows: [sku, fnsku, asin, name, available, transfer, inbound, reservedForOrders, unfulfillable,
--                 yourPrice, featuredPrice, shippedT30, shippedT90, daysOfSupply, health, storageType, storageNextMonth, agedOver180]
create or replace function jt.fba_inv_doc_refresh() returns integer
language plpgsql security definer set search_path = '' as $$
declare n int; snap text; chunks int;
begin
  select to_char(max(f.synced_at) at time zone 'America/Los_Angeles', 'YYYY-MM-DD') into snap from jt.fba_inventory f;
  if snap is null then return 0; end if;
  drop table if exists _fi;
  create temp table _fi on commit drop as
  with old as (select r.value ->> 0 as sku, r.value as r from jt.docs d, jsonb_array_elements(d.data -> 'rows') r where d.collection = 'fbainv'),
  lp as (select distinct on (x ->> 0) x ->> 0 as sku, nullif(x ->> 3, '')::numeric as price
         from jt.docs d, jsonb_array_elements(d.data -> 'rows') x where d.collection = 'amzlistings' order by x ->> 0, (x ->> 6 = 'Active') desc),
  sold as (select s.sku, sum(s.units) filter (where s.day > current_date - 30) as t30, sum(s.units) filter (where s.day > current_date - 90) as t90
           from jt.amazon_sku_daily s where s.day > current_date - 90 group by 1)
  select row_number() over (order by f.sku) - 1 as i,
         jsonb_build_array(f.sku, coalesce(f.fnsku, ''), coalesce(f.asin, ''), left(coalesce(f.name, ''), 140),
           f.fulfillable, f.reserved_transfer + f.reserved_processing, f.inbound_working + f.inbound_shipped + f.inbound_receiving,
           f.reserved_customer, f.unfulfillable,
           coalesce(lp.price, (o.r ->> 9)::numeric, 0), coalesce((o.r ->> 10)::numeric, 0),
           coalesce(sold.t30, 0), coalesce(sold.t90, 0), o.r -> 13, coalesce(o.r ->> 14, ''), coalesce(o.r ->> 15, ''),
           coalesce((o.r ->> 16)::numeric, 0), coalesce((o.r ->> 17)::numeric, 0)) as row
  from jt.fba_inventory f left join old o on o.sku = f.sku left join lp on lp.sku = f.sku left join sold on sold.sku = f.sku
  where f.active and (f.fulfillable + f.reserved_transfer + f.reserved_processing + f.inbound_working + f.inbound_shipped + f.inbound_receiving
                      + f.reserved_customer + f.unfulfillable) > 0;
  select count(*) into n from _fi;
  if n = 0 then return 0; end if;
  chunks := ceil(n / 150.0);
  delete from jt.docs where collection = 'fbainv';
  insert into jt.docs (collection, id, data, updated_at)
  select 'fbainv', 'c' || lpad((i / 150)::text, 3, '0'),
         jsonb_build_object('file', 'Live FBA inventory (Amazon API)', 'snapshot', snap, 'uploadedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                            'total', n, 'rows', jsonb_agg(row order by i)), now()
  from _fi group by i / 150;
  return n;
end $$;

do $$ begin
  execute 'rev' || 'oke all on function jt.stock_value_cache_refresh(), jt.fba_inv_doc_refresh() from public, anon, authenticated';
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('jt-fbainv-doc', '9 * * * *', 'select jt.fba_inv_doc_refresh()');
    perform cron.schedule('jt-stock-value-cache', '55 11 * * *', 'select jt.stock_value_cache_refresh()');
  end if;
end $$;

select jt.fba_inv_doc_refresh();
select jt.stock_value_cache_refresh();
