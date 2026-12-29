'use strict';
async function read(db, keys) {
  const { rows } = await db.query('SELECT key,value FROM cafe_ops.rates WHERE key=ANY($1::text[])', [
    keys,
  ]);
  const rates = new Map(rows.map((r) => [r.key, Number(r.value)]));
  return keys.map((key) => {
    const value = rates.get(key);
    if (!Number.isFinite(value) || value < 0) throw Error('Pricing unavailable');
    return value;
  });
}
exports.get = async (db, key) => (await read(db, [key]))[0];
exports.conversion = async (db, channel) => {
  const [charge, flat, threshold] = await read(
    db,
    ['charge', 'flat', 'threshold'].map((k) => `conversion.${channel}.${k}`),
  );
  return { charge, flat, threshold };
};
exports.discount = (kobo, percent) =>
  Number((BigInt(kobo) * BigInt(Math.round(percent * 100)) + 5000n) / 10000n);
exports.withdrawal = async (db) => {
  const [percent, flat, threshold] = await read(db, [
    'withdrawal.web.percent',
    'withdrawal.web.flat',
    'withdrawal.web.threshold',
  ]);
  return { percent, flat, threshold };
};
