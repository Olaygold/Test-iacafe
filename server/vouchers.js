'use strict';
// Read models only. Existing purchase handlers remain the sole writers of issued vouchers.
const bcrypt = require('bcrypt');
const valid = new Set(['epin', 'exampin']);
const noStore = (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch {
    res.status(503).json({ success: false, msg: 'Delivery records are unavailable right now.' });
  }
};
const page = (req) => Math.min(100000, Math.max(0, parseInt(req.query.page, 10) || 0));
const search = (req) =>
  String(req.query.q || '')
    .trim()
    .slice(0, 100);
const accepted = "('success','successful','completed','delivered')";
const fields = `t.id,t.request_id,t.type,t.product,t.status,t.created_at,t.amount,t.amount_charged,t.quantity,t.units,t.value,
 (SELECT count(*)::int FROM epin_vouchers v WHERE v.uid=t.uid AND v.request_id=t.request_id AND (coalesce(v.service_type,'')='exampin')=(t.type='exampin')) AS issued`;
function customer(req, res, next) {
  if (!req.session?.user?.uid)
    return res.status(401).json({ success: false, msg: 'Sign in to access your PINs.' });
  next();
}
exports.mount = (app, pool, owner, routes) => {
  app.get(
    '/api/epins/library',
    noStore,
    customer,
    wrap(async (req, res) => {
      const type = valid.has(req.query.type) ? req.query.type : '';
      const { rows } = await pool.query(
        `SELECT ${fields} FROM transactions t WHERE uid=$1 AND type IN ('epin','exampin') AND ($2='' OR type=$2) AND ($3='' OR strpos(lower(concat_ws(' ',product,request_id,transaction_ref,reference)),lower($3))>0) ORDER BY t.created_at DESC,t.id DESC LIMIT 11 OFFSET $4`,
        [req.session.user.uid, type, search(req), page(req) * 10],
      );
      res.json({ success: true, orders: rows.slice(0, 10), more: rows.length > 10 });
    }),
  );
  app.post(
    '/api/epins/unlock',
    noStore,
    customer,
    wrap(async (req, res) => {
      const { id, pin } = req.body || {};
      const uid = req.session.user.uid;
      if (!/^\d{1,19}$/.test(String(id)) || typeof pin !== 'string' || !/^\d{4}$/.test(pin))
        return res.status(400).json({ success: false, msg: 'Choose an order and enter four digits.' });
      const user = (
        await pool.query('SELECT pin FROM users WHERE uid=$1 AND NOT coalesce(is_locked,false)', [uid])
      ).rows[0];
      if (!user?.pin || !(await bcrypt.compare(pin, user.pin)))
        return res.status(403).json({ success: false, msg: 'Unable to unlock. Check your wallet PIN.' });
      const { rows } = await pool.query(
        `SELECT t.type,v.serial,v.instruction,v.pin_cipher,v.pin_iv,v.pin_tag FROM transactions t JOIN epin_vouchers v ON v.uid=t.uid AND v.request_id=t.request_id AND (coalesce(v.service_type,'')='exampin')=(t.type='exampin') WHERE t.id=$1 AND t.uid=$2 AND t.type IN ('epin','exampin') AND lower(t.status) IN ${accepted} ORDER BY v.id`,
        [id, uid],
      );
      if (!rows.length)
        return res.status(404).json({ success: false, msg: 'No confirmed delivery found for this account.' });
      const cards = rows.map((v) => {
        const codec = v.type === 'exampin' ? routes.exampins : routes.epins;
        const value = codec.readIssued(v.pin_cipher, v.pin_iv, v.pin_tag);
        if (!value) throw Error('Unavailable');
        return { pin: value, serial: v.serial, instruction: v.instruction };
      });
      res.json({ success: true, cards });
    }),
  );
  app.get(
    '/api/admin/vouchers',
    noStore,
    owner,
    wrap(async (req, res) => {
      const list = await pool.query(
        `SELECT ${fields} FROM transactions t WHERE type IN ('epin','exampin') AND ($1='' OR strpos(lower(concat_ws(' ',request_id,product)),lower($1))>0) ORDER BY t.created_at DESC,t.id DESC LIMIT 21 OFFSET $2`,
        [search(req), page(req) * 20],
      );
      const products = await pool
        .query(
          'SELECT card_type_id,card_name,user_price,availability FROM exampin_products ORDER BY card_name',
        )
        .catch(() => null);
      const counts = await pool.query(
        `SELECT type,count(*)::int AS orders,coalesce(sum(issued),0)::int AS issued FROM (SELECT ${fields} FROM transactions t WHERE type IN ('epin','exampin') AND lower(status) IN ${accepted}) v GROUP BY type`,
      );
      res.json({
        success: true,
        products: products?.rows ?? null,
        counts: counts.rows,
        orders: list.rows.slice(0, 20),
        more: list.rows.length > 20,
      });
    }),
  );
  app.post(
    '/api/admin/vouchers/sync',
    noStore,
    owner,
    wrap(async (req, res) => {
      const result = await routes.exampins.syncCatalogue();
      if (!result?.success)
        return res
          .status(503)
          .json({ success: false, msg: 'Supplier sync unavailable. No stock estimate is shown.' });
      res.json({ success: true, count: result.count });
    }),
  );
};
