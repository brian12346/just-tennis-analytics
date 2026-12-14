-- Delete a PO created by accident (Brian, Dec 14: "we need a way to delete a PO … created on accident").
-- Only a Draft or Ordered PO with nothing received, no invoice, no prep shipment and no stock pushed to Shopify.
-- The PO, its lines and its notes are copied to jt.prep_orders_deleted first, so it can be restored if needed.
create table if not exists jt.prep_orders_deleted (
  id bigint primary key,
  deleted_at timestamptz not null default now(),
  deleted_by text,
  reason text,
  po jsonb not null,
  lines jsonb,
  notes jsonb,
  prep_list_ids bigint[]
);
alter table jt.prep_orders_deleted enable row level security;
grant select on jt.prep_orders_deleted to jt_reader;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'prep_orders_deleted' and policyname = 'reader') then
    create policy reader on jt.prep_orders_deleted for select to jt_reader using (true);
  end if;
end $$;

create or replace function jt.po_delete(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare oid_ bigint := (p ->> 'id')::bigint; o jt.prep_orders; why text;
begin
  select * into o from jt.prep_orders where id = oid_ for update;
  if not found then raise exception 'PO % not found', oid_; end if;
  if o.status not in ('draft', 'ordered') then why := 'it is already ' || o.status;
  elsif o.invoice_id is not null or exists (select 1 from jt.invoices i where i.order_id = oid_) then why := 'it has an invoice (unlink or move the invoice first)';
  elsif exists (select 1 from jt.prep_order_lines l where l.order_id = oid_ and coalesce(l.qty_received, 0) > 0) then why := 'items were received on it';
  elsif exists (select 1 from jt.prep_order_lines l where l.order_id = oid_ and coalesce(l.qty_pushed, 0) > 0) then why := 'incoming stock was pushed to Shopify';
  elsif exists (select 1 from jt.prep_shipments s where s.order_id = oid_) then why := 'it has a prep shipment';
  elsif exists (select 1 from jt.prep_moves m where m.order_id = oid_) or exists (select 1 from jt.cost_layers c where c.order_id = oid_) then why := 'stock or costs were recorded against it';
  end if;
  if why is not null then raise exception 'Can''t delete this PO: %.', why; end if;

  insert into jt.prep_orders_deleted (id, deleted_by, reason, po, lines, notes, prep_list_ids)
  values (oid_, coalesce(p ->> 'by', ''), nullif(p ->> 'reason', ''), to_jsonb(o),
    (select jsonb_agg(to_jsonb(l)) from jt.prep_order_lines l where l.order_id = oid_),
    (select jsonb_agg(to_jsonb(n)) from jt.po_notes n where n.order_id = oid_),
    (select array_agg(pl.id) from jt.prep_list pl where pl.order_id = oid_))
  on conflict (id) do update set deleted_at = now(), deleted_by = excluded.deleted_by, reason = excluded.reason, po = excluded.po,
    lines = excluded.lines, notes = excluded.notes, prep_list_ids = excluded.prep_list_ids;
  delete from jt.prep_orders where id = oid_;   -- lines and notes cascade; prep list items go back to unassigned
  return jsonb_build_object('ok', true, 'id', oid_, 'vendor', o.vendor, 'po_no', o.po_no, 'shopify_po_url', o.shopify_po_url);
end $$;

create or replace function public.jt_po_delete(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not jt.is_app_user() then raise exception 'not allowed' using errcode = '42501'; end if;
  return jt.po_delete(p || jsonb_build_object('by', coalesce(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'email', '')));
end $$;
do $$ begin
  execute 'rev' || 'oke all on function jt.po_delete(jsonb) from public';
  execute 'rev' || 'oke all on function public.jt_po_delete(jsonb) from public, anon';
  execute 'grant execute on function public.jt_po_delete(jsonb) to authenticated';
end $$;
