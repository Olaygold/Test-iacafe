BEGIN;
SET LOCAL lock_timeout='4s';
-- Private dispatch fence, no PIN, OTP or provider payload. Never re-dispatch open rows.
CREATE TABLE IF NOT EXISTS cafe_ops.conversion_claims(
 reference text PRIMARY KEY, uid text NOT NULL, request text NOT NULL UNIQUE,
 channel text NOT NULL CHECK(channel IN ('web','api')), session_key text NOT NULL UNIQUE,
 subscriber text NOT NULL, network text NOT NULL, amount numeric(15,2) NOT NULL CHECK(amount>0),
 payout numeric(15,2) NOT NULL CHECK(payout>0 AND payout<=amount),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','success','failed')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS conversion_open_subscriber ON cafe_ops.conversion_claims(subscriber) WHERE state='pending';
CREATE INDEX IF NOT EXISTS conversion_by_user ON cafe_ops.conversion_claims(uid,created_at DESC);
REVOKE ALL ON cafe_ops.conversion_claims FROM PUBLIC;
COMMIT;
