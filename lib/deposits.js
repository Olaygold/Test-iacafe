// Called inside the ledger transaction. Serialize callbacks across Node instances.
exports.reserve = async (c, reference, paid, net) => {
  if (
    typeof reference !== 'string' ||
    !reference.trim() ||
    reference.length > 160 ||
    !Number.isSafeInteger(Math.round(paid * 100)) ||
    !Number.isSafeInteger(Math.round(net * 100)) ||
    net <= 0 ||
    net > paid
  )
    throw Error('Deposit requires reconciliation');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['deposit:' + reference]);
  return !(
    await c.query("SELECT 1 FROM transactions WHERE type='deposit' AND transaction_ref=$1 LIMIT 1", [
      reference,
    ])
  ).rowCount;
};
