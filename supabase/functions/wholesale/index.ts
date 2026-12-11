// Wholesale applications and approvals (migrations 228–229, hand-off claude/seller-sage-wholesale-handoff.md §4–5).
//
// Public (no sign-in), from justtennis.com/pages/wholesale:
//   POST multipart/form-data: the form fields (names below), `cert` (resale certificate, PDF/JPG/PNG ≤ 10 MB),
//   `cf-turnstile-response` (Cloudflare Turnstile token), `company_website` (hidden spam trap: must be empty),
//   `agree` = "true". Addresses as ship_address1, ship_city, ship_state, ship_zip (and bill_… when different).
//   -> {ok: true, id} | {ok: false, error}
//
// Signed in (app user JWT, or SQL via jt.wholesale_call with x-jt-key), JSON {action, ...}:
//   cert    {id}                                 -> {url}  signed link to the certificate (10 minutes)
//   save    {id, status?, tier_key?, credit_limit_approved?, terms_approved?, permit_verified?, review_notes?}
//   terms                                        -> {templates: [{id, name, dueInDays}]}
//   approve {id, tier_key, credit_limit_approved, terms_approved: "prepay"|"net30", tax_exempt}
//           -> creates the Shopify company (contact + location, tax exemption, Net 30), puts the location on the tier's
//              catalog, company metafields, contact role, welcome email; saves the ids; status approved.
//              Re-running after a failure picks up where it stopped (ids saved as they are made).
//   decline {id, reason?}
//   accounts                                     -> {companies: [...], tiers, terms}  every Shopify B2B company with its
//                                                   locations' tier (from catalog), other catalogs, terms, tax, open balance
//   account_set {company_id, location_id, tier_key ("" = none), terms_days (0 = prepay), credit_limit, remove_catalog_ids?}
//   statement {company_id}                       -> {html, subject, to, total, overdue, items}  preview (open invoices + aging)
//   statement_send {company_ids: [...], test_to?} -> {results: [{company_id, ok, to, total, error?}]}  emails via Resend
//           (Vault resend_api_key; jt.settings statements {from, reply_to, bcc, note}); test_to sends to that address only
// Per-customer catalogs (Dec 10; tables from the Shopify session, pushed by edge function jt-pricelist):
//   ws_costs_save {rows: [{variant_id, cost, note?}]}           -> wholesale cost (jt.b2b_costs, source manual)
//   ws_costs_from_lists {vendor}                                 -> wholesale cost from the newest vendor price list
//   ws_vendor_discount {vendor, pct (null = remove)}             -> brand knob: wholesale cost = Shopify cost / (1 - pct%) where no list/hand-set
//   ws_catalog_update {catalog_id, mode?, value?, vendors?, product_types?, cap_at_retail?, limit_products?, title?, brand_rules?: [{vendor, mode, value|""}], push?}
//   ws_override_set {catalog_id, rows: [{variant_id, price ("" = clear), note?}], push?}
//   ws_sync {catalog_id?}                                        -> push to Shopify now (jt-pricelist sync)
//   ws_build {location_id, company_id?, title, mode, value, vendors?, product_types?, cap_at_retail?, limit_products?}
//           -> a customer's own catalog; the location comes off the shared tier catalogs
//   approve now builds the customer's own catalog from the tier's rule (instead of adding the shared tier catalog)
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-jt-key", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const VERSION = "2026-07";
const BUCKET = "wholesale-certs";
const RESELLER_STATES = new Set("AK AL AR AZ CA CO CT DC DE FL GA HI IA ID IL IN KS KY LA MA MD ME MI MN MO MS MT NC ND NE NH NJ NM NV NY OH OK OR PA RI SC SD TN TX UT VA VT WA WI WV WY".split(" "));

let credsCache: Record<string, any> | null = null, credsAt = 0;
async function creds(): Promise<Record<string, any>> {
  if (credsCache && Date.now() - credsAt < 300000) return credsCache;   // re-read every 5 minutes (secrets and settings change)
  const { data, error } = await admin.rpc("jt_wholesale_creds");
  if (error) throw new Error("credentials: " + error.message);
  credsCache = data || {}; credsAt = Date.now();
  return credsCache!;
}

async function caller(req: Request): Promise<string | null> {
  const c = await creds();
  const k = req.headers.get("x-jt-key");
  if (k && c.jt_fn_key && k === c.jt_fn_key) return "Claude dashboard";
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data } = await admin.auth.getUser(jwt);
  if (!data?.user) return null;
  const { data: ok } = await admin.rpc("jt_qbo_allowed", { uid: data.user.id });
  return ok ? (data.user.email || "app user") : null;
}

