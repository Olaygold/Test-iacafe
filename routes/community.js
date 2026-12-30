const gifts = require('../lib/gifts'),
  { check } = gifts,
  limit = require('express-rate-limit');
module.exports = (pool) => {
  const r = require('express').Router();
  const route = (fn) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const value = await fn(req, req.session?.user?.uid, res);
      if (!res.headersSent) res.json(value);
    } catch (e) {
      if (!e.http) console.error('Community request deferred', e.code || e.name);
      res
        .status(e.http || 503)
        .json({ msg: e.http ? e.message : 'Service unavailable. Check your history before retrying.' });
    }
  };
  const auth = (uid) => check(uid, 'Sign in first.', 401);
  r.get(
    '/options',
    route(async (req, uid) => {
      const { hosting, slots, budget } = await require('../server/owner').profile(pool);
      return {
        hosting,
        slots,
        budget,
        signedIn: !!uid,
        items:
          hosting && uid && !req.query.session
            ? (await gifts.catalog(pool)).map(({ key, label, rate, price, kind }) => ({
                key,
                label,
                rate,
                price,
                kind,
              }))
            : [],
      };
    }),
  );
  r.post(
    '/host',
    route(async (req, uid) => {
      auth(uid);
      return gifts.create(pool, uid, req.body);
    }),
  );
  r.get(
    '/mine',
    route(async (req, uid) => {
      auth(uid);
      return (
        await pool.query(
          gifts.summary +
            `,g.unit,g.returned,count(*) filter(where state='checking')::int checking,count(*) filter(where state='failed')::int failed` +
            gifts.tables +
            'where g.uid=$1 group by g.code order by g.created_at desc limit 100',
          [uid],
        )
      ).rows;
    }),
  );
  r.get(
    '/gift/:code',
    route(async (req) => {
      const row = (
        await pool.query(gifts.summary + gifts.tables + 'where g.code=$1 group by g.code', [
          req.params.code.toUpperCase(),
        ])
      ).rows[0];
      check(row, 'No giveaway found. Check your code.', 404);
      return row;
    }),
  );
  r.post(
    '/join',
    limit({ windowMs: 600000, max: 12 }),
    route((req, uid) => gifts.join(pool, String(req.body.code).toUpperCase(), req.body.phone, uid)),
  );
  r.get(
    '/result/:id',
    route(async (req) => {
      const row = (await pool.query('select code,state from cafe_ops.entries where id=$1', [req.params.id]))
        .rows[0];
      check(row, 'Receipt not found.', 404);
      return row;
    }),
  );
  r.post(
    '/photo',
    limit({ windowMs: 3600000, max: 10 }),
    route(async (req, uid) => {
      auth(uid);
      check(process.env.QR_PICTURES_ENABLED === 'true', 'Picture uploads are paused.', 503);
      check(typeof req.body.jpeg === 'string' && req.body.jpeg.length <= 666668, 'Choose a smaller picture.');
      const data = Buffer.from(req.body.jpeg, 'base64');
      check(
        data.length <= 500000 &&
          data.length > 4 &&
          data.readUInt16BE(0) === 0xffd8 &&
          data.at(-2) === 255 &&
          data.at(-1) === 217,
        'Choose a smaller JPEG.',
      );
      const id = gifts.id();
      await pool.query('insert into cafe_ops.qr_images(id,image) values($1,$2)', [id, data]);
      return { id };
    }),
  );
  r.get(
    '/photo/:id',
    route(async (req, uid, res) => {
      const row = (
        await pool.query('select image from cafe_ops.qr_images where id=$1 and expires>now()', [
          req.params.id,
        ])
      ).rows[0];
      check(row, 'Picture expired.', 404);
      res
        .set({
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
        })
        .type('image/jpeg')
        .send(row.image);
    }),
  );
  return r;
};
