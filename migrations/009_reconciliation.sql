BEGIN;
-- Reconciliation is evidence, not a payment operation. Keep prior revisions in the audit log.
CREATE TABLE IF NOT EXISTS cafe_ops.reconciliation (
 transaction_id bigint PRIMARY KEY, snapshot_status text NOT NULL, snapshot_request text NOT NULL,
 stage text NOT NULL CHECK(stage IN ('investigating','escalated','matched')),
 evidence text NOT NULL, charged numeric(16,2), provider_cost numeric(16,2), commission numeric(16,2),
 revision integer NOT NULL CHECK(revision>0), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((stage='matched' AND charged IS NOT NULL AND charged>0 AND provider_cost IS NOT NULL AND provider_cost>=0 AND commission IS NOT NULL AND commission>=0) OR
 (stage<>'matched' AND charged IS NULL AND provider_cost IS NULL AND commission IS NULL))
);
ALTER TABLE cafe_ops.reconciliation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cafe_ops.reconciliation FROM PUBLIC;
CREATE INDEX IF NOT EXISTS ia_reconcile_work ON cafe_ops.reconciliation(stage,updated_at);
COMMIT;
