// Sales › Wholesale (Dec 5, 2026; hand-off claude/seller-sage-wholesale-handoff.md §5, migrations 228–229).
// Applications from justtennis.com/pages/wholesale (edge function `wholesale`, action apply). The list shows New /
// Reviewing / Approved / Declined; a row opens the application with its resale certificate, a link to check the seller's
// permit, and the approve form (tier, credit limit, terms, tax-exempt). Approve sets the buyer up in Shopify in one go:
// company + contact + location (tax exemption, Net 30), the tier's catalog, tier/credit metafields, contact role, and
// Shopify's welcome email with the login link. The tab button shows how many applications are new.
// Catalogs and Costs (Dec 10): each customer's own catalog (rule, brand/category filter, cap at retail, hand-set prices,
// Push now) and the wholesale cost per product (edit, or take a brand's newest uploaded price list) — see the sections below.
// Accounts (Dec 5): every B2B company in Shopify, live — tier (which tier catalog each location is on), its own catalog
// if it has one, terms, credit limit, open balance, tax; change tier / terms / credit limit per location and Save.
(() => {
  const $ = (id) => document.getElementById(id);
  if (!$("tab-wholesale")) return;
  const JT = window.JT, W = () => window.JTWeb || null;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (x) => x == null || x === "" ? "—" : "$" + Number(x).toLocaleString("en-US", { maximumFractionDigits: 0 });
  const when = (t) => { if (!t) return ""; const d = window.JTDate ? window.JTDate.parseTime(t) : new Date(t); return isNaN(d) ? "" : d.toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }); };
  const msg = (e) => (JT.message ? JT.message(e) : (e && e.message) || String(e));
  const ADMIN = "https://admin.shopify.com/store/justtennis-822";
  const STATUS = { new: "New", reviewing: "Reviewing", approved: "Approved", declined: "Declined" };
  const S = { rows: null, tiers: [], err: null, view: "open", open: null, busy: "", note: "", acc: null, accErr: null, accLoading: false };

  // the edge function: directly on the web, through SQL + pg_net in Claude (answer in jt.qbo_result)
  async function call(body) {
    if (W()) { const r = await W().fn("wholesale", body); if (W().clearCache) W().clearCache(); return r; }
    const st = await JT.run(`select jt.wholesale_call(${JT.q(JSON.stringify(body))}::jsonb)::text as id`, true);
    const id = st[0] && st[0].id; if (!id) throw { message: "Couldn't reach the wholesale function." };
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, i ? 1500 : 2500));
      const r = await JT.run(`select jt.qbo_result(${JT.int(id)})::text as r`, true);
      const x = r[0] && r[0].r ? JSON.parse(r[0].r) : null;
      if (!x) continue;
      if (x.error && !x.body) throw { message: x.error };
      return typeof x.body === "string" ? JSON.parse(x.body) : x.body;
    }
    throw { message: "Shopify took too long to answer — check the company in Shopify before trying again." };
  }

  const COLS = ["id::text", "created_at::text", "status", "business_name", "dba", "business_type", "ein", "website", "ship_to::text", "bill_to::text",
    "contact_name", "contact_title", "email", "phone", "permit_number", "permit_state", "resale_cert_path", "own_use_items::text",
    "opening_order_amount::text", "array_to_string(opening_order_categories, ', ')", "first_order_date::text", "credit_limit_requested::text", "terms_requested",
    "trade_references::text", "personal_guarantee::text", "agreement_version", "signed_name", "signed_title", "signed_at::text", "host(signed_ip)",
    "tier_key", "credit_limit_approved::text", "terms_approved", "permit_verified_at::text", "review_notes", "reviewed_by", "reviewed_at::text",
    "shopify_company_id", "shopify_location_id", "shopify_contact_id"];
  const KEYS = ["id", "created_at", "status", "business_name", "dba", "business_type", "ein", "website", "ship_to", "bill_to", "contact_name", "contact_title",
    "email", "phone", "permit_number", "permit_state", "cert", "own_use", "opening", "categories", "first_order", "credit_req", "terms_req", "refs", "guarantee",
    "agreement", "signed_name", "signed_title", "signed_at", "ip", "tier_key", "credit_ok", "terms_ok", "permit_ok", "notes", "reviewed_by", "reviewed_at",
    "company", "location", "contact"];
  const val = (r, i) => Array.isArray(r) ? r[i] : r["c" + i];
  async function load(refresh) {
    try {
      const [rows, tiers] = await Promise.all([
        JT.run(`select ${COLS.map((c, i) => `${c} as c${i}`).join(", ")} from jt.wholesale_applications order by created_at desc limit 500`, refresh, 60000),
        JT.run(`select key as c0, label as c1 from jt.b2b_tiers where active order by kind, value`, refresh, 3600000)]);
      S.rows = rows.map(r => Object.fromEntries(KEYS.map((k, i) => [k, val(r, i)])));
      S.tiers = tiers.map(r => ({ key: val(r, 0), label: val(r, 1) }));
      S.err = null;
    } catch (e) { S.err = msg(e); S.rows = S.rows || []; }
    badge(); render();
  }
  function badge() {
    const b = document.querySelector('.tabs button[data-tab="wholesale"]'); if (!b) return;
    const n = (S.rows || []).filter(r => r.status === "new").length;
    b.textContent = "Wholesale" + (n ? ` (${n})` : "");
  }
  const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };
  const addr = (s) => { const a = parse(s); return a ? [a.address1, a.address2, [a.city, a.state, a.zip].filter(Boolean).join(" "), a.country && a.country !== "US" ? a.country : ""].filter(Boolean).map(esc).join("<br>") : "—"; };
  const refs = (s) => { const v = parse(s); if (!v) return esc(s || "—"); if (Array.isArray(v)) return v.map(x => esc(typeof x === "string" ? x : Object.values(x || {}).filter(Boolean).join(" · "))).join("<br>"); return esc(JSON.stringify(v)); };
  const pill = (st) => `<span class="pill ${st === "approved" ? "ok" : st === "declined" ? "cx" : st === "new" ? "warn" : "pos"}">${esc(STATUS[st] || st)}</span>`;

  function render() {
    const host = $("ws-body"); if (!host) return;
    const rows = S.rows || [];
    const counts = Object.fromEntries(Object.keys(STATUS).map(k => [k, rows.filter(r => r.status === k).length]));
    $("ws-sum").textContent = rows.length ? `${counts.new} new · ${counts.reviewing} reviewing · ${counts.approved} approved · ${counts.declined} declined` : "";
    document.querySelectorAll("#ws-view button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.wsView === S.view)));
    const note = $("ws-note"); note.hidden = !(S.err || S.note); note.className = "note " + (S.err ? "bad" : "info"); note.textContent = S.err || S.note;
    if (S.view === "accounts") { host.innerHTML = accountsHtml(); return; }
    if (S.view === "costs") { host.innerHTML = costsHtml(); return; }
    if (S.view === "catalogs") { host.innerHTML = catalogsHtml(); return; }
    if (S.rows == null) { host.innerHTML = `<p class="skel">Loading applications…</p>`; return; }
    const list = rows.filter(r => S.view === "all" ? true : S.view === "open" ? (r.status === "new" || r.status === "reviewing") : r.status === S.view);
    if (!list.length) { host.innerHTML = `<div class="empty-state"><h3>${S.view === "open" ? "No applications waiting" : "Nothing here"}</h3><p>Applications from justtennis.com/pages/wholesale show up here. The tab shows how many are new.</p></div>`; return; }
    host.innerHTML = `<div class="tbl-wrap tall"><table><thead><tr><th class="l">Business</th><th class="l">Contact</th><th class="l">Status</th><th>Opening order</th><th>Credit asked</th><th class="l">Terms</th><th class="l">Submitted</th></tr></thead><tbody>${list.map(r => `
      <tr class="po-row" data-ws-open="${esc(r.id)}" tabindex="0"><td class="l"><b>${esc(r.business_name)}</b>${r.dba ? `<div class="meta small muted">DBA ${esc(r.dba)}</div>` : ""}</td>
      <td class="l">${esc(r.contact_name)}<div class="meta small muted">${esc(r.email)}</div></td><td class="l">${pill(r.status)}${r.tier_key ? ` <span class="small muted">${esc(r.tier_key)}</span>` : ""}</td>
      <td>${money(r.opening)}</td><td>${money(r.credit_req)}</td><td class="l">${r.terms_req === "net30" ? "Net 30" : "Prepay"}</td><td class="l">${esc(when(r.created_at))}</td></tr>
      ${S.open === r.id ? `<tr class="detail"><td colspan="7">${detail(r)}</td></tr>` : ""}`).join("")}</tbody></table></div>`;
  }

  function detail(r) {
    const done = r.status === "approved" && r.company;
    const tierOpts = S.tiers.map(t => `<option value="${esc(t.key)}"${(r.tier_key || "pct20") === t.key ? " selected" : ""}>${esc(t.label)}</option>`).join("");
    const f = (k, v) => `<div><dt>${k}</dt><dd>${v || "—"}</dd></div>`;
    return `<div class="dpanel wide">
      <dl class="qb-meta">
        ${f("Business", esc(r.business_name) + (r.dba ? `<br><span class="small muted">DBA ${esc(r.dba)}</span>` : ""))}${f("Type", esc(r.business_type))}${f("EIN", esc(r.ein))}
        ${f("Website", r.website ? `<a class="olink" href="${esc(/^https?:/i.test(r.website) ? r.website : "https://" + r.website)}" target="_blank" rel="noopener">${esc(r.website)}</a>` : "")}
        ${f("Contact", esc(r.contact_name) + (r.contact_title ? `, ${esc(r.contact_title)}` : ""))}${f("Email", `<a class="olink" href="mailto:${esc(r.email)}">${esc(r.email)}</a>`)}${f("Phone", esc(r.phone))}
        ${f("Ship to", addr(r.ship_to))}${f("Bill to", addr(r.bill_to))}
        ${f("Seller's permit", esc([r.permit_state, r.permit_number].filter(Boolean).join(" ")) + `<br><a class="olink small" href="https://onlineservices.cdtfa.ca.gov/" target="_blank" rel="noopener">Verify on CDTFA ↗</a>`)}
        ${f("Resale certificate", r.cert ? `<button class="mini" type="button" data-ws-cert="${esc(r.id)}">Open certificate</button>` : `<span class="warnt">none uploaded</span>`)}
        ${f("Buys items for own use", r.own_use === "true" ? "Yes" : r.own_use === "false" ? "No" : "")}
        ${f("Opening order", money(r.opening) + (r.categories ? `<br><span class="small muted">${esc(r.categories)}</span>` : ""))}${f("First order", esc(r.first_order))}
        ${f("Credit asked", money(r.credit_req) + ` · ${r.terms_req === "net30" ? "Net 30" : "Prepay"}`)}${f("Personal guarantee", r.guarantee === "true" ? "Yes" : r.guarantee === "false" ? "No" : "")}
        ${f("Trade references", refs(r.refs))}
        ${f("Agreement", `v${esc(r.agreement || "?")} signed by ${esc(r.signed_name)}${r.signed_title ? `, ${esc(r.signed_title)}` : ""}<br><span class="small muted">${esc(when(r.signed_at))}${r.ip ? " · " + esc(r.ip) : ""}</span>`)}
      </dl>
      ${done ? `<div class="note info">Approved ${esc(when(r.reviewed_at))} by ${esc(r.reviewed_by || "")} · tier ${esc(r.tier_key)} · ${r.terms_ok === "net30" ? "Net 30" : "Prepay"}${r.credit_ok ? " · credit " + money(r.credit_ok) : ""}.
        <a class="olink" href="${ADMIN}/companies/${esc(String(r.company).split("/").pop())}" target="_blank" rel="noopener">Open the company in Shopify ↗</a></div>` : `
      <div class="pmgrid">
        <label class="stack">Tier<select class="inp" id="ws-tier">${tierOpts}</select></label>
        <label class="stack">Credit limit<input class="inp num" id="ws-credit" inputmode="decimal" value="${esc(r.credit_ok || r.credit_req || "")}" placeholder="0"></label>
        <label class="stack">Terms<select class="inp" id="ws-terms"><option value="prepay"${(r.terms_ok || r.terms_req) !== "net30" ? " selected" : ""}>Prepay (card at checkout)</option><option value="net30"${(r.terms_ok || r.terms_req) === "net30" ? " selected" : ""}>Net 30</option></select></label>
        <label class="inline"><input type="checkbox" id="ws-permit"${r.permit_ok ? " checked" : ""}> Permit verified</label>
        <label class="inline"><input type="checkbox" id="ws-tax" checked> Tax-exempt (resale)</label>
      </div>
      <label class="stack">Notes<textarea class="inp" id="ws-notes" rows="2">${esc(r.notes || "")}</textarea></label>
      <div class="dfoot"><span class="small muted">Approve creates the company in Shopify, puts it on the tier's prices and emails ${esc(r.email)} the login link.</span>
        <span class="dbtns">${r.status === "new" ? `<button class="mini" type="button" data-ws-act="reviewing">Mark reviewing</button>` : ""}
          <button class="mini" type="button" data-ws-act="save">Save notes</button>
          ${r.status !== "declined" ? `<button class="mini" type="button" data-ws-act="decline">Decline</button>` : `<button class="mini" type="button" data-ws-act="reopen">Reopen</button>`}
          <button class="mini primary" type="button" data-ws-act="approve"${S.busy ? " disabled" : ""}>${S.busy === "approve" ? "Approving…" : r.company ? "Finish approving" : "Approve"}</button></span></div>`}
    </div>`;
  }


  // ---------- Accounts: every B2B company in Shopify (also the ones set up there by hand), live from Shopify
  const TERMS = [[0, "Prepay (card at checkout)"], [7, "Net 7"], [15, "Net 15"], [30, "Net 30"], [45, "Net 45"], [60, "Net 60"]];
  async function loadAccounts() {
    S.accLoading = true; S.accErr = null; render();
    try { const [out] = await Promise.all([call({ action: "accounts" }), loadSent()]); if (!out || out.ok === false) throw { message: (out && out.error) || "Couldn't read the companies from Shopify." }; S.acc = out; }
    catch (e) { S.accErr = msg(e); }
    S.accLoading = false; render();
  }
  function accountsHtml() {
    if (S.accErr) return `<div class="note bad">${esc(S.accErr)}</div><button class="mini" type="button" data-ws-accload>Try again</button>`;
    if (!S.acc) return `<p class="skel">${S.accLoading ? "Reading the companies from Shopify…" : ""}</p>`;
    const tiers = S.acc.tiers || [], cos = S.acc.companies || [];
    const tierLabel = (k) => (tiers.find(t => t.key === k) || {}).label || k;
    const appBy = new Map((S.rows || []).filter(r => r.company).map(r => [r.company, r]));
    const rows = [];
    for (const c of cos) c.locations.forEach((l, i) => rows.push({ c, l, first: i === 0, n: c.locations.length }));
    const onTier = rows.filter(x => x.l.tier).length;
    const owing = cos.filter(c => c.open > 0);
    const sent = S.sent || {};
    const bar = `<div class="bobar"><span><b>Monthly statements</b> — open invoices + aging, emailed to each account's main contact.
        ${owing.length} account${owing.length === 1 ? "" : "s"} with a balance (${money(owing.reduce((a, c) => a + c.open, 0))}).</span>
      <span class="dbtns"><input class="inp" id="ws-testto" type="email" placeholder="test: your email" style="width:190px">
        <button class="mini" type="button" data-ws-stmt-test${S.busy ? " disabled" : ""}>Send test of all</button>
        <button class="mini primary" type="button" data-ws-stmt-all${S.busy || !owing.length ? " disabled" : ""}>${S.busy === "stmt" ? "Sending…" : `Send to ${owing.length}`}</button></span></div>`;
    return bar + `<p class="small muted">${cos.length} companies in Shopify · ${onTier} location${onTier === 1 ? "" : "s"} on a wholesale tier · live from Shopify${S.accLoading ? " · refreshing…" : ""}.
        A location can be on one tier; "own catalog" is a price list made for that company in Shopify — if it stays on both, the buyer gets the lower price.</p>
      <div class="tbl-wrap tall"><table><thead><tr><th class="l">Company</th><th class="l">Location</th><th class="l">Tier</th><th class="l">Terms</th><th>Credit limit</th><th>Open balance</th><th class="l">Tax</th><th>Spent</th><th class="l">Statement</th><th></th></tr></thead><tbody>${rows.map(({ c, l, first, n }) => {
        const key = esc(l.id), app = appBy.get(c.id), curDays = l.terms && l.terms.dueInDays != null ? l.terms.dueInDays : (l.terms ? -1 : 0);
        const termOpts = (curDays === -1 ? `<option value="keep" selected>${esc(l.terms.name)}</option>` : "") + TERMS.map(([d, t]) => `<option value="${d}"${curDays === d ? " selected" : ""}>${t}</option>`).join("");
        const over = c.credit_limit && c.open > c.credit_limit;
        return `<tr data-ws-loc="${key}" data-ws-co="${esc(c.id)}">
          <td class="l">${first ? `<b><a class="olink" href="${ADMIN}/companies/${esc(String(c.id).split("/").pop())}" target="_blank" rel="noopener">${esc(c.name)}</a></b>
            <div class="meta small muted">${esc(c.contact)}${c.email ? ` · <a class="olink" href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""}${app ? " · applied here" : ""}</div>` : `<span class="small muted">″</span>`}</td>
          <td class="l">${esc(l.name)}${l.city ? `<div class="meta small muted">${esc(l.city)}</div>` : ""}</td>
          <td class="l"><select class="inp" data-f="tier"><option value=""${l.tier ? "" : " selected"}>None (retail${l.other_catalogs.length ? " / own catalog" : ""})</option>${tiers.map(t => `<option value="${esc(t.key)}"${l.tier === t.key ? " selected" : ""}>${esc(t.label)}</option>`).join("")}</select>
            ${l.other_catalogs.length ? `<div class="meta small">${l.other_catalogs.map(x => `<label class="inline"><input type="checkbox" data-f="rmcat" value="${esc(x.id)}"> take off own catalog “${esc(x.title)}”</label>`).join("<br>")}</div>` : ""}</td>
          <td class="l"><select class="inp" data-f="terms">${termOpts}</select>${l.draft_checkout ? `<div class="meta small muted">orders go to draft for review</div>` : ""}</td>
          <td>${first ? `<input class="inp num" data-f="credit" inputmode="decimal" value="${c.credit_limit != null ? esc(String(Math.round(c.credit_limit))) : ""}" placeholder="none">` : ""}</td>
          <td>${first ? `<span class="${over ? "neg" : ""}" title="${esc(c.open_orders.join(", "))}">${c.open ? money(c.open) : "—"}</span>${over ? `<div class="meta small neg">over limit</div>` : ""}` : ""}</td>
          <td class="l">${l.tax_exempt ? `<span class="pill ok">Exempt</span>` : `<span class="small muted">Taxed</span>`}${l.tax_id ? `<div class="meta small muted">${esc(l.tax_id)}</div>` : ""}</td>
          <td>${first ? money(c.spent) + `<div class="meta small muted">${c.orders} order${c.orders === 1 ? "" : "s"}</div>` : ""}</td>
          <td class="l">${first ? `<button class="mini" type="button" data-ws-stmt="${esc(c.id)}">Statement</button>${sent[c.id] ? `<div class="meta small muted">sent ${esc(when(sent[c.id]))}</div>` : ""}` : ""}</td>
          <td><button class="mini primary" type="button" data-ws-accsave="${key}"${S.busy ? " disabled" : ""}>${S.busy === "acc:" + l.id ? "Saving…" : "Save"}</button></td></tr>`;
      }).join("")}</tbody></table></div>`;
  }
  async function saveAccount(locId) {
    const tr = document.querySelector(`tr[data-ws-loc="${CSS.escape(locId)}"]`); if (!tr || S.busy) return;
    const co = (S.acc.companies || []).find(c => c.id === tr.dataset.wsCo), loc = co && co.locations.find(l => l.id === locId); if (!loc) return;
    const body = { action: "account_set", company_id: co.id, location_id: locId };
    const tier = tr.querySelector('[data-f="tier"]').value, terms = tr.querySelector('[data-f="terms"]').value;
    const rm = [...tr.querySelectorAll('[data-f="rmcat"]:checked')].map(x => x.value);
    if (tier !== (loc.tier || "") || rm.length) { body.tier_key = tier; if (rm.length) body.remove_catalog_ids = rm; }
    const curDays = loc.terms && loc.terms.dueInDays != null ? loc.terms.dueInDays : (loc.terms ? -1 : 0);
    if (terms !== "keep" && Number(terms) !== curDays) body.terms_days = Number(terms);
    const cr = tr.querySelector('[data-f="credit"]');
    if (cr) { const v = cr.value.replace(/[$,\s]/g, ""); const cur = co.credit_limit != null ? String(Math.round(co.credit_limit)) : ""; if (v !== cur) body.credit_limit = v; }
    if (Object.keys(body).length === 3) { S.note = "Nothing changed."; render(); return; }
    const what = [("tier_key" in body) && `tier → ${body.tier_key ? (S.acc.tiers.find(t => t.key === body.tier_key) || {}).label : "none"}`, rm.length && "off its own catalog",
      ("terms_days" in body) && (body.terms_days ? `Net ${body.terms_days}` : "prepay"), ("credit_limit" in body) && (body.credit_limit ? `credit ${money(body.credit_limit)}` : "no credit limit")].filter(Boolean).join(", ");
    if (!confirm(`${co.name} — ${loc.name}: ${what}?\n\nThis changes the account in Shopify; their next order uses it.`)) return;
    S.busy = "acc:" + locId; render();
    try { const out = await call(body); if (!out || out.ok === false) throw { message: (out && out.error) || "Save failed." }; S.note = `${co.name}: ${(out.done || []).join(", ") || "saved"}.`; }
    catch (e) { S.err = msg(e); render(); S.err = null; S.busy = ""; return; }
    S.busy = ""; await loadAccounts();
  }


  // ---------- statements
  async function loadSent() {
    try { const r = await JT.run(`select company_id as c0, max(sent_at)::text as c1 from jt.statement_sends where not test and error is null group by 1`, true, 60000);
      S.sent = Object.fromEntries(r.map(x => [val(x, 0), val(x, 1)])); } catch (_) { S.sent = S.sent || {}; }
  }
  async function previewStatement(id) {
    const w = window.open("", "_blank");
    try {
      const out = await call({ action: "statement", company_id: id }); if (!out || out.ok === false) throw { message: (out && out.error) || "Couldn't build the statement." };
      const co = (S.acc.companies || []).find(c => c.id === id) || {};
      const bar = `<div style="position:sticky;top:0;background:#002676;color:#fff;padding:10px 16px;font:14px -apple-system,sans-serif;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        <b>Preview</b><span>To: ${esc(out.to || "no email on file")} · ${esc(out.subject)}</span></div>`;
      if (w) { w.document.open(); w.document.write(out.html.replace("<body", "<body data-x").replace(/(<body[^>]*>)/, "$1" + bar)); w.document.close(); }
      if (co.name && confirm(`Email this statement to ${co.name} (${out.to || "no email"}) now?\n\nBalance ${money(out.total)}${out.overdue ? `, ${money(out.overdue)} past due` : ""}.`)) await sendStatements([id], "");
    } catch (e) { if (w) w.close(); S.err = msg(e); render(); S.err = null; }
  }
  async function sendStatements(ids, testTo) {
    if (S.busy) return; S.busy = "stmt"; S.note = testTo ? `Sending test statements to ${testTo}…` : "Sending statements…"; render();
    try {
      const out = await call({ action: "statement_send", company_ids: ids, ...(testTo ? { test_to: testTo } : {}) });
      if (!out || out.ok === false) throw { message: (out && out.error) || "Sending failed." };
      const ok = out.results.filter(r => r.ok), bad = out.results.filter(r => !r.ok && !r.skipped), skip = out.results.filter(r => r.skipped);
      S.note = `${testTo ? "Test " : ""}statements sent: ${ok.length}${skip.length ? ` · skipped ${skip.length} with nothing open` : ""}${bad.length ? ` · failed: ${bad.map(r => `${r.name || r.company_id} (${r.error})`).join("; ")}` : ""}.`;
    } catch (e) { S.note = ""; S.err = msg(e); }
    S.busy = ""; await loadSent(); render(); S.err = null;
  }


  // ---------- Costs: the wholesale cost per product (jt.b2b_costs) — the brand's dealer price, not what we paid after a deal.
  // Customer catalogs on "cost + N%" are priced from it. Estimates (from Shopify cost) are shaded; a vendor's newest
  // price list (Discontinued › Vendor pricelists) can replace them in one click, after a preview of how many change.
  const SRC = { vendor_list: "Price list", manual: "Set by hand", shopify: "Estimate (Shopify cost)", vendor_discount: "Brand discount", sibling: "Estimate (other size)", po: "Estimate (PO)" };
  const C = { vendor: "", src: "est", q: "", rows: null, sum: null, busy: "", err: null, edits: new Map() };
  async function loadCostSummary(refresh) {
    try {
      const r = await JT.run(`with lc as (select distinct on (r.variant_id) r.variant_id from jt.vendor_price_rows r where r.variant_id is not null and r.cost > 0)
        select v.vendor as c0, count(*)::text as c1, count(k.variant_id) filter (where k.source = 'vendor_list')::text as c2,
          count(k.variant_id) filter (where k.source = 'manual')::text as c3, count(k.variant_id) filter (where k.source not in ('vendor_list', 'manual', 'vendor_discount'))::text as c4,
          count(*) filter (where k.variant_id is null)::text as c5, count(lc.variant_id) filter (where coalesce(k.source, '') <> 'vendor_list')::text as c6,
          max(d.discount_pct)::text as c7, max(g.suggested_pct)::text as c8, max(g.n)::text as c9, count(k.variant_id) filter (where k.source = 'vendor_discount')::text as c10
        from jt.variants v left join jt.b2b_costs k using (variant_id) left join lc using (variant_id)
          left join jt.b2b_vendor_discounts d on d.vendor = v.vendor left join jt.v_b2b_vendor_discount_suggest g on g.vendor = v.vendor
        where v.status = 'ACTIVE' and v.removed_at is null and v.price > 0 and coalesce(v.vendor, '') <> '' group by 1 order by count(*) desc`, refresh, 120000);
      C.sum = r.map(x => ({ vendor: val(x, 0), n: +val(x, 1), list: +val(x, 2), manual: +val(x, 3), est: +val(x, 4), none: +val(x, 5), onList: +val(x, 6), disc: val(x, 7), sugg: val(x, 8), suggN: +val(x, 9) || 0, byDisc: +val(x, 10) || 0 }));
    } catch (e) { C.err = msg(e); C.sum = C.sum || []; }
  }
  async function loadCosts(refresh) {
    C.rows = null; render();
    const where = ["v.status = 'ACTIVE'", "v.removed_at is null", "v.price > 0"];
    if (C.vendor) where.push(`v.vendor = ${JT.q(C.vendor)}`);
    if (C.src === "est") where.push("k.source not in ('vendor_list', 'manual', 'vendor_discount')"); else if (C.src === "none") where.push("k.variant_id is null");
    else if (C.src) where.push(`k.source = ${JT.q(C.src)}`);
    if (C.q) { const q = JT.q("%" + C.q.replace(/[%_]/g, "") + "%"); where.push(`(v.sku ilike ${q} or v.product_title ilike ${q} or v.variant_title ilike ${q})`); }
    try {
      const r = await JT.run(`select v.variant_id::text as c0, v.product_title as c1, v.variant_title as c2, v.sku as c3, v.vendor as c4, v.price::text as c5, v.unit_cost::text as c6,
          k.cost::text as c7, k.source as c8, k.note as c9, (select r.cost from jt.vendor_price_rows r join jt.vendor_price_lists l on l.id = r.list_id
            where r.variant_id = v.variant_id and r.cost > 0 order by coalesce(l.effective_on, l.uploaded_at::date) desc, l.uploaded_at desc limit 1)::text as c10, v.product_id::text as c11
        from jt.variants v left join jt.b2b_costs k using (variant_id) where ${where.join(" and ")} order by v.vendor, v.product_title, v.variant_title limit 300`, refresh, 60000);
      C.rows = r.map(x => ({ id: val(x, 0), title: val(x, 1), vt: val(x, 2), sku: val(x, 3), vendor: val(x, 4), retail: val(x, 5), scost: val(x, 6), cost: val(x, 7), src: val(x, 8), note: val(x, 9), list: val(x, 10), pid: val(x, 11) }));
      C.err = null;
    } catch (e) { C.err = msg(e); C.rows = []; }
    render();
  }
  function costsHtml() {
    if (!C.sum) { if (!C.loading) { C.loading = true; loadCostSummary(false).then(() => { C.loading = false; loadCosts(false); }); } return `<p class="skel">Loading wholesale costs…</p>`; }
    const tot = C.sum.reduce((a, x) => ({ n: a.n + x.n, list: a.list + x.list, manual: a.manual + x.manual, est: a.est + x.est, none: a.none + x.none, disc: a.disc + x.byDisc }), { n: 0, list: 0, manual: 0, est: 0, none: 0, disc: 0 });
    const sum = `<p class="small muted">Wholesale cost = the brand's dealer price (not a deal price). ${tot.list.toLocaleString()} from a price list · ${tot.manual.toLocaleString()} set by hand · ${tot.disc.toLocaleString()} from a brand discount ·
        <b>${tot.est.toLocaleString()} estimates</b> · ${tot.none.toLocaleString()} with none (not offered on cost-plus catalogs).</p>
      <div class="tbl-wrap" style="max-height:260px"><table><thead><tr><th class="l">Brand</th><th>Products</th><th>Price list</th><th>By hand</th><th>Estimate</th><th>None</th><th class="l" title="Your cost is this % below the brand's dealer price. Products with no price list or hand-set cost get wholesale cost = your Shopify cost ÷ (1 − %). Re-applied nightly.">My discount off dealer price</th><th class="l">Newest price list</th></tr></thead><tbody>${C.sum.filter(x => x.est || x.list || x.manual || x.byDisc).slice(0, 40).map(x => `
        <tr><td class="l"><button class="linkbtn" type="button" data-wc-vendor="${esc(x.vendor)}">${esc(x.vendor)}</button></td><td>${x.n.toLocaleString()}</td><td>${x.list.toLocaleString()}</td><td>${x.manual.toLocaleString()}</td>
        <td class="${x.est ? "warnt" : ""}">${x.est.toLocaleString()}</td><td>${x.none.toLocaleString()}</td>
        <td class="l" style="white-space:nowrap"><input class="inp" type="number" min="0" max="89" step="0.5" style="width:64px" data-wc-disc-in="${esc(x.vendor)}" value="${x.disc != null && x.disc !== "" ? esc(String(+x.disc)) : ""}" placeholder="${x.sugg != null && x.sugg !== "" && +x.sugg > 0 ? esc(String(+x.sugg)) : "%"}">%
          <button class="mini" type="button" data-wc-disc="${esc(x.vendor)}"${C.busy ? " disabled" : ""}>${x.disc ? "Update" : "Apply"}</button>
          ${x.byDisc ? `<span class="small muted">${x.byDisc.toLocaleString()} priced</span>` : ""}
          ${x.sugg != null && x.sugg !== "" ? `<br><span class="small muted">measured ${(+x.sugg).toFixed(1)}% on ${x.suggN.toLocaleString()} price-list items</span>` : ""}</td>
        <td class="l">${x.onList ? `<button class="mini" type="button" data-wc-lists="${esc(x.vendor)}"${C.busy ? " disabled" : ""}>Use price list for ${x.onList.toLocaleString()}</button>` : `<span class="small muted">no list uploaded</span>`}</td></tr>`).join("")}</tbody></table></div>`;
    const vendors = C.sum.map(x => x.vendor);
    const filt = `<div class="filters" style="margin-top:12px"><label>Brand <select class="inp" id="wc-vendor"><option value="">All</option>${vendors.map(v => `<option${v === C.vendor ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
      <label>Cost <select class="inp" id="wc-src">${[["est", "Estimates"], ["vendor_discount", "From brand discount"], ["vendor_list", "From a price list"], ["manual", "Set by hand"], ["none", "No cost"], ["", "All"]].map(([k, t]) => `<option value="${k}"${k === C.src ? " selected" : ""}>${t}</option>`).join("")}</select></label>
      <input class="inp" id="wc-q" type="search" placeholder="SKU or product" value="${esc(C.q)}" style="width:220px">
      <button class="mini" type="button" data-wc-go>Show</button>
      <button class="mini primary" type="button" data-wc-save${C.edits.size && !C.busy ? "" : " disabled"}>${C.busy === "save" ? "Saving…" : `Save ${C.edits.size || ""} change${C.edits.size === 1 ? "" : "s"}`}</button></div>`;
    if (C.err) return sum + filt + `<div class="note bad">${esc(C.err)}</div>`;
    if (!C.rows) return sum + filt + `<p class="skel">Loading…</p>`;
    return sum + filt + `<p class="small muted">${C.rows.length >= 300 ? "First 300 — narrow it down with a brand or search." : `${C.rows.length} product${C.rows.length === 1 ? "" : "s"}.`} Edit a cost and Save; customers' prices update on the next push (Catalogs › Push now, or nightly).</p>
      <div class="tbl-wrap tall"><table><thead><tr><th class="l">Product</th><th class="l">SKU</th><th>Retail</th><th>Shopify cost</th><th>Price list</th><th>Wholesale cost</th><th class="l">Source</th></tr></thead><tbody>${C.rows.map(r => {
        const e = C.edits.get(r.id), est = r.src && r.src !== "vendor_list" && r.src !== "manual";
        return `<tr${est ? ' class="guess"' : ""}><td class="l"><a class="olink" href="${ADMIN}/products/${esc(r.pid)}" target="_blank" rel="noopener">${esc(r.title)}</a>${r.vt && r.vt !== "Default Title" ? `<div class="meta small muted">${esc(r.vt)}</div>` : ""}</td>
          <td class="l mono small">${esc(r.sku)}</td><td>${money2(r.retail)}</td><td>${money2(r.scost)}</td><td>${r.list ? money2(r.list) : "—"}</td>
          <td><input class="inp num" data-wc-cost="${esc(r.id)}" inputmode="decimal" value="${esc(e != null ? e : r.cost != null ? Number(r.cost).toFixed(2) : "")}" placeholder="none"></td>
          <td class="l small">${esc(SRC[r.src] || (r.src ? r.src : "—"))}${r.note ? `<div class="meta muted">${esc(r.note)}</div>` : ""}</td></tr>`; }).join("")}</tbody></table></div>`;
  }
  const money2 = (x) => x == null || x === "" ? "—" : "$" + Number(x).toFixed(2);

  // ---------- Catalogs: each customer's own catalog (jt.b2b_catalogs) — rule, brand/category filter, cap at retail,
  // "only products with a wholesale price", hand-set prices; Save pushes to Shopify (edge function jt-pricelist via `wholesale`).
  const K = { list: null, opts: null, err: null, busy: "", open: null, q: "", hits: null };
  async function loadCatalogs(refresh) {
    try {
      const [r, o] = await Promise.all([
        JT.run(`select c.catalog_id as c0, c.title as c1, c.mode as c2, c.value::text as c3, coalesce(array_to_json(c.vendors), '[]'::json)::text as c4,
            coalesce(array_to_json(c.product_types), '[]'::json)::text as c5, c.cap_at_retail::text as c6, c.limit_products::text as c7, c.active::text as c8,
            c.synced_at::text as c9, c.location_id as c10, c.company_id as c11,
            (select count(*) from jt.b2b_pushed p where p.catalog_id = c.catalog_id and p.live)::text as c12,
            (select count(*) from jt.b2b_overrides o where o.catalog_id = c.catalog_id and o.live)::text as c13,
            (select coalesce(jsonb_agg(jsonb_build_object('v', b.vendor, 'm', b.mode, 'x', b.value) order by b.vendor), '[]') from jt.b2b_catalog_brand_rules b where b.catalog_id = c.catalog_id)::text as c14
          from jt.b2b_catalogs c order by c.title`, refresh, 30000),
        K.opts ? Promise.resolve(null) : JT.run(`select coalesce(jsonb_agg(distinct vendor) filter (where coalesce(vendor, '') <> ''), '[]')::text as c0,
            coalesce(jsonb_agg(distinct product_type) filter (where coalesce(product_type, '') <> ''), '[]')::text as c1 from jt.variants where status = 'ACTIVE' and removed_at is null`, refresh, 3600000)]);
      K.list = r.map(x => ({ id: val(x, 0), title: val(x, 1), mode: val(x, 2), value: +val(x, 3), vendors: JSON.parse(val(x, 4) || "[]"), types: JSON.parse(val(x, 5) || "[]"),
        cap: val(x, 6) === "true", limit: val(x, 7) === "true", active: val(x, 8) === "true", synced: val(x, 9), loc: val(x, 10), co: val(x, 11), prices: +val(x, 12), hand: +val(x, 13), brands: (() => { try { return JSON.parse(val(x, 14) || "[]"); } catch (_) { return []; } })() }));
      if (o) K.opts = { vendors: JSON.parse(val(o[0], 0)).sort(), types: JSON.parse(val(o[0], 1)).sort() };
      K.err = null;
    } catch (e) { K.err = msg(e); K.list = K.list || []; }
    render();
  }
  const ruleText = (c) => c.mode === "pct" ? `${c.value}% off retail` : `Wholesale cost + ${c.value}%`;
  function catalogsHtml() {
    if (!K.list) { if (!K.loading) { K.loading = true; loadCatalogs(false).then(() => { K.loading = false; }); } return `<p class="skel">Loading catalogs…</p>`; }
    if (K.err) return `<div class="note bad">${esc(K.err)}</div>`;
    const opts = K.opts || { vendors: [], types: [] };
    const cards = K.list.map(c => {
      const open = K.open === c.id;
      return `<div class="panel" style="margin-bottom:12px"><div class="panel-head"><div><h2>${esc(c.title)}</h2><span class="small muted">${esc(ruleText(c))}${c.vendors.length ? ` · ${c.vendors.length} brand${c.vendors.length === 1 ? "" : "s"}` : " · all brands"}${c.types.length ? ` · ${c.types.length} categor${c.types.length === 1 ? "y" : "ies"}` : ""}
          · ${c.cap ? "capped at retail" : "not capped"} · ${c.limit ? "only products with a wholesale price" : "all products"} · ${c.prices.toLocaleString()} prices in Shopify${c.hand ? ` · ${c.hand} hand-set` : ""}${c.synced ? ` · pushed ${esc(when(c.synced))}` : ""}${c.active ? "" : " · <b>inactive</b>"}</span></div>
        <span class="dbtns"><button class="mini" type="button" data-wk-push="${esc(c.id)}"${K.busy ? " disabled" : ""}>${K.busy === "push:" + c.id ? "Pushing…" : "Push now"}</button><button class="mini" type="button" data-wk-open="${esc(c.id)}">${open ? "Close" : "Edit"}</button></span></div>
        ${open ? `<div class="pmgrid">
          <label class="stack">Rule<select class="inp" data-wk-f="mode"><option value="cost"${c.mode === "cost" ? " selected" : ""}>Dealer price + % (negative = below)</option><option value="pct"${c.mode === "pct" ? " selected" : ""}>% off retail</option></select></label>
          <label class="stack">Percent<input class="inp num" data-wk-f="value" inputmode="decimal" value="${esc(String(c.value))}"></label>
          <label class="inline"><input type="checkbox" data-wk-f="cap"${c.cap ? " checked" : ""}> Cap at retail (never above the store price)</label>
          <label class="inline"><input type="checkbox" data-wk-f="limit"${c.limit ? " checked" : ""}> Only show products with a wholesale price</label></div>
          <div class="pmgrid"><label class="stack">Brands (none = all)<select class="inp" data-wk-f="vendors" multiple size="8">${opts.vendors.map(v => `<option${c.vendors.includes(v) ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
          <label class="stack">Categories (none = all)<select class="inp" data-wk-f="types" multiple size="8">${opts.types.map(v => `<option${c.types.includes(v) ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label></div>
          <h4 style="margin:12px 0 4px">By brand <span class="small muted">— overrides the rule above for that brand (e.g. pass on part of the Wilson margin, plain dealer price on Yonex). Blank % = remove.</span></h4>
          <table class="small"><thead><tr><th class="l">Brand</th><th class="l">Rule</th><th>%</th></tr></thead><tbody>
          ${[...c.brands, { v: "", m: "cost", x: null }].map((b, i) => `<tr data-wk-br="${i}">
            <td class="l">${b.v ? `<b data-wk-brv>${esc(b.v)}</b>` : `<select class="inp" data-wk-brv><option value="">+ add brand…</option>${opts.vendors.filter(v => !c.brands.some(y => y.v === v)).map(v => `<option>${esc(v)}</option>`).join("")}</select>`}</td>
            <td class="l"><select class="inp" data-wk-brm><option value="cost"${b.m === "cost" ? " selected" : ""}>% off dealer price</option><option value="pct"${b.m === "pct" ? " selected" : ""}>% off retail</option></select></td>
            <td><input class="inp num" data-wk-brx inputmode="decimal" style="width:64px" value="${b.x == null ? "" : esc(String(b.m === "cost" ? -Number(b.x) : Number(b.x)))}"></td></tr>`).join("")}
          </tbody></table>
          <div class="dfoot"><span class="small muted">Saving pushes the changes to Shopify right away (only prices that differ).</span><button class="mini primary" type="button" data-wk-save="${esc(c.id)}"${K.busy ? " disabled" : ""}>${K.busy === "save:" + c.id ? "Saving…" : "Save & push"}</button></div>
          <h3 class="psec">Hand-set prices <span class="small muted">— always win over the rule; clear the box to go back to the rule</span></h3>
          <div class="row"><input class="inp" id="wk-q" type="search" placeholder="SKU or product" value="${esc(K.q)}" style="width:240px"><button class="mini" type="button" data-wk-find="${esc(c.id)}">Find</button><button class="mini" type="button" data-wk-hand="${esc(c.id)}">Show hand-set</button></div>
          ${K.hits ? `<div class="tbl-wrap" style="max-height:420px"><table><thead><tr><th class="l">Product</th><th>Retail</th><th>Wholesale cost</th><th>Rule price</th><th class="l">Now</th><th>Hand-set</th></tr></thead><tbody>${K.hits.map(h => `
            <tr><td class="l">${esc(h.title)}${h.vt && h.vt !== "Default Title" ? ` <span class="small muted">${esc(h.vt)}</span>` : ""}<div class="meta small muted mono">${esc(h.sku)}</div></td><td>${money2(h.retail)}</td><td>${money2(h.cost)}</td><td>${money2(h.rule)}</td>
            <td class="l">${h.target != null ? money2(h.target) : "—"} <span class="small muted">${esc(h.src)}</span></td>
            <td><input class="inp num" data-wk-ov="${esc(h.id)}" data-wk-was="${esc(h.ov ?? "")}" inputmode="decimal" value="${esc(h.ov != null ? Number(h.ov).toFixed(2) : "")}" placeholder="rule"></td></tr>`).join("")}</tbody></table></div>
            <div class="dfoot"><span class="small muted">${K.hits.length} shown</span><button class="mini primary" type="button" data-wk-ovsave="${esc(c.id)}"${K.busy ? " disabled" : ""}>${K.busy === "ov" ? "Saving…" : "Save hand-set prices & push"}</button></div>` : ""}` : ""}</div>`;
    }).join("");
    // build a catalog for an account that doesn't have its own yet
    const own = new Set(K.list.map(c => c.loc));
    const locs = S.acc ? (S.acc.companies || []).flatMap(c => c.locations.map(l => ({ c, l }))).filter(x => !own.has(x.l.id)) : null;
    const build = `<div class="panel"><div class="panel-head"><h2>New catalog for an account</h2></div>
      ${!locs ? `<button class="mini" type="button" data-wk-loadacc>Load accounts from Shopify</button>` : !locs.length ? `<p class="small muted">Every account location already has its own catalog.</p>` : `<div class="pmgrid">
        <label class="stack">Account<select class="inp" id="wk-bloc">${locs.map(x => `<option value="${esc(x.l.id)}" data-co="${esc(x.c.id)}" data-title="${esc(x.c.name)}">${esc(x.c.name)}${x.l.name !== x.c.name ? " — " + esc(x.l.name) : ""}${x.l.tier ? ` (now on ${esc(x.l.tier)})` : ""}</option>`).join("")}</select></label>
        <label class="stack">Rule<select class="inp" id="wk-bmode"><option value="cost">Wholesale cost + %</option><option value="pct">% off retail</option></select></label>
        <label class="stack">Percent<input class="inp num" id="wk-bval" inputmode="decimal" value="10"></label>
        <label class="inline"><input type="checkbox" id="wk-bcap" checked> Cap at retail</label></div>
        <div class="dfoot"><span class="small muted">Creates the catalog in Shopify with only products that have a wholesale price, pushes the prices, and takes the account off the shared tier catalogs. Brand / category filters: Edit after.</span>
        <button class="mini primary" type="button" data-wk-build${K.busy ? " disabled" : ""}>${K.busy === "build" ? "Building…" : "Build catalog"}</button></div>`}</div>`;
    return (cards || `<p class="small muted">No customer catalogs yet.</p>`) + build;
  }
  async function findHits(catalogId, handOnly) {
    const q = ($("wk-q")?.value || "").trim(); K.q = q;
    if (!handOnly && q.length < 2) { S.err = "Type at least 2 characters."; render(); S.err = null; return; }
    const cond = handOnly ? "t.override_price is not null" : (() => { const x = JT.q("%" + q.replace(/[%_]/g, "") + "%"); return `(t.sku ilike ${x} or t.product_title ilike ${x})`; })();
    try {
      const r = await JT.run(`select t.variant_id::text as c0, t.product_title as c1, t.variant_title as c2, t.sku as c3, t.retail::text as c4, t.wholesale_cost::text as c5, t.rule_price::text as c6,
          t.target_price::text as c7, t.price_source as c8, t.override_price::text as c9 from jt.v_b2b_target t where t.catalog_id = ${JT.q(catalogId)} and ${cond} order by t.product_title, t.variant_title limit 200`, true);
      K.hits = r.map(x => ({ id: val(x, 0), title: val(x, 1), vt: val(x, 2), sku: val(x, 3), retail: val(x, 4), cost: val(x, 5), rule: val(x, 6), target: val(x, 7), src: val(x, 8), ov: val(x, 9) }));
    } catch (e) { S.err = msg(e); }
    render(); S.err = null;
  }
  async function wsDo(busy, body, okNote, after) {
    if (S.busy || K.busy || C.busy) return; K.busy = busy; render();
    try { const out = await call(body); if (!out || out.ok === false) throw { message: (out && out.error) || "That didn't work." }; S.note = typeof okNote === "function" ? okNote(out) : okNote; if (after) await after(out); }
    catch (e) { S.err = msg(e); }
    K.busy = ""; render(); S.err = null;
  }
  const pushNote = (p) => p ? ` Shopify: ${p.results ? p.results.map(r => r.error ? "error — " + r.error : `${r.prices_set} prices set, ${r.prices_removed} removed${r.products_added || r.products_removed ? `, ${r.products_added} products added, ${r.products_removed} removed` : ""}${r.failed ? `, ${r.failed} failed` : ""}`).join("; ") : `${p.prices_set ?? 0} prices set`}.` : "";

  const form = () => ({ tier_key: $("ws-tier")?.value, credit_limit_approved: ($("ws-credit")?.value || "").replace(/[$,\s]/g, ""), terms_approved: $("ws-terms")?.value,
    permit_verified: !!$("ws-permit")?.checked, tax_exempt: !!$("ws-tax")?.checked, review_notes: $("ws-notes")?.value || "" });
  async function act(kind, id) {
    const r = (S.rows || []).find(x => x.id === id); if (!r || S.busy) return;
    const f = form();
    try {
      if (kind === "approve") {
        const t = S.tiers.find(x => x.key === f.tier_key);
        if (!confirm(`Approve ${r.business_name} at ${t ? t.label : f.tier_key}, ${f.terms_approved === "net30" ? "Net 30" : "prepay"}${f.credit_limit_approved ? ", credit " + money(f.credit_limit_approved) : ""}?\n\nThis creates the company in Shopify and emails ${r.email} the login link.`)) return;
        S.busy = "approve"; S.note = "Setting them up in Shopify…"; render();
        const out = await call({ action: "approve", id, ...f });
        if (!out || out.ok === false) throw { message: (out && out.error) || "Approve failed." };
        S.note = `${r.business_name} is approved${out.role ? ` (${out.role})` : ""}. Shopify sent the welcome email.`;
      } else if (kind === "decline") {
        const reason = prompt(`Decline ${r.business_name}? Reason (kept in the notes):`, f.review_notes || ""); if (reason == null) return;
        S.busy = "decline"; const out = await call({ action: "decline", id, reason }); if (!out || out.ok === false) throw { message: (out && out.error) || "Decline failed." };
        S.note = `${r.business_name} declined. Shopify wasn't changed; let them know yourself if you want to.`;
      } else {
        S.busy = kind;
        const body = { action: "save", id, review_notes: f.review_notes, tier_key: f.tier_key, credit_limit_approved: f.credit_limit_approved, terms_approved: f.terms_approved, permit_verified: f.permit_verified };
        if (kind === "reviewing") body.status = "reviewing"; if (kind === "reopen") body.status = "reviewing";
        const out = await call(body); if (!out || out.ok === false) throw { message: (out && out.error) || "Save failed." };
        S.note = "Saved.";
      }
    } catch (e) { S.note = ""; S.err = msg(e); render(); S.err = null; S.busy = ""; return; }
    S.busy = ""; await load(true);
  }
  async function openCert(id) {
    const w = window.open("", "_blank");
    try { const out = await call({ action: "cert", id }); if (!out || !out.url) throw { message: (out && out.error) || "No certificate." }; if (w) w.location = out.url; else location.href = out.url; }
    catch (e) { if (w) w.close(); S.err = msg(e); render(); S.err = null; }
  }

  $("tab-wholesale").addEventListener("click", (e) => {
    const v = e.target.closest("[data-ws-view]"); if (v) { S.view = v.dataset.wsView; S.open = null; S.note = ""; if (S.view === "accounts" && !S.acc && !S.accLoading) loadAccounts(); else render(); return; }
    const as = e.target.closest("[data-ws-accsave]"); if (as) { saveAccount(as.dataset.wsAccsave); return; }
    const sp = e.target.closest("[data-ws-stmt]"); if (sp) { previewStatement(sp.dataset.wsStmt); return; }
    // Costs
    const wv = e.target.closest("[data-wc-vendor]"); if (wv) { C.vendor = wv.dataset.wcVendor; C.src = ""; C.q = ""; loadCosts(false); return; }
    if (e.target.closest("[data-wc-go]")) { C.vendor = $("wc-vendor").value; C.src = $("wc-src").value; C.q = ($("wc-q").value || "").trim(); loadCosts(false); return; }
    const wd = e.target.closest("[data-wc-disc]"); if (wd) {
      const v = wd.dataset.wcDisc, inp = [...document.querySelectorAll("[data-wc-disc-in]")].find(i => i.dataset.wcDiscIn === v);
      const raw = inp ? inp.value.trim() : "", x = (C.sum || []).find(y => y.vendor === v);
      if (raw !== "" && !(Number(raw) >= 0 && Number(raw) < 90)) { S.err = "Discount must be 0–89%."; render(); return; }
      const n = x ? x.est + x.byDisc : 0;
      const q = raw === "" ? `Remove the ${v} discount? Those ${x ? x.byDisc.toLocaleString() : ""} wholesale costs go back to your Shopify cost.`
        : `Set ${v} wholesale cost = your Shopify cost ÷ (1 − ${raw}%) for about ${n.toLocaleString()} products with no price list or hand-set cost?\n\nExample: cost $70 → wholesale $${(70 / (1 - Number(raw) / 100)).toFixed(2)}.\nCost-plus customers (e.g. Westwood) are priced from this, so their prices change on the next push (~3:15 AM).`;
      if (!confirm(q)) return;
      (async () => { C.busy = "disc"; render(); try { const out = await call({ action: "ws_vendor_discount", vendor: v, pct: raw === "" ? null : Number(raw) }); if (!out || out.ok === false) throw { message: (out && out.error) || "Failed." };
        S.note = raw === "" ? `${v}: discount removed, ${out.changed} costs back to Shopify cost.` : `${v}: ${raw}% off dealer price — ${out.new} new and ${out.changed} changed wholesale costs.`; } catch (er) { S.err = msg(er); }
        C.busy = ""; await loadCostSummary(true); await loadCosts(true); })(); return;
    }
    const wl = e.target.closest("[data-wc-lists]"); if (wl) {
      const v = wl.dataset.wcLists, x = (C.sum || []).find(y => y.vendor === v);
      if (!confirm(`Set the wholesale cost of ${x ? x.onList.toLocaleString() : "the"} ${v} products to the dealer price on ${v}'s newest uploaded price list?\n\nCheck that list is the regular dealer price list, not promo or close-out prices. Customers' prices change on the next push.`)) return;
      (async () => { C.busy = "lists"; render(); try { const out = await call({ action: "ws_costs_from_lists", vendor: v }); if (!out || out.ok === false) throw { message: (out && out.error) || "Failed." };
        S.note = `${v}: ${out.new} new and ${out.changed} changed wholesale costs from the price list (${out.same} already matched).`; } catch (er) { S.err = msg(er); }
        C.busy = ""; await loadCostSummary(true); await loadCosts(true); S.err = null; })(); return;
    }
    if (e.target.closest("[data-wc-save]")) {
      const rows = [...C.edits].filter(([, v]) => Number(v) > 0).map(([id, v]) => ({ variant_id: id, cost: Number(v) }));
      if (!rows.length) return;
      (async () => { C.busy = "save"; render(); try { const out = await call({ action: "ws_costs_save", rows }); if (!out || out.ok === false) throw { message: (out && out.error) || "Failed." };
        S.note = `${out.saved} wholesale cost${out.saved === 1 ? "" : "s"} saved. Customers' prices update on the next push.`; C.edits.clear(); } catch (er) { S.err = msg(er); }
        C.busy = ""; await loadCostSummary(true); await loadCosts(true); S.err = null; })(); return;
    }
    // Catalogs
    const ko = e.target.closest("[data-wk-open]"); if (ko) { K.open = K.open === ko.dataset.wkOpen ? null : ko.dataset.wkOpen; K.hits = null; render(); return; }
    const kp = e.target.closest("[data-wk-push]"); if (kp) { const id = kp.dataset.wkPush; wsDo("push:" + id, { action: "ws_sync", catalog_id: id }, (o) => "Pushed." + pushNote(o), () => loadCatalogs(true)); return; }
    const ks = e.target.closest("[data-wk-save]"); if (ks) {
      const id = ks.dataset.wkSave, box = ks.closest(".panel"), f = (k) => box.querySelector(`[data-wk-f="${k}"]`);
      const body = { action: "ws_catalog_update", catalog_id: id, mode: f("mode").value, value: Number(f("value").value), cap_at_retail: f("cap").checked, limit_products: f("limit").checked,
        vendors: [...f("vendors").selectedOptions].map(o => o.value), product_types: [...f("types").selectedOptions].map(o => o.value) };
      if (!Number.isFinite(body.value)) { S.err = "Percent must be a number."; render(); S.err = null; return; }
      body.brand_rules = [...box.querySelectorAll("[data-wk-br]")].map(tr => {
        const ve = tr.querySelector("[data-wk-brv]"), v = ve.tagName === "SELECT" ? ve.value : ve.textContent, m = tr.querySelector("[data-wk-brm]").value, raw = tr.querySelector("[data-wk-brx]").value.trim();
        return v ? { vendor: v, mode: m, value: raw === "" ? "" : (m === "cost" ? -Number(raw) : Number(raw)) } : null; }).filter(Boolean);
      if (body.brand_rules.some(r => r.value !== "" && !Number.isFinite(r.value))) { S.err = "Brand % must be a number."; render(); S.err = null; return; }
      wsDo("save:" + id, body, (o) => "Saved." + pushNote(o.push), () => loadCatalogs(true)); return;
    }
    const kf = e.target.closest("[data-wk-find]"); if (kf) { findHits(kf.dataset.wkFind, false); return; }
    const kh = e.target.closest("[data-wk-hand]"); if (kh) { findHits(kh.dataset.wkHand, true); return; }
    const kv = e.target.closest("[data-wk-ovsave]"); if (kv) {
      const id = kv.dataset.wkOvsave, rows = [...document.querySelectorAll("[data-wk-ov]")].filter(i => i.value.trim() !== (i.dataset.wkWas ? Number(i.dataset.wkWas).toFixed(2) : ""))
        .map(i => ({ variant_id: i.dataset.wkOv, price: i.value.trim().replace(/[$,]/g, "") }));
      if (!rows.length) { S.note = "Nothing changed."; render(); return; }
      wsDo("ov", { action: "ws_override_set", catalog_id: id, rows }, (o) => `${rows.length} hand-set price${rows.length === 1 ? "" : "s"} saved.` + pushNote(o.push), async () => { await findHits(id, true); await loadCatalogs(true); }); return;
    }
    if (e.target.closest("[data-wk-loadacc]")) { loadAccounts().then(() => { S.view = "catalogs"; render(); }); return; }
    if (e.target.closest("[data-wk-build]")) {
      const sel = $("wk-bloc"), o = sel.selectedOptions[0]; if (!o) return;
      const body = { action: "ws_build", location_id: sel.value, company_id: o.dataset.co, title: o.dataset.title, mode: $("wk-bmode").value, value: Number($("wk-bval").value), cap_at_retail: $("wk-bcap").checked, limit_products: true };
      if (!confirm(`Build ${body.title}'s own catalog (${body.mode === "pct" ? body.value + "% off retail" : "wholesale cost + " + body.value + "%"}) in Shopify and take them off the shared tier catalogs?`)) return;
      wsDo("build", body, (out) => `${body.title}: catalog built — ${out.prices_set ?? 0} prices, ${out.products_added ?? 0} products${out.off_tiers && out.off_tiers.length ? `; taken off ${out.off_tiers.join(", ")}` : ""}.`, () => loadCatalogs(true)); return;
    }
    if (e.target.closest("[data-ws-stmt-all]") || e.target.closest("[data-ws-stmt-test]")) {
      const test = !!e.target.closest("[data-ws-stmt-test]"), to = ($("ws-testto")?.value || "").trim();
      const ids = (S.acc.companies || []).filter(c => c.open > 0).map(c => c.id);
      if (test && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { S.err = "Type your email in the test box first."; render(); S.err = null; return; }
      if (!test && !confirm(`Email statements to ${ids.length} account${ids.length === 1 ? "" : "s"} with a balance?`)) return;
      sendStatements(ids, test ? to : ""); return;
    }
    if (e.target.closest("[data-ws-accload]")) { loadAccounts(); return; }
    const c = e.target.closest("[data-ws-cert]"); if (c) { openCert(c.dataset.wsCert); return; }
    const a = e.target.closest("[data-ws-act]"); if (a) { act(a.dataset.wsAct, S.open); return; }
    if (e.target.closest("[data-ws-refresh]")) { S.note = ""; if (S.view === "accounts") loadAccounts(); if (S.view === "costs") { loadCostSummary(true).then(() => loadCosts(true)); } if (S.view === "catalogs") loadCatalogs(true); load(true); return; }
    const row = e.target.closest("[data-ws-open]"); if (row && !e.target.closest("a,button,input,select,textarea")) { S.open = S.open === row.dataset.wsOpen ? null : row.dataset.wsOpen; render(); }
  });
  $("tab-wholesale").addEventListener("input", (e) => {
    const i = e.target.closest("[data-wc-cost]"); if (!i) return;
    const r = (C.rows || []).find(x => x.id === i.dataset.wcCost), was = r && r.cost != null ? Number(r.cost).toFixed(2) : "", v = i.value.trim().replace(/[$,]/g, "");
    if (v === was || v === "") C.edits.delete(i.dataset.wcCost); else C.edits.set(i.dataset.wcCost, v);
    const b = document.querySelector("[data-wc-save]"); if (b) { b.disabled = !C.edits.size; b.textContent = `Save ${C.edits.size || ""} change${C.edits.size === 1 ? "" : "s"}`; }
  });
  window.wsShow = () => { if (S.rows == null) load(false); else render(); };
  setTimeout(() => load(false), 4000);            // the count on the tab button
})();
