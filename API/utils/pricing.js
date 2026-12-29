
// /API/utils/pricing.js  –  neutral / no-op version
exports.compute = async (params, db) => {
  const n = Number(params?.baseAmount);
  if (!Number.isFinite(n) || n < 0) {
    return { amount: 0, amount_charged: 0, discount: 0 };
  }
  // face-value only
  return {
    amount:         +n.toFixed(2),
    amount_charged: +n.toFixed(2),
    discount:       0
  };
};
