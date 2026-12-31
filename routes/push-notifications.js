'use strict';
const router = require('express').Router();
const { randomUUID } = require('node:crypto');
const {
  pool,
  one,
  tx,
  wrap,
  need,
  configured,
  key,
  subscription,
  D,
  J,
  S,
  deliver,
} = require('../server/push-core');
const uid = (r) => String(r.session.user.uid);
router.get(
  '/vapid-public-key',
  wrap('public', async () => {
    configured();
    need(await one(`SELECT singleton FROM ${S}`), 'Push storage unavailable.', 503);
    return { publicKey: key };
  }),
);
router.post(
  '/push/device',
  wrap('user', async (b, r) => {
    const s = subscription(b.subscription);
    const d = await one(`SELECT uid FROM ${D} WHERE endpoint=$1 AND auth=$2 AND p256dh=$3`, [
      s.endpoint,
      s.keys.auth,
      s.keys.p256dh,
    ]);
    return { linked: d?.uid === uid(r), other: !!d && d.uid !== uid(r) };
  }),
);
router.post(
  '/subscribe',
  wrap('user', async (b, r) => {
    configured();
    const s = subscription(b.subscription),
      platform = ['Android', 'iOS', 'Desktop', 'PWA'].includes(b.platform) ? b.platform : 'Browser';
    await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [uid(r)]);
      const old = await one(
        `SELECT id,uid,auth,p256dh FROM ${D} WHERE endpoint=$1 FOR UPDATE`,
        [s.endpoint],
        c,
      );
      if (old) {
        need(
          old.auth === s.keys.auth && old.p256dh === s.keys.p256dh,
          'Device keys changed. Disable and enable again.',
          409,
        );
        if (old.uid !== uid(r)) {
          need(
            b.explicit === true,
            'This device belongs to another account. Choose Enable to switch.',
            409,
          );
          await c.query(`DELETE FROM ${D} WHERE id=$1`, [old.id]);
        } else {
          await c.query(`UPDATE ${D} SET seen=now(),platform=$2 WHERE id=$1`, [old.id, platform]);
          return;
        }
      }
      const count = await one(`SELECT count(*)::int AS n FROM ${D} WHERE uid=$1`, [uid(r)], c);
      need(count.n < 20, 'Device limit reached. Remove an old device first.', 409);
      await c.query(`INSERT INTO ${D}(uid,endpoint,p256dh,auth,platform) VALUES($1,$2,$3,$4,$5)`, [
        uid(r),
        s.endpoint,
        s.keys.p256dh,
        s.keys.auth,
        platform,
      ]);
    });
    return { linked: true };
  }),
);
router.post(
  '/unsubscribe',
  wrap('user', async (b, r) => {
    const s = subscription(b.subscription);
    await pool.query(`DELETE FROM ${D} WHERE uid=$1 AND endpoint=$2 AND auth=$3 AND p256dh=$4`, [
      uid(r),
      s.endpoint,
      s.keys.auth,
      s.keys.p256dh,
    ]);
    return { linked: false };
  }),
);
router.post(
  '/push/test',
  wrap('user', async (b, r) => {
    configured();
    const s = subscription(b.subscription);
    const job = await one(
      `WITH d AS (UPDATE ${D} SET last_test=now() WHERE uid=$1 AND endpoint=$2 AND auth=$3 AND p256dh=$4 AND (last_test IS NULL OR last_test<now()-interval '30 seconds') RETURNING *) INSERT INTO ${J}(device,uid,origin,state,started) SELECT id,uid,$5,'sending',now() FROM d RETURNING *`,
      [uid(r), s.endpoint, s.keys.auth, s.keys.p256dh, 'test:' + randomUUID()],
    );
    need(job, 'Enable this device first or wait 30 seconds between tests.', 429);
    const x = await deliver(job);
    need(
      x.state === 'accepted',
      x.problem + '. Check settings and enable again.',
      x.state === 'expired' ? 410 : 502,
    );
    return { accepted: true, id: job.id };
  }),
);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
router.post(
  '/push/receipt',
  wrap('public', async (b) => {
    need(uuid.test(b.receipt) && ['opened', 'shown'].includes(b.event), 'Invalid receipt.');
    await pool.query(
      `UPDATE ${J} SET shown=coalesce(shown,now()),opened=CASE WHEN $2 THEN coalesce(opened,now()) ELSE opened END WHERE receipt=$1 AND started IS NOT NULL`,
      [b.receipt, b.event === 'opened'],
    );
    return {};
  }),
);
router.get(
  '/push/test/:id',
  wrap('user', async (_, r) => {
    need(uuid.test(r.params.id), 'Invalid test.');
    return (
      (await one(`SELECT shown,opened FROM ${J} WHERE uid=$1 AND id=$2 AND origin LIKE 'test:%'`, [
        uid(r),
        r.params.id,
      ])) || {}
    );
  }),
);
router.post('/send-notification', (_r, res) =>
  res.status(410).json({ msg: 'Use the authenticated Push Centre.' }),
);
module.exports = router;
