'use strict';
// Read endpoints and callback handlers may request an earlier history check.
// They cannot override cooldowns, reopen finals or write financial state.
const { pool, Q, C } = require('./core');
async function wake(ref, uid = null, provider = null) {
  if (typeof ref !== 'string' || !ref.trim() || ref.length > 150) return 0;
  const result = await pool.query(
    `WITH picks AS (SELECT q.id FROM ${Q} q JOIN ${C} c ON c.singleton AND c.verify WHERE ($2::text IS NULL OR q.uid=$2) AND ($3::text IS NULL OR q.provider=$3) AND (q.ref=$1 OR ($3::text IS NULL AND q.origin='api' AND EXISTS(SELECT 1 FROM api_transactions a WHERE a.id::text=q.source_id AND a.uid=q.uid AND a.request_id=$1))) AND q.kind=ANY(c.engine_services) AND q.provider=ANY(c.gateways) AND q.origin=ANY(c.sources) AND q.state IN ('pending','waiting') AND NOT q.blocked AND q.lease IS NULL AND q.misses=0 AND q.reason IS DISTINCT FROM 'confirm_terminal_failure' AND (q.tries<3 OR $3::text IS NOT NULL) AND (q.checked IS NULL OR q.checked<now()-interval '60 seconds') AND q.due>now() AND q.created<now()-interval '15 seconds' LIMIT 2 FOR UPDATE OF q SKIP LOCKED) UPDATE ${Q} SET due=now() WHERE id IN (SELECT id FROM picks) AND (SELECT count(*) FROM picks)=1`,
    [ref, uid, provider],
  );
  return result.rowCount;
}
async function admin(req, res) {
  try {
    const id = req.params.request_id;
    const row = (
      await pool.query(
        `SELECT uid,status FROM public.transactions WHERE request_id=$1 AND coalesce(type,'') !~ '_api_credit$' LIMIT 2`,
        [id],
      )
    ).rows;
    if (row.length !== 1)
      return res.status(409).json({ success: false, msg: 'Select the order in Transaction Centre.' });
    const label = require('./states').state(row[0].status);
    if (['success', 'refunded'].includes(label))
      return res.json({ success: true, action: 'UNCHANGED', msg: 'Order already final.' });
    const queued = await wake(id, row[0].uid);
    return res.json({
      success: true,
      action: 'PENDING',
      queued,
      refunded: false,
      msg: queued
        ? 'History check requested. Refresh Transaction Centre.'
        : 'No wallet change. See Transaction Centre for queue or review status.',
    });
  } catch (e) {
    return res.status(503).json({ success: false, msg: 'Central queue unavailable.' });
  }
}
async function bulk(req, res) {
  try {
    const result = await pool.query(
      `UPDATE ${C} SET scan_at=NULL WHERE singleton AND verify AND scan_at<now()-interval '10 seconds'`,
    );
    res.json({
      success: true,
      queued: result.rowCount,
      results: [],
      msg: 'Automatic checks run in Transaction Centre. No orders resent.',
    });
  } catch {
    return res.status(503).json({ success: false, msg: 'Central queue unavailable.' });
  }
}
module.exports = { wake, admin, bulk };
