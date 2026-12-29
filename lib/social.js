const { atomic } = require('./settle');
const terminal = new Set(['completed', 'cancelled', 'canceled', 'failed', 'partial']);
// Acknowledging an order is not delivering it. Only explicit final statuses settle funds.
exports.update = (pool, uid, id, stat) =>
  atomic(pool, async (c) => {
    const row = (
      await c.query(
        `SELECT o.status,o.quantity,x.request_id FROM smm_orders o JOIN cafe_ops.social_orders x ON x.order_id=o.id AND x.uid=o.uid::text WHERE o.id=$1 AND o.uid=$2 FOR UPDATE OF o`,
        [id, uid],
      )
    ).rows[0];
    if (!row) return null;
    if (terminal.has(row.status)) return row.status;
    let status = String(stat?.status || '')
      .toLowerCase()
      .trim();
    if (
      !terminal.has(status) &&
      !['processing', 'pending', 'in progress', 'queued'].includes(status)
    )
      return row.status;
    const count = (v) =>
      v != null && Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null;
    const remains = count(stat.remains);
    if (status === 'completed' && remains > 0) return row.status;
    const tx = (
      await c.query(
        "SELECT id,amount,status FROM transactions WHERE uid=$1 AND request_id=$2 AND type='smm_order' FOR UPDATE",
        [uid, row.request_id],
      )
    ).rows;
    if (tx.length !== 1 || !['pending', 'processing'].includes(tx[0].status))
      throw Error('Settlement needs review');
    const failed = ['failed', 'cancelled', 'canceled'].includes(status);
    const refund = failed && remains === Number(row.quantity);
    const state =
      status === 'completed'
        ? 'success'
        : refund
          ? 'refunded'
          : failed || status === 'partial'
            ? 'review'
            : 'processing';
    if (refund) {
      if (!(Number(tx[0].amount) > 0)) throw Error('Invalid amount');
      if (
        (await c.query('UPDATE users SET balance=balance+$1 WHERE uid=$2', [tx[0].amount, uid]))
          .rowCount !== 1
      )
        throw Error('Missing wallet');
    }
    await c.query('UPDATE transactions SET status=$1,message=$2 WHERE id=$3', [
      state,
      'Social order: ' + status,
      tx[0].id,
    ]);
    await c.query(
      'UPDATE smm_orders SET status=$1,start_count=coalesce($2,start_count),remains=coalesce($3,remains),updated_at=now() WHERE id=$4',
      [status, count(stat.start_count), remains, id],
    );
    return status;
  });
