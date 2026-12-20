"""Wholesale (B2B) prices -> Shopify price lists (migration 228, hand-off claude/seller-sage-wholesale-handoff.md).

For each cost_plus tier in jt.b2b_tiers (cost15, cost10), over active variants with a cost:
  price = round(unit_cost * (1 + value/100), 2) -- no cap at retail (Brian, Dec 5 2026: cost-plus even on sale items)
  compare_at = retail when retail > price, else none
Only rows that changed since the last push (jt.b2b_fixed_prices) go to Shopify (priceListFixedPricesAdd, 250 a call);
variants that are no longer active or lost their cost are removed (priceListFixedPricesDelete).
Retail also goes to the variant metafield custom.list_price (number_decimal, storefront readable) for the theme,
because Liquid shows B2B buyers only their catalog price. Tracked in jt.b2b_list_prices.

Needs the app scope write_products. Job b2b-prices runs it; b2b-prices-preview only counts (no Shopify writes).
Nightly runs it after the catalog sync once jt.settings b2b_prices.nightly = true.
"""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal

VGID = "gid://shopify/ProductVariant/"

ADD = """mutation($pl: ID!, $prices: [PriceListPriceInput!]!) {
  priceListFixedPricesAdd(priceListId: $pl, prices: $prices) { prices { variant { id } } userErrors { field code message } } }"""
DEL = """mutation($pl: ID!, $ids: [ID!]!) {
  priceListFixedPricesDelete(priceListId: $pl, variantIds: $ids) { deletedFixedPriceVariantIds userErrors { field code message } } }"""
MF_DEF = """mutation($d: MetafieldDefinitionInput!) {
  metafieldDefinitionCreate(definition: $d) { createdDefinition { id } userErrors { field code message } } }"""
MF_SET = """mutation($m: [MetafieldsSetInput!]!) {
  metafieldsSet(metafields: $m) { metafields { ownerType } userErrors { field code message } } }"""


def _d(x) -> Decimal:
    return Decimal(str(x)).quantize(Decimal("0.01"), ROUND_HALF_UP)


def _money(x: Decimal) -> dict:
    return {"amount": str(x), "currencyCode": "USD"}


def _bad_index(errs: list[dict]) -> set[int]:
    """userErrors field paths look like ["prices", "3", "price"] -> 3; an error without an index fails the whole chunk."""
    out: set[int] = set()
    for e in errs:
        f = e.get("field") or []
        if len(f) > 1 and str(f[1]).isdigit():
            out.add(int(f[1]))
        else:
            out.add(-1)
    return out


