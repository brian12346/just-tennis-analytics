-- Delete a PO created by accident (Brian, Dec 14). Seller Sage already deletes a PO that has nothing received
-- (jt.prep_order_delete, via jt.po_delete which also drops its draft invoices); the button is now in the PO header.
-- From now on a deleted PO is copied to jt.prep_orders_deleted first (PO, lines, notes), so it can be restored.
create table if not exists jt.prep_orders_deleted (
  id bigint primary key,
  deleted_at timestamptz not null default now(),
  deleted_by text,
  po jsonb not null,
  lines jsonb,
  notes jsonb,
  invoice_ids bigint[],
  prep_list_ids bigint[]
);
alter table jt.prep_orders_deleted enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'jt_reader') then
    execute 'grant select on jt.prep_orders_deleted to jt_reader';
    if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'prep_orders_deleted' and policyname = 'reader') then
      execute 'create policy reader on jt.prep_orders_deleted for select to jt_reader using (true)';
    end if;
  end if;
end $$;

create or replace function jt.prep_order_delete(p jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare st text; oid_ bigint := (p->>'id')::bigint;
begin
  select status into st from jt.prep_orders where id = oid_ for update;
  if st is null then return false; end if;
  if st in ('partial', 'received', 'qb_ready', 'complete') or exists (select 1 from jt.prep_order_lines where order_id = oid_ and qty_received > 0) then
    raise exception 'a received order can''t be deleted';
  end if;
  insert into jt.prep_orders_deleted (id, deleted_by, po, lines, notes, invoice_ids, prep_list_ids)
  select o.id, coalesce(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'email', p->>'by', ''), to_jsonb(o),
    (select jsonb_agg(to_jsonb(l)) from jt.prep_order_lines l where l.order_id = oid_),
    (select jsonb_agg(to_jsonb(n)) from jt.po_notes n where n.order_id = oid_),
    (select array_agg(i.id) from jt.invoices i where i.order_id = oid_ or i.id = o.invoice_id),
    (select array_agg(pl.id) from jt.prep_list pl where pl.order_id = oid_)
  from jt.prep_orders o where o.id = oid_
  on conflict (id) do update set deleted_at = now(), deleted_by = excluded.deleted_by, po = excluded.po, lines = excluded.lines,
    notes = excluded.notes, invoice_ids = excluded.invoice_ids, prep_list_ids = excluded.prep_list_ids;
  delete from jt.prep_orders where id = oid_;
  return true;
end $$;
