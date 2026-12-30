-- IA Café Atlas 15 RC2: exact missing 014, 015 and 016 ONLY. Not a database installer.
-- Confirm Render target, backup and test on a restored clone. Run entire file as owner in a quiet window.
-- Only for MATCH_014_016. Refuses partial and already-present installations without replacing existing objects.
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path=pg_catalog;
DO $guard$
DECLARE verdict text;
BEGIN
 SELECT result INTO verdict FROM (
WITH required(group_id,rel,cols) AS (VALUES
    ('base','public.transactions','id uid type status'),
    ('base','public.notifications','uid title body data'),
    ('base','cafe_ops.audit','actor action subject reason previous current_value'),
    ('base','cafe_ops.entries','id code phone state updated_at evidence'),
    ('base','cafe_ops.gifts','code uid nonce mode item slots unit created_at ends closed returned'),
    ('base','cafe_ops.qr_images','id image expires'),
    ('new','cafe_ops.air_watch','reference uid request channel provider state attempts due checked note'),
    ('new','cafe_ops.entries','participant_uid air_due air_checks'),
    ('new','cafe_ops.conversion_claims','reference uid request channel session_key subscriber network amount payout state created_at updated_at')),
missing AS (
 SELECT group_id,rel||'.'||col AS field FROM required CROSS JOIN LATERAL unnest(string_to_array(cols,' ')) x(col)
 WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass(rel) AND a.attname=col AND a.attnum>0 AND NOT a.attisdropped)
),
flags AS (SELECT
 (SELECT string_agg(field,', ' ORDER BY field) FROM missing WHERE group_id='base') AS missing_base,
 (SELECT count(*) FROM missing WHERE group_id='new') AS missing_new,
 to_regclass('cafe_ops.air_watch') IS NOT NULL AS watch_exists,
 to_regclass('cafe_ops.conversion_claims') IS NOT NULL AS claims_exist,
 (SELECT count(*) FROM pg_trigger WHERE (tgrelid,tgname) IN ((to_regclass('public.transactions'),'cafe_delivery_status'),(to_regclass('cafe_ops.entries'),'notify_entry'),(to_regclass('cafe_ops.gifts'),'notify_host')) AND tgenabled IN ('O','A')) AS active_triggers,
 (EXISTS (SELECT FROM pg_trigger WHERE (tgrelid,tgname) IN ((to_regclass('public.transactions'),'cafe_delivery_status'),(to_regclass('cafe_ops.entries'),'notify_entry'),(to_regclass('cafe_ops.gifts'),'notify_host'))) OR to_regprocedure('cafe_ops.capture_status()') IS NOT NULL OR to_regprocedure('cafe_ops.notify_gift()') IS NOT NULL OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='cafe_ops' AND c.relname IN ('gift_checks','gift_participant','air_due','conversion_open_subscriber','conversion_by_user'))) AS prior_objects)
SELECT CASE WHEN current_setting('server_version_num')::int < 140000 THEN 'STOP_VERSION'
 WHEN missing_base IS NOT NULL THEN 'STOP_BASE'
 WHEN missing_new=0 AND active_triggers=3 THEN 'PRESENT_CHECK_RENDER_ROLE'
 WHEN missing_new=25 AND NOT watch_exists AND NOT claims_exist AND NOT prior_objects THEN 'MATCH_014_016'
 ELSE 'STOP_PARTIAL' END AS result,missing_base,missing_new,watch_exists,claims_exist,active_triggers FROM flags) checked;
 IF verdict <> 'MATCH_014_016' THEN RAISE EXCEPTION 'No changes: %. Run the read-only checker and verify the project.',verdict; END IF;
END $guard$;

-- 014_delivery_watch.sql

CREATE TABLE cafe_ops.air_watch(
 reference text primary key, channel text not null check(channel in ('web','api')), uid text not null, request text not null,
 provider text not null check(provider in ('VTU 2','VTU 3')), state text not null default 'pending' check(state in ('pending','success','refunded','review')),
 attempts integer not null default 0, due timestamptz not null default now()+interval '2 minutes',
 checked timestamptz, note text not null default 'awaiting_response', unique(channel,uid,request));
