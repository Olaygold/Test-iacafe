'use strict';
const bcrypt = require('bcrypt');
const express = require('express');
const { promisify } = require('util');
const presets = {
  Viewer: ['orders'],
  Support: ['customers', 'orders', 'referrals'],
  Finance: ['customers', 'orders', 'fund'],
  Custom: [],
};
const permissions = {
  customers: 'View customer directory and activity',
  edit: 'Edit customer names and phone numbers',
  orders: 'View orders and pending transactions',
  referrals: 'View referral records',
  fund: 'Credit wallets through manual funding',
};
const fields = 'id,name,email,role,permissions,active,must_change,version,created_at,updated_at,last_login';
const owner = (req) => req.session?.admin?.role === 'admin';
const fail = (code, msg) => {
  throw Object.assign(Error(msg), { publicCode: code });
};
const check = (yes, msg = 'Invalid input') => {
  if (!yes) fail(400, msg);
};
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (e) {
    if (res.headersSent) return next(e);
    if (e.code === '23505')
      return res.status(409).json({ success: false, msg: 'This staff email is already registered.' });
    if (!e.publicCode) console.error('Staff service:', e.code || e.name);
    res
      .status(e.publicCode || 503)
      .json({
        success: false,
        msg: e.publicCode ? e.message : 'Team service unavailable. Check the staff migration and database.',
      });
  }
};
const validPassword = (s) =>
  check(
    typeof s === 'string' && s.trim().length >= 12 && Buffer.byteLength(s) <= 72 && !s.includes('\0'),
    'Use at least 12 characters and no more than 72 bytes.',
  );
