-- After Atlas 9. No credentials, demo users, existing emails or automatic campaigns are installed.
BEGIN;
CREATE TABLE IF NOT EXISTS cafe_ops.mail_control (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), transactional boolean NOT NULL DEFAULT true,
 campaigns boolean NOT NULL DEFAULT false, welcome boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1, worker_at timestamptz, event_at timestamptz, cleanup_at timestamptz
);
INSERT INTO cafe_ops.mail_control(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS cafe_ops.mail_log (
 id uuid PRIMARY KEY, category text NOT NULL, recipient text NOT NULL, state text NOT NULL,
 provider_id text UNIQUE, error_code text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), campaign_id uuid, attempts integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS mail_log_time ON cafe_ops.mail_log(created_at DESC);
CREATE INDEX IF NOT EXISTS mail_log_campaign ON cafe_ops.mail_log(campaign_id);
CREATE TABLE IF NOT EXISTS cafe_ops.mail_events (
 event_id text PRIMARY KEY, provider_id text NOT NULL, state text NOT NULL, received_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_event_lookup ON cafe_ops.mail_events(provider_id);
CREATE TABLE IF NOT EXISTS cafe_ops.mail_campaigns (
 id uuid PRIMARY KEY, subject text NOT NULL, content text NOT NULL, files jsonb NOT NULL DEFAULT '[]',
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), due timestamptz NOT NULL,
 cancelled boolean NOT NULL DEFAULT false, total integer NOT NULL, template text NOT NULL, color text NOT NULL
);
CREATE TABLE IF NOT EXISTS cafe_ops.mail_queue (
 id uuid PRIMARY KEY, campaign_id uuid NOT NULL REFERENCES cafe_ops.mail_campaigns ON DELETE CASCADE,
 recipient text NOT NULL, state text NOT NULL DEFAULT 'queued', due timestamptz NOT NULL,
 attempts integer NOT NULL DEFAULT 0, first_try timestamptz, started timestamptz, UNIQUE(campaign_id,recipient)
);
CREATE INDEX IF NOT EXISTS mail_queue_due ON cafe_ops.mail_queue(state,due);
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['mail_control','mail_log','mail_events','mail_campaigns','mail_queue'] LOOP
 EXECUTE format('REVOKE ALL ON cafe_ops.%I FROM PUBLIC',t);
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON cafe_ops.%I FROM %I',t,r); END IF;
 END LOOP;
 END LOOP;
END $$;
COMMIT;
