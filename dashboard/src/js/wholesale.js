// Sales › Wholesale (Dec 5, 2026; hand-off claude/seller-sage-wholesale-handoff.md §5, migrations 228–229).
// Applications from justtennis.com/pages/wholesale (edge function `wholesale`, action apply). The list shows New /
// Reviewing / Approved / Declined; a row opens the application with its resale certificate, a link to check the seller's
// permit, and the approve form (tier, credit limit, terms, tax-exempt). Approve sets the buyer up in Shopify in one go:
// company + contact + location (tax exemption, Net 30), the tier's catalog, tier/credit metafields, contact role, and
// Shopify's welcome email with the login link. The tab button shows how many applications are new.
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
    if (e.target.closest("[data-ws-refresh]")) { S.note = ""; if (S.view === "accounts") loadAccounts(); load(true); return; }
    const row = e.target.closest("[data-ws-open]"); if (row && !e.target.closest("a,button,input,select,textarea")) { S.open = S.open === row.dataset.wsOpen ? null : row.dataset.wsOpen; render(); }
  });
  window.wsShow = () => { if (S.rows == null) load(false); else render(); };
  setTimeout(() => load(false), 4000);            // the count on the tab button
})();
