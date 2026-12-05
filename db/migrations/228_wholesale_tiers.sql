-- Wholesale (B2B) tiers, the prices we push to each tier's Shopify price list, and wholesale applications.
-- Hand-off: project doc claude/seller-sage-wholesale-handoff.md (Dec 5, 2026).
-- pct20/pct25 are native % off price lists in Shopify (no job). cost15/cost10 get fixed prices from the
-- nightly job b2b_prices (sync/b2b.py): cost × (1 + value/100), no cap at retail (Brian, Dec 5: cost-plus even on sale items).

create table if not exists jt.b2b_tiers (
  key text primary key,
  label text not null,
  kind text not null check (kind in ('pct_off', 'cost_plus')),
  value numeric not null,
  catalog_id text not null,
  price_list_id text not null,
  active boolean not null default true
);

insert into jt.b2b_tiers (key, label, kind, value, catalog_id, price_list_id) values
  ('pct20',  '20% off list', 'pct_off',   20, 'gid://shopify/CompanyLocationCatalog/179963822365', 'gid://shopify/PriceList/35248865565'),
  ('pct25',  '25% off list', 'pct_off',   25, 'gid://shopify/CompanyLocationCatalog/179963855133', 'gid://shopify/PriceList/35248898333'),
  ('cost15', 'Cost + 15%',   'cost_plus', 15, 'gid://shopify/CompanyLocationCatalog/179963887901', 'gid://shopify/PriceList/35248931101'),
  ('cost10', 'Cost + 10%',   'cost_plus', 10, 'gid://shopify/CompanyLocationCatalog/179963920669', 'gid://shopify/PriceList/35248963869')
on conflict (key) do nothing;

-- what we last pushed to Shopify, per tier per variant
create table if not exists jt.b2b_fixed_prices (
  tier_key text not null references jt.b2b_tiers (key),
  variant_id bigint not null,
  price numeric not null,
  compare_at numeric,
  pushed_at timestamptz not null default now(),
  primary key (tier_key, variant_id)
);

-- retail price last written to the variant metafield custom.list_price
create table if not exists jt.b2b_list_prices (
  variant_id bigint primary key,
  price numeric not null,
  pushed_at timestamptz not null default now()
);

create table if not exists jt.wholesale_applications (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  status text not null default 'new' check (status in ('new', 'reviewing', 'approved', 'declined')),
  business_name text, dba text, business_type text, ein text, website text,
  ship_to jsonb, bill_to jsonb,
  contact_name text, contact_title text, email text, phone text,
  permit_number text, permit_state text, resale_cert_path text, own_use_items boolean,
  opening_order_amount numeric, opening_order_categories text[], first_order_date date,
  credit_limit_requested numeric, terms_requested text check (terms_requested in ('prepay', 'net30')),
  trade_references jsonb, personal_guarantee boolean,
  agreement_version text, signed_name text, signed_title text, signed_at timestamptz, signed_ip inet, user_agent text,
  tier_key text references jt.b2b_tiers (key), credit_limit_approved numeric, terms_approved text,
  permit_verified_at timestamptz, review_notes text, reviewed_by text, reviewed_at timestamptz,
  shopify_company_id text, shopify_location_id text, shopify_contact_id text
);
create index if not exists wholesale_applications_status on jt.wholesale_applications (status, created_at desc);

-- no public access: inserts come from the wholesale-apply edge function (service role), reads from the admin screen
alter table jt.b2b_tiers enable row level security;
alter table jt.b2b_fixed_prices enable row level security;
alter table jt.b2b_list_prices enable row level security;
alter table jt.wholesale_applications enable row level security;
revoke all on jt.b2b_tiers, jt.b2b_fixed_prices, jt.b2b_list_prices, jt.wholesale_applications from anon;

-- private bucket for resale certificates (applications/<id>/<file>); signed URLs only
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('wholesale-certs', 'wholesale-certs', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png'])
    on conflict (id) do nothing;
  end if;
exception when insufficient_privilege then
  raise notice 'wholesale-certs bucket: no rights here, create it in the Supabase dashboard';
end $$;

-- the nightly job runs only once this is true (after the app has write_products and the first run is checked)
insert into jt.settings (key, value) values ('b2b_prices', '{"nightly": false}'::jsonb) on conflict (key) do nothing;
