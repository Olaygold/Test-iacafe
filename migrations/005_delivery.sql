BEGIN;
CREATE TABLE IF NOT EXISTS public.webhook_outbox(id bigserial PRIMARY KEY,uid text NOT NULL,event text NOT NULL,payload jsonb NOT NULL,attempts int NOT NULL DEFAULT 0,status text NOT NULL DEFAULT 'queued',next_attempt_at timestamptz NOT NULL DEFAULT now(),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.webhook_outbox ADD COLUMN IF NOT EXISTS delivery_lease text;
ALTER TABLE public.webhook_outbox ADD COLUMN IF NOT EXISTS endpoint_id bigint;
CREATE INDEX IF NOT EXISTS ia_event_due ON public.webhook_outbox(next_attempt_at) WHERE status IN ('queued','delivering');
REVOKE ALL ON public.webhook_outbox FROM PUBLIC;
ALTER TABLE public.webhook_outbox ENABLE ROW LEVEL SECURITY;
COMMIT;