CREATE INDEX air_due ON cafe_ops.air_watch(due) WHERE state='pending';
REVOKE ALL ON cafe_ops.air_watch FROM PUBLIC;
-- No backfill or assumptions about historic charges. Never log tokens, numbers or provider bodies.
CREATE FUNCTION cafe_ops.capture_status() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
 INSERT INTO cafe_ops.audit(actor,action,subject,reason,previous,current_value) VALUES('ledger','order.status',NEW.id::text,TG_OP,
 CASE WHEN TG_OP='UPDATE' THEN jsonb_build_object('status',OLD.status) END,jsonb_build_object('status',NEW.status,'kind',NEW.type));
 IF TG_OP='UPDATE' AND NEW.type IN ('airtime','data') AND lower(NEW.status) IN ('success','completed','refunded','reversed') THEN
 INSERT INTO public.notifications(uid,title,body,data) VALUES(NEW.uid::text,initcap(NEW.type)||' update',
 CASE WHEN lower(NEW.status) IN ('success','completed') THEN 'Delivery confirmed.' ELSE 'Wallet credit confirmed.' END ||' View Transactions for your receipt.',jsonb_build_object('transaction_id',NEW.id));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cafe_delivery_status AFTER INSERT OR UPDATE OF status ON public.transactions FOR EACH ROW EXECUTE FUNCTION cafe_ops.capture_status();

-- 015_giveaway_notices.sql

ALTER TABLE cafe_ops.entries ADD COLUMN participant_uid text;
ALTER TABLE cafe_ops.entries ADD COLUMN air_due timestamptz,ADD COLUMN air_checks integer NOT NULL DEFAULT 0;
CREATE INDEX gift_checks ON cafe_ops.entries(air_due) WHERE state='checking' AND air_due IS NOT NULL;
CREATE UNIQUE INDEX gift_participant ON cafe_ops.entries(code,participant_uid) WHERE participant_uid IS NOT NULL;
CREATE FUNCTION cafe_ops.notify_gift() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE notice text;
BEGIN
 IF TG_TABLE_NAME='gifts' THEN
  IF NEW.closed AND NOT OLD.closed THEN
   INSERT INTO public.notifications(uid,title,body,data) VALUES(NEW.uid,'Giveaway closed',NEW.code||' has closed. Open My giveaways to review delivery and returns.',jsonb_build_object('giveaway',NEW.code));
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.participant_uid IS NULL OR (TG_OP='UPDATE' AND NEW.state IS NOT DISTINCT FROM OLD.state) THEN RETURN NEW; END IF;
 notice:=CASE NEW.state WHEN 'entered' THEN 'Entry confirmed. We will notify you after the draw.' WHEN 'missed' THEN 'The draw is complete. You were not selected this time.' WHEN 'queued' THEN 'You won! Your prize is queued for delivery.' WHEN 'delivered' THEN 'Your prize was delivered.' WHEN 'failed' THEN 'Your prize was not delivered. Contact support with your giveaway code.' END;
 IF notice IS NOT NULL THEN INSERT INTO public.notifications(uid,title,body,data) VALUES(NEW.participant_uid,'Giveaway '||NEW.code,notice,jsonb_build_object('giveaway',NEW.code,'state',NEW.state)); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_entry AFTER INSERT OR UPDATE OF state ON cafe_ops.entries FOR EACH ROW EXECUTE FUNCTION cafe_ops.notify_gift();
CREATE TRIGGER notify_host AFTER UPDATE OF closed ON cafe_ops.gifts FOR EACH ROW EXECUTE FUNCTION cafe_ops.notify_gift();

-- 016_conversion_claims.sql