// ---------- Shopify (Just Tennis, same app credentials as `ship`)
let tok: { t: string; exp: number; shop: string } | null = null;
async function shopToken() {
  if (tok && Date.now() < tok.exp - 300000) return tok;
  const c = await creds();
  const shop = String(c.shopify_jt_shop || "").replace(/^https?:\/\//, "").replace(/\.myshopify\.com.*$/, "").replace(/\/$/, "");
  if (!shop || !c.shopify_jt_client_id || !c.shopify_jt_client_secret) throw new Error("Just Tennis Shopify credentials are missing in Vault.");
  const r = await fetch(`https://${shop}.myshopify.com/admin/oauth/access_token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.shopify_jt_client_id, client_secret: c.shopify_jt_client_secret }) });
  if (!r.ok) throw new Error(`Shopify sign-in failed (${r.status})`);
  const b = await r.json();
  tok = { t: b.access_token, exp: Date.now() + Number(b.expires_in || 86399) * 1000, shop };
  return tok;
}
async function gql(query: string, variables: Record<string, unknown> = {}) {
  const { t, shop } = await shopToken();
  const r = await fetch(`https://${shop}.myshopify.com/admin/api/${VERSION}/graphql.json`, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": t }, body: JSON.stringify({ query, variables }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || b.errors) {
    const m = (b.errors && (b.errors[0]?.message || JSON.stringify(b.errors))) || `Shopify error (${r.status})`;
    throw new Error(/access denied|scope/i.test(m) ? m + " — the Just Tennis Analytics app needs write_companies and payment terms access (Dev Dashboard)." : m);
  }
  return b.data;
}
const uerr = (p: any, what: string) => { const e = p?.userErrors || []; if (e.length) throw new Error(`${what}: ${e.map((x: any) => x.message).join("; ")}`); };

// ---------- public application
const s = (f: FormData, k: string, max = 200) => String(f.get(k) ?? "").trim().slice(0, max);
function addr(f: FormData, pre: string) {
  const a = { address1: s(f, pre + "address1"), address2: s(f, pre + "address2"), city: s(f, pre + "city", 80), state: s(f, pre + "state", 40).toUpperCase(),
    zip: s(f, pre + "zip", 20), country: (s(f, pre + "country", 2) || "US").toUpperCase() };
  return a.address1 ? a : null;
}
async function apply(req: Request) {
  const f = await req.formData().catch(() => null);
  if (!f) return json({ ok: false, error: "Send the form as multipart/form-data." }, 400);
  if (s(f, "company_website")) return json({ ok: true, id: null });                 // the hidden spam trap was filled: look fine, keep nothing
  const ip = (req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "").trim();
  const c = await creds();
  if (!c.turnstile_secret) return json({ ok: false, error: "Applications aren't open yet. Please call us." }, 503);
  const tv = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST",
    body: new URLSearchParams({ secret: c.turnstile_secret, response: s(f, "cf-turnstile-response", 4000), remoteip: ip }) }).then(r => r.json()).catch(() => ({}));
  if (!tv.success) return json({ ok: false, error: "Please complete the \"I'm human\" check and send it again." }, 400);

  const need: Record<string, string> = { business_name: "business name", contact_name: "your name", email: "email", phone: "phone",
    permit_number: "seller's permit number", signed_name: "typed signature" };
  for (const [k, label] of Object.entries(need)) if (!s(f, k)) return json({ ok: false, error: `Please fill in the ${label}.` }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s(f, "email"))) return json({ ok: false, error: "Please check the email address." }, 400);
  if (s(f, "agree") !== "true") return json({ ok: false, error: "Please accept the wholesale agreement." }, 400);
  const ship = addr(f, "ship_");
  if (!ship) return json({ ok: false, error: "Please fill in the shipping address." }, 400);
  const cert = f.get("cert");
  if (!(cert instanceof File) || !cert.size) return json({ ok: false, error: "Please attach your resale certificate." }, 400);
  if (cert.size > 10 * 1024 * 1024 || !/^(application\/pdf|image\/jpeg|image\/png)$/.test(cert.type)) return json({ ok: false, error: "The certificate must be a PDF, JPG or PNG under 10 MB." }, 400);

  let refs: unknown = null; try { refs = JSON.parse(s(f, "trade_references", 4000) || "null"); } catch (_) { refs = s(f, "trade_references", 2000) || null; }
  const cats = f.getAll("opening_order_categories").map(x => String(x).slice(0, 60)).slice(0, 20);
  const { data: id, error } = await admin.rpc("jt_wholesale_apply", { p: {
    business_name: s(f, "business_name"), dba: s(f, "dba"), business_type: s(f, "business_type", 60), ein: s(f, "ein", 20), website: s(f, "website"),
    ship_to: ship, bill_to: addr(f, "bill_") || ship, contact_name: s(f, "contact_name"), contact_title: s(f, "contact_title"),
    email: s(f, "email"), phone: s(f, "phone", 40), permit_number: s(f, "permit_number", 40), permit_state: s(f, "permit_state", 2) || ship.state,
    own_use_items: s(f, "own_use_items") === "true", opening_order_amount: s(f, "opening_order_amount", 20).replace(/[$,]/g, ""),
    opening_order_categories: cats, first_order_date: s(f, "first_order_date", 10), credit_limit_requested: s(f, "credit_limit_requested", 20).replace(/[$,]/g, ""),
    terms_requested: s(f, "terms_requested") === "net30" ? "net30" : "prepay", trade_references: refs, personal_guarantee: s(f, "personal_guarantee") === "true",
    agreement_version: s(f, "agreement_version", 20) || "1.0", signed_name: s(f, "signed_name"), signed_title: s(f, "signed_title"),
    signed_ip: ip, user_agent: req.headers.get("user-agent") || "" } });
  if (error) return json({ ok: false, error: /too_many/.test(error.message) ? "We've already received several applications from here — we'll be in touch." : "Something went wrong saving it. Please try again." }, error && /too_many/.test(error.message) ? 429 : 500);

  const ext = cert.type === "application/pdf" ? "pdf" : cert.type === "image/png" ? "png" : "jpg";
  const path = `applications/${id}/resale-certificate.${ext}`;
  const up = await admin.storage.from(BUCKET).upload(path, cert, { contentType: cert.type, upsert: true });
  if (!up.error) await admin.rpc("jt_wholesale_set", { p_id: id, p: { resale_cert_path: path } });
  return json({ ok: true, id });
}