def run(shop, conn, preview: bool = False) -> dict:
    with conn.cursor() as cur:
        cur.execute("select key, value, price_list_id from jt.b2b_tiers where active and kind = 'cost_plus' order by key")
        tiers = cur.fetchall()
        cur.execute("""select variant_id, price, unit_cost from jt.variants
                       where upper(status) = 'ACTIVE' and removed_at is null and price is not null""")
        variants = cur.fetchall()
        cur.execute("select tier_key, variant_id, price, compare_at from jt.b2b_fixed_prices")
        pushed: dict[str, dict[int, tuple]] = {}
        for t, v, p, c in cur.fetchall():
            pushed.setdefault(t, {})[v] = (_d(p), None if c is None else _d(c))
        cur.execute("select variant_id, price from jt.b2b_list_prices")
        list_pushed = {v: _d(p) for v, p in cur.fetchall()}

    no_cost = sum(1 for _, _, c in variants if not c or c <= 0)
    detail: dict = {"variants": 0, "no_cost": no_cost, "preview": preview}
    errors: list[str] = []

    for key, value, pl in tiers:
        mult = Decimal(1) + Decimal(str(value)) / 100
        want: dict[int, tuple] = {}
        above = 0
        for vid, retail, cost in variants:
            if not cost or cost <= 0:
                continue
            p = _d(Decimal(str(cost)) * mult)
            r = _d(retail)
            if p > r:
                above += 1
            want[vid] = (p, r if r > p else None)
        have = pushed.get(key, {})
        changed = [(v, pc) for v, pc in want.items() if have.get(v) != pc]
        gone = [v for v in have if v not in want]
        st = {"priced": len(want), "above_retail": above, "changed": len(changed), "removed": len(gone), "pushed": 0, "failed": 0}
        detail[key] = st
        detail["variants"] += len(want)
        if preview:
            continue

        for i in range(0, len(changed), 250):
            chunk = changed[i:i + 250]
            prices = []
            for vid, (p, c) in chunk:
                row = {"variantId": f"{VGID}{vid}", "price": _money(p)}
                if c is not None:
                    row["compareAtPrice"] = _money(c)
                prices.append(row)
            res = shop.graphql(ADD, {"pl": pl, "prices": prices})["priceListFixedPricesAdd"]
            bad = _bad_index(res.get("userErrors") or [])
            if res.get("userErrors"):
                errors.extend(f"{key}: {e.get('message')}" for e in res["userErrors"][:3])
            ok = [] if -1 in bad else [r for j, r in enumerate(chunk) if j not in bad]
            st["pushed"] += len(ok)
            st["failed"] += len(chunk) - len(ok)
            if ok:
                with conn.cursor() as cur:
                    cur.executemany("""insert into jt.b2b_fixed_prices (tier_key, variant_id, price, compare_at, pushed_at)
                                       values (%s, %s, %s, %s, now())
                                       on conflict (tier_key, variant_id) do update
                                       set price = excluded.price, compare_at = excluded.compare_at, pushed_at = now()""",
                                    [(key, vid, p, c) for vid, (p, c) in ok])
                conn.commit()

        for i in range(0, len(gone), 250):
            chunk = gone[i:i + 250]
            res = shop.graphql(DEL, {"pl": pl, "ids": [f"{VGID}{v}" for v in chunk]})["priceListFixedPricesDelete"]
            done = {int(g.rsplit("/", 1)[-1]) for g in res.get("deletedFixedPriceVariantIds") or []}
            # a variant deleted from Shopify can't have its fixed price removed ("Product variant ID does not exist"):
            # there's nothing left to remove, so it counts as done (Dec 20: this failed the nightly run every night)
            real = [e for e in (res.get("userErrors") or []) if "does not exist" not in (e.get("message") or "")]
            for e in real[:3]:
                errors.append(f"{key} delete: {e.get('message')}")
            st["removed_gone"] = st.get("removed_gone", 0) + (len(chunk) - len(done) if res.get("userErrors") and not real else 0)
            # a variant Shopify no longer has a fixed price for (or no longer has at all) is dropped from our table too
            drop = list(done) if real else chunk
            with conn.cursor() as cur:
                cur.execute("delete from jt.b2b_fixed_prices where tier_key = %s and variant_id = any(%s)", (key, drop))
            conn.commit()

    # list price metafield (retail) for the theme
    lp_want = {vid: _d(retail) for vid, retail, _ in variants}
    lp_changed = [(v, p) for v, p in lp_want.items() if list_pushed.get(v) != p]
    detail["list_price"] = {"changed": len(lp_changed), "pushed": 0}
    if not preview and lp_changed:
        res = shop.graphql(MF_DEF, {"d": {"name": "List price", "namespace": "custom", "key": "list_price",
                                          "description": "Retail price, shown to wholesale buyers next to their price (Seller Sage).",
                                          "type": "number_decimal", "ownerType": "PRODUCTVARIANT",
                                          "access": {"storefront": "PUBLIC_READ"}}})["metafieldDefinitionCreate"]
        for e in res.get("userErrors") or []:
            if e.get("code") != "TAKEN":
                errors.append(f"list_price definition: {e.get('message')}")
        for i in range(0, len(lp_changed), 25):
            chunk = lp_changed[i:i + 25]
            res = shop.graphql(MF_SET, {"m": [{"ownerId": f"{VGID}{v}", "namespace": "custom", "key": "list_price",
                                               "type": "number_decimal", "value": str(p)} for v, p in chunk]})["metafieldsSet"]
            if res.get("userErrors"):
                errors.extend(f"list_price: {e.get('message')}" for e in res["userErrors"][:3])
                continue  # metafieldsSet is all-or-nothing
            with conn.cursor() as cur:
                cur.executemany("""insert into jt.b2b_list_prices (variant_id, price, pushed_at) values (%s, %s, now())
                                   on conflict (variant_id) do update set price = excluded.price, pushed_at = now()""", chunk)
            conn.commit()
            detail["list_price"]["pushed"] += len(chunk)

    if errors:
        detail["errors"] = errors[:20]
        if not any(detail[k]["pushed"] for k, *_ in tiers if k in detail) and not detail["list_price"]["pushed"]:
            raise RuntimeError(f"b2b_prices: nothing pushed; {errors[0]}")
    return detail
