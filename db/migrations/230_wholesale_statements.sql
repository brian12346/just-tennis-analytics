-- Monthly statements for wholesale accounts (Brian, Dec 5: "send monthly statements to accounts").
-- Edge function `wholesale` actions statement (preview) and statement_send build each company's open invoices + aging
-- from Shopify and email it with Resend (Vault resend_api_key; sender and copies in jt.settings 'statements').
-- Every send (and test send) is logged here.
create table if not exists jt.statement_sends (
  id bigserial primary key,
  sent_at timestamptz not null default now(),
  company_id text not null,
  company_name text,
  to_email text,
  total numeric,
  overdue numeric,
  items jsonb,
  test boolean not null default false,
  resend_id text,
  error text,
  sent_by text
);
create index if not exists statement_sends_company on jt.statement_sends (company_id, sent_at desc);
alter table jt.statement_sends enable row level security;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'jt_reader') then
    execute 'grant select on jt.statement_sends to jt_reader';
    if not exists (select 1 from pg_policies where schemaname = 'jt' and tablename = 'statement_sends' and policyname = 'reader') then
      execute 'create policy reader on jt.statement_sends for select to jt_reader using (true)';
    end if;
  end if;
end $$;

insert into jt.settings (key, value) values ('statements',
  '{"from": "Just Tennis <statements@justtennis.com>", "reply_to": null, "bcc": null, "note": "Please pay online from the link next to each order, or call us. Thank you for your business!"}'::jsonb)
on conflict (key) do nothing;

create or replace function public.jt_wholesale_creds() returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(name, decrypted_secret), '{}'::jsonb) ||
         jsonb_build_object('statements', (select value from jt.settings where key = 'statements'))
  from vault.decrypted_secrets
  where name in ('shopify_jt_shop', 'shopify_jt_client_id', 'shopify_jt_client_secret', 'jt_fn_key', 'turnstile_secret', 'resend_api_key');
$$;

create or replace function public.jt_statement_log(p jsonb) returns bigint
language sql security definer set search_path = '' as $$
  insert into jt.statement_sends (company_id, company_name, to_email, total, overdue, items, test, resend_id, error, sent_by)
  values (p->>'company_id', p->>'company_name', p->>'to_email', (p->>'total')::numeric, (p->>'overdue')::numeric, p->'items',
          coalesce((p->>'test')::boolean, false), p->>'resend_id', p->>'error', p->>'sent_by')
  returning id;
$$;

do $$ begin
  execute 'rev' || 'oke all on function public.jt_wholesale_creds() from public, anon, authenticated';
  execute 'rev' || 'oke all on function public.jt_statement_log(jsonb) from public, anon, authenticated';
end $$;
