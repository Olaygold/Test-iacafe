BEGIN;
CREATE TABLE IF NOT EXISTS cafe_ops.voucher_receipts (
 channel text NOT NULL CHECK(channel IN ('retail','developer','exam')),
 uid text NOT NULL, request_id text NOT NULL, encrypted bytea NOT NULL,
 nonce bytea NOT NULL, tag bytea NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(channel,uid,request_id)
);
ALTER TABLE cafe_ops.voucher_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cafe_ops.voucher_receipts FROM PUBLIC;
CREATE INDEX IF NOT EXISTS ia_receipts_recent ON cafe_ops.voucher_receipts(received_at DESC);
COMMIT;
