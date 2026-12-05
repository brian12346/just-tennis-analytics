"""Command line for every sync job.

  python -m sync.run hourly                    # recent sales, orders and labels (GitHub Actions, every hour)
  python -m sync.run nightly                   # catalog costs + cost check + a 35-day re-sync to catch returns and edits
  python -m sync.run backfill --since 2025-01-01
  python -m sync.run shopify-sales --since 2026-09-01 [--until 2026-09-24]
  python -m sync.run shopify-daily | shopify-orders | catalog | labels | veeqo  (same --since/--until)
  python -m sync.run amazon-transactions path/to/report.csv
  python -m sync.run amazon-listings path/to/All+Listings+Report.txt
"""
from __future__ import annotations

import argparse
import datetime as dt

from .common import connect, env, load_env, store_today, sync_run


def _utc(d: dt.date) -> dt.datetime:
    return dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc)


def main(argv: list[str] | None = None) -> None:
    load_env()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("job", choices=["hourly", "nightly", "backfill", "shopify-daily", "shopify-sales", "shopify-orders",
                                    "catalog", "cost-watch", "cost-updates", "fbm-inventory", "location-stock", "shopify-payouts", "shopify-fees", "shopify-order-payments", "shopify-pickups", "labels", "amazon-transactions", "amazon-listings", "shopify-po-probe", "shopify-pos", "acenrally", "acenrally-catalog", "veeqo", "price-match", "price-match-preview", "price-match-apply", "stockouts", "inventory-history", "b2b-prices", "b2b-prices-preview"])
    ap.add_argument("file", nargs="?", help="report file for amazon-* jobs")
    ap.add_argument("--since", type=dt.date.fromisoformat)
    ap.add_argument("--until", type=dt.date.fromisoformat)
    a = ap.parse_args(argv)

    today = store_today()
    until = a.until or today
    conn = connect()
    failed = []

    def run(name: str, fn):
        try:
            with sync_run(conn, name) as r:
                out = fn()
                r["rows"] = out if isinstance(out, int) else out.get("variants", 0)
                r["detail"] = "" if isinstance(out, int) else str(out)
        except Exception:  # noqa: BLE001 - keep going with the other jobs, fail the run at the end
            failed.append(name)

    def shopify():
        from .shopify import Shopify
        return Shopify()

    if a.job in ("hourly", "nightly", "backfill", "shopify-daily", "shopify-sales", "shopify-orders", "shopify-pickups", "catalog", "shopify-pos", "shopify-po-probe", "stockouts", "inventory-history"):
        from . import shopify as sh
        shop = shopify()
        days = {"hourly": 3, "nightly": 35}.get(a.job, 7)
        since = a.since or (today - dt.timedelta(days=days - 1))
        if a.job == "backfill" and not a.since:
            ap.error("backfill needs --since")
        if a.job in ("hourly", "nightly", "backfill", "shopify-daily"):
            run("shopify_daily", lambda: sh.sync_daily(shop, conn, since, until))
        if a.job in ("hourly", "nightly", "backfill", "shopify-sales"):
            run("shopify_sales", lambda: sh.sync_sales(shop, conn, since, until))
        if a.job in ("hourly", "nightly", "backfill", "shopify-orders"):
            # orders changed since the start of the window (one day of overlap for safety)
            run("shopify_orders", lambda: sh.sync_orders(shop, conn, _utc(since - dt.timedelta(days=1))))
        if a.job in ("hourly", "nightly", "backfill", "shopify-orders"):
            # Shopify Shipping label costs -> jt.shipstation_labels (label_id shopify:…), next to ShipStation's
            run("shopify_labels", lambda: sh.sync_shopify_labels(shop, conn, since - dt.timedelta(days=14 if a.job == "hourly" else 0), until))
        if a.job in ("hourly", "nightly", "stockouts"):
            # products that went to 0 in the last 8 days (Inventory › Out of stock, migration 199)
            run("stockouts", lambda: sh.sync_stockouts(shop, conn, today - dt.timedelta(days=8), today))
        if a.job in ("hourly", "nightly", "inventory-history"):
            # inventory by month per variant (item detail › Inventory, migration 213): this month hourly, last month too nightly
            run("inventory_monthly", lambda: sh.sync_inventory_monthly(shop, conn, today, refresh=1 if a.job == "hourly" else 2))
        if a.job in ("hourly", "nightly", "backfill", "shopify-orders", "shopify-pickups"):
            # in-store pickup orders: no label to buy (migration 096)
            run("shopify_pickups", lambda: sh.sync_pickups(shop, conn))
        if a.job in ("nightly", "catalog"):
            run("catalog", lambda: sh.sync_catalog(shop, conn, today))
        elif a.job == "hourly":   # new and edited products within the hour (2 h window, so a missed run is covered)
            run("catalog_recent", lambda: sh.sync_catalog(shop, conn, today, since=dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=2)))
            # linked Shopify POs' status (Shopify's PO API is preview-only: this records "not available" until it opens)
            run("shopify_po_status", lambda: sh.sync_po_status(shop, conn))
        if a.job in ("hourly", "nightly", "shopify-pos"):
            # Shopify purchase orders (read-only API) -> jt.shopify_pos / jt.shopify_po_lines, for importing into Seller Sage
            run("shopify_pos", lambda: sh.sync_pos(shop, conn))
            # what's been received on them in Shopify (their inventory transfers)
            run("shopify_po_receipts", lambda: sh.sync_po_receipts(shop, conn))
        if a.job in ("nightly", "shopify-po-probe"):
            # what Shopify's purchase-order API offers this store (read-only so far? any create mutation yet?)
            run("shopify_po_probe", lambda: sh.probe_po_api(shop, conn))

    # Ace n Rally (second Shopify store, sales only): runs once its app's secrets (ACENRALLY_SHOP, _CLIENT_ID,
    # _CLIENT_SECRET) are set. Job "acenrally" with --since loads history.
    import os
    if os.environ.get("ACENRALLY_SHOP") and a.job in ("hourly", "nightly", "acenrally", "acenrally-catalog"):
        from . import shopify as sh4
        anr = sh4.Shopify("ACENRALLY")
        adays = {"hourly": 3, "nightly": 35}.get(a.job, 7)
        asince = a.since or (today - dt.timedelta(days=adays - 1))
        if a.job in ("hourly", "nightly", "acenrally"):
            run("acenrally_daily", lambda: sh4.sync_daily(anr, conn, asince, until, table="jt.anr_daily"))
            run("acenrally_sales", lambda: sh4.sync_sales(anr, conn, asince, until, table="jt.anr_sales"))
            # orders changed since the start of the window (tracking numbers match combined ShipStation shipments)
            run("acenrally_orders", lambda: sh4.sync_orders(anr, conn, _utc(asince - dt.timedelta(days=1)), prefix="jt.anr"))
            run("acenrally_pickups", lambda: sh4.sync_pickups(anr, conn, "jt.anr_orders"))
            # Shopify Shipping labels bought in Ace n Rally's admin (14 days back on the hourly run, like Just Tennis')
            run("acenrally_labels", lambda: sh4.sync_shopify_labels(anr, conn, asince - dt.timedelta(days=14 if a.job == "hourly" else 0), until, prefix="jt.anr"))
        if a.job in ("nightly", "acenrally", "acenrally-catalog"):
            run("acenrally_catalog", lambda: sh4.sync_anr_catalog(anr, conn))

    if a.job in ("hourly", "nightly", "cost-updates"):
        # costs typed in the dashboard -> Shopify (a save starts job cost-updates right away; hourly catches any missed)
        from . import shopify as sh2
        run("cost_updates", lambda: sh2.apply_cost_updates(shopify(), conn, today))
        # product name / vendor / category / status and SKU / barcode edited on Inventory › Products (migration 221)
        run("product_updates", lambda: sh2.apply_product_updates(shopify(), conn))

    if a.job in ("hourly", "nightly", "fbm-inventory"):
        # Amazon FBM orders confirmed on the dashboard -> Shopify stock (a confirm starts job fbm-inventory right away)
        from . import shopify as sh3
        run("fbm_inventory", lambda: sh3.apply_fbm_adjustments(shopify(), conn))
        # units sent back to Shopify from the prep center (Seller Central reconcile; migration 087)
        run("stock_moves", lambda: sh3.apply_stock_moves(shopify(), conn))
        # products archived from Inventory › Out of stock (migration 200)
        run("product_archives", lambda: sh3.apply_product_archives(shopify(), conn))
        # packing photos: link each Shopify order to its photos in Seller Sage (migration 151)
        run("photo_links", lambda: sh3.link_order_photos(shopify(), conn, "justtennis"))
        if os.environ.get("ACENRALLY_SHOP"):
            run("acenrally_photo_links", lambda: sh3.link_order_photos(sh3.Shopify("ACENRALLY"), conn, "acenrally"))

    if a.job in ("hourly", "nightly", "shopify-payouts"):
        # Shopify Payments payouts for the finance dashboard's cash flow page (needs read_shopify_payments_payouts)
        from . import shopify as sh5
        run("shopify_payouts", lambda: sh5.sync_shopify_payouts(shopify(), conn))
        if os.environ.get("ACENRALLY_SHOP"):
            run("acenrally_payouts", lambda: sh5.sync_shopify_payouts(sh5.Shopify("ACENRALLY"), conn, store="acenrally"))

    if a.job in ("hourly", "nightly", "shopify-fees"):
        # Shopify Payments processing fees for All sales (migration 094), both stores
        from . import shopify as sh6
        run("shopify_fees", lambda: sh6.sync_payment_fees(shopify(), conn, "justtennis"))
        if os.environ.get("ACENRALLY_SHOP"):
            run("acenrally_fees", lambda: sh6.sync_payment_fees(sh6.Shopify("ACENRALLY"), conn, "acenrally"))

    if a.job in ("hourly", "nightly", "shopify-order-payments"):
        # payments outside Shopify Payments (manual, cash, PayPal …) and what orders still owe, for Finance (migration 120)
        from . import shopify as sh7
        run("shopify_order_payments", lambda: sh7.sync_order_payments(shopify(), conn, "justtennis"))
        if os.environ.get("ACENRALLY_SHOP"):
            run("acenrally_order_payments", lambda: sh7.sync_order_payments(sh7.Shopify("ACENRALLY"), conn, "acenrally"))

    if a.job in ("hourly", "nightly", "location-stock"):
        # stock at the FBM location, for the FBM tab's listings panel (the page's refresh button starts location-stock)
        from . import shopify as sh4
        run("location_stock", lambda: sh4.sync_location_stock(shopify(), conn))

    if a.job in ("hourly", "nightly", "backfill", "shopify-sales", "catalog", "cost-updates"):
        # Shopify sales costed by cost layer (FIFO) for products whose cost was applied from a PO (migration 029)
        def fifo():
            with conn.cursor() as cur:
                cur.execute("select jt.refresh_fifo_costs()")
                n = cur.fetchone()[0]
            conn.commit()
            return n
        run("fifo_costs", fifo)

    if a.job in ("nightly", "cost-watch"):
        # after the catalog sync: yesterday's sales without cost + this morning's cost changes -> jt.docs
        from . import cost_watch
        run("cost_watch", lambda: cost_watch.run(conn, today - dt.timedelta(days=1), today))

    if a.job in ("nightly", "b2b-prices", "b2b-prices-preview"):
        # wholesale cost-plus prices -> Shopify price lists + list_price metafield (migration 228, sync/b2b.py);
        # nightly only once jt.settings b2b_prices.nightly is true
        def b2b_on():
            with conn.cursor() as cur:
                cur.execute("select coalesce((value->>'nightly')::boolean, false) from jt.settings where key = 'b2b_prices'")
                r = cur.fetchone()
            return bool(r and r[0])
        if a.job != "nightly" or b2b_on():
            from . import b2b
            run("b2b_prices", lambda: b2b.run(shopify(), conn, preview=a.job == "b2b-prices-preview"))

    if a.job in ("hourly", "nightly", "backfill", "labels"):
        from .shipstation import sync_labels
        back = {"hourly": 3, "nightly": 14}.get(a.job, 7)
        since = a.since or (today - dt.timedelta(days=back))
        run("shipstation_labels", lambda: sync_labels(conn, _utc(since - dt.timedelta(days=1))))

    if a.job in ("hourly", "nightly", "backfill", "veeqo") and env("VEEQO_ID", required=False):
        # Veeqo labels (Amazon FBM shipping) -> jt.veeqo_shipments; only when the VEEQO_ID secret is set
        from .veeqo import sync_shipments
        back = {"hourly": 3, "nightly": 14}.get(a.job, 30)
        since = a.since or (today - dt.timedelta(days=back))
        # `veeqo --since …` starts a history load (continued by later runs, 5 minutes at a time)
        run("veeqo_shipments", lambda: sync_shipments(conn, _utc(since - dt.timedelta(days=1)),
                                                      backfill=a.job == "veeqo" and a.since is not None))

    if a.job in ("price-match", "price-match-preview"):
        # brand sites + Amazon Buy Box vs Just Tennis prices (migration 152): daily 05:30 PT, or "Run now" (preview)
        from . import price_match
        run("price_match", lambda: price_match.run(shopify(), conn, preview=a.job == "price-match-preview",
                                                   started_by="Run now" if a.job == "price-match-preview" else "schedule"))
    if a.job in ("hourly", "price-match-apply"):
        # approved price changes and rollbacks -> Shopify (approving on Sales > Price match starts this job)
        from . import price_match as pm2
        run("price_match_apply", lambda: pm2.apply(shopify(), conn))

    if a.job.startswith("amazon-"):
        if not a.file:
            ap.error(f"{a.job} needs a report file")
        from . import amazon
        fn = amazon.load_transactions if a.job == "amazon-transactions" else amazon.load_listings
        run(a.job.replace("-", "_"), lambda: fn(conn, a.file))

    conn.close()
    if failed:
        raise SystemExit(f"Failed: {', '.join(failed)} (details in jt.sync_runs)")


if __name__ == "__main__":
    main()
