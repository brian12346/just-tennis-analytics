(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const usd = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
  const m = (n) => usd.format(n || 0);
  const money = (s) => { let t = String(s ?? "").trim(); if (!t) return null; const neg = t.startsWith("-"); t = t.replace(/[^0-9.]/g, ""); const n = parseFloat(t); return isNaN(n) ? null : (neg ? -n : n); };
  const SERVER = "Shopify";
  const PAGE = 100;
  const S = {
    listings: [], listMeta: null, listReady: false,
    maps: new Map(), mapsReady: false,
    costs: new Map(),              // variant gid -> {cost, displayName, sku}
    db: null, mcp: null, shown: PAGE,
    open: null, mode: "shopify", q: "", results: null, searching: false, searchErr: null,
    pick: null, units: "1", manual: "", saving: false,
  };

  // ---------- tabs ----------
  function showTab(t) {
    if (window.JT && window.JT.checkCatalog) window.JT.checkCatalog().catch(() => {});      // a sync from Shopify since? every tab reloads
    if (!["amzmap", "amazon", "psales", "costmap", "invoices", "amzmatch", "costs", "fba", "prep", "po", "fbm", "alerts", "shipments", "anr", "analyze", "amzres", "rlog", "active", "todo", "shopify", "discontinued", "ads", "pack", "labels", "pricematch", "shoes", "oos", "wholesale"].includes(t)) t = "todo";   // home: the To do list
    $("tab-todo").hidden = t !== "todo";
    $("tab-discontinued").hidden = t !== "discontinued";
    { const ad = $("tab-ads"); if (ad) ad.hidden = t !== "ads"; }
    { const pk = $("tab-pack"); if (pk) pk.hidden = t !== "pack"; }
    { const lb = $("tab-labels"); if (lb) lb.hidden = t !== "labels"; }
    { const pm = $("tab-pricematch"); if (pm) pm.hidden = t !== "pricematch"; }
    { const sh = $("tab-shoes"); if (sh) sh.hidden = t !== "shoes"; }
    { const oo = $("tab-oos"); if (oo) oo.hidden = t !== "oos"; }
    { const ws = $("tab-wholesale"); if (ws) ws.hidden = t !== "wholesale"; }
    $("tab-fbm").hidden = t !== "fbm";
    $("tab-alerts").hidden = t !== "alerts";
    $("tab-po").hidden = t !== "po";
    $("tab-costs").hidden = t !== "costs";
    $("tab-fba").hidden = t !== "fba";
    $("tab-shipments").hidden = t !== "shipments";
    $("tab-anr").hidden = t !== "anr";
    $("tab-prep").hidden = t !== "prep";
    $("tab-analyze").hidden = t !== "analyze";
    $("tab-invoices").hidden = t !== "invoices";
    $("tab-amzres").hidden = t !== "amzres";
    { const rl = $("tab-rlog"); if (rl) rl.hidden = t !== "rlog"; }
    { const ap = $("tab-active"); if (ap) ap.hidden = t !== "active"; }
    $("tab-amzmatch").hidden = t !== "amzmatch";
    $("tab-psales").hidden = t !== "psales";
    $("tab-costmap").hidden = t !== "costmap";
    $("tab-shopify").hidden = t !== "shopify";
    $("tab-amazon").hidden = t !== "amazon";
    $("tab-amzmap").hidden = t !== "amzmap";
    document.querySelectorAll(".tabs button[data-tab]").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
    navSync(t);
    { const h = document.querySelector(".appbar .ws.home"); if (h) h.setAttribute("aria-current", t === "todo" ? "page" : "false"); }
    if (window.JTNav) window.JTNav.at("#" + t); else try { history.replaceState(null, "", "#" + t); } catch (_) {}
    if (t === "amzmap") render(); else if (t === "amazon") renderSales(); else if (t === "psales") { if (window.psRender) window.psRender(); } else if (t === "costmap") { if (window.cmRender) window.cmRender(); } else if (t === "invoices") { if (window.invShow) window.invShow(); } else if (t === "amzmatch") { if (window.amShow) window.amShow(); } else if (t === "costs") { if (window.pcShow) window.pcShow(); } else if (t === "fba") { if (window.fbaShow) window.fbaShow(); } else if (t === "prep") { if (window.prepShow) window.prepShow(); } else if (t === "analyze") { if (window.anShow) window.anShow(); } else if (t === "po") { if (window.poShow) window.poShow(); } else if (t === "fbm") { if (window.fbmShow) window.fbmShow(); } else if (t === "alerts") { if (window.alertsShow) window.alertsShow(); } else if (t === "shipments") { if (window.shipShow) window.shipShow(); } else if (t === "anr") { if (window.anrShow) window.anrShow(); } else if (t === "amzres") { if (window.arShow) window.arShow(); } else if (t === "rlog") { if (window.rlShow) window.rlShow(); } else if (t === "active") { if (window.apShow) window.apShow(); } else if (t === "todo") { if (window.todoShow) window.todoShow(); } else if (t === "discontinued") { if (window.discShow) window.discShow(); } else if (t === "ads") { if (window.adsShow) window.adsShow(); } else if (t === "pack") { if (window.packShow) window.packShow(); } else if (t === "labels") { if (window.labShow) window.labShow(); } else if (t === "pricematch") { if (window.pmShow) window.pmShow(); } else if (t === "shoes") { if (window.shoesShow) window.shoesShow(); } else if (t === "oos") { if (window.oosShow) window.oosShow(); } else if (t === "wholesale") { if (window.wsShow) window.wsShow(); } else window.dispatchEvent(new Event("resize"));
  }
  document.querySelectorAll(".tabs button[data-tab]").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));
  // two-row nav: sections on top (Sales, Inventory, Buying, Shipping, Setup), the open section's pages below;
  // a section opens the page last used in it
  function navLast() { try { return JSON.parse(localStorage.getItem("jt-nav-last") || "{}") || {}; } catch (_) { return {}; } }
  function navSync(t) {
    const cur = document.querySelector(`.subtabs button[data-tab="${t}"]`), g = cur ? cur.dataset.group : "";
    document.querySelectorAll(".groups .grp").forEach(b => b.setAttribute("aria-current", String(b.dataset.group === g)));
    document.querySelectorAll(".subtabs button").forEach(b => { b.hidden = b.dataset.group !== g; });
    const sub = document.querySelector(".subtabs"); if (sub) sub.hidden = !g;
    if (g) { const l = navLast(); l[g] = t; try { localStorage.setItem("jt-nav-last", JSON.stringify(l)); } catch (_) {} }
  }
  // the Seller Sage logo goes home (the To do list)
  document.querySelectorAll(".appbar .lockup, .appbar .ws.home").forEach(a => a.addEventListener("click", (e) => { e.preventDefault(); showTab("todo"); }));
  document.querySelectorAll(".groups .grp").forEach(b => b.addEventListener("click", () => {
    const g = b.dataset.group, first = document.querySelector(`.subtabs button[data-group="${g}"]`);
    const last = navLast()[g], ok = last && document.querySelector(`.subtabs button[data-group="${g}"][data-tab="${last}"]`);
    showTab(ok ? last : first && first.dataset.tab);
  }));

  // ---------- helpers ----------
  const docId = (sku) => "s_" + String(sku).replace(/[^A-Za-z0-9_\-.:@+]/g, c => "~" + c.charCodeAt(0).toString(16).padStart(2, "0")).slice(0, 190);
  const packOf = (title) => { const mt = /(\d+)\s*[- ]?\s*(pack|pk|count|ct|pcs|pieces)\b/i.exec(title || ""); return mt ? Math.min(+mt[1], 500) : null; };
  const isFBA = (l) => /AMAZON/i.test(l.channel);
  function note(kind, html) { const n = $("amz-note"); if (!html) { n.hidden = true; n.innerHTML = ""; return; } n.hidden = false; n.innerHTML = `<div class="note ${kind}">${html}</div>`; }
  function mcpMsg(e) {
    const c = e && e.code;
    if (c === "server_not_connected") return "Shopify isn't connected for your account. Add it in claude.ai Settings → Connectors.";
    if (c === "needs_reauth") return "Reconnect Shopify in claude.ai Settings → Connectors.";
    if (c === "not_in_manifest") return "Shopify access is turned off for this page.";
    return window.JT.message(e);
  }

  const gidNum = (g) => g ? String(g).split("/").pop() : "";
  function shopLink(pid, vid, html) {
    if (!pid) return html;
    return `<a class="olink" href="https://admin.shopify.com/store/justtennis-822/products/${encodeURIComponent(gidNum(pid))}${vid ? "/variants/" + encodeURIComponent(gidNum(vid)) : ""}" target="_blank" rel="noopener" title="Open in Shopify">${html}</a>`;
  }
  // effective cost per Amazon unit
  // Cost history from the daily cost check (db costlog): variant id -> [{date, old, new}] sorted by date
  S.hist = new Map();
  function histUnit(variantId, day) {
    const list = S.hist.get(gidNum(variantId)); if (!list || !day) return undefined;
    for (const c of list) if (c.date > day) return c.old == null ? undefined : c.old;   // cost before the first change after this sale
    return undefined;
  }
  function costOf(map, day) {
    if (!map) return null;
    if (map.kind === "manual") return typeof map.manualCost === "number" ? { cost: map.manualCost, src: "manual" } : null;
    const cur = S.costs.get(map.variantId);
    const h = histUnit(map.variantId, day);
    const unit = h !== undefined ? h : cur && cur.cost != null ? cur.cost : map.unitCost;
    if (unit == null) return { cost: null, src: "shopify" };
    return { cost: Math.round(unit * (map.units || 1) * 100) / 100, unit, src: "shopify", stale: !cur };
  }

  // ---------- data: listings ----------
  function applyListings(snap) {
    const docs = snap.docs.slice().sort((a, b) => a.id.localeCompare(b.id));
    const out = []; let meta = null;
    for (const d of docs) {
      const b = d.data() || {};
      if (!meta && b.file) meta = { file: b.file, uploadedAt: b.uploadedAt, total: b.total };
      for (const r of b.rows || []) out.push({ sku: r[0], asin: r[1], title: r[2], price: r[3], qty: r[4], channel: r[5], status: r[6], opened: r[7] });
    }
    S.listings = out; S.listMeta = meta; S.listReady = true; allCache = null; render(); renderSales();
  }

  function parseListings(text) {
    const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) throw new Error("That file has no listings.");
    const head = lines[0].split("\t").map(h => h.trim().toLowerCase());
    const ix = (n) => head.indexOf(n);
    const need = ["seller-sku", "item-name"];
    for (const n of need) if (ix(n) < 0) throw new Error("This doesn't look like an All Listings report (no " + n + " column). Download Inventory → Inventory Reports → All Listings Report.");
    const col = { sku: ix("seller-sku"), asin: ix("asin1") >= 0 ? ix("asin1") : ix("product-id"), title: ix("item-name"), price: ix("price"), qty: ix("quantity"), channel: ix("fulfillment-channel"), status: ix("status"), opened: ix("open-date") };
    const rows = [];
    for (const line of lines.slice(1)) {
      const f = line.split("\t"); const g = (k) => col[k] >= 0 ? (f[col[k]] || "").trim() : "";
      if (!g("sku")) continue;
      rows.push([g("sku"), g("asin"), g("title").slice(0, 160), money(g("price")), g("qty") === "" ? null : Number(g("qty")), g("channel"), g("status") || "Active", g("opened").slice(0, 10)]);
    }
    return rows;
  }

  async function uploadListings(file) {
    if (!file || !S.db) return;
    let rows;
    try { rows = parseListings(await file.text()); } catch (e) { note("bad", esc(e.message)); return; }
    const CH = 450, n = Math.ceil(rows.length / CH), now = new Date().toISOString();
    $("amz-status").textContent = `Saving ${rows.length} listings…`;
    try {
      for (let i = 0; i < n; i++) {
        await S.db.collection("amzlistings").doc("c" + String(i).padStart(3, "0")).set({ file: file.name, uploadedAt: now, total: rows.length, rows: rows.slice(i * CH, (i + 1) * CH) });
      }
      const old = await S.db.collection("amzlistings").get();
      for (const d of old.docs) if (+d.id.slice(1) >= n) await S.db.collection("amzlistings").doc(d.id).delete();
      note("info", `Loaded ${rows.length} listings from ${esc(file.name)}. Your mappings are kept.`);
    } catch (e) {
      note("bad", e && e.code === "invalid_argument" ? "You don't have permission to upload listings on this dashboard." : "Upload stopped partway. Try again.");
    }
    $("amz-lfile").value = "";
  }
  $("amz-lfile").addEventListener("change", (e) => uploadListings(e.target.files[0]));
  // the All Listings report from the SP-API (the amazon function also fetches it once a day): ask for it, then keep
  // collecting until Amazon has it ready (usually a few minutes) and reload the listings
  async function getListings() {
    const b = $("amz-lget"); if (!window.JT || !window.JT.amazon || b.disabled) return;
    b.disabled = true; const label = b.textContent;
    const say = (t) => { b.textContent = t; };
    try {
      say("Asking Amazon…");
      const r = await window.JT.amazon({ action: "listings" });
      if (!r || r.ok === false) throw new Error((r && r.error) || "Amazon didn't take the request");
      for (let i = 0; i < 30; i++) {
        say(`Waiting for Amazon… ${Math.floor(i / 2)} min`);
        await new Promise(f => setTimeout(f, 30000));
        const x = await window.JT.amazon({ action: "sync" });
        const got = ((x && x.collected) || []).find(d => d.report_id === r.report_id && d.status !== "waiting");
        if (got) {
          if (got.status !== "done") throw new Error(got.detail || "Amazon couldn't make the report");
          const snap = await S.db.collection("amzlistings").get(); applyListings(snap);
          note("info", `Got ${Number(got.listings || 0).toLocaleString()} listings from Amazon. Your mappings are kept.`);
          return;
        }
      }
      note("warn", "Amazon is still making the listings report. It'll be saved automatically in the next few minutes — reload the page later.");
    } catch (e) {
      note("bad", "Couldn't get listings from Amazon: " + esc(window.JT.message ? window.JT.message(e) : (e.message || e)));
    } finally { b.disabled = false; b.textContent = label; }
  }
  $("amz-lget").addEventListener("click", getListings);

  // ---------- data: mappings + current Shopify costs ----------
  function applyMaps(snap) {
    const mp = new Map();
    for (const d of snap.docs) { const b = d.data() || {}; if (b.sku) mp.set(b.sku, b); }
    S.maps = mp; S.mapsReady = true; refreshCosts(); render(); renderSales();
  }
  let costBusy = false;
  // Current Shopify cost of each mapped variant, from the catalog synced nightly into Supabase (jt.variants).
  const gidV = (n) => "gid://shopify/ProductVariant/" + n, gidP = (n) => "gid://shopify/Product/" + n;
  async function refreshCosts() {
    if (!S.mcp || costBusy) return;
    const ids = [...new Set([...S.maps.values()].filter(x => x.kind === "shopify" && x.variantId && !S.costs.has(x.variantId)).map(x => x.variantId))];
    if (!ids.length) return;
    costBusy = true;
    try {
      const nums = ids.map(g => gidNum(g)).filter(n => /^\d+$/.test(n));
      const r = await window.JT.rows(["variant_id::text", "sku", "display_name", "product_id::text", "unit_cost"], `from jt.variants where variant_id in (${nums.join(",")})`);
      for (const [v, sku, dn, pid, uc] of r) S.costs.set(gidV(v), { cost: uc == null ? null : Number(uc), displayName: dn, sku, pid: gidP(pid) });
    } catch (_) { /* fall back to cost saved with the mapping */ }
    costBusy = false; render(); renderSales();
  }

  // ---------- Shopify catalog search (jt.variants) ----------
  // Brands: Amazon titles lead with the brand, Shopify titles don't (it's the vendor field instead).
  const BRANDS = ["head", "yonex", "wilson", "babolat", "tecnifibre", "luxillon", "dunlop", "selkirk", "joola", "solinco", "new balance", "lacoste", "penn", "pro penn", "propenn",
    "k swiss", "k-swiss", "kswiss", "diadem", "crbn", "slazenger", "tifosi", "gearbox", "tenx", "road to pro", "engage", "kirschbaum", "gexco", "gamma", "prince", "asics", "adidas",
    "nike", "volkl", "völkl", "pacific", "tourna", "unique", "gosen", "signum pro", "polyfibre", "isospeed", "mizuno", "under armour", "fila", "hydrogen", "vision", "franklin", "onix", "paddletek"];
  const STOP = new Set(["tennis", "the", "for", "with", "and", "of", "a", "by", "new", "pack", "pk", "count", "ct", "pcs", "pieces", "piece", "set", "sets", "string", "strings", "racquet", "racket", "racquets", "rackets", "gauge", "mm", "adult", "unisex", "men", "mens", "women", "womens", "pickleball"]);
  function splitBrand(text) {
    let t = " " + String(text || "").toLowerCase().replace(/[^a-z0-9ö\- ]/g, " ").replace(/\s+/g, " ") + " ";
    const brands = [];
    for (const b of BRANDS.slice().sort((x, y) => y.length - x.length)) { if (t.includes(" " + b + " ")) { brands.push(b); t = t.replace(" " + b + " ", " "); } }
    return { brands, rest: t.trim() };
  }
  function tokens(text) {
    const { brands, rest } = splitBrand(text);
    const all = rest.split(/\s+/).filter(Boolean);
    const partNo = w => w.length >= 6 && /\d/.test(w) && /[a-z]/.test(w);  // e.g. wrz4016wh: Amazon part numbers, not in Shopify titles
    const words = all.filter(w => !STOP.has(w) && !/^\d/.test(w) && w.length > 1 && !partNo(w));
    const nums = all.filter(w => /^\d/.test(w)).map(w => w.replace(/[^0-9lL]/g, "").toLowerCase()).filter(Boolean);
    return { brands, words, nums };
  }

  async function search() {
    const q = S.q.trim(); if (!q || !S.mcp) return;
    S.searching = true; S.searchErr = null; S.results = null; render();
    const skuLike = !/\s/.test(q) && /\d/.test(q) && !/^\d{1,3}$/.test(q);
    const { brands, words, nums } = tokens(q);
    const found = new Map();
    const add = (v, p) => { if (!found.has(v.id)) found.set(v.id, { id: v.id, pid: p.id || null, sku: v.sku || "", name: v.displayName || ((p.title || "") + (v.title && v.title !== "Default Title" ? " - " + v.title : "")), vendor: p.vendor || "", status: p.status || "", cost: v.inventoryItem && v.inventoryItem.unitCost ? Number(v.inventoryItem.unitCost.amount) : null }); };
    const J = window.JT;
    const COLS = ["variant_id::text", "product_id::text", "sku", "display_name", "product_title", "variant_title", "vendor", "status", "unit_cost"];
    const addRows = (rows) => rows.forEach(x => add({ id: gidV(x[0]), sku: x[2], displayName: x[3], title: x[5], inventoryItem: x[8] == null ? null : { unitCost: { amount: x[8] } } },
      { id: gidP(x[1]), title: x[4], vendor: x[6], status: x[7] }));
    const like = (w) => J.q("%" + w.replace(/[%_\\]/g, m => "\\" + m) + "%");
    const vendorSql = brands.length ? " and (" + brands.map(b => `vendor ilike ${J.q(b)}`).join(" or ") + ")" : "";
    const titleSql = (ws) => ws.slice(0, 5).map(w => `(product_title ilike ${like(w)} or variant_title ilike ${like(w)})`).join(" and ");
    try {
      const jobs = [];
      if (skuLike) jobs.push(J.rows(COLS, `from jt.variants where removed_at is null and sku ilike ${J.q(q.replace(/[^A-Za-z0-9\-_.()\/]/g, "") + "%")} order by sku limit 25`).then(addRows));
      if (words.length) {
        jobs.push((async () => {
          // Title words without the brand; the brand filters on the vendor field. Drop trailing words until something matches.
          for (let n = Math.min(words.length, 5); n >= 1; n--) {
            for (const vq of vendorSql ? [vendorSql, ""] : [""]) {
              const r = await J.rows(COLS, `from jt.variants where removed_at is null and ${titleSql(words.slice(0, n))}${vq} order by status, product_title, variant_title limit 150`);
              if (r.length) { addRows(r); return; }
            }
          }
        })());
      } else if (brands.length) {
        jobs.push(J.rows(COLS, `from jt.variants where removed_at is null${vendorSql} order by status, product_title limit 150`).then(addRows));
      }
      await Promise.all(jobs);
      // Rank variants that contain the gauge/size numbers from the search (e.g. "17", "16L") first.
      const score = (r) => { const n = r.name.toLowerCase(); return nums.reduce((a, x) => a + (new RegExp("(^|[^0-9])" + x.replace(/[^0-9a-z]/g, "") + "(?![0-9])", "i").test(n) ? 1 : 0), 0); };
      S.results = [...found.values()].map(r => ({ r, s: score(r) })).sort((a, b) => b.s - a.s).map(x => x.r).slice(0, 80);
    } catch (e) { S.searchErr = e; }
    S.searching = false; render();
    const i = $("amz-sq"); if (i) i.focus();
  }

  // Initial search from the Amazon title: drop the brand, pack counts and filler words; keep model words plus gauge/size numbers.
  function suggestQuery(title) {
    const base = String(title || "").replace(/,.*$/, "").replace(/\([^)]*\)/g, " ").replace(/\b\d+\s*[- ]?\s*(pack|pk|count|ct|pcs)\b/ig, " ");
    const { words, nums } = tokens(base);
    return words.slice(0, 3).concat(nums.slice(0, 1)).join(" ");
  }

  // ---------- editor ----------
  // a listing by seller SKU, including the rows a fixed SKU list adds (SKUs not in the listings report)
  const findListing = (sku) => allListings().find(x => x.sku === sku) || (S.only ? filtered().find(x => x.sku === sku) : null);
  function openEditor(sku) {
    const l = findListing(sku); if (!l) return;
    if (!S.db) { note("warn", "Saving mappings isn't available until the database connects. Reload the page."); return; }
    const mp = S.maps.get(sku);
    S.open = sku; S.results = null; S.searchErr = null;
    S.mode = mp && mp.kind === "manual" ? "manual" : "shopify";
    S.pick = mp && mp.kind === "shopify" ? { id: mp.variantId, pid: mp.productId || (S.costs.get(mp.variantId) || {}).pid || null, sku: mp.vsku, name: mp.vtitle, vendor: mp.vendor || "", cost: (S.costs.get(mp.variantId) || {}).cost ?? mp.unitCost } : null;
    S.units = String(mp && mp.units ? mp.units : 1);
    S.manual = mp && typeof mp.manualCost === "number" ? mp.manualCost.toFixed(2) : "";
    S.q = mp && mp.vsku ? mp.vsku : suggestQuery(l.title);
    note("", "");
    render();
    if (S.mode === "shopify" && !S.pick && S.q) search();
    setTimeout(() => { const r = document.querySelector("#amz-table tr.openrow"); if (r) r.scrollIntoView({ block: "start", behavior: "smooth" }); const i = $(S.mode === "manual" ? "amz-manual" : "amz-sq"); if (i) i.focus({ preventScroll: true }); }, 0);
  }
  function pickResult(id) {
    const r = (S.results || []).find(x => x.id === id); if (!r) return false;
    S.pick = r; const l = findListing(S.open); const pk = l && packOf(l.title);
    if (S.units === "1" && pk && !/\d+\s*[- ]?\s*(pack|pk|count|ct)/i.test(r.name)) S.units = String(pk);
    return true;
  }
  function closeEditor() { S.open = null; S.results = null; S.pick = null; render(); }

  async function save(next) {
    const l = findListing(S.open); if (!l) return;
    let body = { sku: l.sku, asin: l.asin, title: l.title, updatedAt: new Date().toISOString() };
    if (S.mode === "manual") {
      const c = money(S.manual);
      if (c == null || c < 0) { note("bad", "Enter the cost per Amazon unit as a dollar amount, like 12.50."); return; }
      body = { ...body, kind: "manual", manualCost: Math.round(c * 100) / 100, noShopify: true };
    } else {
      if (!S.pick) { note("warn", "Pick a Shopify product from the search results first."); return; }
      const u = Number(S.units);
      if (!(u > 0) || u > 1000) { note("bad", "Units per Amazon listing must be a number like 1, 3 or 12."); return; }
      body = { ...body, kind: "shopify", variantId: S.pick.id, productId: S.pick.pid || null, vsku: S.pick.sku, vtitle: S.pick.name, vendor: S.pick.vendor, units: u, unitCost: S.pick.cost };
      if (S.pick.cost != null) S.costs.set(S.pick.id, { cost: S.pick.cost, displayName: S.pick.name, sku: S.pick.sku });
    }
    S.saving = true; render();
    try {
      await S.db.collection("amzmap").doc(docId(l.sku)).set(body);
      S.maps.set(l.sku, body); S.open = null; S.pick = null; S.results = null; renderSales();
      note("", "");
      if (next) {
        // Open the next unmapped listing below this one in the current list.
        const rows = filtered(), i = rows.findIndex(x => x.sku === l.sku);
        const nx = rows.slice(i + 1).concat(rows.slice(0, Math.max(i, 0))).find(x => !S.maps.has(x.sku));
        S.saving = false;
        if (nx) { const k = rows.indexOf(nx); if (k >= S.shown) S.shown = k + 1; openEditor(nx.sku); return; }
      }
    } catch (e) { note("bad", e && e.code === "invalid_argument" ? "You don't have permission to save mappings on this dashboard." : "Couldn't save that mapping. Try again."); }
    S.saving = false; render();
  }
  async function removeMap() {
    const sku = S.open; if (!sku) return;
    S.saving = true; render();
    try { await S.db.collection("amzmap").doc(docId(sku)).delete(); S.maps.delete(sku); S.open = null; renderSales(); }
    catch (_) { note("bad", "Couldn't remove that mapping. Try again."); }
    S.saving = false; render();
  }

  // ---------- render ----------
  let allCache = null;
  function allListings() {
    const sales = skuSales();
    const key = S.listings.length + ":" + sales.size + ":" + Object.keys(A.titles).length + ":" + S.maps.size;
    if (allCache && allCache.key === key) return allCache.list;
    const have = new Set(S.listings.map(l => l.sku));
    const extra = [...sales.keys()].filter(k => k && !have.has(k)).map(k => { const mp = S.maps.get(k) || {}; return { sku: k, asin: mp.asin || "", title: A.titles[k] || mp.title || k, price: null, qty: null, channel: "", status: "Sold · not in listings report", extra: true }; });
    // mapped SKUs known only from the FBA / AWD / prep-center files
    for (const [k, mp] of S.maps) if (k && !have.has(k) && !sales.has(k)) extra.push({ sku: k, asin: mp.asin || "", title: mp.title || k, price: null, qty: null, channel: /FBA/i.test(k) ? "AMAZON_NA" : "", status: "Not in listings report", extra: true });
    const list = S.listings.concat(extra);
    for (const l of list) { const a = sales.get(l.sku); l.units = a ? a[0] : 0; l.sales = a ? a[1] : 0; }
    allCache = { key, list }; return list;
  }
  // ASINs whose seller SKUs are mapped to different products (one ASIN should be one product)
  const sigOf = (mp) => !mp ? null : mp.kind === "manual" ? "m:" + mp.manualCost : "s:" + gidNum(mp.variantId) + "x" + (mp.units || 1);
  function conflictAsins() {
    const by = new Map();
    for (const l of allListings()) { const mp = S.maps.get(l.sku), a = l.asin || (mp && mp.asin); if (!a || !mp) continue; const s = by.get(a) || new Set(); s.add(sigOf(mp)); by.set(a, s); }
    return new Set([...by].filter(([, s]) => s.size > 1).map(([a]) => a));
  }
  // A fixed list of seller SKUs from another tab (e.g. the FBM tab's unmapped listings): only those show, with a
  // banner to go back to the normal filters. SKUs not in the listings report still get a row so they can be mapped.
  function filtered() {
    if (S.only) {
      const L = allListings(), have = new Set(L.map(l => l.sku));
      const extra = [...S.only.skus].filter(k => !have.has(k)).map(k => ({ sku: k, asin: S.only.asins[k] || "", title: S.only.titles[k] || k, price: null, qty: null, channel: "DEFAULT", status: "Not in listings report", extra: true, units: 0, sales: 0 }));
      return L.filter(l => S.only.skus.has(l.sku)).concat(extra).sort((a, b) => a.title.localeCompare(b.title));
    }
    const q = $("amz-q").value.trim().toLowerCase();
    // a search looks through every listing (a mapped or inactive one too), not just what the filters show
    if (q) return allListings().filter(l => l.title.toLowerCase().includes(q) || l.sku.toLowerCase().includes(q) || (l.asin || "").toLowerCase().includes(q) || ((S.maps.get(l.sku) || {}).asin || "").toLowerCase().includes(q) || ((S.maps.get(l.sku) || {}).vsku || "").toLowerCase().includes(q))
      .sort((a, b) => (b.sales - a.sales) || ((a.status === "Active" ? 0 : 1) - (b.status === "Active" ? 0 : 1)) || a.title.localeCompare(b.title));
    const st = $("amz-fstatus").value, fm = $("amz-fmap").value, fc = $("amz-fchan").value;
    const conf = fm === "conflict" ? conflictAsins() : null;
    return allListings().filter(l => {
      if (fm === "conflict") {
        const mp = S.maps.get(l.sku);
        if (fm === "conflict" && !conf.has(l.asin || (mp && mp.asin) || "")) return false;
        if (fc === "fba" && !isFBA(l)) return false;
        if (fc === "fbm" && isFBA(l)) return false;
        return !q || l.title.toLowerCase().includes(q) || l.sku.toLowerCase().includes(q) || (l.asin || "").toLowerCase().includes(q);
      }
      if (st !== "all" && l.status !== st && !(st === "Active" && l.extra)) return false;
      const mapped = S.maps.has(l.sku);
      if (fm === "mapped" && !mapped) return false;
      if (fm === "unmapped" && mapped && l.sku !== S.open) return false;
      if (fc === "fba" && !isFBA(l)) return false;
      if (fc === "fbm" && isFBA(l)) return false;
      if (q && !(l.title.toLowerCase().includes(q) || l.sku.toLowerCase().includes(q) || (l.asin || "").toLowerCase().includes(q))) return false;
      return true;
    }).sort((a, b) => (b.sales - a.sales) || ((a.status === "Active" ? 0 : 1) - (b.status === "Active" ? 0 : 1)) || a.title.localeCompare(b.title));
  }

  function renderKpis() {
    const act = S.listings.filter(l => l.status === "Active");
    const actMapped = act.filter(l => S.maps.has(l.sku)).length;
    const fba = act.filter(isFBA), fbaMapped = fba.filter(l => S.maps.has(l.sku)).length;
    const k = [
      { l: "Active listings", v: act.length.toLocaleString(), s: `${S.listings.length.toLocaleString()} in the report` },
      { l: "Active mapped", v: act.length ? Math.round(actMapped / act.length * 100) + "%" : "—", s: `${actMapped} of ${act.length}`, c: "sales" },
      { l: "FBA mapped", v: fba.length ? Math.round(fbaMapped / fba.length * 100) + "%" : "—", s: `${fbaMapped} of ${fba.length} active FBA` },
      { l: "Sales mapped", v: (() => { const L = allListings(); const tot = L.reduce((a, l) => a + l.sales, 0); const mp = L.filter(l => S.maps.has(l.sku)).reduce((a, l) => a + l.sales, 0); return tot ? Math.round(mp / tot * 100) + "%" : "—"; })(), s: "Share of Amazon sales in the loaded reports", c: "sales" },
      { l: "Total mappings", v: S.maps.size.toLocaleString(), s: "Includes inactive listings" },
    ];
    $("amz-kpis").innerHTML = k.map(x => `<div class="kpi ${x.c || ""}"><span class="eyebrow">${x.l}</span><span class="v">${x.v}</span><span class="s">${x.s}</span></div>`).join("");
  }

  function editorRow(l) {
    const pk = packOf(l.title);
    const modeBtns = `<div class="seg" role="group" aria-label="Cost source"><button data-a="mode" data-v="shopify" aria-pressed="${S.mode === "shopify"}">Shopify product</button><button data-a="mode" data-v="manual" aria-pressed="${S.mode === "manual"}" title="Old or deleted listing with no product in Shopify: enter its cost">No Shopify product</button></div>`;
    let body;
    if (S.mode === "manual") {
      body = `<div class="row"><label class="stack" for="amz-manual">No Shopify product for this listing (old or deleted). Cost per Amazon unit (what one sale of this listing costs you)<input id="amz-manual" class="inp num" type="text" inputmode="decimal" value="${esc(S.manual)}" placeholder="0.00"></label>${l.price ? `<span class="muted small">Listing price ${m(l.price)}</span>` : ""}</div>`;
    } else {
      const res = S.searching ? '<div class="skel">Searching Shopify…</div>'
        : S.searchErr ? `<div class="note bad">${esc(mcpMsg(S.searchErr))}</div>`
        : !S.results ? '<div class="muted small">Search by product name or Shopify SKU.</div>'
        : !S.results.length ? '<div class="muted small">No Shopify products match. Try fewer words, or the SKU.</div>'
        : `<div class="tbl-wrap res"><table class="lines"><thead><tr><th class="l">Shopify product</th><th class="l">SKU</th><th class="l">Vendor</th><th>Cost</th><th></th></tr></thead><tbody>${S.results.map(r => `<tr class="${S.pick && S.pick.id === r.id ? "picked" : ""}"><td class="l iname">${shopLink(r.pid, r.id, esc(r.name))}${r.status && r.status !== "ACTIVE" ? ` <span class="pill pos">${esc(r.status.toLowerCase())}</span>` : ""}</td><td class="l mono">${esc(r.sku) || '<span class="dim">—</span>'}</td><td class="l dim">${esc(r.vendor)}</td><td>${r.cost == null ? '<span class="pill miss">No cost</span>' : m(r.cost)}</td><td class="rbtns"><button class="mini ${S.pick && S.pick.id === r.id ? "primary" : ""}" data-a="pick" data-id="${esc(r.id)}" title="Select, then adjust units before saving">${S.pick && S.pick.id === r.id ? "Picked" : "Pick"}</button><button class="mini" data-a="picksave" data-id="${esc(r.id)}" title="Save this product and open the next unmapped listing" ${S.saving ? "disabled" : ""}>Save &amp; next</button></td></tr>`).join("")}</tbody></table></div>`;
      const u = Number(S.units) || 0;
      const picked = S.pick ? `<div class="pickbox"><b>${shopLink(S.pick.pid, S.pick.id, esc(S.pick.name))}</b> <span class="mono dim">${esc(S.pick.sku || "")}</span> · ${S.pick.cost == null ? '<span class="pill miss">No cost in Shopify</span>' : m(S.pick.cost) + " each"}
          <label class="inline" for="amz-units">× <input id="amz-units" class="inp num sm" type="text" inputmode="numeric" value="${esc(S.units)}"> per Amazon unit</label>
          <span id="amz-calc">${S.pick.cost != null && u > 0 ? "= <b>" + m(S.pick.cost * u) + "</b> per Amazon sale" : ""}</span>
          ${pk && pk !== u ? `<span class="pill miss">Title says ${pk}-pack</span>` : ""}</div>` : "";
      body = `<form class="row" id="amz-sform"><input id="amz-sq" class="inp grow" type="search" value="${esc(S.q)}" placeholder="Product name or SKU" aria-label="Search Shopify products"><button class="btn" type="submit">Search</button></form>${picked}${res}`;
    }
    return `<tr class="detail"><td colspan="11"><div class="dpanel wide">
      <div class="row edhead">${modeBtns}<span class="muted small">${l.asin ? "ASIN " + esc(l.asin) + " · " : ""}Amazon SKU <span class="mono">${esc(l.sku)}</span></span>
        <span class="dbtns right"><button class="mini primary" data-a="save" ${S.saving ? "disabled" : ""}>${S.saving ? "Saving…" : "Save"}</button><button class="mini" data-a="savenext" ${S.saving ? "disabled" : ""}>Save &amp; next</button><button class="mini" data-a="cancel">Cancel</button>${S.maps.has(l.sku) ? '<button class="mini" data-a="remove">Remove</button>' : ""}</span></div>
      ${body}
    </div></td></tr>`;
  }

  function render() {
    if ($("tab-amzmap").hidden) return;
    const st = $("amz-status");
    if (!S.db) st.textContent = "Mappings need the database. Reload the page, or sign in again.";
    else if (!S.listReady) st.textContent = "Loading listings…";
    else if (!allListings().length) st.textContent = "No listings yet. Upload your All Listings report (Inventory → Inventory Reports → All Listings Report).";
    else st.textContent = `${S.listings.length.toLocaleString()} listings from ${S.listMeta ? S.listMeta.file : "report"}${S.listMeta && S.listMeta.uploadedAt ? (/Amazon API/.test(S.listMeta.file || "") ? " · fetched " : " · uploaded ") + new Date(S.listMeta.uploadedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""} · refreshed from Amazon daily`;
    renderKpis();
    const t = $("amz-table");
    const ae = document.activeElement, activeId = ae && ae.id && ae.id.startsWith("amz-") && t.contains(ae) ? ae.id : null;
    const sel = activeId ? [ae.selectionStart, ae.selectionEnd] : null;
    const rows = filtered();
    const ob = $("amz-only");
    if (S.only) {
      const left = [...S.only.skus].filter(k => !S.maps.has(k)).length;
      ob.hidden = false;
      ob.innerHTML = `<span><b>${esc(S.only.label)}</b> · ${left ? `${left} still not mapped` : "all mapped now"}</span><span class="dbtns">${S.only.back ? `<button class="mini" type="button" data-only="back">Back to ${esc(S.only.backLabel || "the list")}</button>` : ""}<button class="mini" type="button" data-only="clear">Show all listings</button></span>`;
    } else { ob.hidden = true; ob.innerHTML = ""; }
    const shown = rows.slice(0, S.shown);
    const body = shown.map(l => {
      const mp = S.maps.get(l.sku), c = costOf(mp), open = S.open === l.sku;
      const mapped = !mp ? '<span class="pill miss">Not mapped</span>'
        : mp.kind === "manual" ? '<span class="pill manual" title="No product in Shopify; cost entered here">No Shopify product</span>'
        : `<div class="iname">${shopLink(mp.productId || (S.costs.get(mp.variantId) || {}).pid, mp.variantId, esc((S.costs.get(mp.variantId) || {}).displayName || mp.vtitle))}</div><div class="mono dim small">${esc(mp.vsku || "")}</div>`;
      const pctv = c && c.cost != null && l.price ? Math.round(c.cost / l.price * 100) : null;
      return `<tr class="${open ? "openrow" : ""}"><td class="l"><div class="iname">${esc(l.title)}</div><div class="small dim">${l.asin ? `<a class="olink" href="https://www.amazon.com/dp/${encodeURIComponent(l.asin)}" target="_blank" rel="noopener">${esc(l.asin)}</a> · ` : ""}<span class="mono">${esc(l.sku)}</span></div></td>
        <td><button class="mini ${mp ? "" : "primary"}" data-a="${open ? "cancel" : "edit"}" data-sku="${esc(l.sku)}">${open ? "Close" : mp ? "Edit" : "Map"}</button></td>
        <td class="l">${isFBA(l) ? '<span class="pill web">FBA</span>' : '<span class="pill pos">Merchant</span>'}</td>
        <td>${l.price != null ? m(l.price) : '<span class="dim">—</span>'}</td>
        <td class="l ${l.status === "Active" ? "" : "dim"}">${esc(l.status)}</td>
        <td>${l.units ? l.units.toLocaleString() : '<span class="dim">—</span>'}</td><td>${l.sales ? m(l.sales) : '<span class="dim">—</span>'}</td>
        <td class="l">${mapped}</td>
        <td>${mp && mp.kind === "shopify" ? "×" + mp.units : '<span class="dim">—</span>'}</td>
        <td>${!c ? '<span class="dim">—</span>' : c.cost == null ? '<span class="pill miss">No cost</span>' : m(c.cost)}</td>
        <td class="dim">${pctv != null ? pctv + "%" : ""}</td>
        </tr>${open ? editorRow(l) : ""}`;
    }).join("");
    t.innerHTML = `<thead><tr><th class="l">Amazon listing</th><th></th><th class="l">Fulfillment</th><th>Price</th><th class="l">Status</th><th>Units sold</th><th>Sales</th><th class="l">Shopify product</th><th>Units</th><th>Cost per sale</th><th>Cost % of price</th></tr></thead>
      <tbody>${body || `<tr><td class="l dim" colspan="11">${S.listings.length ? ($("amz-q").value.trim() ? "No listing has that title, Amazon SKU, ASIN or Shopify SKU." : "No listings match these filters.") : "Upload your All Listings report to start mapping."}</td></tr>`}</tbody>`;
    $("amz-more").hidden = rows.length <= S.shown;
    $("amz-count").textContent = rows.length ? `Showing ${Math.min(S.shown, rows.length)} of ${rows.length}` : "";
    if (activeId && $(activeId)) { const i = $(activeId); i.focus(); try { i.setSelectionRange(sel[0], sel[1]); } catch (_) {} }
  }

  // ---------- events ----------
  ["amz-q", "amz-fstatus", "amz-fmap", "amz-fchan"].forEach(id => $(id).addEventListener(id === "amz-q" ? "input" : "change", () => { S.only = null; S.shown = PAGE; render(); }));
  $("amz-only").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-only]"); if (!b) return;
    const back = S.only && S.only.back;
    S.only = null; S.shown = PAGE;
    if (b.dataset.only === "back" && back) showTab(back); else render();
  });
  // Open the mapping tab showing only these seller SKUs: {skus: [...], titles: {sku: title}, asins: {sku: asin},
  // label, back: tab to return to, backLabel}. With one SKU its editor opens straight away.
  window.amzMapOnly = (o) => {
    S.only = { skus: new Set(o.skus || []), titles: o.titles || {}, asins: o.asins || {}, label: o.label || "Selected listings", back: o.back || null, backLabel: o.backLabel || "" };
    S.shown = PAGE; S.open = null;
    showTab("amzmap");
    if (o.skus && o.skus.length === 1) openEditor(o.skus[0]);
  };
  $("amz-more").addEventListener("click", () => { S.shown += PAGE; render(); });
  const tbl = $("amz-table");
  tbl.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-a]"); if (!b) return;
    const a = b.dataset.a;
    if (a === "edit") openEditor(b.dataset.sku);
    else if (a === "cancel") closeEditor();
    else if (a === "mode") { S.mode = b.dataset.v; render(); if (S.mode === "shopify" && !S.results && S.q) search(); }
    else if (a === "pick") { if (pickResult(b.dataset.id)) render(); }
    else if (a === "picksave") { if (pickResult(b.dataset.id)) save(true); }
    else if (a === "save") save(false);
    else if (a === "savenext") save(true);
    else if (a === "remove") removeMap();
  });
  tbl.addEventListener("submit", (ev) => { if (ev.target.id === "amz-sform") { ev.preventDefault(); search(); } });
  tbl.addEventListener("input", (ev) => {
    const id = ev.target.id;
    if (id === "amz-sq") S.q = ev.target.value;
    else if (id === "amz-manual") S.manual = ev.target.value;
    else if (id === "amz-units") { S.units = ev.target.value; const u = Number(S.units) || 0; const c = $("amz-calc"); if (c && S.pick && S.pick.cost != null) c.innerHTML = u > 0 ? "= <b>" + m(S.pick.cost * u) + "</b> per Amazon sale" : ""; }
  });
  tbl.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && S.open) closeEditor();
    if (ev.key === "Enter" && (ev.target.id === "amz-manual" || ev.target.id === "amz-units")) { ev.preventDefault(); save(ev.shiftKey); }
  });

  // =====================================================================
  // Amazon sales & profit
  // =====================================================================
  const A = { months: new Map(), titles: {}, start: null, end: null, preset: "today", days: null, loading: false, err: null, skuShown: 100, oShown: 200, reqId: 0, uploading: false,
    // orders straight from Amazon (SP-API): status = jt.v_amazon_api_status, days = day -> {mk -> [orders, units, sales, pending]}
    api: { status: null, days: new Map(), err: null, busy: false, msg: "" },
    // "order": fees, refunds and profit on the day each order was bought (jt.amazon_orderday_docs, migration 076; orders not
    // shipped yet are estimated); "ship": on the day Amazon paid them (amzdays, like the Transaction report)
    basis: (() => { try { return localStorage.getItem("jt-amz-basis") === "ship" ? "ship" : "order"; } catch (_) { return "order"; } })() };
  const addDays = window.JTDate.addDays;
  const shortDay = (ds) => new Date(ds + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const wkDay = (ds) => new Date(ds + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const m0f = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const m0 = (n) => m0f.format(n || 0);
  const pct = (n) => isFinite(n) ? (n * 100).toFixed(1) + "%" : "—";
  const azNote = (kind, html) => { const n = $("az-note"); if (!html) { n.hidden = true; n.innerHTML = ""; return; } n.hidden = false; n.innerHTML = `<div class="note ${kind}">${html}</div>`; };
  const titleOf = (sku) => { const l = S.listings.find(x => x.sku === sku); return l ? l.title : (A.titles[sku] || ""); };
  let listingIndex = null;
  function listingBySku(sku) { if (!listingIndex || listingIndex.n !== S.listings.length) { listingIndex = { n: S.listings.length, map: new Map(S.listings.map(l => [l.sku, l])) }; } return listingIndex.map.get(sku); }
  const unitCost = (sku, day) => { const c = costOf(S.maps.get(sku), day); return c && c.cost != null ? c.cost : null; };

  // Days with Amazon data: uploaded Transaction reports, and orders synced from Amazon.
  function dataBounds() {
    const ms = [...A.months.values()], st = A.api.status;
    const firsts = ms.map(x => x.firstDay), lasts = ms.map(x => x.lastDay);
    if (st && st.first_day) { firsts.push(st.first_day); lasts.push(st.last_day); }
    if (!firsts.length) return null;
    return { first: firsts.sort()[0], last: lasts.sort().pop(), txLast: ms.length ? ms.map(x => x.lastDay).sort().pop() : null };
  }
  window.JTRange.seg("az-rangeseg", "days");
  // Presets count back from today (orders and payments come from Amazon's API through today).
  function setAzRange(preset) {
    const b = dataBounds(); if (!b) return;
    const today = window.JTDate.today();
    A.preset = preset; [A.start, A.end] = window.JTRange.of(preset, today);
    if (A.start < b.first) A.start = b.first;
    if (A.end > today) A.end = today;
    $("az-start").value = A.start; $("az-end").value = A.end;
    document.querySelectorAll("#az-rangeseg button").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.days === preset)));
    loadDays();
  }
  document.querySelectorAll("#az-rangeseg button").forEach(b => b.addEventListener("click", () => setAzRange(b.dataset.days)));
  const onAzDate = () => { const s = $("az-start").value, e = $("az-end").value; if (!s || !e || s > e) return; A.start = s; A.end = e; A.preset = null; document.querySelectorAll("#az-rangeseg button").forEach(x => x.setAttribute("aria-pressed", "false")); loadDays(); };
  $("az-start").addEventListener("change", onAzDate); $("az-end").addEventListener("change", onAzDate);

  async function loadDays(fresh) {
    if (!S.db || !A.start) return;
    const id = ++A.reqId; A.loading = true; A.err = null; A.fresh = !!fresh; renderSales();
    try {
      const [days] = await Promise.all([
        A.basis === "order" ? loadOrderBasis(A.start, A.end) : shipDays(A.start, A.end),
        loadApiDays(A.start, A.end).catch(e => { A.api.err = e; }),
      ]);
      if (id !== A.reqId) return;
      A.days = days.sort((a, b) => a.date.localeCompare(b.date));
      A.labels = null;
    } catch (e) { if (id === A.reqId) A.err = e; }
    if (id === A.reqId) { A.loading = false; A.skuShown = 100; A.oShown = 200; renderSales(); }
    // Veeqo labels after the days (a long range is a heavy query; it shouldn't slow the days down), then draw again
    if (id === A.reqId && !A.err) {
      const labels = await dbRetry(() => loadLabels(A.start, A.end), 1).catch(() => null);
      if (id === A.reqId && labels) { A.labels = labels; renderSales(); }
    }
  }

  // ---------- shipping labels bought in Veeqo (FBM orders; billed to a card, so not in Amazon's payments) ----------
  // jt.veeqo_shipments (sync job veeqo; migration 083). By order date a label counts on its order's purchase day, by
  // ship date on the day it shipped. Map order id -> {day, cost, n}.
  async function loadLabels(start, end) {
    const LA = "'America/Los_Angeles'", J = window.JT;
    const where = A.basis === "order"
      ? `s.amazon_order_id in (select order_id from jt.amazon_order_lines where (purchase_at at time zone ${LA})::date between ${J.day(start)} and ${J.day(end)})`
      : `s.shipped_at >= (${J.day(start)}::timestamp at time zone ${LA}) and s.shipped_at < ((${J.day(end)} + 1)::timestamp at time zone ${LA})`;
    const day = A.basis === "order"
      ? `(select to_char(min(l.purchase_at at time zone ${LA}), 'YYYY-MM-DD') from jt.amazon_order_lines l where l.order_id = s.amazon_order_id)`
      : `to_char(min(s.shipped_at at time zone ${LA}), 'YYYY-MM-DD')`;
    const r = await J.rows(["s.amazon_order_id", day, "sum(s.cost)", "count(*)"],
      `from jt.veeqo_shipments s where s.amazon_order_id <> '' and s.cost is not null and ${where} group by s.amazon_order_id`, A.fresh);
    const m = new Map();
    for (const [id, d, c, n] of r) if (d) m.set(id, { day: d, cost: +c || 0, n: +n || 0 });
    return m;
  }

  // ---------- day documents, kept in this browser (js/cache.js) ----------
  // Each day's document is saved locally and reused until it's too old for its age (JTCache.dayTtl: recent days 30
  // minutes, older days hours to a week), so moving between ranges or reloading the page doesn't download them again.
  // `fetch(a, b)` loads days a..b from the database; days with nothing are remembered too. A.fresh = reload anyway.
  async function cachedDays(kind, start, end, fetch, fresh) {
    const C = window.JTCache, today = window.JTDate.today(), list = [];
    for (let d = start; d <= end; d = addDays(d, 1)) list.push(d);
    const hits = C && !fresh ? await C.getMany(list.map(d => `d:${kind}:${d}`)) : list.map(() => null);
    const out = [], miss = [];
    list.forEach((d, i) => {
      const h = hits[i];
      if (h && Date.now() - h.t < C.dayTtl(d, today)) { if (h.v) out.push(h.v); }
      else miss.push(d);
    });
    if (!miss.length) return out;
    const runs = [];   // contiguous runs of missing days, one fetch each
    for (const d of miss) { const r = runs[runs.length - 1]; if (r && addDays(r[1], 1) === d) r[1] = d; else runs.push([d, d]); }
    const got = [].concat(...await Promise.all(runs.map(([a, b]) => fetch(a, b))));
    const byDay = new Map(got.map(x => [x.date, x]));
    if (C) C.putMany(miss.map(d => [`d:${kind}:${d}`, byDay.get(d) || null]));
    return out.concat(got);
  }

  // By order date, built live in the database (one day per call keeps each call short) — only for today and yesterday
  // and for days not stored yet; every other day is stored (jt.docs amzodays, rebuilt hourly/nightly; migration 084).
  async function liveOrderDays(start, end) {
    const chunks = []; for (let d = start; d <= end; d = addDays(d, 1)) chunks.push([d, d]);
    const parts = await Promise.all(chunks.map(([a, b]) => dbRetry(() => window.JT.rows([`jt.amazon_orderday_docs(${window.JT.day(a)}, ${window.JT.day(b)})`], "", A.fresh))
      .then(r => { const v = r[0] && r[0][0]; return Array.isArray(v) ? v : typeof v === "string" ? JSON.parse(v) : []; })));
    return [].concat(...parts);
  }
  // A busy database sometimes runs a call past its time limit (scheduled jobs, several panels loading at once):
  // try such a call again, up to twice, before giving up.
  const dbRetry = (f, n = 2) => f().catch(e => n > 0 && /statement timeout|didn't respond|timed out/i.test(String((e && e.message) || e))
    ? new Promise(r => setTimeout(r, 1500 * (3 - n))).then(() => dbRetry(f, n - 1)) : Promise.reject(e));
  // Stored days (one doc per day, id = the date, ~65 KB each): read by id in 14-day pieces, so a long range (YTD is
  // 20+ MB) isn't one huge reply that runs past the database's time limit.
  async function docsBetween(coll, a, b) {
    const runs = [];
    for (let d = a; d <= b; ) { const e = addDays(d, 13) > b ? b : addDays(d, 13); runs.push([d, e]); d = addDays(e, 1); }
    const J = window.JT;
    const parts = await Promise.all(runs.map(([x, y]) => dbRetry(() => J.rows(["data"],
      `from jt.docs where collection = ${J.q(coll)} and id between ${J.q(x)} and ${J.q(y)}`, A.fresh))));
    return [].concat(...parts).map(r => typeof r[0] === "string" ? JSON.parse(r[0]) : r[0]).filter(Boolean);
  }
  async function storedOrderDays(a, b) {
    const docs = await docsBetween("amzodays", a, b), have = new Set(docs.map(d => d.date)), gaps = [];
    for (let d = a; d <= b; d = addDays(d, 1)) if (!have.has(d)) { const g = gaps[gaps.length - 1]; if (g && addDays(g[1], 1) === d) g[1] = d; else gaps.push([d, d]); }
    const live = gaps.length ? [].concat(...await Promise.all(gaps.map(([x, y]) => liveOrderDays(x, y)))) : [];
    return docs.concat(live);
  }
  async function loadOrderDays(start, end) {
    const liveFrom = addDays(window.JTDate.today(), -1);
    const older = start < liveFrom ? cachedDays("o", start, end < liveFrom ? end : addDays(liveFrom, -1), storedOrderDays, A.fresh) : [];
    const recent = end >= liveFrom ? liveOrderDays(start > liveFrom ? start : liveFrom, end) : [];
    const [a, b] = await Promise.all([older, recent]);
    return a.concat(b);
  }
  const shipDays = (a, b) => cachedDays("s", a, b, (x, y) => docsBetween("amzdays", x, y), A.fresh);
  // Amazon's payments come from the API from Jan 1, 2025; days before the first payment day only have the uploaded
  // Transaction reports (by ship date), so they're shown that way.
  async function loadOrderBasis(start, end) {
    if (A.finStart === undefined) {
      try { const r = await window.JT.rows(["min((posted_at at time zone 'America/Los_Angeles')::date)::text"], "from jt.amazon_fin_lines"); A.finStart = (r[0] && r[0][0]) || null; }
      catch (_) { A.finStart = null; }
    }
    const fs = A.finStart;
    A.shipBefore = fs && start < fs ? fs : null;
    if (!fs || end < fs) return shipDays(start, end);
    const [a, b] = await Promise.all([start < fs ? shipDays(start, addDays(fs, -1)) : [], loadOrderDays(start < fs ? fs : start, end)]);
    return a.concat(b);
  }
  function setBasis(b) {
    A.basis = b; try { localStorage.setItem("jt-amz-basis", b); } catch (_) {}
    document.querySelectorAll("#az-basis button").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.b === b)));
    if (A.start) loadDays();
  }
  document.querySelectorAll("#az-basis button").forEach(x => { x.setAttribute("aria-pressed", String(x.dataset.b === A.basis)); x.addEventListener("click", () => setBasis(x.dataset.b)); });

  // ---------- orders straight from Amazon (SP-API) ----------
  const MK = { us: "Amazon.com", mx: "Amazon.com.mx", ca: "Amazon.ca" };
  async function loadApiStatus(refresh) {
    try {
      const r = await window.JT.rows(["as_of::text", "last_saved::text", "waiting", "failed_today", "first_day::text", "last_day::text", "fin_as_of::text"], "from jt.v_amazon_api_status", refresh);
      const x = r[0] || [];
      A.api.status = { as_of: x[0], last_saved: x[1], waiting: +x[2] || 0, failed: +x[3] || 0, first_day: x[4], last_day: x[5], fin_as_of: x[6] };
      A.api.err = null;
    } catch (e) { A.api.err = e; }
  }
  async function loadApiDays(start, end, refresh) {
    const r = await window.JT.rows(["day::text", "marketplace", "orders", "units", "sales", "pending_orders"],
      `from jt.v_amazon_api_daily where day between ${window.JT.q(start)} and ${window.JT.q(end)}`, refresh);
    const m = new Map();
    for (const [day, mk, o, u, sa, pe] of r) { const d = m.get(day) || {}; d[mk] = [+o || 0, +u || 0, +sa || 0, +pe || 0]; m.set(day, d); }
    A.api.days = m; A.api.range = start + "|" + end;
  }
  const apiDay = (day) => { const d = A.api.days.get(day); if (!d) return null; const t = [0, 0, 0, 0]; for (const k in d) d[k].forEach((v, i) => t[i] += v); return t; };
  const ago = (ts) => {
    if (!ts) return "";
    const t = new Date(ts.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")), min = Math.round((Date.now() - t.getTime()) / 60000);
    if (!isFinite(min)) return "";
    if (min < 1) return "just now"; if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60); if (h < 24) return `${h} hour${h > 1 ? "s" : ""} ago`;
    return t.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };
  function renderLive() {
    const st = A.api.status, el = $("az-live-status"), host = $("az-live-kpis");
    $("az-refresh").disabled = A.api.busy;
    $("az-refresh").textContent = A.api.busy ? "Refreshing…" : "Refresh from Amazon";
    if (A.api.busy) { el.textContent = A.api.msg; }
    else if (A.api.err && !st) { el.textContent = "Couldn't load orders from Amazon. Reload the page."; }
    else if (!st || !st.first_day) { el.textContent = st && st.waiting ? "Amazon is preparing the first order reports…" : "No orders from Amazon yet."; }
    else el.textContent = `Orders synced ${ago(st.as_of)}${st.fin_as_of ? ` · fees & profit ${ago(st.fin_as_of)}` : ""}${st.waiting ? ` · ${st.waiting} report${st.waiting > 1 ? "s" : ""} on the way from Amazon` : ""}${A.api.msg ? " · " + A.api.msg : ""}`;
    if (!st || !st.first_day || !A.start) { host.innerHTML = ""; return; }
    const T = { all: [0, 0, 0, 0] }, todayPT = window.JTDate.today();
    for (const [day, d] of A.api.days) {
      if (day < A.start || day > A.end) continue;
      for (const k in d) { T[k] = T[k] || [0, 0, 0, 0]; d[k].forEach((v, i) => { T[k][i] += v; T.all[i] += v; }); }
    }
    const today = apiDay(todayPT);
    const k = [
      { c: "sales", l: "Ordered sales", v: m0(T.all[2]), s: `${T.all[0].toLocaleString()} orders · ${T.all[1].toLocaleString()} units` },
      ...["us", "mx", "ca"].filter(x => T[x]).map(x => ({ l: MK[x], v: m0(T[x][2]), s: `${T[x][0].toLocaleString()} orders · ${pct(T.all[2] ? T[x][2] / T.all[2] : 0)} of sales` })),
      { l: "Not shipped yet", v: T.all[3].toLocaleString(), s: "Pending orders in this range" },
    ];
    if (A.end >= todayPT && today) k.splice(1, 0, { l: "Today so far", v: m0(today[2]), s: `${today[0].toLocaleString()} orders · ${today[1].toLocaleString()} units` });
    host.innerHTML = k.map(x => `<div class="kpi ${x.c || ""}"><span class="eyebrow">${x.l}</span><span class="v">${x.v}</span><span class="s">${x.s}</span></div>`).join("");
  }
  // Refresh: today's and yesterday's money (fees, refunds, profit) from Amazon's Finances API, then a new report of
  // recent orders, waiting for it (usually 1-3 minutes).
  async function refreshOrders() {
    if (A.api.busy) return;
    A.api.busy = true; A.api.msg = "Getting today's fees and payments from Amazon…"; renderLive();
    try {
      const f = await window.JT.amazon({ action: "fin_recent" });
      if (!f || !f.ok) throw new Error((f && f.error) || "Amazon didn't answer.");
      if (window.JTWeb) window.JTWeb.clearCache();
      if (A.start) loadDays(true);
      A.api.msg = "Asking Amazon for the latest orders…"; renderLive();
      const r = await window.JT.amazon({ action: "sync", force: true });
      if (!r || !r.ok) throw new Error((r && r.error) || "Amazon didn't answer.");
      if (r.throttled) throw new Error("Amazon only allows a few report requests at a time. Try again in a minute.");
      const want = new Set(r.requested || []);
      let got = false;
      for (let i = 0; i < 12 && want.size && !got; i++) {
        A.api.msg = `Amazon is preparing the report… (${i ? "still working, " : ""}usually 1–3 minutes)`; renderLive();
        await new Promise(f => setTimeout(f, 20000));
        const x = await window.JT.amazon({ action: "sync" });
        if (x && x.ok) for (const c of x.collected || []) if (want.has(c.report_id) && c.status !== "waiting") { got = true; if (c.status === "failed") throw new Error("Amazon couldn't make the report: " + (c.detail || "unknown reason")); }
      }
      A.api.msg = got ? "" : "Amazon is still working on it — the orders will show up on the next hourly sync.";
    } catch (e) {
      A.api.msg = "couldn't refresh: " + (e && e.message ? e.message : String(e));
    }
    if (window.JTWeb) window.JTWeb.clearCache();
    await loadApiStatus(true);
    A.api.busy = false;
    const b = dataBounds();
    if (b && A.preset) setAzRange(A.preset); else if (A.start) { await loadApiDays(A.start, A.end, true).catch(() => {}); renderSales(); } else renderLive();
  }
  $("az-refresh").addEventListener("click", refreshOrders);

  // aggregate current range
  function aggregate() {
    const byDay = [], bySku = new Map(), orders = new Map();
    let unmappedSales = 0, totalSales = 0;
    for (const d of A.days || []) {
      const t = d.totals || {};
      let cogs = 0, mappedSales = 0;
      for (const o of d.orders || []) {
        const sku = d.skus[o[2]], uc = unitCost(sku, d.date), c = uc != null ? uc * o[3] : 0;
        cogs += c; if (uc != null) mappedSales += o[4];
        const s = bySku.get(sku) || { sku, units: 0, sales: 0, promo: 0, fees: 0, net: 0, cogs: 0, refunds: 0, refundUnits: 0, orders: 0 };
        s.units += o[3]; s.sales += o[4]; s.promo += o[6]; s.fees += o[7] + o[8]; s.net += o[9]; s.cogs += c; s.orders++;
        bySku.set(sku, s);
        const k = o[1];
        const ord = orders.get(k) || { id: k, day: d.date, time: o[0], fba: o[10], lines: [], units: 0, sales: 0, ship: 0, promo: 0, sellfees: 0, fbafees: 0, net: 0, cogs: 0, unmapped: 0 };
        ord.lines.push(sku); ord.units += o[3]; ord.sales += o[4]; ord.ship += o[5]; ord.promo += o[6]; ord.sellfees += o[7]; ord.fbafees += o[8]; ord.net += o[9]; ord.cogs += c; if (uc == null) ord.unmapped++; if (o[11] === 1) ord.est = true;
        orders.set(k, ord);
      }
      for (const r of d.refunds || []) {
        if (r[2] < 0) continue;
        const sku = d.skus[r[2]]; const s = bySku.get(sku) || { sku, units: 0, sales: 0, promo: 0, fees: 0, net: 0, cogs: 0, refunds: 0, refundUnits: 0, orders: 0 };
        s.refunds += r[6]; s.refundUnits += r[3]; bySku.set(sku, s);
      }
      const oth = t.other || 0;
      const gp = (t.orders_net || 0) + (t.refunds_net || 0) - cogs;
      totalSales += t.sales || 0; unmappedSales += (t.sales || 0) - mappedSales;
      byDay.push({ day: d.date, orders: t.orders || 0, units: t.units || 0, sales: t.sales || 0, ship: t.ship || 0, promo: t.promo || 0, sellfees: t.sellfees || 0, fbafees: t.fbafees || 0, ordersNet: t.orders_net || 0, refunds: t.refunds_net || 0, cogs, gp, other: oth, profit: gp + oth, mappedSales, otherBreak: d.other || {} });
    }
    // Veeqo labels: per order, and per day (as a cost, so negative)
    const labDay = new Map(); let labOrders = 0;
    for (const [id, l] of A.labels || []) {
      if (l.day < A.start || l.day > A.end) continue;
      labDay.set(l.day, (labDay.get(l.day) || 0) - l.cost); labOrders++;
      const o = orders.get(id); if (o) o.label = (o.label || 0) + l.cost;
    }
    for (const r of byDay) { r.labels = labDay.get(r.day) || 0; r.profit += r.labels; labDay.delete(r.day); }
    for (const [day, v] of labDay) byDay.push({ day, orders: 0, units: 0, sales: 0, ship: 0, promo: 0, sellfees: 0, fbafees: 0, ordersNet: 0, refunds: 0, cogs: 0, gp: 0, other: 0, labels: v, profit: v, mappedSales: 0, otherBreak: {} });
    byDay.sort((x, y) => x.day.localeCompare(y.day));
    return { byDay, bySku, orders, labOrders, coverage: totalSales ? 1 - unmappedSales / totalSales : 0 };
  }

  function renderSales() {
    if ($("tab-amazon").hidden) return;
    const st = $("az-status");
    const b = dataBounds();
    renderLive();
    if (!S.db) { st.textContent = "Amazon data needs the database. Reload the page, or sign in again."; return; }
    if (!b) { st.textContent = A.monthsReady ? "No Amazon data yet. Upload a Transaction report (Payments → Reports Repository → Transaction)." : "Loading Amazon data…"; ["az-kpis","az-chart","az-daily","az-skus","az-orders"].forEach(id => $(id).innerHTML = ""); return; }
    if (A.err) { st.textContent = ""; azNote("bad", "Couldn't load Amazon days. Reload the page."); return; }
    st.textContent = A.loading ? "Loading…" : `${A.basis === "order" ? `Fees & profit by order date (Amazon.com + Amazon.com.mx; orders not shipped yet are estimated${A.shipBefore ? `; before ${shortDay(A.shipBefore)}, ${A.shipBefore.slice(0, 4)} by ship date, from the Transaction reports` : ""})` : b.txLast ? `Fees & profit by ship date, through ${shortDay(b.txLast)}, ${b.txLast.slice(0, 4)}` : "No fees & profit data yet"} · showing ${shortDay(A.start)} – ${shortDay(A.end)}${A.days && A.days.length > 100 ? " · large range, may be slow" : ""}`;
    if (!A.days) return;
    const ag = aggregate();
    // days in the range with orders from Amazon but no Transaction report yet: ordered sales only
    const txDays = new Set(ag.byDay.map(r => r.day));
    for (const r of ag.byDay) { const a = apiDay(r.day); r.ordered = a ? a[2] : null; r.orderedOrders = a ? a[0] : null; }
    const gap = [];
    for (const day of [...A.api.days.keys()].sort()) {
      if (day < A.start || day > A.end || txDays.has(day)) continue;
      const a = apiDay(day); gap.push(day);
      ag.byDay.push({ day, apiOnly: true, ordered: a[2], orderedOrders: a[0], orders: 0, units: 0, sales: 0, ship: 0, promo: 0, sellfees: 0, fbafees: 0, ordersNet: 0, refunds: 0, cogs: 0, gp: 0, other: 0, labels: 0, profit: 0, mappedSales: 0, otherBreak: {} });
    }
    ag.byDay.sort((x, y) => x.day.localeCompare(y.day));
    const gapNote = gap.length ? `${gap.length === 1 ? shortDay(gap[0]) + " isn't" : `${shortDay(gap[0])} – ${shortDay(gap[gap.length - 1])} aren't`} in Amazon's payments data yet, so ${gap.length === 1 ? "it shows" : "they show"} ordered sales only (no fees or profit). Fees and profit come in every hour.` : "";
    const sum = (k) => ag.byDay.reduce((a, r) => a + r[k], 0);
    const estSales = (A.days || []).reduce((a, d) => a + ((d.totals || {}).est_sales || 0), 0), estOrders = (A.days || []).reduce((a, d) => a + ((d.totals || {}).est_orders || 0), 0);
    const mxSales = (A.days || []).reduce((a, d) => a + ((d.totals || {}).mx_sales || 0), 0), mxOrders = (A.days || []).reduce((a, d) => a + ((d.totals || {}).mx_orders || 0), 0);
    const sales = sum("sales"), fees = -(sum("sellfees") + sum("fbafees")), cogs = sum("cogs"), profit = sum("profit"), gp = sum("gp"), other = sum("other"), refunds = sum("refunds"), labels = sum("labels");
    const k = [
      { c: "sales", l: "Product sales", v: m0(sales), s: `${sum("orders").toLocaleString()} orders · ${sum("units").toLocaleString()} units${mxSales ? ` · Amazon.com.mx ${m0(mxSales)} (${mxOrders.toLocaleString()} orders)` : ""}${A.basis === "order" ? estOrders ? ` · <span title="Not paid by Amazon yet: fees from each SKU's recent rate">${estOrders.toLocaleString()} orders (${m0(estSales)}) estimated</span>` : " · all paid by Amazon" : " · by ship date"}` },
      { l: "Amazon fees", v: m0(fees), s: `${pct(fees / sales)} of sales · referral ${m0(-sum("sellfees"))} · FBA ${m0(-sum("fbafees"))}` },
      { l: "Refunds", v: `<span class="neg">${m0(refunds)}</span>`, s: "Net of fees Amazon returns" },
      { c: "cost", l: "Product cost", v: m0(cogs), s: `<span style="color:${ag.coverage < 0.95 ? "var(--warn)" : "inherit"}">${pct(ag.coverage)} of sales mapped</span>` },
      { l: "Gross profit", v: `<span class="${gp < 0 ? "neg" : ""}">${m0(gp)}</span>`, s: `${pct(gp / sales)} margin · after fees, refunds & cost` },
      { l: "Other Amazon charges", v: `<span class="${other < 0 ? "neg" : ""}">${m0(other)}</span>`, s: "Storage, inbound, label adjustments, reimbursements" },
      { l: "Shipping labels", v: `<span class="${labels < 0 ? "neg" : ""}">${m0(labels)}</span>`, s: A.labels ? `Bought in Veeqo · ${ag.labOrders.toLocaleString()} FBM order${ag.labOrders === 1 ? "" : "s"}${ag.labOrders ? " · " + m(-labels / ag.labOrders) + " each" : ""}` : "Veeqo labels didn't load" },
      { c: "sales", l: "Profit", v: `<span class="${profit < 0 ? "neg" : ""}">${m0(profit)}</span>`, s: `${pct(profit / sales)} of sales` },
    ];
    $("az-kpis").innerHTML = k.map(x => `<div class="kpi ${x.c || ""}"><span class="eyebrow">${x.l}</span><span class="v">${x.v}</span><span class="s">${x.s}</span></div>`).join("");
    if (!txDays.size && gap.length) $("az-kpis").innerHTML = `<div class="kpi"><span class="eyebrow">Fees &amp; profit</span><span class="v dimv">—</span><span class="s">Amazon's payments data doesn't cover these days yet.</span></div>`;
    const notes = [];
    if (txDays.size && ag.coverage < 0.95) notes.push(["warn", `Only ${pct(ag.coverage)} of these sales are mapped to a product cost, so profit is overstated. <button class="mini" data-go="amzmap">Map listings</button>`]);
    if (gapNote) notes.push(["info", gapNote]);
    if (notes.length) { const n = $("az-note"); n.hidden = false; n.innerHTML = notes.map(([k, h]) => `<div class="note ${k}">${h}</div>`).join(""); } else azNote("", "");
    renderAzChart(ag.byDay); renderAzDaily(ag.byDay); renderAzSkus(ag); renderAzOrders(ag); renderAzGroups();
  }

  // Each day's bar is its product sales, split into where the money went: product cost, Amazon fees, promos & refunds,
  // other charges (storage, inbound, Veeqo labels…) and profit. Fees are the remainder, so the stack always adds up to
  // sales (shipping credits net against fees). A loss day shows its loss below zero, in red.
  const AZSEG = [["cogs", "Product cost", "var(--azs-cogs)"], ["fees", "Amazon fees", "var(--azs-fees)"], ["promo", "Promos & refunds", "var(--azs-promo)"],
    ["other", "Other charges", "var(--azs-other)"], ["profit", "Profit", "var(--azs-profit)"]];
  function azSplit(r) {
    if (r.apiOnly) return null;
    const promo = Math.max(0, -(r.promo || 0) - (r.refunds || 0)), other = Math.max(0, -((r.other || 0) + (r.labels || 0)));
    const profit = r.profit, fees = Math.max(0, r.sales - r.cogs - promo - other - profit);
    return { cogs: r.cogs, fees, promo, other, profit };
  }
  // 1 day: a waterfall (sales stepping down through each cost to profit). More days: stacked bars, at most 44px wide;
  // over 60 days they're weeks, over ~6 months months. Above the bars, the whole range as one 100% strip.
  function azRollup(rows) {
    const n = rows.length, kind = n > 182 ? "month" : n > 60 ? "week" : "day";
    if (kind === "day") return { kind, rows };
    const out = new Map();
    for (const r of rows) {
      const b = kind === "month" ? r.day.slice(0, 7) + "-01" : addDays(r.day, -((new Date(r.day + "T12:00:00Z").getUTCDay() + 6) % 7));
      const o = out.get(b) || { day: b, apiOnly: true, ordered: 0, orderedOrders: 0, orders: 0, sales: 0, cogs: 0, promo: 0, refunds: 0, other: 0, labels: 0, profit: 0, days: 0 };
      o.days++;
      if (r.apiOnly) { o.ordered += r.ordered || 0; o.orderedOrders += r.orderedOrders || 0; }
      else { o.apiOnly = false; for (const k of ["orders", "sales", "cogs", "promo", "refunds", "other", "labels", "profit"]) o[k] += r[k] || 0; }
      out.set(b, o);
    }
    const full = (b) => kind === "week" ? 7 : new Date(Date.UTC(+b.slice(0, 4), +b.slice(5, 7), 0)).getUTCDate();
    for (const o of out.values()) o.partial = o.days < full(o.day);   // range starts/ends mid-week or mid-month: drawn faded
    return { kind, rows: [...out.values()].sort((a, b) => a.day.localeCompare(b.day)) };
  }
  const azFmt = (v) => Math.abs(v) >= 1000 ? (v < 0 ? "-" : "") + "$" + (+(Math.abs(v) / 1000).toFixed(1)) + "k" : (v < 0 ? "-$" : "$") + Math.round(Math.abs(v));
  const azNice = (v) => { if (v <= 0) return 1; const e = Math.pow(10, Math.floor(Math.log10(v))); for (const f of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (f * e >= v) return f * e; return 10 * e; };
  function azStrip(rows) {
    const T = { sales: 0, cogs: 0, fees: 0, promo: 0, other: 0, profit: 0 };
    for (const r of rows) { const x = azSplit(r); if (!x) continue; T.sales += r.sales; for (const [k] of AZSEG) T[k] += x[k]; }
    if (!(T.sales > 0)) return "";
    const segs = AZSEG.map(([k, l, c]) => [k, l, k === "profit" && T.profit < 0 ? "var(--bad)" : c, T[k]]).filter(x => x[3] > 0 || x[0] === "profit");
    const tot = segs.reduce((a, x) => a + Math.max(0, x[3]), 0) || 1;
    return `<div class="azstrip" aria-label="Where the range's sales went"><div class="azs-bar">${segs.filter(x => x[3] > 0).map(([, l, c, v]) => `<i style="width:${(v / tot * 100).toFixed(2)}%;background:${c}" title="${esc(l)} ${m(v)}"></i>`).join("")}</div>
      <div class="azs-keys">${segs.map(([, l, c, v]) => `<span><b style="background:${c}"></b>${esc(l)} <strong>${pct(v / T.sales)}</strong> <span class="dim">${m0(v)}</span></span>`).join("")}</div></div>`;
  }
  function azWaterfall(host, r) {
    const x0 = azSplit(r), W = Math.max(320, host.clientWidth || 800), H = W < 560 ? 240 : 280, pad = { l: 60, r: 12, t: 28, b: 34 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const steps = [["Product sales", r.sales, "var(--azs-sales)", 0, r.sales]];
    let run = r.sales;
    for (const [k, l, c] of AZSEG.slice(0, 4)) { const v = x0[k]; if (!(v > 0)) continue; steps.push([l, -v, c, run - v, run]); run -= v; }
    steps.push(["Profit", x0.profit, x0.profit < 0 ? "var(--bad)" : "var(--azs-profit)", Math.min(0, x0.profit), Math.max(0, x0.profit)]);
    const hi = Math.max(1, ...steps.map(s => s[4])), lo = Math.min(0, ...steps.map(s => s[3]));
    const step = azNice((hi - lo) / 4), max = Math.ceil(hi / step) * step, min = Math.floor(lo / step) * step;
    const y = (v) => pad.t + ih - ((v - min) / (max - min)) * ih, bw = iw / steps.length, w = Math.min(84, bw * 0.6);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(shortDay(r.day))}: product sales stepping down through costs to profit">`;
    for (let t = min; t <= max + step / 2; t += step) s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line-soft)"/><text x="${pad.l - 8}" y="${y(t) + 4}" text-anchor="end" font-size="11" fill="var(--faint)" font-family="var(--mono)">${azFmt(Math.abs(t) < 1e-6 ? 0 : t)}</text>`;
    steps.forEach(([l, v, c, a, b], i) => {
      const cx = pad.l + i * bw + bw / 2;
      s += `<rect x="${cx - w / 2}" y="${y(b)}" width="${w}" height="${Math.max(1, y(a) - y(b))}" fill="${c}" rx="3"/>`;
      if (i < steps.length - 1) { const nx = pad.l + (i + 1) * bw + bw / 2, lv = i === 0 ? r.sales : a; s += `<line x1="${cx + w / 2}" x2="${nx - w / 2}" y1="${y(lv)}" y2="${y(lv)}" stroke="var(--faint)" stroke-dasharray="3 3"/>`; }
      s += `<text x="${cx}" y="${y(b) - 7}" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ink)" font-family="var(--mono)">${m0(v)}</text>`;
      s += `<text x="${cx}" y="${H - 18}" text-anchor="middle" font-size="11" fill="var(--muted)">${esc(l)}</text><text x="${cx}" y="${H - 5}" text-anchor="middle" font-size="11" fill="var(--faint)">${i ? pct(Math.abs(v) / (r.sales || 1)) : r.orders + " orders"}</text>`;
    });
    s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/></svg>`;
    host.innerHTML = s;
  }
  function renderAzChart(all) {
    const host = $("az-chart");
    if (!all.length) { host.innerHTML = '<div class="skel">No Amazon activity in this range.</div>'; return; }
    if (all.length === 1 && !all[0].apiOnly) { azWaterfall(host, all[0]); return; }
    const { kind, rows } = azRollup(all);
    const W = Math.max(320, host.clientWidth || 800), H = W < 560 ? 220 : 280, pad = { l: 60, r: 12, t: 12, b: 28 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const sp = rows.map(azSplit), top = (r, x) => r.apiOnly ? r.ordered || 0 : x.cogs + x.fees + x.promo + x.other + Math.max(0, x.profit);
    const hi = Math.max(1, ...rows.map((r, i) => Math.max(top(r, sp[i]), r.sales || 0))), lo = Math.min(0, ...sp.map(x => x ? x.profit : 0));
    const step = azNice((hi - lo) / 4), max = Math.ceil(hi / step) * step, min = Math.floor(lo / step) * step;
    const y = (v) => pad.t + ih - ((v - min) / (max - min)) * ih;
    const bw = iw / rows.length, lab = (d) => kind === "month" ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }) : shortDay(d);
    const every = Math.ceil(rows.length / Math.max(2, Math.floor(iw / 58)));
    let s = azStrip(all) + `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Amazon product sales by ${kind}, split into product cost, Amazon fees, promos and refunds, other charges and profit">`;
    for (let t = min; t <= max + step / 2; t += step) s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line-soft)"/><text x="${pad.l - 8}" y="${y(t) + 4}" text-anchor="end" font-size="11" fill="var(--faint)" font-family="var(--mono)">${azFmt(Math.abs(t) < 1e-6 ? 0 : t)}</text>`;
    rows.forEach((r, i) => {
      const x = pad.l + i * bw, w = Math.max(2, Math.min(44, bw * 0.66)), bx = x + (bw - w) / 2, gap = w > 6 ? 1 : 0, rx = w > 10 ? 2 : 0;
      if (r.apiOnly) s += `<rect x="${bx}" y="${y(r.ordered || 0)}" width="${w}" height="${Math.max(0, y(0) - y(r.ordered || 0))}" fill="var(--azs-cogs)" fill-opacity="0.25" stroke="var(--faint)" stroke-dasharray="3 2" rx="${rx}"/>`;
      else {
        let base = 0; const x0 = sp[i];
        for (const [k, , c] of AZSEG) {
          const v = x0[k]; if (!(v > 0)) continue;
          const h = y(base) - y(base + v); s += `<rect x="${bx}" y="${y(base + v)}" width="${w}" height="${Math.max(0, h - (h > 2 ? gap : 0))}" fill="${c}"${r.partial ? ' fill-opacity="0.45"' : ""}/>`; base += v;
        }
        if (x0.profit < 0) s += `<rect x="${bx}" y="${y(0)}" width="${w}" height="${Math.max(1, y(x0.profit) - y(0))}" fill="var(--bad)"${r.partial ? ' fill-opacity="0.45"' : ""}/>`;
      }
      if (i % every === 0 || (i === rows.length - 1 && i % every >= every / 2)) s += `<text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--muted)">${lab(r.day)}</text>`;
    });
    s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/>`;
    rows.forEach((r, i) => { s += `<rect data-i="${i}" x="${pad.l + i * bw}" y="${pad.t}" width="${bw}" height="${ih}" fill="transparent"/>`; });
    s += `</svg><div class="tip" hidden></div>`;
    host.innerHTML = s;
    const tip = host.querySelector(".tip"), svg = host.querySelector("svg");
    const head = (r) => kind === "week" ? `Week of ${shortDay(r.day)}` : kind === "month" ? lab(r.day) : `${wkDay(r.day)} ${shortDay(r.day)}`;
    svg.addEventListener("pointermove", (ev) => {
      const t = ev.target.closest("rect[data-i]"); if (!t) { tip.hidden = true; return; }
      const r = rows[+t.dataset.i], x0 = sp[+t.dataset.i], sb = svg.getBoundingClientRect(), box = host.getBoundingClientRect();
      const line = ([k, l, c]) => { const v = x0[k]; return `<br><span class="gsw" style="background:${k === "profit" && v < 0 ? "var(--bad)" : c}"></span>${l} <b>${m(v)}</b> <span class="dim">${r.sales ? pct(v / r.sales) : ""}</span>`; };
      tip.innerHTML = r.apiOnly ? `<b>${head(r)}</b><br>Ordered ${m(r.ordered)} · ${r.orderedOrders} orders<br><span class="dim">No fees &amp; profit yet</span>`
        : `<b>${head(r)}</b>${r.partial ? ` <span class="dim">(${r.days} day${r.days === 1 ? "" : "s"} in range)</span>` : ""} · ${r.orders} orders<br>Product sales <b>${m(r.sales)}</b>${[...AZSEG].reverse().map(line).join("")}`;
      tip.hidden = false; tip.style.left = Math.min(Math.max((pad.l + (+t.dataset.i) * bw + bw / 2) * sb.width / W, 120), box.width - 120) + "px";
      tip.style.top = (svg.offsetTop + (pad.t + ih * 0.55) * sb.height / H) + "px";
    });
    svg.addEventListener("pointerleave", () => { tip.hidden = true; });
  }

  function renderAzDaily(rows) {
    const cols = ["Day", "Orders", "Units", "Product sales", "Ordered (Amazon)", "Promos", "Referral fees", "FBA fees", "Order proceeds", "Refunds", "Product cost", "Gross profit", "Other charges", "Labels", "Profit", "Margin", "Mapped"];
    const T = {}; const keys = ["orders", "units", "sales", "promo", "sellfees", "fbafees", "ordersNet", "refunds", "cogs", "gp", "other", "labels", "profit", "mappedSales"];
    keys.forEach(k => T[k] = 0); T.ordered = 0; let anyOrdered = false;
    const cell = (v) => `<td class="${v < 0 ? "neg" : ""}">${m(v)}</td>`;
    const body = [...rows].reverse().map(r => {
      if (r.ordered != null) { T.ordered += r.ordered; anyOrdered = true; }
      const ordCell = `<td class="${r.ordered == null ? "dim" : ""}" title="Ordered product sales by purchase date, from Amazon">${r.ordered == null ? "—" : m(r.ordered)}</td>`;
      if (r.apiOnly) return `<tr class="apionly"><td class="l">${wkDay(r.day)} ${shortDay(r.day)}</td><td class="dim">${(r.orderedOrders || 0).toLocaleString()}</td><td class="dim">—</td><td class="dim">—</td>${ordCell}${'<td class="dim">—</td>'.repeat(12)}</tr>`;
      keys.forEach(k => T[k] += r[k]);
      const ob = Object.entries(r.otherBreak).map(([k, v]) => `${({ storage: "Storage", fbaother: "FBA other", service: "Service", labels: "Labels", adjust: "Adjustments" })[k] || k} ${m(v)}`).join(" · ");
      return `<tr class="${r.profit < 0 ? "lossday" : r.sales && r.mappedSales / r.sales < 0.95 ? "flag" : ""}"><td class="l">${wkDay(r.day)} ${shortDay(r.day)}</td><td>${r.orders.toLocaleString()}</td><td>${r.units.toLocaleString()}</td><td><b>${m(r.sales)}</b></td>${ordCell}${cell(r.promo)}${cell(r.sellfees)}${cell(r.fbafees)}<td>${m(r.ordersNet)}</td>${cell(r.refunds)}<td>${m(r.cogs)}</td>${cell(r.gp)}<td class="${r.other < 0 ? "neg" : ""}" title="${esc(ob)}">${m(r.other)}</td><td class="${r.labels < 0 ? "neg" : "dim"}" title="Shipping labels bought in Veeqo">${r.labels ? m(r.labels) : "—"}</td><td class="${r.profit < 0 ? "neg" : ""}"><b>${m(r.profit)}</b></td><td class="dim">${r.sales ? pct(r.profit / r.sales) : ""}</td><td class="dim">${r.sales ? pct(r.mappedSales / r.sales) : ""}</td></tr>`;
    }).join("");
    $("az-daily").innerHTML = `<thead><tr>${cols.map((c, i) => `<th class="${i === 0 ? "l" : ""}">${c}</th>`).join("")}</tr></thead><tbody>${body}</tbody>
      <tfoot><tr><td class="l">Total</td><td>${T.orders.toLocaleString()}</td><td>${T.units.toLocaleString()}</td><td>${m(T.sales)}</td><td>${anyOrdered ? m(T.ordered) : "—"}</td><td>${m(T.promo)}</td><td>${m(T.sellfees)}</td><td>${m(T.fbafees)}</td><td>${m(T.ordersNet)}</td><td>${m(T.refunds)}</td><td>${m(T.cogs)}</td><td>${m(T.gp)}</td><td>${m(T.other)}</td><td>${m(T.labels)}</td><td class="${T.profit < 0 ? "neg" : ""}">${m(T.profit)}</td><td>${T.sales ? pct(T.profit / T.sales) : ""}</td><td>${T.sales ? pct(T.mappedSales / T.sales) : ""}</td></tr></tfoot>`;
    window.jtLabelCells($("az-daily"));
  }

  function renderAzSkus(ag) {
    const q = $("az-skuq").value.trim().toLowerCase(), onlyUn = $("az-skumap").checked;
    const rows = [...ag.bySku.values()].filter(s => {
      if (onlyUn && S.maps.has(s.sku)) return false;
      if (q && !(s.sku.toLowerCase().includes(q) || titleOf(s.sku).toLowerCase().includes(q))) return false;
      return true;
    }).sort((a, b) => b.sales - a.sales);
    const body = rows.slice(0, A.skuShown).map(s => {
      const mp = S.maps.get(s.sku), mapped = unitCost(s.sku) != null, profit = s.net + s.refunds - s.cogs;
      const l = listingBySku(s.sku);
      return `<tr><td class="l"><div class="iname">${esc(titleOf(s.sku) || s.sku)}</div><div class="small dim">${l && l.asin ? `<a class="olink" href="https://www.amazon.com/dp/${encodeURIComponent(l.asin)}" target="_blank" rel="noopener">${esc(l.asin)}</a> · ` : ""}<span class="mono">${esc(s.sku)}</span>${mp && mp.kind === "shopify" ? ` · → ${shopLink(mp.productId || (S.costs.get(mp.variantId) || {}).pid, mp.variantId, esc(mp.vsku || mp.vtitle))}${mp.units > 1 ? " ×" + mp.units : ""}` : ""}</div></td>
        <td>${s.units.toLocaleString()}</td><td><b>${m(s.sales)}</b></td><td class="neg">${m(s.fees)}</td><td>${m(s.net)}</td><td class="${s.refunds < 0 ? "neg" : "dim"}">${s.refunds ? m(s.refunds) : "—"}</td>
        <td>${mapped ? m(s.cogs) : `<button class="pill miss" data-map="${esc(s.sku)}">Map</button>`}</td>
        <td class="${profit < 0 ? "neg" : ""}">${mapped ? "<b>" + m(profit) + "</b>" : '<span class="dim">—</span>'}</td><td class="dim">${mapped && s.sales ? pct(profit / s.sales) : ""}</td>
        <td>${mapped ? `<button class="mini" data-map="${esc(s.sku)}">Edit</button>` : ""}</td></tr>`;
    }).join("");
    $("az-skus").innerHTML = `<thead><tr><th class="l">Listing</th><th>Units</th><th>Product sales</th><th>Amazon fees</th><th>Order proceeds</th><th>Refunds</th><th>Product cost</th><th>Profit</th><th>Margin</th><th></th></tr></thead><tbody>${body || '<tr><td class="l dim" colspan="10">No listings match.</td></tr>'}</tbody>`;
    $("az-skumore").hidden = rows.length <= A.skuShown;
    $("az-skucount").textContent = rows.length ? `Showing ${Math.min(A.skuShown, rows.length)} of ${rows.length} listings` : "";
  }

  function renderAzOrders(ag) {
    const q = $("az-oq").value.trim().toLowerCase(), ch = $("az-ochan").value;
    const rows = [...ag.orders.values()].filter(o => {
      if (ch === "fba" && !o.fba) return false; if (ch === "fbm" && o.fba) return false;
      if (q && !(o.id.includes(q) || o.lines.some(sku => sku.toLowerCase().includes(q) || titleOf(sku).toLowerCase().includes(q)))) return false;
      return true;
    }).sort((a, b) => (b.day + b.time).localeCompare(a.day + a.time));
    const body = rows.slice(0, A.oShown).map(o => {
      const profit = o.unmapped ? null : o.net - o.cogs - (o.label || 0);
      const first = o.lines[0], more = new Set(o.lines).size - 1;
      return `<tr><td class="l mono"><a class="olink" href="https://sellercentral.amazon.com/orders-v3/order/${encodeURIComponent(o.id)}" target="_blank" rel="noopener">${esc(o.id)}</a></td><td class="l">${shortDay(o.day)} <span class="dim">${o.time}</span>${o.est ? ' <span class="pill pos" title="Not paid by Amazon yet: fees estimated from the SKU\'s recent rate">est.</span>' : ""}</td><td class="l">${o.fba ? '<span class="pill web">FBA</span>' : '<span class="pill pos">Merchant</span>'}</td>
        <td class="l"><div class="iname">${esc(titleOf(first) || first)}</div>${more > 0 ? `<div class="small dim">+${more} more</div>` : ""}</td><td>${o.units}</td><td>${m(o.sales)}</td><td class="${o.promo < 0 ? "neg" : "dim"}">${o.promo ? m(o.promo) : "—"}</td><td class="neg">${m(o.sellfees)}</td><td class="neg">${m(o.fbafees)}</td><td>${m(o.net)}</td>
        <td>${o.unmapped ? `<button class="pill miss" data-map="${esc(o.lines.find(sku => unitCost(sku) == null))}">Map</button>` : m(o.cogs)}</td><td class="${o.label ? "neg" : "dim"}" title="${o.label ? "Shipping label bought in Veeqo" : o.fba ? "Shipped by Amazon" : "No Veeqo label found"}">${o.label ? m(-o.label) : "—"}</td><td class="${profit != null && profit < 0 ? "neg" : ""}">${profit == null ? '<span class="dim">—</span>' : "<b>" + m(profit) + "</b>"}</td><td class="dim">${profit != null && o.sales ? pct(profit / o.sales) : ""}</td></tr>`;
    }).join("");
    $("az-orders").innerHTML = `<thead><tr><th class="l">Order</th><th class="l">${A.basis === "order" ? "Ordered" : "Posted"}</th><th class="l">Fulfillment</th><th class="l">Item</th><th>Units</th><th>Product sales</th><th>Promos</th><th>Referral fee</th><th>FBA fee</th><th>Proceeds</th><th>Product cost</th><th>Label</th><th>Profit</th><th>Margin</th></tr></thead><tbody>${body || '<tr><td class="l dim" colspan="14">No orders match.</td></tr>'}</tbody>`;
    $("az-omore").hidden = rows.length <= A.oShown;
    $("az-ocount").textContent = rows.length ? `Showing ${Math.min(A.oShown, rows.length)} of ${rows.length.toLocaleString()} orders` : "";
  }

  // ---------- Brands & categories (Nov 17, Brian: "compare vendors against each other and also compare categories or
  // sets of categories against each other based on the time filters at the top") ----------
  // Each order line's Amazon SKU -> its mapped Shopify variant -> vendor (brand) and product type (category). Unmapped
  // listings take the brand from the Amazon title and the category "Not mapped". Profit and margin count mapped lines
  // only (their product cost is known), like the SKU table. Series: a group on its own, or Sets A–D (groups summed).
  const G = (() => { let v = null; try { v = JSON.parse(localStorage.getItem("jt-amz-grp") || "null"); } catch (_) {} return Object.assign({ dim: "brand", metric: "sales", sel: { brand: null, cat: null }, q: "" }, v || {}); })();
  const gSave = () => { try { localStorage.setItem("jt-amz-grp", JSON.stringify({ dim: G.dim, metric: G.metric, sel: G.sel })); } catch (_) {} };
  let VT = null, vtBusy = false;       // Amazon SKU -> {vendor, type}, from the mappings joined to jt.variants
  async function loadVT() {
    if (VT || vtBusy || !window.JT || !window.JT.rows) return; vtBusy = true;
    try {
      const r = await window.JT.rows(["d.data->>'sku'", "coalesce(v.vendor, '')", "coalesce(v.product_type, '')"],
        `from jt.docs d join jt.variants v on v.variant_id = nullif((regexp_match(d.data->>'variantId', '(\\d+)$'))[1], '')::bigint
         where d.collection = 'amzmap' and d.data->>'kind' = 'shopify'`);
      VT = new Map(r.map(([sku, ven, ty]) => [sku, { vendor: (ven || "").trim(), type: (ty || "").trim() }]));
    } catch (_) { VT = new Map(); }
    vtBusy = false; renderSales();
  }
  const titleCase = (s) => s.replace(/\b[a-zö]/g, c => c.toUpperCase());
  const BRAND_FIX = { "luxillon": "Luxilon", "pro penn": "Penn", "propenn": "Penn", "k swiss": "K-Swiss", "kswiss": "K-Swiss", "k-swiss": "K-Swiss", "völkl": "Volkl", "crbn": "CRBN", "joola": "JOOLA" };
  function groupOf(sku) {
    const vt = VT && VT.get(sku);
    let brand = vt && vt.vendor, cat = vt ? vt.type || "No category" : "Not mapped";
    if (!brand) { const b = splitBrand(titleOf(sku)).brands[0]; brand = b ? (BRAND_FIX[b] || titleCase(b)) : "Unknown brand"; }
    return { brand, cat };
  }
  // buckets follow the range: days up to 45 days, weeks (Mon) up to 26 weeks, else months
  function bucketOf(day, kind) {
    if (kind === "day") return day;
    if (kind === "month") return day.slice(0, 7) + "-01";
    const d = new Date(day + "T12:00:00Z"), wd = (d.getUTCDay() + 6) % 7; return addDays(day, -wd);
  }
  function groupAgg() {
    const n = A.start && A.end ? Math.round((Date.parse(A.end) - Date.parse(A.start)) / 864e5) + 1 : 0;
    const kind = n <= 45 ? "day" : n <= 182 ? "week" : "month";
    const blank = () => ({ units: 0, sales: 0, fees: 0, net: 0, refunds: 0, cogs: 0, mSales: 0, mNet: 0, mRef: 0, skus: new Set() });
    const groups = new Map(), buckets = new Set(), tot = new Map(), memo = new Map();
    const gk = (sku) => { let g = memo.get(sku); if (!g) { g = groupOf(sku); memo.set(sku, g); } return G.dim === "brand" ? g.brand : g.cat; };
    const cell = (k, b) => { let g = groups.get(k); if (!g) { g = { name: k, t: blank(), by: new Map() }; groups.set(k, g); } let c = g.by.get(b); if (!c) { c = blank(); g.by.set(b, c); } return [g.t, c]; };
    for (const d of A.days || []) {
      if (d.date < A.start || d.date > A.end) continue;
      const b = bucketOf(d.date, kind); buckets.add(b);
      for (const o of d.orders || []) {
        const sku = d.skus[o[2]], uc = unitCost(sku, d.date), k = gk(sku);
        for (const x of cell(k, b)) {
          x.units += o[3]; x.sales += o[4]; x.fees += o[7] + o[8]; x.net += o[9]; x.skus.add(sku);
          if (uc != null) { x.mSales += o[4]; x.mNet += o[9]; x.cogs += uc * o[3]; }
        }
        tot.set(b, (tot.get(b) || 0) + o[4]);
      }
      for (const r of d.refunds || []) {
        if (r[2] < 0) continue; const sku = d.skus[r[2]], k = gk(sku), mapped = unitCost(sku, d.date) != null;
        for (const x of cell(k, b)) { x.refunds += r[6]; if (mapped) x.mRef += r[6]; }
      }
    }
    // a range of days with no data still gets its buckets on the x axis
    if (A.start && A.end) for (let d = A.start; d <= A.end; d = addDays(d, 1)) buckets.add(bucketOf(d, kind));
    let total = 0; for (const v of tot.values()) total += v;
    // a week or month the range only partly covers (first or last) is drawn dashed and marked partial
    const bl = [...buckets].sort(), endOf = (b) => kind === "day" ? b : kind === "week" ? addDays(b, 6) : addDays(addDays(b, 32).slice(0, 7) + "-01", -1);
    const partial = new Set(bl.filter(b => kind !== "day" && (b < A.start || endOf(b) > A.end)));
    return { groups, buckets: bl, kind, tot, total, partial };
  }
  const gProfit = (x) => x.mNet + x.mRef - x.cogs;
  const gVal = (x, metric, tb) => !x ? 0 : metric === "sales" ? x.sales : metric === "units" ? x.units : metric === "profit" ? gProfit(x)
    : metric === "margin" ? (x.mSales ? gProfit(x) / x.mSales : null) : (tb ? x.sales / tb : null);
  const SLOTS = ["line", "A", "B", "C", "D"];
  function gSeries(ag) {
    let sel = G.sel[G.dim];
    if (!sel) {   // first look: the top 5 by sales, each on its own
      sel = {}; [...ag.groups.values()].sort((a, b) => b.t.sales - a.t.sales).slice(0, 5).forEach(g => { sel[g.name] = "line"; });
      if (ag.groups.size) { G.sel[G.dim] = sel; gSave(); }
    }
    const out = [];
    for (const [name, slot] of Object.entries(sel)) if (slot === "line") { const g = ag.groups.get(name); out.push({ key: "g:" + name, label: name, members: [name], g }); }
    for (const s of ["A", "B", "C", "D"]) {
      const mem = Object.entries(sel).filter(([, v]) => v === s).map(([k]) => k); if (!mem.length) continue;
      out.push({ key: "s:" + s, label: `Set ${s}: ${mem.slice(0, 3).join(" + ")}${mem.length > 3 ? ` + ${mem.length - 3} more` : ""}`, short: `Set ${s}`, members: mem });
    }
    // sum the members of each series into one total and one cell per bucket
    const blank = () => ({ units: 0, sales: 0, fees: 0, net: 0, refunds: 0, cogs: 0, mSales: 0, mNet: 0, mRef: 0 });
    const add = (a, x) => { for (const k of Object.keys(a)) a[k] += x[k] || 0; };
    for (const s of out) {
      s.t = blank(); s.by = new Map();
      for (const name of s.members) { const g = ag.groups.get(name); if (!g) continue; add(s.t, g.t); for (const [b, c] of g.by) { const x = s.by.get(b) || blank(); add(x, c); s.by.set(b, x); } }
    }
    out.sort((a, b) => b.t.sales - a.t.sales);
    out.forEach((s, i) => { s.color = `var(--g${(i % 8) + 1})`; });
    return out;
  }
  const gFmt = (v, metric) => v == null ? "—" : metric === "units" ? Math.round(v).toLocaleString() : metric === "margin" || metric === "share" ? pct(v) : m0(v);
  const gAxis = (v, metric) => metric === "units" ? (Math.abs(v) >= 1000 ? +(v / 1000).toFixed(1) + "k" : String(Math.round(v)))
    : metric === "margin" || metric === "share" ? Math.round(v * 100) + "%" : Math.abs(v) >= 1000 ? (v < 0 ? "-" : "") + "$" + +(Math.abs(v) / 1000).toFixed(1) + "k" : "$" + Math.round(v);
  const gLabel = (b, kind) => kind === "month" ? new Date(b + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }) : kind === "week" ? "wk " + shortDay(b) : shortDay(b);

  function renderAzGroups() {
    const panel = $("az-grp-panel"); if (!panel) return;
    document.querySelectorAll("#az-grp-dim button").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.dim === G.dim)));
    document.querySelectorAll("#az-grp-metric button").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.m === G.metric)));
    if (!VT) { loadVT(); $("az-grp-chart").innerHTML = '<div class="skel">Loading brands and categories…</div>'; return; }
    const ag = groupAgg(), series = gSeries(ag), M = G.metric;
    $("az-grp-legend").innerHTML = series.map(s => `<span title="${esc(s.members.join(", "))}"><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("");
    renderGrpChart(ag, series); renderGrpBars(ag, series); renderGrpTable(ag, series);
    $("az-grp-tot-h").textContent = M === "margin" ? "Profit in range" : M === "share" ? "Share of sales" : M === "units" ? "Units in range" : M === "profit" ? "Profit in range" : "Sales in range";
  }
  function renderGrpChart(ag, series) {
    const host = $("az-grp-chart"), M = G.metric, B = ag.buckets;
    if (!series.length) { host.innerHTML = '<div class="skel">Pick brands or categories in the table below to chart them.</div>'; return; }
    if (B.length <= 1) { host.innerHTML = B.length ? "" : '<div class="skel">No Amazon activity in this range.</div>'; return; }
    const W = Math.max(320, host.clientWidth || 800), H = W < 560 ? 220 : 280, pad = { l: 60, r: 28, t: 12, b: 28 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const val = (s, b) => gVal(s.by.get(b), M, ag.tot.get(b));
    const vs = []; for (const s of series) for (const b of B) { const v = val(s, b); if (v != null) vs.push(v); }
    const nice = (v) => { if (v <= 0) return 1; const e = Math.pow(10, Math.floor(Math.log10(v))); for (const f of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (f * e >= v) return f * e; return 10 * e; };
    let hi = Math.max(0, ...vs), lo = Math.min(0, ...vs);
    if (M === "margin" || M === "share") { hi = Math.min(1, Math.max(0.2, Math.ceil(hi * 5 - 1e-9) / 5)); lo = lo < 0 ? Math.max(-1, Math.floor(lo * 5) / 5) : 0; } else { hi = nice(hi || 1); lo = lo < 0 ? -nice(-lo) : 0; }
    const y = (v) => pad.t + ih - ((v - lo) / (hi - lo || 1)) * ih, step = B.length > 1 ? iw / (B.length - 1) : 0, x = (i) => B.length > 1 ? pad.l + i * step : pad.l + iw / 2;
    const every = Math.ceil(B.length / Math.max(2, Math.floor(iw / 64)));
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Amazon ${G.dim === "brand" ? "brands" : "categories"} over time">`;
    for (let i = 0; i <= 4; i++) { const t = lo + (hi - lo) * i / 4; s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line-soft)"/><text x="${pad.l - 8}" y="${y(t) + 4}" text-anchor="end" font-size="11" fill="var(--faint)" font-family="var(--mono)">${gAxis(t, M)}</text>`; }
    if (lo < 0) s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/>`;
    B.forEach((b, i) => { if (i % every === 0) s += `<text x="${x(i)}" y="${H - 8}" text-anchor="${B.length > 1 && i === B.length - 1 ? "end" : "middle"}" font-size="11" fill="var(--muted)">${gLabel(b, ag.kind)}</text>`; });
    for (const se of series) {
      let path = "", dash = "", prev = null;
      B.forEach((b, i) => {
        const v = val(se, b); if (v == null) { prev = null; return; }
        const pt = `${x(i).toFixed(1)},${y(v).toFixed(1)}`, part = ag.partial.has(b) || (prev && prev.part);
        if (prev && part) dash += `M${prev.pt}L${pt}`; else path += `${prev ? "L" : "M"}${pt}`;
        if (prev && part && !ag.partial.has(b)) path += `M${pt}`;
        prev = { pt, part: ag.partial.has(b) };
      });
      s += `<path d="${path}" fill="none" stroke="${se.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      if (dash) s += `<path d="${dash}" fill="none" stroke="${se.color}" stroke-width="2" stroke-dasharray="4 3" opacity="0.8"/>`;
      if (B.length <= 40) B.forEach((b, i) => { const v = val(se, b); if (v != null) s += `<circle cx="${x(i)}" cy="${y(v)}" r="2.5" fill="${se.color}"/>`; });
    }
    s += `<line class="gcur" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" stroke="var(--faint)" stroke-dasharray="3 3" visibility="hidden"/>`;
    s += `<rect class="ghit" x="${pad.l - (step / 2 || iw / 2)}" y="${pad.t}" width="${iw + (step || iw)}" height="${ih}" fill="transparent"/></svg><div class="tip" hidden></div>`;
    host.innerHTML = s;
    const svg = host.querySelector("svg"), tip = host.querySelector(".tip"), cur = svg.querySelector(".gcur");
    svg.addEventListener("pointermove", (ev) => {
      const sb = svg.getBoundingClientRect(), px = (ev.clientX - sb.left) * W / sb.width;
      const i = B.length > 1 ? Math.max(0, Math.min(B.length - 1, Math.round((px - pad.l) / step))) : 0, b = B[i];
      cur.setAttribute("x1", x(i)); cur.setAttribute("x2", x(i)); cur.setAttribute("visibility", "visible");
      const rows = series.map(se => [se, val(se, b)]).sort((p, q) => (q[1] ?? -1e15) - (p[1] ?? -1e15));
      tip.innerHTML = `<b>${ag.kind === "week" ? "Week of " + shortDay(b) : ag.kind === "month" ? gLabel(b, "month") : wkDay(b) + " " + shortDay(b)}</b>${ag.partial.has(b) ? ' <span class="dim">partial</span>' : ""}` + rows.map(([se, v]) => `<br><span class="gsw" style="background:${se.color}"></span>${esc(se.short || se.label)} <b>${gFmt(v, M)}</b>`).join("");
      tip.hidden = false; const box = host.getBoundingClientRect();
      tip.style.left = Math.min(Math.max(x(i) * sb.width / W, 120), box.width - 120) + "px"; tip.style.top = ((pad.t + ih / 3) * sb.height / H) + "px";
    });
    svg.addEventListener("pointerleave", () => { tip.hidden = true; cur.setAttribute("visibility", "hidden"); });
  }
  function renderGrpBars(ag, series) {
    const M = G.metric, totM = M === "margin" ? "profit" : M;
    const tv = series.map(s => [s, totM === "profit" && !s.t.mSales ? null : gVal(s.t, totM, ag.total)]), max = Math.max(1e-9, ...tv.map(([, v]) => Math.abs(v || 0)));
    $("az-grp-tot").innerHTML = tv.length ? tv.map(([s, v]) => `<div class="gbar" title="${esc(s.members.join(", "))}"><span class="gn"><span class="gsw" style="background:${s.color}"></span>${esc(s.short || s.label)}</span><span class="gt"><i style="width:${(Math.abs(v || 0) / max * 100).toFixed(1)}%;background:${s.color}"></i></span><span class="gv ${v < 0 ? "neg" : ""}">${gFmt(v, totM)}${totM === "sales" && ag.total ? ` <span class="dim">${pct(v / ag.total)}</span>` : ""}</span></div>`).join("") : '<p class="muted small">Nothing picked.</p>';
    const mv = series.map(s => [s, gVal(s.t, "margin")]), mmax = Math.max(0.05, ...mv.map(([, v]) => Math.abs(v || 0)));
    $("az-grp-mgn").innerHTML = mv.length ? mv.map(([s, v]) => `<div class="gbar" title="Profit after Amazon fees, refunds and product cost, on mapped listings (${pct(s.t.sales ? s.t.mSales / s.t.sales : 0)} of sales)"><span class="gn"><span class="gsw" style="background:${s.color}"></span>${esc(s.short || s.label)}</span><span class="gt"><i style="width:${(Math.abs(v || 0) / mmax * 100).toFixed(1)}%;background:${v < 0 ? "var(--bad)" : s.color}"></i></span><span class="gv ${v < 0 ? "neg" : ""}">${gFmt(v, "margin")}</span></div>`).join("") : "";
  }
  function renderGrpTable(ag, series) {
    const sel = G.sel[G.dim] || {}, q = G.q.trim().toLowerCase(), color = new Map();
    for (const s of series) for (const n of s.members) color.set(n, s.color);
    const all = [...ag.groups.values()].sort((a, b) => b.t.sales - a.t.sales), rows = all.filter(g => !q || g.name.toLowerCase().includes(q) || sel[g.name]);
    const lab = { line: "Own line", A: "Set A", B: "Set B", C: "Set C", D: "Set D" };
    const body = rows.map(g => {
      const t = g.t, p = gProfit(t), cov = t.sales ? t.mSales / t.sales : 0, on = sel[g.name];
      return `<tr class="${on ? "gon" : ""}"><td class="l">${on ? `<span class="gsw" style="background:${color.get(g.name) || "var(--faint)"}"></span>` : ""}${esc(g.name)}</td>
        <td class="l"><select data-gsel="${esc(g.name)}" aria-label="Chart ${esc(g.name)}"><option value="">—</option>${SLOTS.map(k => `<option value="${k}" ${on === k ? "selected" : ""}>${lab[k]}</option>`).join("")}</select></td>
        <td>${t.skus.size.toLocaleString()}</td><td>${t.units.toLocaleString()}</td><td><b>${m0(t.sales)}</b></td><td class="dim">${ag.total ? pct(t.sales / ag.total) : ""}</td>
        <td class="neg">${m0(t.fees)}</td><td class="${t.refunds < 0 ? "neg" : "dim"}">${t.refunds ? m0(t.refunds) : "—"}</td><td>${t.mSales ? m0(t.cogs) : "—"}</td>
        <td class="${p < 0 ? "neg" : ""}">${t.mSales ? "<b>" + m0(p) + "</b>" : '<span class="dim">—</span>'}</td><td class="dim">${t.mSales ? pct(p / t.mSales) : ""}</td>
        <td class="${cov < 0.95 ? "warnt" : "dim"}">${pct(cov)}</td></tr>`;
    }).join("");
    const T = all.reduce((a, g) => { for (const k of ["units", "sales", "fees", "refunds", "cogs", "mSales", "mNet", "mRef"]) a[k] += g.t[k]; return a; }, { units: 0, sales: 0, fees: 0, refunds: 0, cogs: 0, mSales: 0, mNet: 0, mRef: 0 }), tp = gProfit(T);
    $("az-grp-tbl").innerHTML = `<thead><tr><th class="l">${G.dim === "brand" ? "Brand" : "Category"}</th><th class="l">Chart as</th><th>Listings</th><th>Units</th><th>Product sales</th><th>Share</th><th>Amazon fees</th><th>Refunds</th><th>Product cost</th><th>Profit</th><th>Margin</th><th>Mapped</th></tr></thead>
      <tbody>${body || '<tr><td class="l dim" colspan="12">Nothing matches.</td></tr>'}</tbody>
      <tfoot><tr><td class="l">All ${G.dim === "brand" ? "brands" : "categories"}</td><td></td><td></td><td>${T.units.toLocaleString()}</td><td>${m0(T.sales)}</td><td></td><td>${m0(T.fees)}</td><td>${m0(T.refunds)}</td><td>${m0(T.cogs)}</td><td class="${tp < 0 ? "neg" : ""}">${m0(tp)}</td><td>${T.mSales ? pct(tp / T.mSales) : ""}</td><td>${T.sales ? pct(T.mSales / T.sales) : ""}</td></tr></tfoot>`;
    $("az-grp-count").textContent = `${all.length} ${G.dim === "brand" ? "brands" : "categories"} · profit and margin count mapped listings only`;
  }
  document.querySelectorAll("#az-grp-dim button").forEach(b => b.addEventListener("click", () => { G.dim = b.dataset.dim; gSave(); renderAzGroups(); }));
  document.querySelectorAll("#az-grp-metric button").forEach(b => b.addEventListener("click", () => { G.metric = b.dataset.m; gSave(); renderAzGroups(); }));
  $("az-grp-q").addEventListener("input", (e) => { G.q = e.target.value; renderAzGroups(); });
  $("az-grp-clear").addEventListener("click", () => { G.sel[G.dim] = {}; gSave(); renderAzGroups(); });
  $("az-grp-top").addEventListener("click", () => { G.sel[G.dim] = null; gSave(); renderAzGroups(); });
  $("az-grp-tbl").addEventListener("change", (e) => {
    const t = e.target.closest("select[data-gsel]"); if (!t) return;
    const sel = Object.assign({}, G.sel[G.dim] || {}); if (t.value) sel[t.dataset.gsel] = t.value; else delete sel[t.dataset.gsel];
    G.sel[G.dim] = sel; gSave(); renderAzGroups();
  });

  ["az-skuq", "az-skumap"].forEach(id => $(id).addEventListener(id === "az-skuq" ? "input" : "change", () => { A.skuShown = 100; renderSales(); }));
  ["az-oq", "az-ochan"].forEach(id => $(id).addEventListener(id === "az-oq" ? "input" : "change", () => { A.oShown = 200; renderSales(); }));
  $("az-skumore").addEventListener("click", () => { A.skuShown += 100; renderSales(); });
  $("az-omore").addEventListener("click", () => { A.oShown += 200; renderSales(); });
  $("tab-amazon").addEventListener("click", (ev) => {
    const g = ev.target.closest("[data-go]"); if (g) { showTab(g.dataset.go); return; }
    const b = ev.target.closest("[data-map]"); if (!b) return;
    jumpToMap(b.dataset.map);
  });
  function jumpToMap(sku) {
    showTab("amzmap");
    $("amz-fstatus").value = "all"; $("amz-fmap").value = "all"; $("amz-fchan").value = "all"; $("amz-q").value = sku; S.shown = PAGE;
    openEditor(sku);
  }

  // ---------- Transaction report upload (in page) ----------
  function parseCSVLine(text) {
    const rows = []; let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
      else f += c;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  function parseDT(s) {
    const mt = /(\w{3}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}):\d{2} (AM|PM)/.exec(s || ""); if (!mt) return null;
    let h = +mt[4] % 12 + (mt[6] === "PM" ? 12 : 0);
    return [`${mt[3]}-${String(MON[mt[1]]).padStart(2, "0")}-${mt[2].padStart(2, "0")}`, `${String(h).padStart(2, "0")}:${mt[5]}`];
  }
  const CAT = { "FBA Inventory Fee": "storage", "FBA Inventory Fee - Correction": "storage", "FBA Inventory Fee - Reversal": "storage", "FBA Transaction fees": "fbaother", "Service Fee": "service", "Shipping Services": "labels" };
  const r2 = (x) => Math.round(x * 100) / 100;

  async function uploadTransactions(file) {
    if (!file || !S.db || A.uploading) return;
    A.uploading = true; $("az-status").textContent = `Reading ${file.name}…`;
    try {
      const rows = parseCSVLine((await file.text()).replace(/^﻿/, ""));
      const hi = rows.findIndex(r => (r[0] || "").trim().toLowerCase() === "date/time");
      if (hi < 0) throw new Error("This doesn't look like a Transaction report. Download Payments → Reports Repository → Transaction.");
      const H = rows[hi].map(h => h.trim().toLowerCase()), ix = (n) => H.indexOf(n);
      const need = ["type", "order id", "sku", "quantity", "product sales", "selling fees", "fba fees", "total"];
      for (const n of need) if (ix(n) < 0) throw new Error(`The report is missing the "${n}" column.`);
      const num = (r, n) => { const i = ix(n); if (i < 0) return 0; const v = parseFloat(String(r[i] || "0").replace(/,/g, "")); return isNaN(v) ? 0 : v; };
      const str = (r, n) => { const i = ix(n); return i < 0 ? "" : String(r[i] || "").trim(); };
      const days = new Map();
      const D = (day) => { if (!days.has(day)) days.set(day, { skus: [], ski: new Map(), orders: [], refunds: [], other: {}, tot: {} }); return days.get(day); };
      const si = (d, sku) => { if (!d.ski.has(sku)) { d.ski.set(sku, d.skus.length); d.skus.push(sku); } return d.ski.get(sku); };
      const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
      for (const r of rows.slice(hi + 1)) {
        const type = str(r, "type"); if (!type || type === "Transfer") continue;
        const dt = parseDT(str(r, "date/time")); if (!dt) continue;
        const d = D(dt[0]), tot = num(r, "total");
        if (type === "Order") {
          const s = num(r, "product sales"), sh = num(r, "shipping credits") + num(r, "gift wrap credits"), pr = num(r, "promotional rebates"), sf = num(r, "selling fees"), ff = num(r, "fba fees"), q = Math.round(num(r, "quantity"));
          d.orders.push([dt[1], str(r, "order id"), si(d, str(r, "sku")), q, r2(s), r2(sh), r2(pr), r2(sf), r2(ff), r2(tot), str(r, "fulfillment") === "Amazon" ? 1 : 0]);
          add(d.tot, "orders_net", tot); add(d.tot, "sales", s); add(d.tot, "ship", sh); add(d.tot, "promo", pr); add(d.tot, "sellfees", sf); add(d.tot, "fbafees", ff); add(d.tot, "units", q);
        } else if (type === "Refund") {
          const s = num(r, "product sales") + num(r, "shipping credits") + num(r, "gift wrap credits") + num(r, "promotional rebates"), q = Math.round(num(r, "quantity"));
          const sku = str(r, "sku");
          d.refunds.push([dt[1], str(r, "order id"), sku ? si(d, sku) : -1, q, r2(s), r2(num(r, "selling fees") + num(r, "fba fees") + num(r, "other transaction fees")), r2(tot)]);
          add(d.tot, "refunds_net", tot); add(d.tot, "refund_sales", s); add(d.tot, "refund_units", q);
        } else { add(d.other, CAT[type] || "adjust", tot); add(d.tot, "other", tot); }
      }
      if (!days.size) throw new Error("No transactions found in that file.");
      const now = new Date().toISOString(), list = [...days.keys()].sort();
      let n = 0;
      for (const day of list) {
        const d = days.get(day);
        d.tot.orders = new Set(d.orders.map(o => o[1])).size;
        const totals = {}; for (const k in d.tot) totals[k] = r2(d.tot[k]);
        const other = {}; for (const k in d.other) other[k] = r2(d.other[k]);
        $("az-status").textContent = `Saving day ${++n} of ${list.length}…`;
        await S.db.collection("amzdays").doc(day).set({ date: day, skus: d.skus, orders: d.orders, refunds: d.refunds, other, totals, file: file.name, uploadedAt: now });
      }
      if (window.JTCache) await window.JTCache.clear("d:s:");   // the uploaded days replace the ones kept in this browser
      // rebuild month summaries for the months touched
      const months = [...new Set(list.map(d => d.slice(0, 7)))];
      for (const mo of months) {
        $("az-status").textContent = `Updating ${mo} summary…`;
        const snap = await S.db.collection("amzdays").where("date", ">=", mo + "-01").where("date", "<=", mo + "-31").limit(40).get();
        const skus = {}, T = {}; const ds = [];
        for (const doc of snap.docs) {
          const d = doc.data(); ds.push(d.date);
          for (const o of d.orders || []) { const k = d.skus[o[2]]; const a = skus[k] || (skus[k] = [0, 0, 0]); a[0] += o[3]; a[1] += o[4]; a[2] += o[9]; }
          for (const k in d.totals || {}) T[k] = (T[k] || 0) + d.totals[k];
        }
        ds.sort();
        for (const k in skus) skus[k] = [skus[k][0], r2(skus[k][1]), r2(skus[k][2])];
        for (const k in T) T[k] = r2(T[k]);
        await S.db.collection("amzmonths").doc(mo).set({ month: mo, firstDay: ds[0], lastDay: ds[ds.length - 1], days: ds.length, skus, totals: T, updatedAt: now });
      }
      azNote("info", `Loaded ${list.length} days (${shortDay(list[0])} – ${shortDay(list[list.length - 1])}) from ${esc(file.name)}. Days in this file replaced any earlier upload of the same days.`);
    } catch (e) {
      azNote("bad", esc(e && e.message ? e.message : e && e.code === "invalid_argument" ? "You don't have permission to upload on this dashboard." : "Upload stopped partway. Upload the same file again."));
    }
    A.uploading = false; $("az-tfile").value = ""; renderSales();
  }
  $("az-tfile").addEventListener("change", (e) => uploadTransactions(e.target.files[0]));

  function applyMonths(snap) {
    const mp = new Map(); for (const d of snap.docs) { const b = d.data() || {}; if (b.month) mp.set(b.month, b); }
    const had = A.months.size; A.months = mp; A.monthsReady = true;
    if (!A.start || !had) setAzRange(A.preset || "today"); else renderSales();
    render(); // mapping tab uses sales totals
  }
  function skuSales() {
    const out = new Map();
    for (const mo of A.months.values()) for (const k in mo.skus || {}) { const a = out.get(k) || [0, 0]; a[0] += mo.skus[k][0]; a[1] += mo.skus[k][1]; out.set(k, a); }
    return out;
  }

  // ---------- boot ----------
  const use = window.claude && window.claude.use ? window.claude.use.bind(window.claude) : null;
  { const h0 = (location.hash || "").replace("#", ""); if (/^pack\//.test(h0)) window.__packRoute = h0.slice(5); showTab(h0.split("/")[0]); }
  if (!use) { render(); return; }
  window.JT.docStore().then(db => {
    S.db = db; if (!db) { render(); return; }
    db.collection("amzlistings").onSnapshot(applyListings, () => { S.listReady = true; render(); });
    // All mappings (there are well over 1,000 now; the old query stopped at 1,000, so sales of the rest showed as
    // unmapped). Read in parts so a big reply is never cut off; re-read whenever a mapping is saved anywhere on the page.
    let mapsLoad = 0;
    const loadMaps = async () => {
      const id = ++mapsLoad;
      try {
        const r = await window.JT.rowsSplit(["id", "data"], "from jt.docs where collection = 'amzmap'", "id", 4, window.JT.isDirty("amzmap"), 6 * 3600000);
        if (id !== mapsLoad) return;
        applyMaps({ docs: r.map(([i, d]) => ({ id: i, data: () => d })) });
      } catch (e) { S.mapsReady = true; render(); }
    };
    db.collection("amzmap").limit(1).onSnapshot(() => loadMaps(), () => loadMaps());
    db.collection("amzmonths").limit(120).onSnapshot(applyMonths, () => { A.monthsReady = true; renderSales(); });
    loadApiStatus().then(() => { if (A.preset) setAzRange(A.preset); else renderSales(); });
    // Cost history: only changes treated as real price changes keep the old cost for earlier sales.
    // Changes before the "clean costs" date (db settings/costs.historyStart) are corrections and apply to all history.
    let logDocs = [], costSet = { historyStart: null, overrides: {} };
    const rebuildHist = () => {
      const h = new Map();
      for (const b of logDocs) {
        const eff = addDays(b.date, 1);   // the check runs the morning after DAY, so a change takes effect on the run date
        for (const c of b.changes || []) {
          if (!c.vid) continue;
          const ov = (costSet.overrides || {})[b.date + "|" + c.vid];
          const real = ov ? ov === "real" : !!(costSet.historyStart && b.date >= costSet.historyStart);   // b.date = day the edit was made
          if (!real) continue;
          const l = h.get(String(c.vid)) || []; l.push({ date: eff, old: c.old, new: c.new }); h.set(String(c.vid), l);
        }
      }
      for (const l of h.values()) l.sort((x, y) => x.date.localeCompare(y.date));
      S.hist = h; renderSales();
    };
    db.collection("costlog").orderBy("date", "desc").limit(400).onSnapshot((snap) => { logDocs = snap.docs.map(d => d.data() || {}); rebuildHist(); }, () => {});
    db.doc("settings/costs").onSnapshot((d) => { costSet = d.exists ? { historyStart: null, overrides: {}, ...d.data() } : { historyStart: null, overrides: {} }; rebuildHist(); }, () => {});
    db.doc("amzmeta/titles").get().then(d => { if (d.exists) { A.titles = (d.data() || {}).titles || {}; allCache = null; render(); renderSales(); } }).catch(() => {});
  }).catch(() => render());
  use("mcp").then(mcp => { S.mcp = mcp; refreshCosts(); }).catch(() => {});
})();
