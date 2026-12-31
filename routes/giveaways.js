'use strict';
const path = require('node:path'),
  crypto = require('node:crypto'),
  bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
const nets = { mtn: 1, airtel: 4, glo: 2, '9mobile': 3 };
const live = 'host-approval-v2';
const random = () => crypto.randomBytes(16).toString('hex');
function must(
  test,
  message = 'This request is no longer available.',
  status = 409,
) {
  if (!test) throw Object.assign(new Error(message), { safe: status });
}
const one = async (db, q, params) => (await db.query(q, params)).rows[0];
const state = (g) =>
  g.closed
    ? g.item?.endReason === 'Cancelled'
      ? 'Cancelled'
      : 'Closed'
    : g.expired
      ? 'Expired'
      : g.item?.paused
        ? 'Paused'
        : 'Open';
const current = (g) => g?.item?.version === live;
function visible(p) {
  return { title: p.title, qty: p.qty, price: p.price };
}
const readGift = (db, code, lock = false) =>
  one(
    db,
    `SELECT *,ends<=clock_timestamp() AS expired FROM cafe_ops.gifts WHERE code=$1 ${lock ? 'FOR UPDATE' : ''}`,
    [code],
  );
async function transaction(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
async function prices(db, raw) {
  let currentAirtime;
  must(
    Array.isArray(raw) && raw.length > 0 && raw.length <= 20,
    'Choose 1–20 prize groups.',
  );
  const groups = [];
  let slots = 0,
    total = 0;
  for (const r of raw) {
    must(
      r &&
        typeof r.network === 'string' &&
        Object.hasOwn(nets, r.network) &&
        Number.isSafeInteger(r.qty) &&
        r.qty > 0,
      'Invalid prize.',
    );
    slots += r.qty;
    must(slots <= 100, 'Choose at most 100 winners in total.');
    const p = { network: r.network, kind: r.kind, qty: r.qty };
    const prefix = r.network.toUpperCase() + ' · ';
    if (r.kind === 'data') {
      must(
        Number.isSafeInteger(r.plan) && r.plan > 0,
        'Select an active plan.',
      );
      const row = await one(
        db,
        `SELECT id,name,user_price,network_id,data_type,validity,provider,data_plan FROM public.api247_data_plans WHERE id=$1 AND network_id=$2 AND active`,
        [r.plan, nets[r.network]],
      );
      must(row, 'This plan has changed. Select it again.');
      p.plan = r.plan;
      p.provider = row.provider;
      p.providerCode = row.data_plan;
      p.title =
        prefix +
        [row.name, row.data_type, row.validity].filter(Boolean).join(' · ');
      p.price = Math.round(Number(row.user_price) * 100);
    } else {
      const airtime = require('./airtime');
      must(
        r.kind === 'airtime' &&
          Number.isSafeInteger(r.amount) &&
          r.amount >= airtime.minAmountFor(r.network) &&
          r.amount <= 50000,
        'Invalid airtime amount.',
      );
      p.amount = r.amount;
      p.title = prefix + '₦' + p.amount + ' airtime';
      p.price = Math.round(
        airtime.purchasePrice(p.amount,currentAirtime??=(await require('../server/rate-book').book(db)).rates.web_airtime).amount_charged * 100,
      );
    }
    must(
      Number.isSafeInteger(p.price) && p.price > 0 && p.price === r.price,
      'Prices changed. Reload and add your prizes again.',
    );
    total += p.price * p.qty;
    groups.push(p);
  }
  must(total <= 2147483647, 'Reduce the total prize value.');
  return { groups, slots, total };
}
async function account(pool, uid) {
  const u = await one(
    pool,
    'SELECT phone,pin,is_locked,balance FROM public.users WHERE uid=$1',
    [uid],
  );
  must(u && !u.is_locked, 'Account unavailable.', 403);
  return u;
}
async function verify(user, pin) {
  must(user.pin, 'Set a transaction PIN first.', 403);
  must(
    typeof pin === 'string' &&
      /^\d{4}$/.test(pin) &&
      (await bcrypt.compare(pin, user.pin)),
    'Incorrect transaction PIN.',
    403,
  );
}
const phoneOf = (u) =>
  String(u.phone || '')
    .replace(/\s/g, '')
    .replace(/^\+?234/, '0');
const mask = (phone) => '•••• ' + phone.slice(-4);
function providerLabel(reason) {
  return (
    {
      provider_processing: 'Provider pending',
      provider_timeout: 'Provider timed out',
      connection_unconfirmed: 'Connection interrupted',
      interrupted_after_dispatch: 'Connection interrupted',
      unreadable_response: 'Unreadable provider reply',
      conflicting_response: 'Conflicting provider reply',
      different_reference: 'Receipt mismatch',
      different_phone: 'Receipt mismatch',
      different_amount: 'Delivery not verified',
      different_face_value: 'Check airtime received',
      http_404_unresolved: 'Provider returned HTTP 404',
      different_network: 'Receipt mismatch',
      delivery_suspended: 'Delivery paused',
    }[reason] || 'No final provider result'
  );
}
async function claimResult(funds, job) {
  if (!job) return { requested: true };
  const row = await funds.start(job);
  const status = !row
    ? 'Status unavailable'
    : entryStatus({ ...row, state: 'checking' }, {});
  return { requested: true, status, delivered: status === 'Delivered' };
}
function entryStatus(e, g) {
  if (e.air_state === 'delivered' || e.stage === 'delivered')
    return 'Delivered';
  if (e.air_state === 'returned' || e.stage === 'returned')
    return 'Returned to host';
  if (
    e.air_state === 'held' ||
    (e.stage === 'sending' && !e.air_state && e.reason)
  )
    return providerLabel(e.reason);
  if (e.air_state === 'queued' && e.reason === 'delivery_suspended')
    return 'Delivery paused';
  if (e.state === 'delivered') return 'Delivered';
  if (e.state === 'failed') return 'Returned to host';
  if (e.air_state)
    return (
      {
        queued: 'Slot locked',
        retry: 'Retry scheduled',
        sending: 'Sending airtime',
        pending: 'Checking delivery',
        checking: 'Checking delivery',
      }[e.air_state] || 'Processing'
    );
  if (e.stage === 'review') return 'Under review';
  return e.state === 'checking'
    ? ['success', 'completed'].includes(e.ledger)
      ? 'Delivered'
      : ['failed', 'reversed', 'refunded'].includes(e.ledger)
        ? 'Failed / review'
        : 'Processing'
    : e.state === 'missed'
      ? 'Declined'
      : g.closed || g.expired
        ? 'Not selected'
        : 'Requested';
}
module.exports = function (
  app,
  {
    pool,
    requireAuth,
    publicDir,
    sendPageWithLoader,
    requireAdmin,
    sendAdminPage,
    adminDir,
  },
) {
  const air = require('./airtime'),
    data = require('./data.247api');
  const funds = require('./giveaway-funds')({
    app,
    pool,
    air,
    data,
    nets,
    one,
    must,
    transaction,
    readGift,
    prices,
    requireAdmin,
    sendAdminPage,
    adminDir,
  });
  const limit = rateLimit({
    windowMs: 60000,
    max: 30,
    message: { message: 'Too many requests. Wait one minute.' },
  });
  const pins = rateLimit({
    windowMs: 300000,
    max: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => String(req.session.user.uid),
    message: { message: 'Too many confirmations. Wait five minutes.' },
  });
  // Only the public invitation and guest requests work without an account.
  // Host actions and wallet requests still use requireAuth below.
  app.get('/giveaways', (req, res) => {
    funds.device(req, res);
    const page = req.session?.user?.uid
      ? 'giveaways.html'
      : 'giveaway-guest.html';
    res.set('Referrer-Policy', 'no-referrer');
    return sendPageWithLoader(res, path.join(publicDir, page));
  });
  const guestLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 8,
    message: { message: 'Too many attempts. Please wait ten minutes.' },
  });
  const guestPath = '/api/giveaways/guest/:code';
  const guestHandler = async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      must(
        !req.session?.user?.uid,
        'Signed in. Open the invitation again to use your account.',
        409,
      );
      const code = req.params.code;
      must(/^[a-f0-9]{32}$/.test(code), 'Check your invitation code.', 400);
      const receipt = req.session?.giftReceipts?.[code];
      if (req.method === 'POST') {
        must(
          req.is('application/json') &&
            req.get('X-IA-Gift') === 'guest-3' &&
            (!req.get('origin') ||
              new URL(req.get('origin')).host === req.get('host')),
          'Reopen the invitation and try again.',
          403,
        );
        must(
          receipt && /^gv[a-f0-9]{32}$/.test(receipt),
          'Enable cookies and reload your invitation.',
          403,
        );
        const { phone: raw, index, consent } = req.body || {};
        must(
          consent === true && typeof raw === 'string' && raw.length < 24,
          'Confirm your delivery number.',
          400,
        );
        const phone = phoneOf({ phone: raw.replace(/[-()]/g, '') });
        must(
          /^0[789][01]\d{8}$/.test(phone),
          'Use a valid Nigerian mobile number.',
          400,
        );
        const job = await transaction(pool, async (c) => {
          const g = await readGift(c, code, true);
          must(
            current(g) && g.item.guests === true && state(g) === 'Open',
            'This giveaway is not accepting guest requests.',
          );
          must(
            Number.isInteger(index) && index >= 0 && g.item.groups[index],
            'Choose an available prize.',
            400,
          );
          const host = await one(
            c,
            'SELECT phone,is_locked FROM public.users WHERE uid=$1',
            [g.uid],
          );
          must(
            host && !host.is_locked && phone !== phoneOf(host),
            'This number cannot enter this giveaway.',
          );
          const { rows } = await c.query(
            'SELECT id,phone,evidence,state FROM cafe_ops.entries WHERE code=$1',
            [code],
          );
          must(
            !rows.some((e) => e.id === receipt || e.phone === phone),
            'One request per phone and guest session. Check your previous request.',
          );
          must(
            rows.filter(
              (e) => e.evidence === String(index) && e.state !== 'missed',
            ).length < g.item.groups[index].qty,
            'That prize is full. Refresh for other prizes.',
          );
          await c.query(
            `INSERT INTO cafe_ops.entries(id,code,phone,state,participant_uid,evidence) VALUES($1,$2,$3,'entered',NULL,$4)`,
            [receipt, code, phone, String(index)],
          );
          return funds.claim(c, req, g, receipt, phone, index);
        });
        return res.json({ success: true, data: await claimResult(funds, job) });
      }
      const g = await readGift(pool, code);
      must(
        current(g),
        'This invitation is unavailable. Check the link with the host.',
        404,
      );
      funds.device(req, res);
      const allowed = g.item.guests === true;
      if (!receipt && allowed && state(g) === 'Open' && req.method === 'GET') {
        // Store a private receipt only in the server session, not the shared URL.
        const recent = Object.entries(req.session.giftReceipts || {}).slice(
          -39,
        );
        req.session.giftReceipts = Object.fromEntries([
          ...recent,
          [code, 'gv' + random()],
        ]);
      }
      const mine = receipt
        ? await one(
            pool,
            `SELECT e.phone,e.evidence,e.state,j.stage,q.state AS air_state,coalesce(q.reason,j.evidence) AS reason,
        CASE WHEN e.state='checking' AND (j.stage IS NULL OR j.stage='manual') THEN (SELECT lower(t.status) FROM public.transactions t WHERE t.uid=$3 AND t.request_id=coalesce(j.request_id,e.id) ORDER BY t.id DESC LIMIT 1) END AS ledger
        FROM cafe_ops.entries e LEFT JOIN cafe_ops.gift_claims_v4 j ON j.entry_id=e.id LEFT JOIN cafe_ops.gift_air_queue_v5 q ON q.entry_id=e.id WHERE e.code=$1 AND e.id=$2 AND e.participant_uid IS NULL`,
            [code, receipt, g.uid],
          )
        : null;
      if (!allowed && !mine)
        return res.json({ success: true, data: { membersOnly: true } });
      const { rows } = await pool.query(
        `SELECT evidence,count(*)::int AS taken FROM cafe_ops.entries WHERE code=$1 AND state<>'missed' GROUP BY evidence`,
        [code],
      );
      const groups = g.item.groups.map((p, i) => ({
        title: p.title,
        network: p.network,
        left: Math.max(
          0,
          p.qty - (rows.find((r) => r.evidence === String(i))?.taken || 0),
        ),
      }));
      const request = mine
        ? {
            phone: mask(mine.phone),
            title: groups[Number(mine.evidence)]?.title,
            status: entryStatus(mine, g),
          }
        : null;
      return res.json({
        success: true,
        data: {
          title: g.item.title,
          automatic: funds.auto(g),
          device: g.item.device || (await funds.policy(pool)).require_browser,
          status: state(g),
          ends: g.ends,
          groups,
          request,
        },
      });
    } catch (e) {
      if (!e.safe) console.error('[Guest giveaway]', e.code || 'unavailable');
      return res.status(e.safe || (e.code === '23505' ? 409 : 500)).json({
        message: e.safe
          ? e.message
          : e.code === '23505'
            ? 'A request already exists. Refresh to check.'
            : 'Cannot confirm the request. Please refresh the invitation.',
      });
    }
  };
  app.get(guestPath, limit, guestHandler);
  app.post(guestPath, guestLimit, guestHandler);
  const route = (method, url, fn, protect = false) =>
    app[method](
      '/api/giveaways' + url,
      requireAuth,
      limit,
      ...(protect ? [pins] : []),
      async (req, res, next) => {
        try {
          res.set('Cache-Control', 'private, no-store');
          const uid = String(req.session.user.uid || '');
          must(uid, 'Sign in again.', 401);
          if (method === 'post')
            must(
              req.is('application/json') &&
                req.get('X-IA-Gift') === '2' &&
                (!req.get('origin') ||
                  new URL(req.get('origin')).host === req.get('host')),
              'Refresh the page before continuing.',
              403,
            );
          const result = await fn({
            req,
            res,
            next,
            uid,
            b: req.body || {},
            code: req.params.code,
          });
          if (result !== undefined) res.json({ success: true, data: result });
        } catch (e) {
          if (res.headersSent) return next(e);
          const trace = crypto.randomBytes(5).toString('hex');
          if (!e.safe)
            console.error(
              '[Giveaway]',
              trace,
              method,
              url,
              /^[A-Z0-9_]{3,30}$/.test(e.code || '') ? e.code : 'UNKNOWN',
            );
          res.status(e.safe || (e.code === '23505' ? 409 : 500)).json({
            success: false,
            message: e.safe
              ? e.message
              : e.code === '23505'
                ? 'This entry already exists.'
                : `Request not confirmed. Check My giveaways and wallet history before retrying. Reference: ${trace}`,
          });
        }
      },
    );
  route('get', '/mine', async ({ uid, req }) => {
    const page = Math.max(
      0,
      Math.min(10000, parseInt(req.query.page, 10) || 0),
    );
    const { rows } = await pool.query(
      `SELECT g.code,g.slots,g.created_at,g.closed,g.ends,g.item,ends<=now() AS expired,(SELECT count(*)::int FROM cafe_ops.entries e WHERE e.code=g.code) AS requests FROM cafe_ops.gifts g WHERE g.uid=$1 ORDER BY g.created_at DESC NULLS LAST,g.code LIMIT 20 OFFSET $2`,
      [uid, page * 20],
    );
    return rows.map((g) => ({
      code: g.code,
      slots: g.slots,
      created_at: g.created_at,
      ends: g.ends,
      requests: g.requests,
      active: current(g),
      title: current(g) ? g.item.title : 'Previous giveaway',
      status: state(g),
    }));
  });
  route(
    'post',
    '/publish',
    async ({ uid, b }) => {
      must(
        air.giftGuardV2 && data.giftGuardV2,
        'Install both updated purchase routes first.',
      );
      const title = typeof b.title === 'string' ? b.title.trim() : '';
      must(
        title.length >= 2 &&
          title.length <= 70 &&
          [1, 6, 24, 72, 168].includes(b.hours) &&
          typeof b.nonce === 'string' &&
          /^[a-f0-9-]{32,40}$/.test(b.nonce),
        'Enter a title and choose a duration.',
      );
      const checked = await account(pool, uid);
      await verify(checked, b.pin);
      return transaction(pool, async (c) => {
        const locked = await one(
          c,
          'SELECT pin,is_locked FROM public.users WHERE uid=$1 FOR UPDATE',
          [uid],
        );
        must(
          locked && !locked.is_locked && checked.pin === locked.pin,
          'Account changed. Try again.',
        );
        const { groups, slots, total } = await prices(c, b.groups);
        const nonce = 'host2:' + b.nonce;
        const item = {
          version: live,
          title,
          groups,
          total,
          paused: false,
          guests: b.guests === true,
          delivery: b.automatic === true ? 'automatic' : 'manual',
          device: b.device === true || b.automatic === true,
          guestAutoConsent: b.guests === true && b.automatic === true,
        };
        if (item.delivery === 'automatic')
          must(
            b.authorisedKobo === total && b.reserveConfirmed === true,
            'Review and confirm the exact amount.',
          );
        const created = await one(
          c,
          `INSERT INTO cafe_ops.gifts(code,uid,nonce,mode,item,slots,unit,ends) VALUES($1,$2,$3,'draw',$4::jsonb,$5,$6,now()+$7::int*interval '1 hour') ON CONFLICT(uid,nonce) DO NOTHING RETURNING code`,
          [
            random(),
            uid,
            nonce,
            JSON.stringify(item),
            slots,
            groups[0].price,
            b.hours,
          ],
        );
        if (created && item.delivery === 'automatic')
          await funds.fund(c, { code: created.code, uid, item });
        return (
          created ||
          (await one(
            c,
            'SELECT code FROM cafe_ops.gifts WHERE uid=$1 AND nonce=$2',
            [uid, nonce],
          ))
        );
      });
    },
    true,
  );
  route('get', '/view/:code', async ({ uid, code, req }) => {
    const g = await readGift(pool, code);
    must(current(g), 'Giveaway not found or from an earlier version.', 404);
    const owner = g.uid === uid;
    const u = await account(pool, uid);
    const { rows } = await pool.query(
      `SELECT e.id,e.phone,e.participant_uid,e.evidence,e.state,e.updated_at,j.stage,j.request_id,q.state AS air_state,coalesce(q.reason,j.evidence) AS reason,
    CASE WHEN e.state='checking' AND (j.stage IS NULL OR j.stage='manual') THEN (SELECT lower(t.status) FROM public.transactions t WHERE t.uid=$2 AND t.request_id=coalesce(j.request_id,e.id) ORDER BY t.id DESC LIMIT 1) END AS ledger
    FROM cafe_ops.entries e LEFT JOIN cafe_ops.gift_claims_v4 j ON j.entry_id=e.id LEFT JOIN cafe_ops.gift_air_queue_v5 q ON q.entry_id=e.id WHERE e.code=$1 ORDER BY e.updated_at DESC`,
      [code, g.uid],
    );
    const groups = g.item.groups.map((p, i) => ({
      ...visible(p),
      left:
        p.qty -
        rows.filter((e) => e.evidence === String(i) && e.state !== 'missed')
          .length,
    }));
    const requests = rows
      .filter(
        (e) =>
          owner ||
          e.participant_uid === uid ||
          (e.participant_uid == null &&
            e.id === req.session?.giftReceipts?.[code]),
      )
      .map((e) => {
        const sent = ['checking', 'delivered', 'failed'].includes(e.state);
        const status = entryStatus(e, g);
        return {
          guest: owner && e.participant_uid == null,
          id: owner ? e.id : undefined,
          phone: mask(e.phone),
          index: Number(e.evidence),
          status,
          at: e.updated_at,
          ref: owner && sent ? e.request_id || e.id : undefined,
        };
      });
    return {
      code,
      owner,
      automatic: funds.auto(g),
      device: g.item.device || (await funds.policy(pool)).require_browser,
      guestAutoConsent: g.item.guestAutoConsent,
      reserve:
        owner && funds.auto(g) ? await funds.reserve(pool, code) : undefined,
      guests: g.item.guests === true,
      title: g.item.title,
      status: state(g),
      ends: g.ends,
      groups,
      requests,
      phone: mask(phoneOf(u)),
      total: g.item.total,
      canCancel: !rows.some((e) =>
        ['checking', 'delivered', 'failed'].includes(e.state),
      ),
    };
  });
  route('post', '/join/:code', async ({ uid, b, code, req }) => {
    const phone = phoneOf(await account(pool, uid));
    must(
      /^0[789][01]\d{8}$/.test(phone),
      'Check your registered phone number.',
    );
    const job = await transaction(pool, async (c) => {
      const g = await readGift(c, code, true);
      must(
        current(g) && state(g) === 'Open' && g.uid !== uid,
        'This giveaway is not accepting your request.',
      );
      const i = b.index;
      must(
        Number.isInteger(i) && i >= 0 && g.item.groups[i],
        'Select a prize.',
      );
      const { rows } = await c.query(
        'SELECT participant_uid,phone,evidence,state,id FROM cafe_ops.entries WHERE code=$1',
        [code],
      );
      must(
        !rows.some(
          (e) =>
            e.participant_uid === uid ||
            e.phone === phone ||
            (e.id && e.id === req.session?.giftReceipts?.[code]),
        ),
        'You already entered this giveaway.',
      );
      must(
        rows.filter((e) => e.evidence === String(i) && e.state !== 'missed')
          .length < g.item.groups[i].qty,
        'All slots for that prize are taken.',
      );
      const entryId = 'gv' + random();
      await c.query(
        `INSERT INTO cafe_ops.entries(id,code,phone,state,participant_uid,evidence) VALUES($1,$2,$3,'entered',$4,$5)`,
        [entryId, code, phone, uid, String(i)],
      );
      return funds.claim(c, req, g, entryId, phone, i);
    });
    return claimResult(funds, job);
  });
  route('post', '/manage/:code', async ({ uid, b, code }) => {
    await account(pool, uid);
    return transaction(pool, async (c) => {
      const g = await readGift(c, code, true);
      must(current(g) && g.uid === uid, 'Not your giveaway.', 403);
      must(!g.closed && !g.expired, 'This giveaway has ended.');
      if (b.action === 'decline') {
        must(!funds.auto(g));
        must(
          (
            await c.query(
              `UPDATE cafe_ops.entries SET state='missed',updated_at=now() WHERE id=$1 AND code=$2 AND state='entered'`,
              [b.id, code],
            )
          ).rowCount === 1,
        );
        return { declined: true };
      }
      if (b.action === 'allowGuests' || b.action === 'membersOnly') {
        must(
          !funds.auto(g) ||
            b.action !== 'allowGuests' ||
            g.item.guestAutoConsent,
          'Guest automatic delivery was not authorised at funding.',
        );
        g.item.guests = b.action === 'allowGuests';
      } else if (b.action === 'pause' || b.action === 'resume') {
        g.item.paused = b.action === 'pause';
      } else {
        must(['stop', 'cancel'].includes(b.action), 'Invalid action.');
        if (b.action === 'cancel')
          must(
            !(await one(
              c,
              `SELECT 1 FROM cafe_ops.entries WHERE code=$1 AND state IN ('checking','delivered','failed') LIMIT 1`,
              [code],
            )),
            'A prize has already been submitted. Use Stop instead.',
          );
        await funds.close(c, g);
        g.closed = true;
        g.item.endReason = b.action === 'cancel' ? 'Cancelled' : 'Closed';
      }
      await c.query(
        'UPDATE cafe_ops.gifts SET item=$2::jsonb,closed=$3 WHERE code=$1',
        [code, JSON.stringify(g.item), g.closed],
      );
      return { status: state(g) };
    });
  });
  // A signed-in host initiates the ordinary purchase. Never substitute the recipient's session.
  route(
    'post',
    '/send/:code',
    async ({ req, res, next, uid, b, code }) => {
      const g = await readGift(pool, code);
      must(
        current(g) && !funds.auto(g) && g.uid === uid && state(g) === 'Open',
        'Refresh your giveaway first.',
      );
      const e = await one(
        pool,
        `SELECT * FROM cafe_ops.entries WHERE code=$1 AND id=$2 AND state='entered'`,
        [code, b.id],
      );
      must(e, 'This request has changed. Refresh before continuing.');
      const p = g.item.groups[Number(e.evidence)];
      must(p && p.price === b.price, 'Check the price again.');
      const user = await account(pool, uid);
      await verify(user, b.pin);
      must(
        Math.round(Number(user.balance) * 100) >= p.price,
        'Insufficient wallet balance.',
      );
      must(
        /^0[789][01]\d{8}$/.test(e.phone) && /^gv[0-9a-f]{32}$/.test(e.id),
        'Check recipient details before sending.',
      );
      const mapped = await one(
        pool,
        'SELECT request_id FROM cafe_ops.gift_claims_v4 WHERE entry_id=$1',
        [e.id],
      );
      const requestRef = mapped?.request_id || funds.reference(uid);
      const isData = p.kind === 'data',
        router = isData ? data : air;
      must(router.giftGuardV2, 'Purchase integration missing.');
      // Only callable inside the original debit transaction, after its wallet lock.
      res.locals.authorizeGiftV2 = async (c, charge, plan) => {
        const locked = await readGift(c, code, true);
        const host = await one(
          c,
          'SELECT pin,is_locked FROM public.users WHERE uid=$1',
          [uid],
        );
        if (
          !current(locked) ||
          locked.uid !== uid ||
          state(locked) !== 'Open' ||
          !host ||
          host.is_locked ||
          host.pin !== user.pin ||
          Math.round(charge * 100) !== p.price
        )
          return false;
        if (
          isData &&
          (!plan ||
            Number(plan.id) !== p.plan ||
            Number(plan.network_id) !== nets[p.network] ||
            plan.provider !== p.provider ||
            plan.data_plan !== p.providerCode)
        )
          return false;
        if (
          JSON.stringify(locked.item.groups[Number(e.evidence)]) !==
          JSON.stringify(p)
        )
          return false;
        const change = await c.query(
          `UPDATE cafe_ops.entries SET state='checking',updated_at=now() WHERE code=$1 AND id=$2 AND phone=$3 AND evidence=$4 AND state='entered'`,
          [code, e.id, e.phone, e.evidence],
        );
        if (change.rowCount === 1 && !mapped)
          await c.query(
            `INSERT INTO cafe_ops.gift_claims_v4(entry_id,code,request_id,kobo,provider,stage) VALUES($1,$2,$3,$4,$5,'manual')`,
            [e.id, code, requestRef, p.price, p.provider || 'airtime'],
          );
        return change.rowCount === 1;
      };
      req.body = isData
        ? {
            requestId: requestRef,
            data_plan: p.plan,
            phone: e.phone,
            pin: b.pin,
            network: nets[p.network],
          }
        : {
            request_id: requestRef,
            service_id: p.network,
            phone: e.phone,
            amount: p.amount,
          };
      // Keep provider payloads and recipient phone out of this response. The
      // status endpoint reads the original ledger, including asynchronous changes.
      const reply = res.json.bind(res);
      res.json = () =>
        reply(
          res.statusCode < 400
            ? { submitted: true }
            : {
                message:
                  'Not confirmed. Refresh the request and check your transactions before retrying.',
              },
        );
      req.url = isData ? '/purchase' : '/';
      router(req, res, next);
    },
    true,
  );
};
