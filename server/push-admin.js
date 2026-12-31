'use strict';
const router = require('express').Router(),
  { createHash, randomUUID } = require('node:crypto');
const {
  D,
  J,
  C,
  S,
  T,
  pool,
  one,
  tx,
  wrap,
  need,
  ready,
  configured,
  drain,
  transmit,
  reason,
} = require('./push-core');
const get = (path, f) => router.get(path, wrap('admin', f)),
  post = (path, f) => router.post(path, wrap('admin', f));
const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
function message(b) {
  const title = String(b.title || '').trim(),
    body = String(b.body || '').trim(),
    url = String(b.url || '/dashboard');
  need(
    title.length && title.length <= 70 && body.length && body.length <= 240,
    'Add a title (1–70) and message (1–240).',
  );
  need(
    [
      '/dashboard',
      '/dashboard#notifications',
      '/fund',
      '/transactions',
      '/data',
      '/airtime',
      '/support',
      '/profile',
      '/refer',
    ].includes(url),
    'Choose a destination.',
  );
  return { title, body, url };
}
const uuid = (id) =>
  need(
    typeof id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id),
    'Invalid selection.',
  );
get('/dashboard', async () => {
  const counts = await one(`SELECT count(*)::int devices,count(distinct uid)::int customers FROM ${D}`);
  const settings = await one(`SELECT *, heartbeat>now()-interval '2 minutes' AS online FROM ${S}`);
  need(settings, 'Check the private database role.', 503);
  const metrics = await one(
    `SELECT count(*) FILTER(WHERE shown IS NOT NULL)::int shown,count(*) FILTER(WHERE opened IS NOT NULL)::int opened,count(*) FILTER(WHERE state IN ('expired','failed','unknown'))::int failed FROM ${J} WHERE started>=now()-interval '24 hours'`,
  );
  const { rows: campaigns } = await pool.query(
    `WITH recent AS (SELECT * FROM ${C} ORDER BY created_at DESC LIMIT 100) SELECT c.*,a.* FROM recent c CROSS JOIN LATERAL (SELECT count(*)::int AS total,count(*) FILTER(WHERE state='waiting')::int waiting,count(*) FILTER(WHERE state='sending')::int sending,count(*) FILTER(WHERE state='accepted')::int accepted,count(*) FILTER(WHERE shown IS NOT NULL)::int shown,count(*) FILTER(WHERE opened IS NOT NULL)::int opened,count(*) FILTER(WHERE state IN ('failed','expired','unknown'))::int failed,count(*) FILTER(WHERE state='cancelled')::int stopped,string_agg(distinct reason,' · ') AS issues FROM ${J} WHERE campaign=c.id) a ORDER BY c.created_at DESC`,
  );
  const { rows: templates } = await pool.query(`SELECT * FROM ${T} ORDER BY created_at DESC LIMIT 100`);
  const { rows: platforms } = await pool.query(
    `SELECT platform,count(*)::int AS total FROM ${D} GROUP BY platform ORDER BY total DESC`,
  );
  return { ready, settings, counts, metrics, campaigns, templates, platforms };
});
get('/users', async (_, r) => {
  const term = String(r.query.q || '')
    .trim()
    .slice(0, 80);
  const { rows } = await pool.query(
    `SELECT u.uid::text AS uid,u.full_name,u.email,count(*)::int AS devices FROM public.users u JOIN ${D} d ON u.uid::text=d.uid WHERE u.uid::text ILIKE $1 OR u.email ILIKE $1 OR u.full_name ILIKE $1 GROUP BY u.uid,u.full_name,u.email ORDER BY max(d.seen) DESC LIMIT 40`,
    ['%' + term + '%'],
  );
  return { users: rows };
});
async function plan(b, c) {
  configured();
  const m = message(b);
  const audience = b.audience;
  need(
    ['Everyone', 'Selected', 'Android', 'iOS', 'Desktop', 'PWA'].includes(audience),
    'Select an audience.',
  );
  let ids = [];
  if (audience === 'Selected') {
    need(
      Array.isArray(b.ids) && b.ids.length > 0 && b.ids.length <= 200,
      'Select at least one customer.',
    );
    ids = [...new Set(b.ids.map(String))].sort();
  }
  const due = b.due ? new Date(b.due) : null;
  if (due)
    need(
      due.getTime() > Date.now() && due.getTime() < Date.now() + 90 * 86400000,
      'Schedule within the next 90 days.',
    );
  const { rows } = await c.query(
    `SELECT d.id,d.uid FROM ${D} d JOIN public.users u ON u.uid::text=d.uid WHERE $1='Everyone' OR ($1='Selected' AND d.uid=ANY($2::text[])) OR d.platform=$1 ORDER BY d.id`,
    [audience, ids],
  );
  need(rows.length, 'No registered devices in this audience.');
  return { m, audience, due, rows, token: digest([m, audience, due, rows]) };
}
post('/review', async (b) => {
  const p = await plan(b, pool);
  return {
    token: p.token,
    id: randomUUID(),
    devices: p.rows.length,
    customers: new Set(p.rows.map((x) => x.uid)).size,
  };
});
post('/send', async (b, r) => {
  uuid(b.id);
  await tx(async (c) => {
    const p = await plan(b, c);
    need(p.token === b.token, 'Audience or message changed. Review again.', 409);
    const saved = await one(
      `INSERT INTO ${C}(id,title,body,url,audience,actor,due) VALUES($1,$2,$3,$4,$5,$6,coalesce($7,now())) ON CONFLICT DO NOTHING RETURNING id`,
      [b.id, p.m.title, p.m.body, p.m.url, p.audience, String(r.session.admin.email || 'admin'), p.due],
      c,
    );
    need(saved, 'Already submitted. Check history.', 409);
    await c.query(
      `INSERT INTO ${J}(campaign,device,uid,origin,due) SELECT $1::uuid,x.id,x.uid,$2,coalesce($3,now()) FROM jsonb_to_recordset($4::jsonb) AS x(id uuid,uid text)`,
      [b.id, 'campaign:' + b.id, p.due, JSON.stringify(p.rows)],
    );
  });
  if (!b.due) void drain();
  return { queued: true };
});
post('/cancel', async (b) => {
  uuid(b.id);
  await tx(async (c) => {
    const p = await c.query(
      `UPDATE ${J} SET state='cancelled',reason='Stopped by admin' WHERE campaign=$1 AND state='waiting'`,
      [b.id],
    );
    need(p.rowCount, 'No waiting messages remain.');
    await c.query(`UPDATE ${C} SET cancelled=true WHERE id=$1`, [b.id]);
  });
  return {};
});
post('/template', async (b) => {
  const m = message(b);
  await pool.query(`INSERT INTO ${T}(title,body,url) VALUES($1,$2,$3)`, [m.title, m.body, m.url]);
  return {};
});
post('/remove-template', async (b) => {
  uuid(b.id);
  await pool.query(`DELETE FROM ${T} WHERE id=$1`, [b.id]);
  return {};
});
post('/inbox', async (b) => {
  need(typeof b.active === 'boolean', 'Invalid switch.');
  await tx(async (c) => {
    if (b.active)
      await c.query('SELECT uid,id,read_at,created_at,expires_at FROM public.notifications LIMIT 0');
    await c.query(
      `UPDATE ${S} SET inbox_since=CASE WHEN $1 THEN now() ELSE NULL END,inbox_error=false`,
      [b.active],
    );
    if (!b.active)
      await c.query(`UPDATE ${J} SET state='cancelled' WHERE state='waiting' AND origin LIKE 'inbox:%'`);
  });
  return {};
});
post('/test', async (b, r) => {
  configured();
  const m = message(b);
  need(
    !r.session.pushTrial || Date.now() - r.session.pushTrial > 10000,
    'Wait ten seconds between tests.',
    429,
  );
  r.session.pushTrial = Date.now();
  try {
    await transmit(b.subscription, m);
  } catch (e) {
    if (e.safe) throw e;
    need(false, reason(e) + '. Check site permissions and the signing keys.', 502);
  }
  return { accepted: true };
});
module.exports = router;
