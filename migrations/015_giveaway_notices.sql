-- Requires migrations 002 and 010. No guessed account matches for guest numbers.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE cafe_ops.entries ADD COLUMN IF NOT EXISTS participant_uid text;
ALTER TABLE cafe_ops.entries ADD COLUMN IF NOT EXISTS air_due timestamptz,ADD COLUMN IF NOT EXISTS air_checks integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS gift_checks ON cafe_ops.entries(air_due) WHERE state='checking' AND air_due IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS gift_participant ON cafe_ops.entries(code,participant_uid) WHERE participant_uid IS NOT NULL;
CREATE OR REPLACE FUNCTION cafe_ops.notify_gift() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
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
CREATE OR REPLACE TRIGGER notify_entry AFTER INSERT OR UPDATE OF state ON cafe_ops.entries FOR EACH ROW EXECUTE FUNCTION cafe_ops.notify_gift();
CREATE OR REPLACE TRIGGER notify_host AFTER UPDATE OF closed ON cafe_ops.gifts FOR EACH ROW EXECUTE FUNCTION cafe_ops.notify_gift();
COMMIT;
