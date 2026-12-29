BEGIN;
INSERT INTO cafe_ops.rates(key,value,unit) VALUES
 ('incentives.web.registration',2.5,'NGN'),('incentives.web.referral',120,'NGN'),('spin.web.chance',50,'NGN') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS cafe_ops.referral_events(
 uid text NOT NULL, request_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(uid,request_id));
CREATE TABLE IF NOT EXISTS cafe_ops.reward_quotes(referral_id text PRIMARY KEY,amount numeric(12,2) NOT NULL CHECK(amount>=0));
CREATE TABLE IF NOT EXISTS cafe_ops.social_orders(order_id bigint PRIMARY KEY,request_id text NOT NULL UNIQUE,uid text NOT NULL);
CREATE TABLE IF NOT EXISTS cafe_ops.switches(service text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true,revision integer NOT NULL DEFAULT 1);
INSERT INTO cafe_ops.switches(service) SELECT unnest(ARRAY['airtime','data','electricity','epins','exam','social','conversion','transfer','withdrawal','spin']) ON CONFLICT DO NOTHING;
ALTER TABLE cafe_ops.referral_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE cafe_ops.reward_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE cafe_ops.social_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE cafe_ops.switches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA cafe_ops FROM PUBLIC;
-- Preserve original reward on already qualified referrals. Confirm the legacy amount before running.
DO $$ BEGIN
 IF to_regclass('public.referrals') IS NOT NULL THEN
 INSERT INTO cafe_ops.reward_quotes(referral_id,amount) SELECT id::text,120 FROM public.referrals WHERE status='qualified' ON CONFLICT DO NOTHING;
 END IF;
END $$;
COMMIT;
