'use strict';
const { isDeepStrictEqual } = require('node:util');
const crypto = require('node:crypto');
const providers = ['VTU 2', 'VTU 3', 'VTU 4'],
  nets = { 1: 'MTN', 2: 'Glo', 3: '9mobile', 4: 'Airtel' },
  tiers = ['user_price', 'api_user_price', 'vtu_owner_price'];
const fail = (msg, status = 400) => {
  throw Object.assign(new Error(msg), { safe: status });
};
const need = (x, msg, status) => {
  if (!x) fail(msg, status);
};
const tidy = (v, n = 100, optional = false, label = 'Value') => {
  need(v == null || ['number', 'string'].includes(typeof v), `${label}: expected text.`);
  const s = String(v ?? '').trim();
  need(optional || s, `${label} is required.`);
  need(s.length <= n, `${label}: ${s.length} characters entered. Use at most ${n}.`);
  need(!/[\x00-\x1f\x7f]/.test(s), `${label}: remove line breaks and control characters.`);
  return s;
};
function checked(label, fn) {
  try {
    return fn();
  } catch (e) {
    if (e.safe) fail(`${label}: ${e.message}`, e.safe);
    throw e;
  }
}
const labels = { user_price: 'User', api_user_price: 'API', vtu_owner_price: 'VTU owner' };
const key = (p) => [p.provider, p.network_id, String(p.data_plan).trim()].join('|');
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
function minor(v) {
  const s = String(v ?? '').trim();
  need(/^\d{1,9}(?:\.\d{1,2}0*)?$/.test(s), 'Use a positive amount with at most two decimal places.');
  return Math.round(Number(s) * 100);
}
function amount(v) {
  const k = minor(v);
  need(k > 0 && k <= 20000000, 'Amount must be between ₦0.01 and ₦200,000.');
  return k / 100;
}
function method(spec, p) {
  need(spec && typeof spec === 'object', 'Choose a price method.');
  const m = spec.mode,
    v = minor(spec.value);
  let k;
  if (m === 'fixed') k = v;
  else if (m === 'discount') {
    need(p.telecom_price && v < 10000, 'Discount needs a telecom price and a rate below 100%.');
    k = Math.round((minor(p.telecom_price) * (10000 - v)) / 10000);
  } else if (m === 'markup') {
    need(v <= 100000, 'Markup must not exceed 1,000%.');
    k = Math.round((minor(p.provider_price) * (10000 + v)) / 10000);
  } else if (m === 'add') k = minor(p.provider_price) + v;
  else fail('Unknown price method.');
  return { price: amount(k / 100), spec: { mode: m, value: v / 100 } };
}
function code(p, id) {
  const s = tidy(id, 60, false, 'Vend code');
  need(
    p === 'VTU 3' ? /^[a-zA-Z0-9._-]+$/.test(s) : /^[1-9]\d{0,14}$/.test(s),
    'Invalid provider plan ID. 247API and RBS require a positive numeric code.',
  );
  return s;
}
function identity(p) {
  need(
    providers.includes(p.provider) && Object.hasOwn(nets, p.network_id),
    'Choose a supported provider and network.',
  );
  return {
    provider: p.provider,
    network_id: Number(p.network_id),
    network_name: nets[p.network_id],
    data_plan: code(p.provider, p.data_plan),
  };
}
function attributes(p) {
  return {
    name: tidy(p.name, 300, false, 'Plan name'),
    data_type: tidy(p.data_type, 120, false, 'Category / type'),
    volume: tidy(p.volume, 200, true, 'Bundle size'),
    validity: tidy(p.validity, 120, false, 'Validity'),
    telecom_price:
      p.telecom_price == null || p.telecom_price === '' || /^0+(\.0+)?$/.test(String(p.telecom_price))
        ? null
        : checked('Telecom list', () => amount(p.telecom_price)),
    provider_price: checked('Provider cost', () => amount(p.provider_price)),
  };
}
const baseMethods = (p) =>
  Object.fromEntries(tiers.map((t) => [t, p.methods?.[t] || { mode: 'fixed', value: p[t] }]));