// ---------- approve
async function getBoth(id: string): Promise<{ app: any; tiers: any[] }> {
  const { data, error } = await admin.rpc("jt_wholesale_get", { p_id: id });
  if (error) throw new Error(error.message);
  if (!data?.app) throw new Error("No such application.");
  return { app: data.app, tiers: data.tiers || [] };
}
const getApp = async (id: string) => (await getBoth(id)).app;
const set = async (id: string, p: Record<string, unknown>) => { const { error } = await admin.rpc("jt_wholesale_set", { p_id: id, p }); if (error) throw new Error(error.message); };
const caddr = (a: any, name: string) => a && ({ address1: a.address1, address2: a.address2 || undefined, city: a.city, zoneCode: a.state || undefined,
  zip: a.zip, countryCode: a.country || "US", recipient: name || undefined });

async function approve(b: any, who: string) {
  const { app: a, tiers } = await getBoth(b.id);
  if (a.status === "approved" && a.shopify_company_id && a.shopify_contact_id) return { ok: true, already: true, company_id: a.shopify_company_id };
  const tier = tiers.find((t: any) => t.key === b.tier_key && t.active);
  if (!tier) throw new Error("Pick a tier.");
  const net30 = b.terms_approved === "net30";
  await set(a.id, { tier_key: tier.key, credit_limit_approved: b.credit_limit_approved ?? "", terms_approved: net30 ? "net30" : "prepay",
    permit_verified: !!b.permit_verified, review_notes: b.review_notes ?? a.review_notes ?? "", reviewed_by: who });

  let termsId: string | undefined;
  if (net30) {
    const d = await gql(`{ paymentTermsTemplates(paymentTermsType: NET) { id dueInDays } }`);
    termsId = d.paymentTermsTemplates.find((t: any) => t.dueInDays === 30)?.id;
    if (!termsId) throw new Error("Shopify has no Net 30 payment terms template.");
  }
  const [first, ...rest] = String(a.contact_name || "").trim().split(/\s+/);
  const st = String(a.permit_state || a.ship_to?.state || "").toUpperCase();
  const taxExempt = b.tax_exempt !== false;
  let companyId = a.shopify_company_id, locationId = a.shopify_location_id, contactId = a.shopify_contact_id;

  // 1. company + location (+ contact when the email isn't a customer yet)
  if (!companyId) {
    const cu = await gql(`query($q: String!) { customers(first: 1, query: $q) { nodes { id } } }`, { q: `email:${a.email}` });
    const existing = cu.customers.nodes[0]?.id;
    const input: any = {
      company: { name: a.business_name, externalId: a.id, note: [a.dba && `DBA ${a.dba}`, `Wholesale application ${a.id}`, `Agreement v${a.agreement_version || "?"} signed ${a.signed_at || ""}`].filter(Boolean).join(" · ") },
      companyLocation: { name: a.dba || a.business_name, phone: a.phone || undefined, externalId: a.id,
        shippingAddress: caddr(a.ship_to, a.contact_name), billingAddress: caddr(a.bill_to || a.ship_to, a.contact_name),
        buyerExperienceConfiguration: { checkoutToDraft: false, editableShippingAddress: false, ...(termsId ? { paymentTermsTemplateId: termsId } : {}) },
        taxRegistrationId: a.permit_number || undefined,
        ...(taxExempt ? (RESELLER_STATES.has(st) ? { taxExemptions: [`US_${st}_RESELLER_EXEMPTION`] } : { taxExempt: true }) : {}) },
    };
    if (!existing) input.companyContact = { firstName: first || a.contact_name, lastName: rest.join(" ") || undefined, email: a.email, phone: a.phone || undefined, title: a.contact_title || undefined };
    const d = await gql(`mutation($i: CompanyCreateInput!) { companyCreate(input: $i) { company { id mainContact { id } locations(first: 1) { nodes { id } } } userErrors { field message } } }`, { i: input });
    uerr(d.companyCreate, "Creating the company");
    const co = d.companyCreate.company;
    companyId = co.id; locationId = co.locations.nodes[0]?.id; contactId = co.mainContact?.id;
    await set(a.id, { shopify_company_id: companyId, shopify_location_id: locationId, ...(contactId ? { shopify_contact_id: contactId } : {}) });
    if (!contactId && existing) {
      const d2 = await gql(`mutation($c: ID!, $u: ID!) { companyAssignCustomerAsContact(companyId: $c, customerId: $u) { companyContact { id } userErrors { message } } }`, { c: companyId, u: existing });
      uerr(d2.companyAssignCustomerAsContact, "Adding the existing customer as the contact");
      contactId = d2.companyAssignCustomerAsContact.companyContact.id;
      const d3 = await gql(`mutation($c: ID!, $k: ID!) { companyAssignMainContact(companyId: $c, companyContactId: $k) { userErrors { message } } }`, { c: companyId, k: contactId });
      uerr(d3.companyAssignMainContact, "Making them the main contact");
      await set(a.id, { shopify_contact_id: contactId });
    }
  }
  if (!locationId) {
    const d = await gql(`query($c: ID!) { company(id: $c) { locations(first: 1) { nodes { id } } mainContact { id } } }`, { c: companyId });
    locationId = d.company.locations.nodes[0]?.id; contactId = contactId || d.company.mainContact?.id;
    await set(a.id, { shopify_location_id: locationId, shopify_contact_id: contactId });
  }

  // 2. the customer's own catalog, priced from the tier's rule (cost + N% from wholesale cost, or N% off retail),
  //    limited to products that have a wholesale price; brand / category filters are set on Wholesale › Catalogs
  const existingCat = await gql(`query($l: ID!) { companyLocation(id: $l) { catalogs(first: 20) { nodes { id } } } }`, { l: locationId });
  const { data: own } = await admin.rpc("jt_b2b_catalog_ids");
  const hasOwn = (existingCat.companyLocation?.catalogs?.nodes || []).some((x: any) => (own || []).includes(x.id));
  let catalog: any = null;
  if (!hasOwn) catalog = await buildCatalog({ location_id: locationId, company_id: companyId, title: a.dba || a.business_name,
    mode: tier.kind === "pct_off" ? "pct" : "cost", value: tier.value, vendors: b.vendors || null, product_types: b.product_types || null,
    cap_at_retail: b.cap_at_retail !== false, limit_products: true }, who);

  // 3. company metafields
  const mf: any[] = [{ ownerId: companyId, namespace: "custom", key: "wholesale_tier", type: "single_line_text_field", value: tier.key },
    { ownerId: companyId, namespace: "custom", key: "agreement_version", type: "single_line_text_field", value: String(a.agreement_version || "1.0") }];
  const lim = Number(b.credit_limit_approved);
  if (lim > 0) mf.push({ ownerId: companyId, namespace: "custom", key: "credit_limit", type: "money", value: JSON.stringify({ amount: lim.toFixed(2), currency_code: "USD" }) });
  const m = await gql(`mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`, { m: mf });
  uerr(m.metafieldsSet, "Saving the tier and credit limit on the company");

  // 4. contact role on the location (location admin: they're the owner)
  const r = await gql(`query($c: ID!) { company(id: $c) { contactRoles(first: 10) { nodes { id name } } } }`, { c: companyId });
  const roles = r.company.contactRoles.nodes;
  const role = roles.find((x: any) => /admin/i.test(x.name)) || roles.find((x: any) => /order/i.test(x.name)) || roles[0];
  if (role) {
    const ra = await gql(`mutation($k: ID!, $r: ID!, $l: ID!) { companyContactAssignRole(companyContactId: $k, companyContactRoleId: $r, companyLocationId: $l) { userErrors { message } } }`, { k: contactId, r: role.id, l: locationId });
    const re = (ra.companyContactAssignRole.userErrors || []).filter((e: any) => !/already/i.test(e.message));
    if (re.length) throw new Error("Giving the contact a role: " + re.map((e: any) => e.message).join("; "));
  }

  // 5. welcome email (Shopify sends the login link)
  const w = await gql(`mutation($k: ID!) { companyContactSendWelcomeEmail(companyContactId: $k) { userErrors { message } } }`, { k: contactId });
  uerr(w.companyContactSendWelcomeEmail, "Sending the welcome email");

  await set(a.id, { status: "approved", reviewed_by: who });
  return { ok: true, company_id: companyId, location_id: locationId, contact_id: contactId, tier: tier.key, role: role?.name || null,
    catalog_prices: catalog?.prices_set ?? null, catalog_products: catalog?.products_added ?? null };
}


