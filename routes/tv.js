'use strict';
const router = require('express').Router(),
  { pool } = require('../db'),
  bcrypt = require('bcrypt'),
  tv = require('../lib/tv'),
  { atomic, returnDebit } = require('../lib/settle'),
  { reference } = require('../lib/fulfillment');
router.use(
  (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.session?.user?.uid) return res.sendStatus(401);
    next();
  },
  require('express-rate-limit')({ windowMs: 60000, max: 40 }),
);
router.get('/variations', async (req, res) => {
  try {
    res.json({ success: true, variations: await tv.variations(req.query.service_id) });
  } catch (e) {
    tv.fail(res, e);
  }
});
router.post('/verify', async (req, res) => {
  try {
    res.json({ success: true, data: await tv.verify(req.body.service_id, req.body.customer_id) });
  } catch (e) {
    tv.fail(res, e);
  }
});
router.post('/purchase', async (req, res) => {
  const uid = req.session.user.uid,
    b = req.body || {},
    id = reference('TV', uid, b.request_id);
  let reserved = false,
    q;
  try {
    tv.check(id && /^\d{4}$/.test(String(b.pin)), 'Provide your PIN and a valid payment reference.');
    const prior = async (c) =>
      (
        await c.query(
          "select status,amount_charged from transactions where uid=$1 and request_id=$2 and type='tv'",
          [uid, id],
        )
      ).rows[0];
    const duplicate = await prior(pool);
    if (duplicate)
      return res
        .status(409)
        .json({ success: false, request_id: id, msg: 'Reference already used. Check history.' });
    q = await tv.quote(b);
    await atomic(pool, async (c) => {
      const u = (await c.query('select balance,pin,is_locked from users where uid=$1 for update', [uid]))
        .rows[0];
      tv.check(
        u && !u.is_locked && u.pin && (await bcrypt.compare(String(b.pin), u.pin)),
        'Check your account and PIN.',
        403,
      );
      tv.check(!(await prior(c)), 'Already submitted. Check history.', 409);
      tv.check(
        !(
          await c.query(
            `select 1 from transactions where uid=$1 and type='tv' and service_id=$2 and customer_id=$3 and (status in ('processing','pending') or (status='success' and created_at>now()-interval '90 seconds'))`,
            [uid, q.payload.service_id, q.payload.customer_id],
          )
        ).rowCount,
        'There is already a recent or pending subscription. Check history.',
        409,
      );
      tv.check(Number(u.balance) >= q.due, 'Insufficient wallet balance.', 402);
      const after = (
        await c.query('update users set balance=balance-$2 where uid=$1 returning balance', [uid, q.due])
      ).rows[0].balance;
      await c.query(
        `insert into transactions(uid,type,provider,request_id,reference,transaction_ref,status,service_id,variation_id,customer_id,customer_name,subscription_type,package_name,amount,amount_charged,discount,balance_before,balance_after,product,created_at) values($1,'tv','vtu',$2,$2,$2,'processing',$3,$4,$5,$6,$7,$8,$9,$10,$9::numeric-$10::numeric,$11,$12,$13,now())`,
        [
          uid,
          id,
          q.payload.service_id,
          q.payload.variation_id,
          q.payload.customer_id,
          q.name,
          q.payload.subscription_type,
          q.package,
          q.amount,
          q.due,
          u.balance,
          after,
          'TV - ' + q.payload.service_id,
        ],
      );
    });
    reserved = true;
    const status = await tv.send(q, id);
    if (status !== 'pending')
      await atomic(pool, async (c) => {
        const t = (
          await c.query(
            `select * from transactions where uid=$1 and type='tv' and request_id=$2 and status='processing' for update`,
            [uid, id],
          )
        ).rows[0];
        if (!t) throw Error();
        if (status === 'refunded') await returnDebit(c, t, t.amount_charged);
        await c.query('update transactions set status=$2 where id=$1', [t.id, status]);
      });
    return tv.result(res, id, status, q.due);
  } catch (e) {
    if (!e.publicStatus) console.warn('TV checkout', e.code || e.name);
    return reserved ? tv.result(res, id, 'pending', q.due) : tv.fail(res, e);
  }
});
module.exports = router;
