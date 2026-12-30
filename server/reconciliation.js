'use strict';
const { atomic } = require('../lib/settle');
const kinds = [
  'tv','airtime',
  'data',
  'epin',
  'electricity',
  'exam',
  'exampin',
  'smm_order',
  'airtime-api',
  'data-api',
  'electricity-api',
  'epins-api',
];
const success = ['success', 'successful', 'completed', 'delivered', 'completed-api', 'success-api'];
const open = ['pending', 'processing', 'review', 'under_review', 'processing-api'];
const matches = `r.stage='matched' AND r.snapshot_status=t.status AND r.snapshot_request=t.request_id AND r.charged=t.amount_charged`;
const summary = `SELECT t.type,coalesce(t.provider,'Unspecified') AS provider,count(*) AS purchases,
 count(*) FILTER(WHERE ${matches}) AS matched,count(*) FILTER(WHERE (${matches}) IS NOT TRUE) AS unmatched,
 sum(r.charged) FILTER(WHERE ${matches}) AS matched_charges,
 sum(r.provider_cost) FILTER(WHERE ${matches}) AS provider_cost,
 sum(r.commission) FILTER(WHERE ${matches}) AS commission,
 sum(r.charged-r.provider_cost+r.commission) FILTER(WHERE ${matches}) AS contribution
 FROM transactions t LEFT JOIN cafe_ops.reconciliation r ON r.transaction_id=t.id
 WHERE t.created_at>=now()-$1*interval '1 day' AND lower(t.type)=ANY($2) AND lower(t.status)=ANY($3) GROUP BY 1,2 ORDER BY 1,2`;
exports.summary = async (pool, days) => (await pool.query(summary, [days, kinds, success])).rows;
exports.mount = ({ router, pool, allow, handle, check, reason, writeLog }) => {
  const valid = (id) => check(/^[1-9]\d{0,17}$/.test(String(id)));
  function modes(tx) {
    if (!tx.request_id) return [];
    if (open.includes(String(tx.status).toLowerCase())) return ['investigating', 'escalated'];
    return kinds.includes(String(tx.type).toLowerCase()) &&
      success.includes(String(tx.status).toLowerCase()) &&
      Number(tx.amount_charged) > 0
      ? ['investigating', 'escalated', 'matched']
      : [];
  }
  router.get(
    '/reconcile',
    allow('owner'),
    handle(async (req, res) => {
      valid(req.query.id);
      const row = (
        await pool.query(
          `SELECT t.type,t.request_id,t.status,t.amount_charged,r.stage,r.evidence,r.provider_cost,r.commission,coalesce(r.revision,0) AS revision FROM transactions t LEFT JOIN cafe_ops.reconciliation r ON r.transaction_id=t.id WHERE t.id=$1`,
          [req.query.id],
        )
      ).rows[0];
      check(row, 404, 'Order missing');
      res.json({ ...row, modes: modes(row) });
    }),
  );
  router.post(
    '/reconcile',
    allow('owner'),
    handle(async (req, res) => {
      const {
        id,
        status,
        request_id,
        revision,
        stage,
        evidence,
        provider_cost,
        commission,
        amount_charged,
      } = req.body;
      valid(id);
      const why = reason(req.body);
      check(
        Number.isInteger(revision) &&
          revision >= 0 &&
          typeof evidence === 'string' &&
          /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{2,99}$/.test(evidence),
        400,
        'Enter a statement or case reference',
      );
      const matched = stage === 'matched';
      if (matched)
        for (const val of [provider_cost, commission])
          check(
            typeof val === 'string' && /^\d{1,12}(?:\.\d{1,2})?$/.test(val),
            400,
            'Amounts must be nonnegative with up to two decimal places',
          );
      const updated = await atomic(pool, async (c) => {
        const tx = (
          await c.query(
            'SELECT type,request_id,status,amount_charged FROM transactions WHERE id=$1 FOR UPDATE',
            [id],
          )
        ).rows[0];
        check(tx, 404, 'Transaction missing');
        check(
          tx.status === status &&
            tx.request_id === request_id &&
            String(tx.amount_charged) === String(amount_charged),
          409,
          'Order changed. Reopen the record.',
        );
        check(
          modes(tx).includes(stage),
          409,
          'Cannot match this order. Verify the final outcome and charge first.',
        );
        const old = (
          await c.query('SELECT * FROM cafe_ops.reconciliation WHERE transaction_id=$1 FOR UPDATE', [id])
        ).rows[0];
        check((old?.revision ?? 0) === revision, 409, 'Review already changed. Reopen the record.');
        const row = (
          await c.query(
            `INSERT INTO cafe_ops.reconciliation(transaction_id,snapshot_status,snapshot_request,stage,evidence,charged,provider_cost,commission,revision)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(transaction_id) DO UPDATE SET snapshot_status=excluded.snapshot_status,snapshot_request=excluded.snapshot_request,stage=excluded.stage,evidence=excluded.evidence,charged=excluded.charged,provider_cost=excluded.provider_cost,commission=excluded.commission,revision=excluded.revision,updated_at=now() RETURNING *`,
            [
              id,
              status,
              request_id,
              stage,
              evidence,
              matched ? tx.amount_charged : null,
              matched ? provider_cost : null,
              matched ? commission : null,
              revision + 1,
            ],
          )
        ).rows[0];
        await writeLog(c, req.actor.email, 'order.reconciled', String(id), why, old || null, row);
        return row;
      });
      res.json({ revision: updated.revision });
    }),
  );
};
