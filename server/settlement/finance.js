'use strict';
// The checkout routing table is pinned at boot. Financial permission is NEVER cached:
// hold a shared row lock from preflight to debit commit, and again through settlement.
const { randomUUID } = require('node:crypto');
const p = require('./providers');
const ownership = require('./ownership');
const key = 'settings:finance:v1';
const ids = ['247', 'fast', 'vtu'];
const labels = {
  budget: 'Budget Data · web + API',
  'api-airtime': 'API airtime',
  'web-airtime': 'Web airtime',
  'api-data': 'API standard data',
  'web-tv': 'Web TV',
  'api-cable': 'API cable',
  'api-betting': 'API betting',
};
const routesFor = (id) => [
  ...(['247', 'fast'].includes(id) ? ['budget'] : []),
  ...Object.keys(require('./services').routes).filter((k) =>
    require('./services').routes[k].includes(id),
  ),
];
const catalogue = () => ids.flatMap((id) => routesFor(id).map((profile) => id + ':' + profile));
const server = () => ['observe', 'pilot'].includes(process.env.IA_SETTLEMENT);
const blank = () => ({ rev: 'new', routes: [], settle: false, accounts: {}, grants: {} });
let bootRoutes = [];
const pinned = () => bootRoutes.length > 0;
const owns = (id, profile) => bootRoutes.includes(id + ':' + profile);
const validList = (a, list) =>
  Array.isArray(a) &&
  a.length <= list.length &&
  new Set(a).size === a.length &&
  a.every((v) => list.includes(v));