function priced(p, methods) {
  const specs = {};
  for (const t of tiers) {
    const r = checked(labels[t], () => method(methods[t], p));
    p[t] = r.price;
    specs[t] = r.spec;
  }
  p.methods = specs;
  return p;
}
function validate(p) {
  if (!p.active) return;
  identity(p);
  need(p.provider_price > 0, `${p.name}: enter the provider cost first.`);
  for (const t of tiers) {
    need(p[t] > 0 && p[t] <= 200000, `${p.name}: check the ${labels[t]} selling price.`);
    const diff = minor(p.provider_price) - minor(p[t]);
    need(
      diff <= 0,
      `${p.name}: ${labels[t]} would lose ₦${(diff / 100).toFixed(2)} per sale. Raise the price or disable this plan.`,
    );
  }
  need(!/^inactive$/i.test(p.provider_status), `${p.name}: provider marked this plan inactive.`);
}
function compare(feed, rows, shared = false) {
  const taken = new Set(shared ? rows.map((x) => x.network_id + '|' + x.data_plan) : []);
  const index = new Map();
  for (const p of rows) {
    const k = key(p);
    index.set(k, index.has(k) ? false : p);
  }
  return feed.map((x) => {
    const old = index.get(key(x));
    const state =
      old === false
        ? 'Duplicate'
        : !old
          ? taken.has(x.network_id + '|' + x.data_plan)
            ? 'Code conflict'
            : x.provider_status === 'Inactive'
              ? 'Inactive'
              : 'New'
          : old.locked
            ? 'Locked'
            : x.provider_status === 'Inactive'
              ? 'Inactive'
              : Number(old.provider_price) !== x.provider_price ||
                  (x.telecom_price != null && Number(old.telecom_price) !== x.telecom_price)
                ? 'Price change'
                : old.provider_status === 'Inactive'
                  ? 'Available'
                  : ['volume', 'validity', 'data_type'].some((k) => x[k] !== old[k])
                    ? 'Details'
                    : 'Unchanged';
    return { key: key(x), state, offer: x, previous: old?.id || null };
  });
}
function synced(item, prev, rule) {
  const offer = item.offer;
  need(
    !['Duplicate', 'Locked', 'Code conflict'].includes(item.state),
    'Resolve duplicates or unlock the plan before syncing.',
  );
  need(offer.provider_status !== 'Inactive' || prev, 'Cannot add a withdrawn plan.');
  if (!prev) {
    const n = {
      ...identity(offer),
      ...attributes(offer),
      provider_status: offer.provider_status,
      active: false,
      locked: false,
    };
    return priced(
      n,
      rule || Object.fromEntries(tiers.map((t) => [t, { mode: 'fixed', value: offer.provider_price }])),
    );
  }
  const p = {
    ...prev,
    provider_status: offer.provider_status,
    provider_price: offer.provider_price,
    telecom_price: offer.telecom_price ?? prev.telecom_price,
  };
  if (offer.provider_status === 'Inactive') p.active = false;
  if (rule) return priced(p, rule);
  for (const t of tiers) if (prev.methods?.[t]) p[t] = method(prev.methods[t], p).price;
  return p;
}
function preview(rows, op, extra = {}) {
  need(op && typeof op === 'object', 'Select an operation.');
  const byId = new Map(rows.map((p) => [p.id, p])),
    changes = [];
  function stage(old, p, restore = false) {
    if (!restore) {
      if (!old) {
        need(
          !extra.shared ||
            !rows.some((x) => x.network_id === p.network_id && x.data_plan === p.data_plan),
          `${p.network_name} code ${p.data_plan} is already used. Your database currently requires a unique code per network.`,
        );
        p.active = false;
        p.methods = { ...p.methods, _draft: true };
      } else if (old.methods?._draft) {
        if (op.type === 'toggle' && op.value === true) {
          p.methods = { ...p.methods };
          delete p.methods._draft;
        } else {
          p.active = false;
          p.methods = { ...p.methods, _draft: true };
        }
      }
    }
    if (old && isDeepStrictEqual(old, p)) return;
    if (!restore && !['lock', 'category'].includes(op.type)) validate(p);
    if (!old || key(old) !== key(p) || (!old.active && p.active)) {
      need(
        !rows.some((x) => x.id !== p.id && key(x) === key(p)) &&
          !changes.some((x) => key(x.after) === key(p)),
        `Duplicate plan: ${key(p)}`,
      );
    }
    changes.push({ before: old || null, after: p });
  }
  if (op.type === 'edit') {
    const q = op.plan;
    need(q && typeof q.active === 'boolean' && typeof q.locked === 'boolean', 'Invalid plan.');
    const old = q.id ? byId.get(String(q.id)) : null;
    if (q.id) need(old, 'Plan no longer available.', 409);
    const p = {
      ...old,
      ...identity(q),
      ...attributes(q),
      active: q.active,
      locked: q.locked,
      provider_status: old?.provider_status || 'Active',
    };
    if (old && key(old) !== key(p))
      fail(
        'The provider, network and vend code identify a purchase. Duplicate this plan with the new code, then disable the old one.',
      );
    stage(old, priced(p, q.methods || {}));
  } else if (['bulk', 'toggle', 'lock', 'category'].includes(op.type)) {
    need(Array.isArray(op.ids) && op.ids.length && op.ids.length <= 1000, 'Select 1–1,000 plans.');
    for (const id of new Set(op.ids)) {
      const old = byId.get(String(id));
      need(old, 'Plan changed. Reload.', 409);
      let p = { ...old };
      if (op.type === 'category') p.data_type = tidy(op.category, 120, false, 'Category');
      else if (op.type === 'bulk') {
        need(op.methods && tiers.some((t) => op.methods[t]), 'Choose a tier.');
        const methods = { ...old.methods };
        for (const t of tiers)
          if (op.methods[t]) {
            const r = checked(`${p.name} · ${labels[t]}`, () => method(op.methods[t], p));
            p[t] = r.price;
            methods[t] = r.spec;
          }
        p.methods = methods;
      } else {
        need(typeof op.value === 'boolean', 'Invalid switch.');
        p[op.type === 'lock' ? 'locked' : 'active'] = op.value;
      }
      stage(old, p);
    }
  } else if (op.type === 'sync') {
    need(
      Array.isArray(op.keys) && op.keys.length > 0 && op.keys.length <= 1000,
      'Select 1–1,000 offers.',
    );
    const offers = new Map(compare(extra.feed, rows, extra.shared).map((m) => [m.key, m]));
    for (const k of new Set(op.keys)) {
      const m = offers.get(k);
      need(m, 'Offer changed. Refresh.', 409);
      const old = byId.get(m.previous);
      let p = synced(m, old, op.methods);
      if (op.pause && p.active && tiers.some((t) => !(p[t] >= p.provider_price))) p.active = false;
      if (op.details && old) {
        for (const col of ['name', 'volume', 'validity', 'data_type']) p[col] = m.offer[col];
      }
      stage(old, p);
    }
  } else if (op.type === 'restore') {
    const prior = new Map(extra.snapshot.map((p) => [p.id, p]));
    for (const id of prior.keys())
      need(byId.has(id), 'Restore halted: a historical ID is missing. No IDs will be recreated.');
    for (const old of rows) {
      const p = prior.get(old.id);
      if (p) need(key(p) === key(old), 'Plan identity changed. Restore halted.');
      stage(old, p || { ...old, active: false }, true);
    }
  } else fail('Unknown operation.');
  need(changes.length, 'No changes to apply.');
  return changes;
}
module.exports = {
  providers,
  nets,
  tiers,
  need,
  fail,
  tidy,
  key,
  sha,
  amount,
  identity,
  attributes,
  method,
  baseMethods,
  compare,
  preview,
};
