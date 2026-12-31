'use strict';
const router = require('express').Router(),
  { pool, tx, one, need, wrap, same, defs, book, rateSet, digest, B, A, O } = require('./rate-book'),
  exam = require('./exam-provider');
router.use((req, res, next) => {
  if (req.session?.admin?.role !== 'admin') return res.status(403).json({ msg: 'Admin required.' });
  if (req.method !== 'GET') {
    try {
      same(req);
      need(req.get('X-IA-Rates') === '1', 'Refresh first.');
    } catch {
      return res.status(403).json({ msg: 'Reload the admin page.' });
    }
  }
  next();
});
router.get(
  '/',
  wrap(async () => {
    const s = await book();
    const { rows: history } = await pool.query(
      `SELECT id::text,label,actor,created_at FROM ${A} ORDER BY id DESC LIMIT 50`,
    );
    const { rows: issues } = await pool.query(
      `SELECT ref,client_ref,channel,product,qty,unit,created_at,reason,provider_ref,state FROM ${O} WHERE state IN ('review','processing') ORDER BY created_at DESC LIMIT 100`,
    );
    return { ...s, defs, history, issues, config: exam.configured(), fresh: !!exam.fresh(s) };
  }),
);
router.post(
  '/fetch',
  wrap(async (req) => {
    const offers = await exam.fetchOffers();
    const r = await one(
      pool,
      `UPDATE ${B} SET revision=revision+1,offers=$1,fetched=now() WHERE singleton AND revision=$2 RETURNING revision`,
      [JSON.stringify(offers), req.body.revision],
    );
    need(r, 'Rates have changed. Refresh.', 409);
    return { count: offers.length };
  }),
);
const unit = (method, cost, label) => {
  const v = String(method?.value ?? '');
  need(/^\d{1,7}(\.\d{1,2})?$/.test(v), label + ': enter a non-negative value with up to two decimals.');
  const n = Number(v);
  const out =
    method.mode === 'fixed'
      ? Math.round(n * 100)
      : method.mode === 'add'
        ? Math.round(cost * 100) + Math.round(n * 100)
        : method.mode === 'markup'
          ? Math.round((Math.round(cost * 100) * (10000 + Math.round(n * 100))) / 10000)
          : 0;
  need(
    out >= Math.round(cost * 100) && out <= 100000000,
    label + ': price must cover cost and not exceed ₦1,000,000.',
  );
  return out / 100;
};
async function evaluate(c, b, actor) {
  const s = await book(c, actor ? 'FOR UPDATE' : '');
  need(s.revision === b.revision, 'Rates changed. Reload before editing.', 409);
  let rates = { ...s.rates },
    products = [...s.exam],
    label,
    summary = [];
  if (b.action === 'rate') {
    const d = defs.find((x) => x.k === b.key);
    need(d, 'Unknown service.');
    label = d.label;
    for (const side of ['web', 'api'])
      if (d[side] !== null) {
        const k = side + '_' + d.k;
        need(b[side] != null, 'Rate missing.');
        rates = rateSet({ ...rates, [k]: b[side] });
        if (rates[k] !== s.rates[k])
          summary.push(`${side === 'web' ? 'Customer' : 'API'} · ${d.kind}: ${s.rates[k]} → ${rates[k]}`);
      }
    if (d.kind === 'Discount %') {
      const k = 'cost_' + d.k;
      const v = b.cost === '' ? null : (b.cost ?? s.rates[k]);
      rates = rateSet({ ...rates, [k]: v });
      if (rates[k] !== s.rates[k])
        summary.push(`Supplier cost per ₦1,000: ${s.rates[k] ?? 'not set'} → ${rates[k] ?? 'not set'}`);
      if (rates[k] != null && summary.length) {
        for (const side of ['web', 'api'])
          if (d[side] != null) {
            const profit = 1000 - 10 * rates[side + '_' + d.k] - rates[k];
            summary.push(
              `${side} · ${profit < 0 ? 'WARNING — below cost' : 'gross'} ₦${profit.toFixed(2)} per ₦1,000`,
            );
          }
      } else if (summary.length) summary.push('No supplier cost entered. Margin unknown.');
    }
  } else if (b.action === 'card') {
    const offer = s.offers.find((x) => x.id === b.id),
      old = products.find((x) => x.id === b.id);
    need(offer || old, 'Choose a product.');
    const name = offer?.name || old.name;
    label = name;
    let next;
    if (b.pause === true && old) {
      next = { ...old, active: false };
    } else {
      need(offer?.cost && exam.fresh(s), 'Fetch current costs first.');
      need(!b.active || offer.stock, 'Not in stock.');
      const web = unit(b.web, offer.cost, 'Customer'),
        api = unit(b.api, offer.cost, 'API');
      need(
        !b.active || Object.values(exam.configured()).every(Boolean),
        'Check EXAMPIN_TOKEN and EPINS_KEY first.',
      );
      next = {
        id: offer.id,
        name,
        cost: offer.cost,
        web,
        api,
        methods: {
          web: { mode: b.web.mode, value: +b.web.value },
          api: { mode: b.api.mode, value: +b.api.value },
        },
        active: b.active === true,
      };
    }
    products = products.filter((x) => x.id !== b.id);
    products.push(next);
    summary.push(
      `Supplier ₦${next.cost}`,
      `Customer: ${old ? '₦' + old.web : '—'} → ₦${next.web} · ₦${(next.web - next.cost).toFixed(2)} gross`,
      `API: ${old ? '₦' + old.api : '—'} → ₦${next.api} · ₦${(next.api - next.cost).toFixed(2)} gross`,
      next.active ? 'Enable website and API sales' : 'Keep off sale',
    );
  } else if (b.action === 'restore') {
    const old = await one(c, `SELECT rates,exam FROM ${A} WHERE id=$1`, [b.id]);
    need(old, 'No saved settings.');
    rates = rateSet(old.rates);
    products = old.exam;
    label = 'Restore #' + b.id;
    for (const k of new Set([...Object.keys(s.rates), ...Object.keys(rates)]))
      if (rates[k] !== s.rates[k]) summary.push(`${k}: ${s.rates[k]} → ${rates[k]}`);
    for (const id of new Set([...products, ...s.exam].map((x) => x.id))) {
      const x = products.find((p) => p.id === id),
        y = s.exam.find((p) => p.id === id);
      if (digest(x || null) !== digest(y || null))
        summary.push(
          `${x?.name || y.name}: ${x ? '₦' + x.web + ' / ₦' + x.api + ' · ' + (exam.available(s, x) ? 'Live' : 'Not on sale') : 'Remove listing'}`,
        );
    }
  } else need(false, 'Invalid operation.');
  need(summary.length, 'No changes.');
  const token = digest([s.revision, rates, products, label, summary]);
  if (!actor) return { summary, token, label };
  need(b.token === token, 'Review expired. Preview again.', 409);
  const snap = await one(c, `INSERT INTO ${A}(actor,label,rates,exam) VALUES($1,$2,$3,$4) RETURNING id`, [
    actor,
    'Before ' + label,
    JSON.stringify(s.rates),
    JSON.stringify(s.exam),
  ]);
  await c.query(`UPDATE ${B} SET rates=$1,exam=$2,revision=revision+1 WHERE singleton`, [
    JSON.stringify(rates),
    JSON.stringify(products),
  ]);
  return { snapshot: snap.id };
}
router.post(
  '/recover',
  wrap((req) => require('../routes/exampins').retryStorage(req.body.ref)),
);
router.post(
  '/review',
  wrap((req) => evaluate(pool, req.body)),
);
router.post(
  '/apply',
  wrap((req) => tx((c) => evaluate(c, req.body, req.session.admin.email || 'admin'))),
);
module.exports = router;
