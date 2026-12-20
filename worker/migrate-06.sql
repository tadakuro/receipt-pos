-- migrate-06: one receipt = one payment method, with QRIS 0.7% fee.
-- Adds payment/subtotal/fee/total snapshots to note_state so locked receipts
-- report fee-inclusive totals. Run once, after migrate-05:
--   wrangler d1 execute sales-notes --remote --file=worker/migrate-06.sql
ALTER TABLE note_state ADD COLUMN payment TEXT NOT NULL DEFAULT 'cash';
ALTER TABLE note_state ADD COLUMN subtotal REAL NOT NULL DEFAULT 0;
ALTER TABLE note_state ADD COLUMN fee REAL NOT NULL DEFAULT 0;
ALTER TABLE note_state ADD COLUMN total REAL NOT NULL DEFAULT 0;

-- Backfill total/payment for existing locked notes: total was the sum of entry
-- subtotals, and no fee was ever charged on legacy data.
UPDATE note_state
   SET total = COALESCE(NULLIF(total, 0), cash_total + qris_total),
       payment = CASE WHEN qris_total > cash_total THEN 'qris' ELSE 'cash' END;
