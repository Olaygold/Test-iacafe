'use strict';
// All monetary values are integer kobo. Percent values are integer basis points.
function check(condition, message = 'Invalid input', status = 400) {
  if (!condition) throw Object.assign(Error(message), { publicStatus: status });
}
function int(v, min = 0, max = 999999999) {
  check(Number.isSafeInteger(v) && v >= min && v <= max, 'Check amounts and limits.');
  return v;
}
function formula(input) {
  const fixed = input.fixed == null ? null : int(input.fixed, 1);
  return {
    fixed,
    bps: fixed ? 0 : int(input.bps ?? 0, -10000, 100000),
    add: fixed ? 0 : int(input.add ?? 0, -999999999),
    floor: int(input.floor ?? 0),
    profit: input.profit == null ? null : int(input.profit),
    round: int(input.round ?? 1, 1, 1000000),
  };
}
function calculate(cost, fees, input) {
  const r = formula(input);
  int(cost);
  int(fees);
  const adjusted = r.fixed ?? Math.floor((cost * (10000 + r.bps) + 5000) / 10000) + r.add;
  const amount =
    Math.ceil(Math.max(adjusted, r.floor, r.profit == null ? 0 : cost + fees + r.profit) / r.round) * r.round;
  int(amount, 1);
  const gross = amount - cost,
    net = gross - fees;
  return { amount, gross, net, margin: Math.round((net * 10000) / amount) / 100, safe: cost + fees };
}
const order = ['individual', 'group', 'category', 'network', 'provider'];
function match(r, p) {
  return (
    r.provider === p.provider &&
    (!r.network || r.network === p.network) &&
    (!r.category || r.category === p.category) &&
    (!r.ids || r.ids.includes(p.id))
  );
}
function controlling(rules, p, channel) {
  return rules
    .filter((r) => r.channel === channel && match(r, p))
    .sort((a, b) => order.indexOf(a.scope) - order.indexOf(b.scope) || Number(b.seq) - Number(a.seq))[0];
}
module.exports = { check, int, formula, calculate, order, match, controlling };