// ---------- accounts (every Shopify company, not only ones that applied here)
const ACCOUNTS_Q = `query($after: String) { companies(first: 50, after: $after, sortKey: NAME) { pageInfo { hasNextPage endCursor }
  nodes { id name externalId createdAt totalSpent { amount } ordersCount { count }
    mainContact { id customer { displayName defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber } } }
    tier: metafield(namespace: "custom", key: "wholesale_tier") { value } credit: metafield(namespace: "custom", key: "credit_limit") { value }
    locations(first: 20) { nodes { id name shippingAddress { city zoneCode } taxSettings { taxExempt taxExemptions taxRegistrationId }
      buyerExperienceConfiguration { paymentTermsTemplate { id name dueInDays } checkoutToDraft }
      catalogs(first: 10) { nodes { id title } } } } } } }`;
const OPEN_Q = `query($after: String) { orders(first: 100, after: $after, query: "financial_status:pending OR financial_status:partially_paid", sortKey: CREATED_AT, reverse: true) {
  pageInfo { hasNextPage endCursor } nodes { name createdAt purchasingEntity { ... on PurchasingCompany { company { id } location { id } } } totalOutstandingSet { shopMoney { amount } } } } }`;
async function accounts() {
  const { data: tiers } = await admin.rpc("jt_wholesale_get", { p_id: "00000000-0000-0000-0000-000000000000" });
  const tierList = (tiers?.tiers || []).filter((t: any) => t.active);
  const byCat = new Map(tierList.filter((t: any) => t.catalog_id).map((t: any) => [t.catalog_id, t]));
  const companies: any[] = []; let after: string | null = null;
  for (let i = 0; i < 10; i++) {
    const d = await gql(ACCOUNTS_Q, { after });
    companies.push(...d.companies.nodes);
    if (!d.companies.pageInfo.hasNextPage) break; after = d.companies.pageInfo.endCursor;
  }
  const open = new Map<string, { amount: number; orders: string[] }>(); after = null;
  for (let i = 0; i < 5; i++) {
    const d = await gql(OPEN_Q, { after });
    for (const o of d.orders.nodes) {
      const cid = o.purchasingEntity?.company?.id; if (!cid) continue;
      const amt = Number(o.totalOutstandingSet?.shopMoney?.amount || 0); if (amt <= 0) continue;
      const e = open.get(cid) || { amount: 0, orders: [] }; e.amount += amt; e.orders.push(o.name); open.set(cid, e);
    }
    if (!d.orders.pageInfo.hasNextPage) break; after = d.orders.pageInfo.endCursor;
  }
  const credit = (v: any) => { try { return v ? Number(JSON.parse(v).amount) : null; } catch (_) { return null; } };
  const out = companies.map((c: any) => ({
    id: c.id, name: c.name, external_id: c.externalId, since: c.createdAt, spent: Number(c.totalSpent?.amount || 0), orders: c.ordersCount?.count || 0,
    contact: c.mainContact?.customer?.displayName || "", email: c.mainContact?.customer?.defaultEmailAddress?.emailAddress || "",
    phone: c.mainContact?.customer?.defaultPhoneNumber?.phoneNumber || "",
    tier_meta: c.tier?.value || null, credit_limit: credit(c.credit?.value), open: open.get(c.id)?.amount || 0, open_orders: open.get(c.id)?.orders || [],
    locations: c.locations.nodes.map((l: any) => {
      const cats = l.catalogs.nodes; const t = cats.map((x: any) => byCat.get(x.id)).find(Boolean) as any;
      return { id: l.id, name: l.name, city: [l.shippingAddress?.city, l.shippingAddress?.zoneCode].filter(Boolean).join(", "),
        tier: t ? t.key : null, other_catalogs: cats.filter((x: any) => !byCat.has(x.id)),
        terms: l.buyerExperienceConfiguration?.paymentTermsTemplate || null, draft_checkout: !!l.buyerExperienceConfiguration?.checkoutToDraft,
        tax_exempt: !!l.taxSettings?.taxExempt || (l.taxSettings?.taxExemptions || []).length > 0, tax_exemptions: l.taxSettings?.taxExemptions || [],
        tax_id: l.taxSettings?.taxRegistrationId || null };
    }),
  }));
  const terms = (await gql(`{ paymentTermsTemplates(paymentTermsType: NET) { id name dueInDays } }`)).paymentTermsTemplates;
  return { ok: true, companies: out, tiers: tierList.map((t: any) => ({ key: t.key, label: t.label, catalog_id: t.catalog_id })), terms };
}