const unique = (a) => [...new Set(a.map((x) => x.split(':')[0]))];
function decode(row) {
  if (!row) return blank();
  const v = JSON.parse(row.last_result);
  if (
    !v ||
    !/^[a-f0-9-]{36}$/.test(v.rev) ||
    typeof v.settle !== 'boolean' ||
    !validList(v.routes, catalogue()) ||
    !v.routes.length ||
    !validList(Object.keys(v.grants), unique(v.routes)) ||
    !unique(v.routes).every((id) => /^[a-f0-9]{64}$/.test(v.accounts[id])) ||
    !Object.values(v.grants).every((t) => /^[a-f0-9-]{36}$/.test(t)) ||
    (!v.settle && Object.keys(v.grants).length)
  )
    throw Error('Invalid settlement policy');
  return v;
}
async function read(c, lock = '') {
  const { rows } = await c.query('select last_result from ia_settle.controls where name=$1 ' + lock, [
    key,
  ]);
  return decode(rows[0]);
}
async function boot(c, verified) {
  const v = await read(c);
  if (v.routes.length && (!verified || server())) throw Error('Conflicting checkout ownership');
  bootRoutes = v.routes;
}
async function ready(c) {
  const ok = (await ownership.verify(c)) && (await ownership.signature(c)) !== 'none';
  const { rows } = await c.query(
    `select name,enabled,heartbeat>now()-interval '2 minutes' fresh from ia_settle.controls where name=any($1::text[])`,
    [ids],
  );
  return {
    ok,
    workers: ids.map((id) => {
      const row = rows.find((r) => r.name === id);
      return {
        id,
        label: p.registry[id].label,
        issue: !p.account(id)
          ? 'Merchant credentials unavailable'
          : !row?.enabled
            ? 'Enable in Providers'
            : !row.fresh
              ? 'Waiting for worker heartbeat'
              : '',
        services: routesFor(id).map((profile) => ({ code: id + ':' + profile, label: labels[profile] })),
      };
    }),
  };
}
async function describe(c, active) {
  const v = await read(c),
    { ok, workers } = await ready(c);
  const pending = v.routes.some((x) => !bootRoutes.includes(x));
  for (const w of workers) {
    if (v.accounts[w.id] && v.accounts[w.id] !== p.account(w.id))
      w.issue = 'Merchant account changed. Reconcile before continuing.';
    w.approved = Boolean(v.grants[w.id]);
    w.live = w.approved && ok && !w.issue && v.settle && bootRoutes.some((x) => x.startsWith(w.id + ':'));
  }
  return {
    rev: v.rev,
    routes: v.routes,
    settle: v.settle,
    pending,
    workers,
    reviewed: ok,
    blocked: server()
      ? 'This installation uses server-managed settings. The dashboard cannot override them.'
      : !active
        ? 'Enable verification and restart the backend first.'
        : !ok
          ? 'Transaction triggers differ from the reviewed version. Ask your database reviewer before enabling money movement.'
          : pending
            ? 'Restart every backend instance to load the saved routes. Stop older workers first.'
            : '',
  };
}
async function persist(c, v, audit, actor, action) {
  v.rev = randomUUID();
  await c.query(
    `insert into ia_settle.controls(name,enabled,last_result) values($1,false,$2) on conflict(name) do update set last_result=excluded.last_result`,
    [key, JSON.stringify(v)],
  );
  await audit(
    c,
    null,
    action,
    { settlement: v.settle, routes: v.routes, refunds: Object.keys(v.grants), revision: v.rev },
    actor,
  );
}
async function change(c, body, check, audit, actor) {
  const settings = require('./settings');
  await settings.lock(c);
  check(
    !server() && settings.enabled(),
    'Enable dashboard verification first. Server-managed settings cannot be overridden.',
  );
  const old = await read(c, 'for update');
  check(body && body.rev === old.rev, 'Settings changed. Refresh and try again.');
  if (body.action === 'stop-refunds' || body.action === 'stop-settlement') {
    check(Object.keys(body).length === 2 && old.routes.length);
    if (body.action === 'stop-settlement') old.settle = false;
    old.grants = {};
    await persist(c, old, audit, actor, body.action);
    return { success: true };
  }
  const { routes, refunds, action, confirm, isolated, singleWriter, reviewed } = body;
  check(
    action === 'save' &&
      Object.keys(body).length === 8 &&
      validList(routes, catalogue()) &&
      routes.length > 0 &&
      validList(refunds, unique(routes)),
    'Select supported services and their providers only.',
  );
  check(
    confirm === (refunds.length ? 'ENABLE REFUNDS' : 'ENABLE SETTLEMENT') &&
      isolated === true &&
      singleWriter === true &&
      reviewed === true,
    'Complete all safety confirmations.',
  );
  check(
    old.routes.every((x) => routes.includes(x)),
    'Existing managed services must keep their settlement owner.',
  );
  const info = await describe(c, true);
  check(!info.blocked, info.blocked);
  if (!old.routes.length) {
    const open = await c.query(
      `select 1 from ia_settle.jobs where bound is not null and state not in ('complete','refunded') limit 1`,
    );
    check(!open.rowCount, 'Resolve existing managed orders first.');
  }
  const v = { routes: [...routes].sort(), settle: true, accounts: {}, grants: {} };
  for (const id of unique(routes)) {
    const worker = info.workers.find((w) => w.id === id);
    check(!worker.issue, worker.label + ': ' + worker.issue);
    v.accounts[id] = p.account(id);
    if (refunds.includes(id)) v.grants[id] = old.grants[id] || randomUUID();
  }
  await persist(c, v, audit, actor, 'finance_settings_saved');
  return { success: true, restart: v.routes.some((x) => !bootRoutes.includes(x)) };
}
// Provider pauses revoke its grant. Enabling a worker never grants financial permission.
async function revoke(c, id, audit, actor) {
  if (server()) return;
  const v = await read(c, 'for update');
  if ((id && !v.grants[id]) || !Object.keys(v.grants).length) return;
  if (id) delete v.grants[id];
  else v.grants = {};
  await persist(c, v, audit, actor, 'refund_permission_revoked');
}
async function authorize(c, id, bound) {
  if (!pinned()) return;
  const v = await read(c, 'for share');
  if (
    !v.settle ||
    !owns(id, bound.profile) ||
    !v.routes.includes(id + ':' + bound.profile) ||
    !bound.account ||
    v.accounts[id] !== bound.account
  )
    throw Error('Settlement paused or account changed');
  bound.dashboard = true;
  if (v.grants[id]) bound.refundGrant = v.grants[id];
}
async function permissions(c, j) {
  if (!pinned() && !j.bound.dashboard)
    return { settle: true, refund: require('./policy').refunds(j.provider) };
  const v = await read(c, 'for share');
  const settle = !!(
    j.bound.dashboard &&
    v.settle &&
    owns(j.provider, j.bound.profile) &&
    v.routes.includes(j.provider + ':' + j.bound.profile) &&
    v.accounts[j.provider] === j.bound.account
  );
  return {
    settle,
    refund: !!(settle && j.bound.refundGrant && v.grants[j.provider] === j.bound.refundGrant),
  };
}
module.exports = { key, boot, pinned, owns, describe, change, revoke, authorize, permissions };
