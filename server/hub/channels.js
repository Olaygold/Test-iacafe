'use strict';
const { one, rows, atomic, check, wrap, login, config, audit } = require('./core'),
  { subject } = require('./identity');
const allowedEndpoint = (link) => {
  try {
    const u = new URL(link);
    return (
      u.protocol === 'https:' &&
      !u.password &&
      !u.username &&
      !u.port &&
      /^(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?push\.apple\.com|(?:[a-z0-9-]+\.)?notify\.windows\.com)$/.test(
        u.hostname,
      )
    );
  } catch {
    return false;
  }
};
function mount(r, pool) {
  r.post(
    '/preferences',
    login,
    wrap((req) =>
      atomic(pool, async (c) => {
        const uid = req.session.user.uid,
          x = await config(c, uid, true);
        const channels = ['mail', 'push', 'sms'].filter(
          (k) => req.body[k] === true && x.features.includes(k),
        );
        if (channels.includes('sms'))
          check(
            await one(c, "select 1 from cafe_ops.hub_identities where uid=$1 and provider='phone'", uid),
            'Verify your phone first.',
          );
        await c.query(
          'insert into cafe_ops.hub_people(uid,channels) values($1,$2) on conflict(uid) do update set channels=$2',
          [uid, channels],
        );
        await audit(c, String(uid), 'preferences', 'notifications', 'Opt-in channels updated', { channels });
        return { channels };
      }),
    ),
  );
}
async function next(pool, channel, send = deliver) {
  check(['push', 'sms'].includes(channel));
  const r = await atomic(pool, async (c) => {
    const cfg = await config(c);
    if (!cfg.features.includes('notices') || !cfg.features.includes(channel)) return;
    const row = await one(
      c,
      `select i.campaign,i.uid,u.phone from cafe_ops.hub_inbox i join cafe_ops.hub_campaigns m on m.id=i.campaign join users u on u.uid=i.uid join cafe_ops.hub_people p on p.uid=i.uid where m.active and now() between m.starts and m.expires and i.${channel}='queued' and not coalesce(u.is_locked,false) and $1=any(p.channels) and not p.blocked&&array['notices',$1::text] and not exists(select from cafe_ops.hub_groups g where g.name=p.group_name and g.blocked&&array['notices',$1::text]) order by m.priority desc limit 1 for update of i skip locked`,
      channel,
    );
    if (row)
      await c.query(`update cafe_ops.hub_inbox set ${channel}='sending' where campaign=$1 and uid=$2`, [
        row.campaign,
        row.uid,
      ]);
    return row;
  });
  if (!r) return;
  let state = 'unconfirmed';
  try {
    state = await send(pool, channel, r);
  } catch {}
  await pool.query(`update cafe_ops.hub_inbox set ${channel}=$3 where campaign=$1 and uid=$2`, [
    r.campaign,
    r.uid,
    state,
  ]);
}
async function deliver(pool, channel, r) {
  const msg = 'A new IA CAFÉ notice is available. Open your account to read it. Never share your PIN or OTP.';
  if (channel === 'sms') {
    const {
      TWILIO_ACCOUNT_SID: sid,
      TWILIO_AUTH_TOKEN: token,
      TWILIO_MESSAGING_SERVICE_SID: service,
    } = process.env;
    if (
      !sid ||
      !token ||
      !service ||
      !/^0[789][01]\d{8}$/.test(r.phone) ||
      !(await one(
        pool,
        "select 1 from cafe_ops.hub_identities where uid=$1 and provider='phone' and subject=$2",
        r.uid,
        subject('phone', r.phone),
      ))
    )
      return 'blocked';
    const res = await fetch(
      'https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(sid) + '/Messages.json',
      {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Basic ' + Buffer.from(sid + ':' + token).toString('base64') },
        body: new URLSearchParams({ MessagingServiceSid: service, To: '+234' + r.phone.slice(1), Body: msg }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!res.ok) return 'unconfirmed';
    const d = await res.json();
    return d.sid && ['accepted', 'queued', 'sending', 'sent', 'delivered'].includes(d.status)
      ? 'accepted'
      : 'unconfirmed';
  }
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY || !process.env.VAPID_SUBJECT)
    return 'blocked';
  const devices = await rows(
    pool,
    'select endpoint,p256dh,auth from push_subscriptions where uid=$1 limit 8',
    r.uid,
  );
  let count = 0;
  for (const d of devices) {
    if (!allowedEndpoint(d.endpoint)) continue;
    try {
      await require('web-push').sendNotification(
        { endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } },
        JSON.stringify({ title: 'IA CAFÉ', body: msg, url: '/inbox', tag: r.campaign }),
        { timeout: 8000, TTL: 600 },
      );
      count++;
    } catch {}
  }
  return count ? 'accepted' : 'unconfirmed';
}
module.exports = { next, mount, allowedEndpoint };