async function accountSet(b: any, who: string) {
  if (!b.company_id || !b.location_id) throw new Error("Pick a company location.");
  const { data: tg } = await admin.rpc("jt_wholesale_get", { p_id: "00000000-0000-0000-0000-000000000000" });
  const tiers = (tg?.tiers || []).filter((t: any) => t.active);
  const done: string[] = [];
  if ("tier_key" in b) {
    const want = tiers.find((t: any) => t.key === b.tier_key) || null;
    if (b.tier_key && !want) throw new Error("Unknown tier.");
    if (want && !want.catalog_id) throw new Error(`${want.label} has no shared catalog — set this customer's rule on Wholesale › Catalogs (or New catalog for an account).`);
    const cur = await gql(`query($l: ID!) { companyLocation(id: $l) { catalogs(first: 20) { nodes { id } } } }`, { l: b.location_id });
    const on = new Set(cur.companyLocation.catalogs.nodes.map((x: any) => x.id));
    for (const t of tiers) if (on.has(t.catalog_id) && t.key !== want?.key) {
      const r = await gql(`mutation($c: ID!, $l: [ID!]!) { catalogContextUpdate(catalogId: $c, contextsToRemove: {companyLocationIds: $l}) { userErrors { message } } }`, { c: t.catalog_id, l: [b.location_id] });
      uerr(r.catalogContextUpdate, `Taking it off ${t.label}`); done.push(`off ${t.label}`);
    }
    if (want && !on.has(want.catalog_id)) {
      const r = await gql(`mutation($c: ID!, $l: [ID!]!) { catalogContextUpdate(catalogId: $c, contextsToAdd: {companyLocationIds: $l}) { userErrors { message } } }`, { c: want.catalog_id, l: [b.location_id] });
      uerr(r.catalogContextUpdate, `Adding ${want.label}`); done.push(`on ${want.label}`);
    }
    for (const cid of (b.remove_catalog_ids || [])) {
      if (!on.has(cid) || tiers.some((t: any) => t.catalog_id === cid)) continue;
      const r = await gql(`mutation($c: ID!, $l: [ID!]!) { catalogContextUpdate(catalogId: $c, contextsToRemove: {companyLocationIds: $l}) { userErrors { message } } }`, { c: cid, l: [b.location_id] });
      uerr(r.catalogContextUpdate, "Taking it off its own catalog"); done.push("off its own catalog");
    }
    const m = want
      ? await gql(`mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`, { m: [{ ownerId: b.company_id, namespace: "custom", key: "wholesale_tier", type: "single_line_text_field", value: want.key }] })
      : null;
    if (m) uerr(m.metafieldsSet, "Saving the tier on the company");
  }
  if ("terms_days" in b) {
    let tid: string | null = null;
    const days = Number(b.terms_days) || 0;
    if (days > 0) {
      const d = await gql(`{ paymentTermsTemplates(paymentTermsType: NET) { id dueInDays } }`);
      tid = d.paymentTermsTemplates.find((t: any) => t.dueInDays === days)?.id || null;
      if (!tid) throw new Error(`Shopify has no Net ${days} terms.`);
    }
    const r = await gql(`mutation($l: ID!, $i: CompanyLocationUpdateInput!) { companyLocationUpdate(companyLocationId: $l, input: $i) { userErrors { message } } }`,
      { l: b.location_id, i: { buyerExperienceConfiguration: { paymentTermsTemplateId: tid } } });
    uerr(r.companyLocationUpdate, "Changing the payment terms"); done.push(days ? `Net ${days}` : "prepay");
  }
  if ("credit_limit" in b) {
    const lim = Number(String(b.credit_limit ?? "").replace(/[$,\s]/g, ""));
    if (lim > 0) {
      const r = await gql(`mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`,
        { m: [{ ownerId: b.company_id, namespace: "custom", key: "credit_limit", type: "money", value: JSON.stringify({ amount: lim.toFixed(2), currency_code: "USD" }) }] });
      uerr(r.metafieldsSet, "Saving the credit limit"); done.push(`credit $${lim.toFixed(0)}`);
    } else {
      const r = await gql(`mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }`,
        { m: [{ ownerId: b.company_id, namespace: "custom", key: "credit_limit" }] });
      uerr(r.metafieldsDelete, "Clearing the credit limit"); done.push("no credit limit");
    }
  }
  console.log(`account_set by ${who}: ${b.company_id} ${b.location_id} ${done.join(", ")}`);
  return { ok: true, done };
}

