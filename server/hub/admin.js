'use strict';
const {
    features,
    languages,
    one,
    rows,
    check,
    number,
    text,
    uuid,
    audit,
    config,
    gate,
    wrap,
    web,
    id,
    atomic,
  } = require('./core'),
  kyc = require('./kyc');
const urls = (s, local = false) => {
  if (!s) return null;
  const raw = text(s, 500);
  if (local && /^\/(?![\/\\])/.test(raw) && !raw.includes('\\')) return raw;
  const u = new URL(raw);
  check(u.protocol === 'https:' && !u.username && !u.password, 'Use an HTTPS URL.');
  return u.href;
};
const subset = (arr, all) => {
  check(Array.isArray(arr) && arr.every((x) => all.includes(x)));
  return [...new Set(arr)];
};
const choice = (v, a) => {
  check(a.includes(v));
  return v;
};
module.exports = (pool) => {
  const r = require('express').Router();
  r.use(web, (req, res, next) => {
    const a = req.session?.admin;
    return a?.role === 'admin' &&
      a.email &&
      a.email === require('../../email/config').config().owner &&
      Date.now() - a.loginTime < 28800000
      ? next()
      : res.status(403).json({ message: 'Owner sign-in required.' });
  });
  r.get(
    '/',
    wrap(async () => ({
      settings: await config(pool),
      features,
      languages,
      groups: await rows(pool, 'select name,blocked from cafe_ops.hub_groups order by name'),
      auth: require('./identity').ready(),
      providers: { sandbox: kyc.ready('sandbox'), live: kyc.ready('live') },
      worker: process.env.HUB_WORKER_ENABLED === 'true',
      links: await rows(pool, 'select * from cafe_ops.hub_links order by position,label'),
      campaigns: await rows(
        pool,
        `select c.*,count(i.uid)::int recipients,count(i.seen)::int seen,count(i.ack)::int acknowledged,count(*) filter(where mailed='accepted')::int accepted,count(*) filter(where i.sms='accepted')::int sms_accepted,count(*) filter(where i.push='accepted')::int push_accepted from cafe_ops.hub_campaigns c left join cafe_ops.hub_inbox i on c.id=i.campaign group by c.id order by c.created desc limit 100`,
      ),
      kyc: await rows(
        pool,
        'select id,uid,mode,level,state,created,updated,cost,retry from cafe_ops.hub_kyc order by created desc limit 100',
      ),
      usage: await rows(
        pool,
        'select mode,state,count(*)::int n,sum(cost) estimate from cafe_ops.hub_kyc group by mode,state',
      ),
      queue: await rows(
        pool,
        `select b.kind,i.state,count(*)::int n from cafe_ops.hub_items i join cafe_ops.hub_batches b on b.id=i.batch group by b.kind,i.state`,
      ),
      pending: await rows(
        pool,
        `select b.kind,b.uid,i.reference,i.updated from cafe_ops.hub_items i join cafe_ops.hub_batches b on b.id=i.batch where i.state='pending_verification' order by i.updated limit 100`,
      ),
    })),
  );
  r.get(
    '/people',
    wrap(async (req) => {
      const q = text(req.query.q, 80, 2);
      return {
        people: await rows(
          pool,
          `select u.uid,u.full_name,coalesce(p.tier,0) tier,p.group_name,p.blocked from users u left join cafe_ops.hub_people p on p.uid=u.uid where u.uid=$1 or lower(u.email)=lower($1) or u.phone=$1 or strpos(lower(u.full_name),lower($1))>0 order by u.uid limit 20`,
          q,
        ),
      };
    }),
  );
  r.post(
    '/levels',
    wrap(async (req) => {
      const mode = choice(req.body.mode, ['sandbox', 'live']);
      await audit(pool, req.session.admin.email, 'test', mode, 'Check provider levels');
      return { levels: await kyc.levels(mode) };
    }),
  );
  r.post(
    '/:op',
    wrap((req) =>
      atomic(pool, async (c) => {
        const op = req.params.op,
          b = req.body,
          actor = req.session.admin.email,
          why = text(b.reason, 260, 5);
        let target = op,
          details = {},
          result = {};
        if (op === 'settings')
          await one(c, 'select revision from cafe_ops.hub_control where singleton for update');
        const x = await config(c, null, true);
        if (op === 'settings') {
          const next = {
            features: subset(b.features, features),
            languages: subset(b.languages, languages),
            batchLimit: number(b.batchLimit, 1, 500),
            dailyLimit: number(b.dailyLimit, 1, 5000),
            maxKobo: number(b.maxKobo, 5000, 100000000),
            level: text(b.level || '', 100, 0),
            kycMode: choice(b.kycMode, ['sandbox', 'live']),
            tier: number(b.tier, 0, 3),
            cost: number(b.cost),
            retention: number(b.retention, 1, 365),
          };
          check(next.languages.includes('en') && next.dailyLimit >= next.batchLimit);
          if (next.kycMode === 'live')
            check(kyc.ready('live') && b.authorized === true, 'Live authorization and credentials required.');
          check(
            (
              await c.query(
                'update cafe_ops.hub_control set revision=revision+1,config=$1 where revision=$2',
                [next, b.revision],
              )
            ).rowCount === 1,
            'Refresh settings.',
            409,
          );
          details = { before: x, after: next };
        } else if (op === 'group') {
          target = text(b.group, 50);
          details = { blocked: subset(b.blocked, features) };
          await c.query(
            'insert into cafe_ops.hub_groups(name,blocked) values($1,$2) on conflict(name) do update set blocked=excluded.blocked',
            [target, details.blocked],
          );
        } else if (op === 'person') {
          target = text(b.uid);
          const tier = number(b.tier, 0, 3);
          if (tier)
            check(
              await one(
                c,
                "select 1 from cafe_ops.hub_kyc where uid=$1 and state='verified' and mode='live' for share",
                target,
              ),
              'A live verified result is required.',
            );
          details = { tier, blocked: subset(b.blocked, features), group: text(b.group, 50) };
          await c.query(
            'insert into cafe_ops.hub_people(uid,tier,blocked,group_name) values($1,$2,$3,$4) on conflict(uid) do update set tier=$2,blocked=$3,group_name=$4',
            [target, tier, details.blocked, details.group],
          );
        } else if (op === 'reference') {
          target = uuid(b.id);
          const k = await one(c, 'select mode,ref_enc from cafe_ops.hub_kyc where id=$1', target);
          check(k);
          result = { reference: kyc.decrypt(k.mode, k.ref_enc) };
        } else if (op === 'removeLink') {
          target = uuid(b.id);
          check(
            (await c.query('delete from cafe_ops.hub_links where id=$1 and not enabled', [target]))
              .rowCount === 1,
            'Disable the link first.',
            409,
          );
        } else if (op === 'link') {
          target = b.id ? uuid(b.id) : id();
          details = { label: text(b.label, 90), url: urls(b.url), enabled: b.enabled === true };
          check(details.url);
          await c.query(
            `insert into cafe_ops.hub_links values($1,$2,$3,$4,$5,$6,$7,$8) on conflict(id) do update set label=$2,description=$3,icon=$4,url=$5,position=$6,audience=$7,enabled=$8`,
            [
              target,
              details.label,
              text(b.description || '', 240, 0),
              choice(b.icon, ['whatsapp', 'telegram', 'support', 'group', 'link']),
              details.url,
              number(b.position, 0, 9999),
              choice(b.audience, ['public', 'customers', 'developers']),
              details.enabled,
            ],
          );
        } else if (op === 'campaign') {
          gate(x, 'notices');
          check(b.confirm === true);
          const segment = choice(b.segment, ['all', 'selected', 'active', 'inactive', 'api', 'group']);
          const uids = Array.isArray(b.uids) ? b.uids.map((u) => text(u)) : [];
          check(uids.length <= 500 && (segment !== 'selected' || uids.length));
          const start = new Date(b.starts),
            end = new Date(b.expires);
          check(
            +start < +end && +end > Date.now() && +end - +start < 366 * 86400000,
            'Check start and expiry.',
          );
          target = id();
          for (const k of ['mail', 'push', 'sms']) if (b[k]) gate(x, k);
          const image = urls(b.image, true);
          check(
            !image ||
              (/^\/images\/[a-zA-Z0-9_./-]+\.(jpg|jpeg|png|webp)$/i.test(image) && !image.includes('..')),
            'Use a local image under /images/.',
          );
          await c.query(
            `insert into cafe_ops.hub_campaigns(id,title,body,kind,segment,action,image,url,priority,frequency,starts,expires,mail) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [
              target,
              text(b.title, 110),
              text(b.body, 1600),
              choice(b.kind, ['information', 'important', 'maintenance', 'promotion', 'emergency']),
              segment,
              text(b.action || '', 50, 0),
              image,
              urls(b.url, true),
              number(b.priority, 0, 100),
              choice(b.frequency, ['inbox', 'once', 'daily', 'acknowledge']),
              start,
              end,
              b.mail === true,
            ],
          );
          const recipients = await c.query(
            `insert into cafe_ops.hub_inbox(campaign,uid,mailed,push,sms) select $1,u.uid,case when $5 and 'mail'=any(p.channels) then 'queued' end,case when $6 and 'push'=any(p.channels) then 'queued' end,case when $7 and 'sms'=any(p.channels) then 'queued' end from users u left join cafe_ops.hub_people p on p.uid=u.uid where not coalesce('notices'=any(p.blocked),false) and not exists(select from cafe_ops.hub_groups g where g.name=coalesce(p.group_name,'standard') and 'notices'=any(g.blocked)) and case $2 when 'all' then true when 'selected' then u.uid=any($3::text[]) when 'active' then u.last_active_at>now()-interval '30 days' when 'inactive' then u.last_active_at is null or u.last_active_at<=now()-interval '30 days' when 'api' then exists(select 1 from user_api_keys k where k.uid=u.uid and k.active and k.revoked_at is null) when 'group' then coalesce(p.group_name,'standard')=$4 end`,
            [target, segment, uids, b.group || '', b.mail === true, b.push === true, b.sms === true],
          );
          check(recipients.rowCount, 'No eligible recipients.');
          details = result = { segment, recipients: recipients.rowCount };
        } else if (op === 'stop') {
          target = uuid(b.id);
          await c.query('update cafe_ops.hub_campaigns set active=false where id=$1', [target]);
        } else check(false);
        await audit(c, actor, op, target, why, details);
        return result;
      }),
    ),
  );
  return r;
};