-- Private dispatch fence, no PIN, OTP or provider payload. Never re-dispatch open rows.
CREATE TABLE cafe_ops.conversion_claims(
 reference text PRIMARY KEY, uid text NOT NULL, request text NOT NULL UNIQUE,
 channel text NOT NULL CHECK(channel IN ('web','api')), session_key text NOT NULL UNIQUE,
 subscriber text NOT NULL, network text NOT NULL, amount numeric(15,2) NOT NULL CHECK(amount>0),
 payout numeric(15,2) NOT NULL CHECK(payout>0 AND payout<=amount),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','success','failed')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX conversion_open_subscriber ON cafe_ops.conversion_claims(subscriber) WHERE state='pending';
CREATE INDEX conversion_by_user ON cafe_ops.conversion_claims(uid,created_at DESC);
REVOKE ALL ON cafe_ops.conversion_claims FROM PUBLIC;

DO $verify$
DECLARE verdict text;
BEGIN
 SELECT result INTO verdict FROM (
WITH required(group_id,rel,cols) AS (VALUES
    ('base','public.transactions','id uid type status'),
    ('base','public.notifications','uid title body data'),
    ('base','cafe_ops.audit','actor action subject reason previous current_value'),
    ('base','cafe_ops.entries','id code phone state updated_at evidence'),
    ('base','cafe_ops.gifts','code uid nonce mode item slots unit created_at ends closed returned'),
    ('base','cafe_ops.qr_images','id image expires'),
    ('new','cafe_ops.air_watch','reference uid request channel provider state attempts due checked note'),
    ('new','cafe_ops.entries','participant_uid air_due air_checks'),
    ('new','cafe_ops.conversion_claims','reference uid request channel session_key subscriber network amount payout state created_at updated_at')),
missing AS (
 SELECT group_id,rel||'.'||col AS field FROM required CROSS JOIN LATERAL unnest(string_to_array(cols,' ')) x(col)
 WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass(rel) AND a.attname=col AND a.attnum>0 AND NOT a.attisdropped)
),
flags AS (SELECT
 (SELECT string_agg(field,', ' ORDER BY field) FROM missing WHERE group_id='base') AS missing_base,
 (SELECT count(*) FROM missing WHERE group_id='new') AS missing_new,
 to_regclass('cafe_ops.air_watch') IS NOT NULL AS watch_exists,
 to_regclass('cafe_ops.conversion_claims') IS NOT NULL AS claims_exist,
 (SELECT count(*) FROM pg_trigger WHERE (tgrelid,tgname) IN ((to_regclass('public.transactions'),'cafe_delivery_status'),(to_regclass('cafe_ops.entries'),'notify_entry'),(to_regclass('cafe_ops.gifts'),'notify_host')) AND tgenabled IN ('O','A')) AS active_triggers,
 (EXISTS (SELECT FROM pg_trigger WHERE (tgrelid,tgname) IN ((to_regclass('public.transactions'),'cafe_delivery_status'),(to_regclass('cafe_ops.entries'),'notify_entry'),(to_regclass('cafe_ops.gifts'),'notify_host'))) OR to_regprocedure('cafe_ops.capture_status()') IS NOT NULL OR to_regprocedure('cafe_ops.notify_gift()') IS NOT NULL OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='cafe_ops' AND c.relname IN ('gift_checks','gift_participant','air_due','conversion_open_subscriber','conversion_by_user'))) AS prior_objects)
SELECT CASE WHEN current_setting('server_version_num')::int < 140000 THEN 'STOP_VERSION'
 WHEN missing_base IS NOT NULL THEN 'STOP_BASE'
 WHEN missing_new=0 AND active_triggers=3 THEN 'PRESENT_CHECK_RENDER_ROLE'
 WHEN missing_new=25 AND NOT watch_exists AND NOT claims_exist AND NOT prior_objects THEN 'MATCH_014_016'
 ELSE 'STOP_PARTIAL' END AS result,missing_base,missing_new,watch_exists,claims_exist,active_triggers FROM flags) checked;
 IF verdict <> 'PRESENT_CHECK_RENDER_ROLE' THEN RAISE EXCEPTION 'Verification failed. Rolling back.'; END IF;
END $verify$;
COMMIT;