// ---------- per-customer catalogs (jt-pricelist does the Shopify side)
async function pricelist(body: Record<string, unknown>) {
  const c = await creds();
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/jt-pricelist`, { method: "POST",
    headers: { "Content-Type": "application/json", "x-jt-key": c.jt_fn_key, Authorization: `Bearer ${Deno.env.get("SUPABASE_ANON_KEY") || ""}` }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({ ok: false, error: `jt-pricelist ${r.status}` }));
  if (!out || out.ok === false) throw new Error(out?.error || "Pushing to Shopify failed.");
  return out;
}
const rpc = async (fn: string, args: Record<string, unknown>) => { const { data, error } = await admin.rpc(fn, args); if (error) throw new Error(error.message); return data; };
async function offTierCatalogs(locationId: string) {
  const { data } = await admin.rpc("jt_wholesale_get", { p_id: "00000000-0000-0000-0000-000000000000" });
  const tiers = (data?.tiers || []);
  const cur = await gql(`query($l: ID!) { companyLocation(id: $l) { catalogs(first: 20) { nodes { id } } } }`, { l: locationId });
  const on = new Set((cur.companyLocation?.catalogs?.nodes || []).map((x: any) => x.id));
  const removed: string[] = [];
  for (const t of tiers) if (on.has(t.catalog_id)) {
    const r = await gql(`mutation($c: ID!, $l: [ID!]!) { catalogContextUpdate(catalogId: $c, contextsToRemove: {companyLocationIds: $l}) { userErrors { message } } }`, { c: t.catalog_id, l: [locationId] });
    uerr(r.catalogContextUpdate, `Taking it off ${t.label}`); removed.push(t.label);
  }
  return removed;
}
async function buildCatalog(b: any, who: string) {
  if (!b.location_id) throw new Error("Pick a company location.");
  const out = await pricelist({ action: "build", location_id: b.location_id, company_id: b.company_id || null, title: b.title || "Wholesale",
    mode: b.mode, value: Number(b.value), vendors: b.vendors || null, product_types: b.product_types || null,
    cap_at_retail: b.cap_at_retail !== false, limit_products: b.limit_products !== false, who });
  const off = await offTierCatalogs(b.location_id);
  return { ...out, off_tiers: off };
}

// ---------- monthly statements (open invoices + aging, emailed with Resend)
const STMT_Q = `query($after: String) { orders(first: 100, after: $after, query: "financial_status:pending OR financial_status:partially_paid", sortKey: CREATED_AT) {
  pageInfo { hasNextPage endCursor }
  nodes { id name createdAt poNumber statusPageUrl
    purchasingEntity { ... on PurchasingCompany { company { id } location { id name } } }
    totalPriceSet { shopMoney { amount } } totalOutstandingSet { shopMoney { amount } } } } }`;
// due date = order date + the location's Net days (order.paymentTerms needs read_payment_terms, which the app may not have)
const TERMS_Q = `query($after: String) { companyLocations(first: 100, after: $after) { pageInfo { hasNextPage endCursor }
  nodes { id buyerExperienceConfiguration { paymentTermsTemplate { name dueInDays } } } } }`;
const pacificDay = (d: Date) => new Date(d.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
const fmtDate = (s: string) => new Date(s).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" });
const usd = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const h = (x: unknown) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

async function openByCompany(): Promise<Map<string, any[]>> {
  const terms = new Map<string, any>(); let after: string | null = null;
  for (let i = 0; i < 10; i++) {
    const d = await gql(TERMS_Q, { after });
    for (const l of d.companyLocations.nodes) terms.set(l.id, l.buyerExperienceConfiguration?.paymentTermsTemplate || null);
    if (!d.companyLocations.pageInfo.hasNextPage) break; after = d.companyLocations.pageInfo.endCursor;
  }
  const m = new Map<string, any[]>(); after = null;
  for (let i = 0; i < 10; i++) {
    const d = await gql(STMT_Q, { after });
    for (const o of d.orders.nodes) {
      const cid = o.purchasingEntity?.company?.id; if (!cid) continue;
      const bal = Number(o.totalOutstandingSet?.shopMoney?.amount || 0); if (bal <= 0.004) continue;
      const t = terms.get(o.purchasingEntity?.location?.id || "");
      const due = t?.dueInDays ? new Date(new Date(o.createdAt).getTime() + t.dueInDays * 864e5).toISOString() : o.createdAt;
      const late = Math.floor((pacificDay(new Date()).getTime() - pacificDay(new Date(due)).getTime()) / 864e5);
      (m.get(cid) || m.set(cid, []).get(cid))!.push({ name: o.name, date: o.createdAt, po: o.poNumber || "", location: o.purchasingEntity?.location?.name || "",
        total: Number(o.totalPriceSet?.shopMoney?.amount || 0), balance: bal, due, terms: t?.name || "Due on receipt",
        late: Math.max(late, 0), url: o.statusPageUrl || "" });
    }
    if (!d.orders.pageInfo.hasNextPage) break; after = d.orders.pageInfo.endCursor;
  }
  return m;
}
async function companyInfo(id: string) {
  const d = await gql(`query($c: ID!) { company(id: $c) { id name mainContact { customer { displayName defaultEmailAddress { emailAddress } } }
    credit: metafield(namespace: "custom", key: "credit_limit") { value } } }`, { c: id });
  if (!d.company) throw new Error("No such company in Shopify.");
  let credit: number | null = null; try { credit = d.company.credit?.value ? Number(JSON.parse(d.company.credit.value).amount) : null; } catch (_) { credit = null; }
  return { id, name: d.company.name, contact: d.company.mainContact?.customer?.displayName || "", email: d.company.mainContact?.customer?.defaultEmailAddress?.emailAddress || "", credit };
}
function statementHtml(co: any, items: any[], note: string) {
  const asOf = new Date().toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "long", day: "numeric", year: "numeric" });
  const B = [["Current", (x: any) => x.late === 0], ["1–30 days", (x: any) => x.late >= 1 && x.late <= 30], ["31–60 days", (x: any) => x.late >= 31 && x.late <= 60], ["Over 60 days", (x: any) => x.late > 60]] as const;
  const total = items.reduce((a, x) => a + x.balance, 0);
  const td = "padding:8px 10px;border-bottom:1px solid #e3e6eb;font-size:14px;", th = "padding:8px 10px;border-bottom:2px solid #002676;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#5b6472;text-align:left;";
  const rows = items.map((x) => `<tr><td style="${td}"><b>${h(x.name)}</b>${x.po ? `<br><span style="color:#5b6472;font-size:12px">PO ${h(x.po)}</span>` : ""}${x.location ? `<br><span style="color:#5b6472;font-size:12px">${h(x.location)}</span>` : ""}</td>
    <td style="${td}">${fmtDate(x.date)}</td><td style="${td}">${fmtDate(x.due)}<br><span style="color:#5b6472;font-size:12px">${h(x.terms)}</span></td>
    <td style="${td}text-align:right">${usd(x.total)}</td><td style="${td}text-align:right"><b>${usd(x.balance)}</b>${x.late ? `<br><span style="color:#b42318;font-size:12px">${x.late} day${x.late === 1 ? "" : "s"} past due</span>` : ""}</td>
    <td style="${td}">${x.url ? `<a href="${h(x.url)}" style="color:#002676">Pay / view</a>` : ""}</td></tr>`).join("");
  const aging = B.map(([label, f]) => { const v = items.filter(f as any).reduce((a, x) => a + x.balance, 0);
    return `<td style="padding:10px;text-align:center;border:1px solid #e3e6eb"><div style="font-size:12px;color:#5b6472">${label}</div><div style="font-size:16px;font-weight:600;${label !== "Current" && v > 0 ? "color:#b42318" : ""}">${usd(v)}</div></td>`; }).join("");
  return `<!doctype html><html><body style="margin:0;background:#f6f7f9;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0b1b3f">
  <div style="max-width:760px;margin:0 auto;padding:24px 16px"><div style="background:#fff;border:1px solid #e3e6eb;border-radius:12px;padding:24px">
  <div style="font-size:22px;font-weight:700;color:#002676">Just Tennis</div><div style="color:#5b6472;font-size:13px">9925 Businesspark Ave, Suite C · San Diego, CA 92131</div>
  <h1 style="font-size:20px;margin:20px 0 4px">Statement of account</h1><div style="font-size:14px">${h(co.name)}${co.contact ? ` · Attn: ${h(co.contact)}` : ""}<br><span style="color:#5b6472">As of ${asOf}</span></div>
  <table style="width:100%;border-collapse:collapse;margin:18px 0"><tr>${aging}<td style="padding:10px;text-align:center;border:1px solid #002676;background:#eef1f4"><div style="font-size:12px;color:#5b6472">Total due</div><div style="font-size:18px;font-weight:700">${usd(total)}</div></td></tr></table>
  ${items.length ? `<table style="width:100%;border-collapse:collapse"><thead><tr><th style="${th}">Order</th><th style="${th}">Date</th><th style="${th}">Due</th><th style="${th}text-align:right">Amount</th><th style="${th}text-align:right">Balance</th><th style="${th}"></th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p style="font-size:14px">No open invoices — thank you!</p>`}
  ${co.credit ? `<p style="font-size:13px;color:#5b6472;margin-top:14px">Credit limit ${usd(co.credit)} · available ${usd(Math.max(co.credit - total, 0))}</p>` : ""}
  ${note ? `<p style="font-size:14px;margin-top:18px">${h(note)}</p>` : ""}
  </div><p style="font-size:12px;color:#7a8494;text-align:center">Questions about this statement? Just reply to this email.</p></div></body></html>`;
}
async function statement(companyId: string, opens?: Map<string, any[]>) {
  const c = await creds();
  const co = await companyInfo(companyId);
  const items = ((opens || await openByCompany()).get(companyId) || []).sort((a, b) => a.due.localeCompare(b.due));
  const total = items.reduce((a, x) => a + x.balance, 0), overdue = items.filter((x) => x.late > 0).reduce((a, x) => a + x.balance, 0);
  const month = new Date().toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "long", year: "numeric" });
  return { co, items, total, overdue, to: co.email, subject: `Just Tennis statement — ${co.name} — ${month}`, html: statementHtml(co, items, c.statements?.note || "") };
}
async function statementSend(b: any, who: string) {
  const c = await creds();
  if (!c.resend_api_key) throw new Error("Email isn't set up yet — add resend_api_key in Supabase Vault (Resend account, justtennis.com verified).");
  const st = c.statements || {};
  const ids: string[] = (b.company_ids || []).slice(0, 100);
  if (!ids.length) throw new Error("Pick at least one account.");
  const test = String(b.test_to || "").trim();
  const opens = await openByCompany();
  const results: any[] = [];
  for (const id of ids) {
    let r: any = { company_id: id, ok: false };
    try {
      const s = await statement(id, opens);
      r = { ...r, name: s.co.name, total: s.total, overdue: s.overdue };
      const to = test || s.to;
      if (!to) throw new Error("No email on the main contact in Shopify.");
      if (!test && !s.items.length && !b.include_zero) { r.skipped = "nothing open"; results.push(r); continue; }
      const res = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${c.resend_api_key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: st.from || "Just Tennis <statements@justtennis.com>", to: [to], subject: (test ? "[TEST] " : "") + s.subject, html: s.html,
          ...(st.reply_to ? { reply_to: st.reply_to } : {}), ...(st.bcc && !test ? { bcc: [st.bcc] } : {}) }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out?.message || `Resend error ${res.status}`);
      r = { ...r, ok: true, to, resend_id: out.id };
      await admin.rpc("jt_statement_log", { p: { company_id: id, company_name: s.co.name, to_email: to, total: s.total, overdue: s.overdue,
        items: s.items.map((x: any) => ({ name: x.name, balance: x.balance, due: x.due, late: x.late })), test: !!test, resend_id: out.id, sent_by: who } });
    } catch (e) {
      r.error = String((e as Error)?.message || e);
      await admin.rpc("jt_statement_log", { p: { company_id: id, company_name: r.name || null, to_email: test || null, total: r.total ?? null, test: !!test, error: r.error, sent_by: who } });
    }
    results.push(r);
  }
  return { ok: true, results };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  try {
    if ((req.headers.get("content-type") || "").includes("multipart/form-data")) return await apply(req);
    const b = await req.json().catch(() => ({}));
    const who = await caller(req);
    if (!who) return json({ ok: false, error: "Not signed in." }, 401);
    if (b.action === "cert") {
      const a = await getApp(b.id);
      if (!a.resale_cert_path) return json({ ok: false, error: "No certificate on file." });
      const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(a.resale_cert_path, 600);
      if (error) throw new Error(error.message);
      return json({ ok: true, url: data.signedUrl, path: a.resale_cert_path });
    }
    if (b.action === "save") {
      const p: Record<string, unknown> = { reviewed_by: who };
      for (const k of ["status", "tier_key", "credit_limit_approved", "terms_approved", "permit_verified", "review_notes"]) if (k in b) p[k] = b[k];
      if (p.status && !["new", "reviewing", "approved", "declined"].includes(String(p.status))) throw new Error("Unknown status.");
      await set(b.id, p);
      return json({ ok: true });
    }
    if (b.action === "terms") {
      const d = await gql(`{ paymentTermsTemplates { id name dueInDays paymentTermsType } }`);
      return json({ ok: true, templates: d.paymentTermsTemplates });
    }
    if (b.action === "approve") return json(await approve(b, who));
    if (b.action === "accounts") return json(await accounts());
    if (b.action === "account_set") return json(await accountSet(b, who));
    if (b.action === "statement") { const s = await statement(b.company_id); return json({ ok: true, html: s.html, subject: s.subject, to: s.to, total: s.total, overdue: s.overdue, items: s.items }); }
    if (b.action === "statement_send") return json(await statementSend(b, who));
    if (b.action === "ws_costs_save") {
      const rows = (b.rows || []).filter((r: any) => r && r.variant_id && Number(r.cost) > 0).slice(0, 5000)
        .map((r: any) => ({ variant_id: String(r.variant_id), cost: Number(r.cost), note: r.note ?? null }));
      return json({ ok: true, saved: await rpc("jt_b2b_cost_set", { p_rows: rows, p_who: who, p_source: "manual" }) });
    }
    if (b.action === "ws_vendor_discount") {
      const pct = b.pct === "" || b.pct == null ? null : Number(b.pct);
      if (pct != null && !(pct >= 0 && pct < 90)) return json({ ok: false, error: "Discount must be 0–89%." });
      return json({ ok: true, ...(await rpc("jt_b2b_vendor_discount_set", { p_vendor: String(b.vendor || ""), p_pct: pct, p_who: who })) });
    }
    if (b.action === "ws_costs_from_lists") return json({ ok: true, ...(await rpc("jt_b2b_costs_from_lists", { p_vendor: b.vendor || null, p_who: who })) });
    if (b.action === "ws_catalog_update") {
      const p: Record<string, unknown> = { catalog_id: b.catalog_id, who };
      for (const k of ["title", "mode", "value", "vendors", "product_types", "cap_at_retail", "limit_products", "brand_rules"]) if (k in b) p[k] = b[k];
      await rpc("jt_b2b_catalog_update", { p });
      return json({ ok: true, push: b.push === false ? null : await pricelist({ action: "sync", catalog_id: b.catalog_id }) });
    }
    if (b.action === "ws_override_set") {
      const rows = (b.rows || []).slice(0, 2000).map((r: any) => ({ variant_id: String(r.variant_id), price: r.price === "" || r.price == null ? "" : String(Number(r.price)), note: r.note ?? null }));
      const n = await rpc("jt_b2b_override_set", { p_catalog_id: b.catalog_id, p_rows: rows, p_who: who });
      return json({ ok: true, saved: n, push: b.push === false ? null : await pricelist({ action: "sync", catalog_id: b.catalog_id }) });
    }
    if (b.action === "ws_sync") return json({ ok: true, ...(await pricelist({ action: "sync", ...(b.catalog_id ? { catalog_id: b.catalog_id } : {}) })) });
    if (b.action === "ws_build") return json({ ok: true, ...(await buildCatalog(b, who)) });
    if (b.action === "decline") {
      await set(b.id, { status: "declined", review_notes: b.reason ?? undefined, reviewed_by: who });
      return json({ ok: true });
    }
    return json({ ok: false, error: "Unknown action." }, 400);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e) }, 200);
  }
});
