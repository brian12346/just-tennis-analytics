-- One-off data fix (Nov 20, Brian: "the 25% pricing was off wholesale and not our discounted price — the invoice is
-- correct"): PO 72 (Babolat) was built at lower costs than Babolat bills. Set each PO 72 line that's on invoice 20063222
-- (jt.invoices 103) to the invoice's unit cost. Received units are valued from these costs (jt.v_cost_layers), so the
-- 24 racquets already received pick up the right cost too. Lines not on this invoice (back-ordered) are left as they are.
update jt.prep_order_lines l set unit_cost = i.unit_cost
from (select variant_id, max(unit_cost) as unit_cost from jt.invoice_lines where invoice_id = 103 and variant_id is not null group by 1) i
where l.order_id = 72 and l.variant_id = i.variant_id and l.unit_cost is distinct from i.unit_cost
  and exists (select 1 from jt.invoices v where v.id = 103 and v.invoice_no = '20063222');
