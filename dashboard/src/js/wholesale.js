// Sales › Wholesale (Dec 5, 2026; hand-off claude/seller-sage-wholesale-handoff.md §5, migrations 228–229).
// Applications from justtennis.com/pages/wholesale (edge function `wholesale`, action apply). The list shows New /
// Reviewing / Approved / Declined; a row opens the application with its resale certificate, a link to check the seller's
// permit, and the approve form (tier, credit limit, terms, tax-exempt). Approve sets the buyer up in Shopify in one go:
// company + contact + location (tax exemption, Net 30), the tier's catalog, tier/credit metafields, contact role, and
// Shopify's welcome email with the login link. The tab button shows how many applications are new.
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
  const S = { rows: null, tiers: [], err: null, view: "open", open: null, busy: "", note: "" };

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
    const v = e.target.closest("[data-ws-view]"); if (v) { S.view = v.dataset.wsView; S.open = null; render(); return; }
    const c = e.target.closest("[data-ws-cert]"); if (c) { openCert(c.dataset.wsCert); return; }
    const a = e.target.closest("[data-ws-act]"); if (a) { act(a.dataset.wsAct, S.open); return; }
    if (e.target.closest("[data-ws-refresh]")) { S.note = ""; load(true); return; }
    const row = e.target.closest("[data-ws-open]"); if (row && !e.target.closest("a,button,input,select,textarea")) { S.open = S.open === row.dataset.wsOpen ? null : row.dataset.wsOpen; render(); }
  });
  window.wsShow = () => { if (S.rows == null) load(false); else render(); };
  setTimeout(() => load(false), 4000);            // the count on the tab button
})();
