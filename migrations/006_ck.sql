BEGIN;
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS last_ck_check_at timestamptz;
COMMIT;
