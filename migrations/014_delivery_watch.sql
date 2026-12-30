BEGIN;
SET LOCAL lock_timeout='4s';
CREATE TABLE IF NOT EXISTS cafe_ops.air_watch(
 reference text primary key, channel text not null check(channel in ('web','api')), uid text not null, request text not null,
 provider text not null check(provider in ('VTU 2','VTU 3')), state text not null default 'pending' check(state in ('pending','success','refunded','review')),
 attempts integer not null default 0, due timestamptz not null default now()+interval '2 minutes',
 checked timestamptz, note text not null default 'awaiting_response', unique(channel,uid,request));
CREATE INDEX IF NOT EXISTS air_due ON cafe_ops.air_watch(due) WHERE state='pending';
REVOKE ALL ON cafe_ops.air_watch FROM PUBLIC;
-- No backfill or assumptions about historic charges. Never log tokens, numbers or provider bodies.
CREATE OR REPLACE FUNCTION cafe_ops.capture_status() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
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
CREATE OR REPLACE TRIGGER cafe_delivery_status AFTER INSERT OR UPDATE OF status ON public.transactions FOR EACH ROW EXECUTE FUNCTION cafe_ops.capture_status();
COMMIT;
