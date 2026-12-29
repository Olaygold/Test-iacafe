'use strict';
const { rows, one, config, gate, wrap, web, login, check, uuid, atomic } = require('./core'),
  automation = require('./automation'),
  identity = require('./identity'),
  kyc = require('./kyc');
async function context(pool, req) {
  const uid = req.session.user?.uid,
    x = await config(pool, uid),
    developer = !!(
      uid &&
      (await one(
        pool,
        'select id from user_api_keys where uid=$1 and active and revoked_at is null limit 1',
        uid,
      ))
    );
  const links = x.features.includes('community')
    ? await rows(
        pool,
        `select label,description,icon,url from cafe_ops.hub_links where enabled and (audience='public' or (audience='customers' and $1) or (audience='developers' and $2)) order by position,label`,
        !!uid,
        developer,
      )
    : [];
  const inbox =
    uid && x.features.includes('notices')
      ? await rows(
          pool,
          `select c.id,c.title,c.body,c.kind,c.priority,c.frequency,c.starts,c.action,c.url,c.image,i.seen,i.ack from cafe_ops.hub_inbox i join cafe_ops.hub_campaigns c on c.id=i.campaign where i.uid=$1 and c.active and now() between c.starts and c.expires order by (i.ack is null) desc,c.priority desc,c.starts desc limit 100`,
          uid,
        )
      : [];
  return {
    links,
    inbox,
    channels: x.channels,
    signed: !!uid,
    lang: x.lang,
    languages: x.languages,
    features: x.features,
    limit: x.batchLimit,
    ready: identity.ready(),
    linked: uid
      ? (await rows(pool, 'select provider from cafe_ops.hub_identities where uid=$1', uid)).map(
          (i) => i.provider,
        )
      : [],
    verified: req.session.hubVerified?.until > Date.now() ? { ...req.session.hubVerified } : undefined,
  };
}
function router(pool, io) {
  const r = require('express').Router();
  r.use(web);
  r.get(
    '/context',
    wrap(async (req) => {
      const c = await context(pool, req);
      if (c.verified) delete c.verified.subject;
      return c;
    }),
  );
  r.post(
    '/language',
    login,
    wrap(async (req) => {
      const x = await config(pool, req.session.user.uid);
      check(x.languages.includes(req.body.lang));
      await pool.query(
        'insert into cafe_ops.hub_people(uid,lang) values($1,$2) on conflict(uid) do update set lang=$2',
        [req.session.user.uid, req.body.lang],
      );
    }),
  );
  r.post(
    '/message/:id',
    login,
    wrap(async (req) => {
      const uid = req.session.user.uid;
      gate(await config(pool, uid), 'notices');
      check(
        (
          await pool.query(
            `update cafe_ops.hub_inbox i set seen=now(),ack=case when $3 then now() else ack end from cafe_ops.hub_campaigns c where i.campaign=c.id and c.active and now() between c.starts and c.expires and i.uid=$1 and c.id=$2`,
            [uid, uuid(req.params.id), req.body.ack === true],
          )
        ).rowCount === 1,
        'Notice unavailable.',
        404,
      );
    }),
  );
  require('./channels').mount(r, pool);
  identity.mount(r, pool, io?.identity);
  kyc.mount(r, pool, io?.kyc);
  automation.mount(r, pool, login);
  return r;
}
async function mail(pool) {
  if (process.env.EMAIL_MODE !== 'live') return;
  const item = await atomic(pool, async (c) => {
    const x = await config(c);
    if (!['mail', 'notices'].every((k) => x.features.includes(k))) return;
    const r = await one(
      c,
      `select i.uid,i.campaign,u.email,c.title,c.body from cafe_ops.hub_inbox i join cafe_ops.hub_campaigns c on i.campaign=c.id join users u on u.uid=i.uid left join cafe_ops.hub_people p on p.uid=i.uid where u.is_locked is not true and i.mailed='queued' and c.active and c.mail and now() between c.starts and c.expires and 'mail'=any(p.channels) and not coalesce(p.blocked&&array['mail','notices'],false) and not exists(select from cafe_ops.hub_groups g where g.name=p.group_name and g.blocked&&array['mail','notices']) order by c.priority desc limit 1 for update of i skip locked`,
    );
    if (r)
      await c.query("update cafe_ops.hub_inbox set mailed='sending' where uid=$1 and campaign=$2", [
        r.uid,
        r.campaign,
      ]);
    return r;
  });
  if (!item) return;
  let state = 'unconfirmed';
  try {
    await require('../../email/email').sendEmail(
      {
        category: 'campaign',
        to: item.email,
        subject: item.title,
        html:
          '<p>' + item.body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</p>',
      },
      { pool },
    );
    state = 'accepted';
  } catch {}
  await pool.query('update cafe_ops.hub_inbox set mailed=$1 where uid=$2 and campaign=$3', [
    state,
    item.uid,
    item.campaign,
  ]);
}
function start(pool) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await pool.query("delete from cafe_ops.hub_challenges where created<now()-interval '1 day'");
      await pool.query(
        `update cafe_ops.hub_kyc set ref_enc=null where ref_enc is not null and updated<now()-make_interval(days=>(select (config->>'retention')::int from cafe_ops.hub_control))`,
      );
      if (process.env.CHECKOUT_ENABLED === 'true' && process.env.FULFILL_UPSTREAM === 'true')
        await automation.tick(pool);
      await mail(pool);
      for (const type of ['push', 'sms']) await require('./channels').next(pool, type);
    } catch (e) {
      console.warn('Hub job deferred', e.code || e.name);
    } finally {
      busy = false;
    }
  }, 5000).unref();
}
module.exports = { router, start };
