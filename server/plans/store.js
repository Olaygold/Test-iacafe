'use strict';
const { providers } = require('./adapters'),
  { check } = require('./pricing'),
  { createHash } = require('node:crypto');
const rows = async (c, q, args = []) => (await c.query(q, args)).rows,
  one = async (...a) => (await rows(...a))[0];
const fingerprint = (provider, s) => {
  const key = providers.get(provider)?.key()?.trim();
  return key
    ? createHash('sha256')
        .update(JSON.stringify([provider, s.auth, s.path, key]))
        .digest('hex')
    : null;
};
const verified = (p) =>
  Boolean(!p.auth_hold && p.verified && p.verified === fingerprint(p.provider || p.id, p.settings));
const revision = async (c, lock = '') =>
  (await one(c, `select rev from cafe_ops.dp_control where singleton ${lock}`)).rev;
const bump = (c) => c.query('update cafe_ops.dp_control set rev=rev+1');
const event = (c, kind, actor, reason, provider = null, id = null, details = {}) =>
  c.query('insert into cafe_ops.dp_events(kind,actor,reason,provider,id,details) values($1,$2,$3,$4,$5,$6)', [
    kind,
    actor,
    reason,
    provider,
    id,
    details,
  ]);
const backup = (c, actor, reason) =>
  one(
    c,
    `insert into cafe_ops.dp_backups(actor,reason,rev,state) select $1,$2,rev,jsonb_build_object('plans',(select jsonb_agg(c order by id) from cafe_ops.dp_catalogue c),'routes',(select jsonb_agg(r order by id) from cafe_ops.dp_routes r),'sources',(select jsonb_agg(s order by sid) from cafe_ops.dp_sources s),'rules',(select jsonb_agg(r order by seq) from cafe_ops.dp_rules r),'gates',(select jsonb_agg(g order by provider,network,category) from cafe_ops.dp_gates g),'providers',(select jsonb_agg(jsonb_build_object('id',id,'settings',settings) order by id) from cafe_ops.dp_providers)) from cafe_ops.dp_control returning seq`,
    [actor, reason],
  );
function text(v, n = 140, min = 1) {
  check(
    typeof v === 'string' && v.trim().length >= min && v.length <= n && !/[\x00-\x08\x0b-\x1f]/.test(v),
    'Check required text and length.',
  );
  return v.trim();
}
function reason(s) {
  return text(s, 350, 5);
}
module.exports = { rows, one, revision, bump, event, backup, verified, fingerprint, text, reason };