const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const ownEmail = () => norm(process.env.ADMIN_EMAIL);
const call = (s, m) => promisify(s[m]).call(s);
const allowedOrigin = (req) => {
  try {
    const origin = req.get('origin');
    return (
      (!origin || new URL(origin).origin === `${req.protocol}://${req.get('host')}`) &&
      !['cross-site', 'same-site'].includes(req.get('sec-fetch-site'))
    );
  } catch {
    return false;
  }
};
function input(b) {
  const name = typeof b.name === 'string' ? b.name.trim() : '',
    email = norm(b.email),
    role = b.role;
  check(name.length >= 2 && name.length <= 100, 'Enter a staff name.');
  check(
    email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email !== ownEmail(),
    'Use a valid email different from the owner.',
  );
  check(typeof role === 'string' && Object.hasOwn(presets, role), 'Choose a role.');
  let list = role === 'Custom' ? b.permissions : presets[role];
  check(
    Array.isArray(list) &&
      list.length &&
      list.every((k) => typeof k === 'string' && Object.hasOwn(permissions, k)),
    'Choose at least one valid permission.',
  );
  if (list.includes('edit') || list.includes('fund'))
    check(list.includes('customers'), 'Customer access is required for editing or funding.');
  return [name, email, role, [...new Set(list)]];
}
async function log(db, id, actor, action, target = '', result = 'ok') {
  const r = await db.query(
    'INSERT INTO ia_team.activity(staff_id,actor,action,target,outcome) VALUES($1,$2,$3,$4,$5) RETURNING id',
    [id, actor, action, String(target).slice(0, 420), result],
  );
  return r.rows[0].id;
}
module.exports = function teamService(pool) {
  const router = express.Router();
  async function tx(work) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const r = await work(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async function resolve(req) {
    const s = req.session?.staff;
    if (!s || !s.id || !Number.isFinite(s.until) || s.until <= Date.now()) return null;
    const { rows } = await pool.query(
      `SELECT ${fields} FROM ia_team.accounts WHERE id=$1 AND version=$2 AND active`,
      [s.id, s.version],
    );
    const x = rows[0];
    return x && x.email !== ownEmail() ? x : null;
  }
  const login = wrap(async (req, res) => {
    const { password, email } = req.body || {},
      bad = () => res.redirect('/admin?error=Invalid%20credentials');
    if (!allowedOrigin(req) || !norm(email) || typeof password !== 'string' || !password) return bad();
    const root = email === process.env.ADMIN_EMAIL && password === process.env.ADMIN_PASS;
    let staff;
    if (!root) {
      if (
        norm(email) === ownEmail() ||
        norm(email).length > 254 ||
        Buffer.byteLength(password) > 72 ||
        password.includes('\0')
      )
        return bad();
      const rec = (
        await pool.query(
          'SELECT id,email,active,version,password_hash FROM ia_team.accounts WHERE email=$1',
          [norm(email)],
        )
      ).rows[0];
      const ok = await bcrypt.compare(
        password,
        rec?.password_hash || '$2b$12$KIXx4G7qf6Xl5T4RnZVrRea4pgF68uZEQxLZl9e3o838poJbC6AGu',
      );
      if (!rec?.active || !ok) {
        if (rec) await log(pool, rec.id, 'Sign-in attempt', 'Login', rec.email, 'denied');
        return bad();
      }
      staff = await tx(async (c) => {
        const r = await c.query(
          'UPDATE ia_team.accounts SET last_login=now() WHERE id=$1 AND version=$2 AND active RETURNING id,version',
          [rec.id, rec.version],
        );
        if (!r.rowCount) return null;
        await log(c, rec.id, rec.email, 'Login');
        return r.rows[0];
      });
      if (!staff) return bad();
    }
    const user = req.session.user;
    await call(req.session, 'regenerate');
    if (user && root) req.session.user = user;
    if (root) req.session.admin = { email, role: 'admin', loginTime: Date.now() };
    else req.session.staff = { ...staff, until: Date.now() + 8 * 3600000 };
    await call(req.session, 'save');
    res.redirect(root ? '/admin/dashboard' : '/admin/work');
  });
  const logout = wrap(async (req, res) => {
    const s = req.session.staff;
    if (s) {
      await call(req.session, 'destroy');
      await log(pool, s.id, 'Staff #' + s.id, 'Sign out').catch(() => {});
    } else {
      req.session.admin = null;
      await call(req.session, 'save');
    }
    res.redirect('/admin');
  });
  const work = wrap(async (req, res, next) => {
    if (!(await resolve(req))) {
      delete req.session.staff;
      return res.redirect('/admin');
    }
    next();
  });
  // Team writes require a same-origin custom header, never a client-supplied role.
  router.use(
    wrap(async (req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      if (
        req.method !== 'GET' &&
        (!allowedOrigin(req) || req.get('X-IA-Team') !== '1' || !req.is('application/json'))
      )
        fail(403, 'Invalid request origin or format.');
      if (!owner(req)) {
        req.member = await resolve(req);
        if (!req.member) fail(401, 'Sign in again.');
      }
      next();
    }),
  );
  router.get('/me', (req, res) =>
    res.json({ success: true, member: req.member || null, permissions, presets }),
  );
  router.post(
    '/password',
    wrap(async (req, res) => {
      const x = req.member;
      if (!x) fail(403, 'Staff only.');
      const { current, password } = req.body;
      validPassword(password);
      check(
        typeof current === 'string' && current !== password && Buffer.byteLength(current) <= 72,
        'Choose a different password.',
      );
      const old = await pool.query('SELECT password_hash FROM ia_team.accounts WHERE id=$1', [x.id]);
      if (!(await bcrypt.compare(current, old.rows[0].password_hash)))
        fail(403, 'Current password is incorrect.');
      const hash = await bcrypt.hash(password, 12);
      await tx(async (c) => {
        const r = await c.query(
          'UPDATE ia_team.accounts SET password_hash=$1,must_change=false,version=version+1,updated_at=now() WHERE id=$2 AND version=$3 AND active',
          [hash, x.id, x.version],
        );
        if (!r.rowCount) fail(409, 'Account changed. Sign in again.');
        await log(c, x.id, x.email, 'Changed password • sessions revoked');
      });
      await call(req.session, 'destroy');
      res.json({ success: true });
    }),
  );
  router.use((req, res, next) =>
    owner(req) ? next() : res.status(403).json({ success: false, msg: 'Owner access required.' }),
  );
  router.get(
    '/',
    wrap(async (req, res) => {
      const r = await pool.query(`SELECT ${fields} FROM ia_team.accounts ORDER BY id DESC`);
      res.json({ success: true, accounts: r.rows, presets, permissions });
    }),
  );
  router.get(
    '/activity',
    wrap(async (req, res) => {
      const { id, before } = req.query;
      for (const v of [id, before]) if (v) check(/^\d{1,18}$/.test(v));
      const r = await pool.query(
        'SELECT * FROM ia_team.activity WHERE ($1::bigint IS NULL OR staff_id=$1) AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT 51',
        [id || null, before || null],
      );
      res.json({ success: true, rows: r.rows.slice(0, 50), more: r.rows.length > 50 });
    }),
  );
  router.post(
    '/',
    wrap(async (req, res) => {
      const args = input(req.body);
      validPassword(req.body.password);
      const hash = await bcrypt.hash(req.body.password, 12);
      await tx(async (c) => {
        const {
          rows: [x],
        } = await c.query(
          'INSERT INTO ia_team.accounts(name,email,role,permissions,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING id',
          [...args, hash],
        );
        await log(c, x.id, req.session.admin.email, 'Created staff', args.slice(1).join(' · '));
      });
      res.status(201).json({ success: true });
    }),
  );
  router.post(
    '/:id',
    wrap(async (req, res) => {
      const { id } = req.params,
        { action, version, password } = req.body;
      check(/^\d{1,18}$/.test(id) && Number.isInteger(version));
      let set,
        values = [],
        target = '';
      switch (action) {
        case 'edit':
          values = input(req.body);
          set = 'name=$3,email=$4,role=$5,permissions=$6,';
          target = values.join(' · ');
          break;
        case 'reset':
          validPassword(password);
          values = [await bcrypt.hash(password, 12)];
          set = 'password_hash=$3,must_change=true,';
          break;
        case 'enable':
        case 'disable':
          values = [action === 'enable'];
          set = 'active=$3,';
          break;
        case 'revoke':
          set = '';
          break;
        default:
          fail(400, 'Unknown account action.');
      }
      await tx(async (c) => {
        const r = await c.query(
          `UPDATE ia_team.accounts SET ${set}version=version+1,updated_at=now() WHERE id=$1 AND version=$2 RETURNING email`,
          [id, version, ...values],
        );
        if (!r.rowCount) fail(409, 'Staff record changed. Refresh before retrying.');
        await log(c, id, req.session.admin.email, 'Owner: ' + action, target || r.rows[0].email);
      });
      res.json({ success: true });
    }),
  );
  // Only these exact operations can cross the staff boundary. No admin role is added to a staff session.
  const grant = wrap(async (req, res, next) => {
    if (!req.session.staff || owner(req)) return next();
    const x = await resolve(req);
    if (!x) fail(401, 'Session ended.');
    const p = req.path,
      m = req.method,
      b = req.body || {};
    let key = '',
      target = '';
    if (m === 'GET') {
      if (/^\/users(?:\/[a-zA-Z0-9_-]{1,128})?$/.test(p)) {
        key = 'customers';
        target = p.split('/')[2] || '';
      } else if (['/transactions', '/transactions/pending'].includes(p)) key = 'orders';
      else if (['/referrals', '/referrals/transactions'].includes(p)) key = 'referrals';
      else if (p === '/manual-funding/recent') key = 'fund';
    } else if (m === 'PATCH' && /^\/users\/[a-zA-Z0-9_-]{1,128}$/.test(p)) {
      key = 'edit';
      target = p.split('/')[2];
    } else if (m === 'POST' && p === '/manual-funding/credit') {
      key = 'fund';
      target = typeof b.uid === 'string' ? b.uid : '';
    }
    if (
      !key ||
      x.must_change ||
      !x.permissions.includes(key) ||
      (m !== 'GET' && (!allowedOrigin(req) || req.get('X-IA-Team') !== '1' || !req.is('application/json')))
    ) {
      await log(pool, x.id, x.email, m + ' ' + (key || 'restricted operation'), target, 'denied');
      fail(403, 'Not assigned to this account.');
    }
    if (key === 'edit') {
      const keys = Object.keys(b);
      check(
        keys.length > 0 &&
          keys.every(
            (k) =>
              ['phone', 'full_name'].includes(k) &&
              typeof b[k] === 'string' &&
              b[k].trim().length >= 2 &&
              b[k].length <= 100,
          ),
        'Only name and phone can be changed.',
      );
      if (b.phone) check(/^\+?\d{7,15}$/.test(b.phone), 'Enter a valid phone number.');
      target += ' · ' + keys.join(', ');
    }
    if (key === 'fund' && m === 'POST') {
      check(
        /^[\w-]{1,128}$/.test(target) &&
          Number.isFinite(b.amount) &&
          b.amount >= 2000 &&
          Number.isSafeInteger(Math.round(b.amount * 100)) &&
          typeof b.ref === 'string' &&
          b.ref.trim().length > 0 &&
          b.ref.length <= 100,
        'Check customer, amount and payment reference.',
      );
      target += ` · NGN ${b.amount} · ${b.ref}`;
    }
    const id = await log(
      pool,
      x.id,
      x.email,
      m +
        ' ' +
        (key === 'edit'
          ? 'customer details'
          : p
              .split('/')
              .slice(1, key === 'customers' ? 2 : 4)
              .join('/')),
      target,
      'started',
    );
    const complete = (status) =>
      pool
        .query("UPDATE ia_team.activity SET outcome=$1 WHERE id=$2 AND outcome='started'", [status, id])
        .catch(() => console.error('Staff outcome unavailable', id));
    res.once('finish', () => complete('HTTP ' + res.statusCode));
    res.once('close', () => {
      if (!res.writableFinished) complete('interrupted');
    });
    res.set('Cache-Control', 'private, no-store');
    req.staffGrant = key;
    next();
  });
  return { login, logout, router, work, grant };
};
