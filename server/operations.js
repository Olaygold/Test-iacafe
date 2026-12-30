'use strict';
const bcrypt = require('bcrypt');
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { atomic } = require('../lib/settle');
const grants = ['overview', 'customers', 'orders', 'rates', 'audit'];
const publicFields = 'email,permissions,active,revision';
const ownerEmail = () =>
  String(process.env.ADMIN_EMAIL || '')
    .trim()
    .toLowerCase();
function check(ok, status = 400, message = 'Invalid input') {
  if (!ok) throw Object.assign(Error(message), { opsStatus: status });
}
const handle = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch((err) => {
    if (!err.opsStatus) console.error('Operations failure', err.code || err.name);
    res
      .status(err.opsStatus || 503)
      .json({ message: err.opsStatus ? err.message : 'Operations temporarily unavailable' });
  });
const digest = (s) => crypto.createHash('sha256').update(s).digest();
exports.login = (pool) =>
  handle(async (req, res) => {
    const email = String(req.body?.email || '')
        .trim()
        .toLowerCase(),
      password = req.body?.password;
    const denied = () => res.redirect('/admin?error=Invalid%20credentials');
    if (!email || typeof password !== 'string' || !password || password.length > 256)
      return denied();
    const owner = email === ownerEmail();
    let revision;
    if (owner) {
      const hash = process.env.ADMIN_PASSWORD_HASH;
      if (
        hash
          ? Buffer.byteLength(password) > 72 || !(await bcrypt.compare(password, hash))
          : !process.env.ADMIN_PASS ||
            !crypto.timingSafeEqual(digest(password), digest(process.env.ADMIN_PASS))
      )
        return denied();
    } else {
      const staff = (
        await pool.query(
          'SELECT password_hash,revision FROM cafe_ops.staff WHERE email=$1 AND active',
          [email],
        )
      ).rows[0];
      if (
        !staff ||
        Buffer.byteLength(password) > 72 ||
        !(await bcrypt.compare(password, staff.password_hash))
      )
        return denied();
      revision = staff.revision;
    }
    await new Promise((resolve, reject) =>
      req.session.regenerate((err) => (err ? reject(err) : resolve())),
    );
    req.session.admin = { email, role: owner ? 'admin' : 'staff', revision, loginTime: Date.now() };
    await new Promise((resolve, reject) =>
      req.session.save((err) => (err ? reject(err) : resolve())),
    );
    res.redirect('/admin/operations');
  });
async function writeLog(c, email, action, subject, reason, before, after) {
  await c.query(
    'INSERT INTO cafe_ops.audit(actor,action,subject,reason,previous,current_value) VALUES($1,$2,$3,$4,$5,$6)',
    [email, action, subject, reason, before, after],
  );
}
exports.writeLog = writeLog;
function reason(body) {
  const text = body?.reason;
  check(
    typeof text === 'string' && text.trim().length >= 6 && text.length <= 300,
    400,
    'Enter a reason (6–300 characters)',
  );
  return text.trim();
}
exports.mount = (app, pool, _requireAdmin, sendPage) => {
  const router = express.Router();
  const identify = handle(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const a = req.session?.admin;
    check(
      a && Number.isFinite(a.loginTime) && Date.now() - a.loginTime < 28800000,
      401,
      'Sign in again',
    );
    const owner = a.role === 'admin' && a.email === ownerEmail();
    let permissions = grants;
    if (!owner) {
      check(a.role === 'staff', 403, 'Access denied');
      const row = (
        await pool.query(
          'SELECT permissions FROM cafe_ops.staff WHERE email=$1 AND active AND revision=$2',
          [a.email, a.revision],
        )
      ).rows[0];
      check(row, 401, 'Permissions changed. Sign in again.');
      permissions = row.permissions;
    }
    req.actor = { email: a.email, owner, permissions };
    next();
  });
  app.use(['/admin', '/api/admin'], (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('origin');
      if (
        req.get('sec-fetch-site') === 'cross-site' ||
        (origin && origin !== `${req.protocol}://${req.get('host')}`)
      )
        return res.sendStatus(403);
    }
    next();
  });
  app.get('/admin/operations', identify, (req, res) =>
    sendPage(res, path.join(__dirname, '../admin/operations.html')),
  );
  app.use('/api/admin/ops', identify, router);
  app.use('/api/admin', identify, (req, res, next) =>
    req.actor.owner ? next() : res.sendStatus(403),
  );
  const allow = (key) => (req, res, next) =>
    req.actor.owner || req.actor.permissions.includes(key)
      ? next()
      : res.status(403).json({ message: 'Access denied' });
  router.use((req, res, next) => {
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      (!req.is('application/json') || req.get('X-IA-Console') !== '1')
    )
      return res.sendStatus(403);
    next();
  });
  require('./owner').mount({router,pool,handle,allow,check,reason,writeLog});
  require('./delivery.admin')({router,pool,allow,handle,check,writeLog});
  require('./reports')({ router, pool, allow, handle, check, reason, writeLog });
  router.get('/me', (req, res) => res.json(req.actor));
  router.get(
    '/overview',
    allow('overview'),
    handle(async (_, res) => {
      res.json(
        (
          await pool.query(`SELECT count(*) AS users,count(*) FILTER(WHERE NOT is_locked) AS unlocked,coalesce(sum(balance),0) AS liabilities,
 count(*) FILTER(WHERE last_active_at>=now()-interval '30 days') AS active_month,
 (SELECT count(*) FROM api_transactions) AS api_orders,
 (SELECT json_build_object('orders',count(*),'successful',count(*) FILTER(WHERE lower(status) IN ('success','successful','completed','delivered','completed-api','success-api')),'failed',count(*) FILTER(WHERE lower(status) IN ('failed','rejected','declined')),'pending',count(*) FILTER(WHERE lower(status) IN ('pending','processing','review','under_review','processing-api')),'returned',count(*) FILTER(WHERE lower(status) IN ('refunded','reversed','refunded-api')),'volume',coalesce(sum(amount),0)) FROM transactions) AS ledger FROM users`)
        ).rows[0],
      );
    }),
  );
  router.get(
    '/activity',
    allow('overview'),
    handle(async (_, res) => {
      res.json(
        (
          await pool.query(
            `SELECT type,status,count(*) AS orders,sum(amount) AS volume FROM transactions WHERE created_at>=now()-interval '24 hours' GROUP BY type,status ORDER BY orders DESC`,
          )
        ).rows,
      );
    }),
  );
  for (const section of ['customers', 'orders', 'audit'])
    router.get(
      '/' + section,
      allow(section),
      handle(async (req, res) => {
        const q = String(req.query.q || '')
            .trim()
            .slice(0, 100),
          page = Number(req.query.page || 0);
        check(Number.isInteger(page) && page >= 0 && page < 10000);
        const query = {
          customers: `SELECT uid,full_name,email,phone,is_locked FROM users WHERE ($3::boolean IS NULL OR is_locked=$3) AND ($1='' OR email ILIKE $1||'%' OR phone::text=$1 OR uid::text=$1 OR full_name ILIKE $1||'%') ORDER BY created_at DESC,uid`,
          orders: `SELECT id,created_at,request_id,type,service_id,phone,amount,status FROM transactions WHERE ($1='' OR id::text=$1 OR transaction_ref=$1 OR request_id=$1 OR phone::text=$1 OR uid::text=$1) AND ($3='' OR ${require('../lib/paymentState').sql()}=lower($3)) AND ($4='' OR lower(type::text)=lower($4)) AND ($5='' OR service_id::text=$5) AND ($6::date IS NULL OR created_at >= $6::date) AND ($7::date IS NULL OR created_at < $7::date+1) ORDER BY created_at DESC,id DESC`,
          audit: `SELECT created_at,actor,action,subject,reason,previous,current_value FROM cafe_ops.audit WHERE $1='' OR actor=$1 OR subject=$1 ORDER BY id DESC`,
        }[section];
        const values = [q, page * 25];
        if (section === 'customers')
          values.push({ locked: true, open: false }[req.query.state] ?? null);
        if (section === 'orders')
          values.push(
            ...['status', 'service', 'network'].map((k) =>
              String(req.query[k] || '')
                .trim()
                .slice(0, 60),
            ),
            req.query.from || null,
            req.query.to || null,
          );
        if(section==='orders'&&values[2])values[2]=require('../lib/paymentState').filter(values[2]);
        const { rows } = await pool.query(query + ' LIMIT 26 OFFSET $2', values);
        if(section==='orders')for(const t of rows)t.outcome=require('../lib/paymentState').label(t.status);
        res.json({ rows: rows.slice(0, 25), more: rows.length > 25 });
      }),
    );
  router.get(
    '/team',
    allow('owner'),
    handle(async (_, res) =>
      res.json(
        (await pool.query(`SELECT ${publicFields} FROM cafe_ops.staff ORDER BY email`)).rows,
      ),
    ),
  );
  router.post(
    '/team',
    allow('owner'),
    handle(async (req, res) => {
      const { password, permissions, active, revision } = req.body,
        why = reason(req.body),
        email = String(req.body.email || '')
          .toLowerCase()
          .trim();
      check(
        email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email !== ownerEmail(),
      );
      check(
        Array.isArray(permissions) &&
          permissions.length <= grants.length &&
          permissions.every((k) => grants.includes(k)) &&
          typeof active === 'boolean' &&
          (!active || permissions.length),
      );
      check(
        (revision && !password) ||
          (typeof password === 'string' &&
            password.length >= 12 &&
            Buffer.byteLength(password) <= 72),
        400,
        'Use a password of 12–72 bytes',
      );
      const hash = password ? await bcrypt.hash(password, 12) : null;
      await atomic(pool, async (c) => {
        const before = (
          await c.query(`SELECT ${publicFields} FROM cafe_ops.staff WHERE email=$1 FOR UPDATE`, [
            email,
          ])
        ).rows[0];
        check(
          (before?.revision || 0) === revision,
          409,
          'Staff details changed. Reload this page.',
        );
        const result = before
          ? await c.query(
              `UPDATE cafe_ops.staff SET permissions=$2,active=$3,password_hash=coalesce($4,password_hash),revision=revision+1 WHERE email=$1 RETURNING ${publicFields}`,
              [email, permissions, active, hash],
            )
          : await c.query(
              `INSERT INTO cafe_ops.staff(email,permissions,active,password_hash) VALUES($1,$2,$3,$4) RETURNING ${publicFields}`,
              [email, permissions, active, hash],
            );
        await writeLog(
          c,
          req.actor.email,
          !before ? 'staff.created' : hash ? 'staff.password_reset' : 'staff.changed',
          email,
          why,
          before,
          result.rows[0],
        );
      });
      res.json({ ok: true });
    }),
  );
  router.get(
    '/rates',
    allow('rates'),
    handle(async (_, res) =>
      res.json(
        (await pool.query('SELECT key,value,unit,revision FROM cafe_ops.rates ORDER BY key')).rows,
      ),
    ),
  );
  router.post(
    '/rates',
    allow('rates'),
    handle(async (req, res) => {
      const { key, value, revision } = req.body,
        why = reason(req.body);
      check(
        typeof key === 'string' &&
          /^\d{1,7}(\.\d{1,2})?$/.test(String(value)) &&
          ['number', 'string'].includes(typeof value),
      );
      await atomic(pool, async (c) => {
        if (!req.actor.owner)
          check(
            (
              await c.query(
                "SELECT 1 FROM cafe_ops.staff WHERE email=$1 AND revision=$2 AND active AND 'rates'=ANY(permissions) FOR SHARE",
                [req.actor.email, req.session.admin.revision],
              )
            ).rowCount,
            403,
            'Access changed',
          );
        if (key === 'spin.web.chance') check(Number(value) > 0, 400, 'Spin price must be positive');
        const row = (await c.query('SELECT * FROM cafe_ops.rates WHERE key=$1 FOR UPDATE', [key]))
          .rows[0];
        check(row && row.revision === revision, 409, 'Rate changed. Refresh before editing.');
        check(
          row.unit === '%' ? Number(value) < 100 : Number(value) <= 1000000,
          400,
          'Rate outside permitted range',
        );
        const result = await c.query(
          'UPDATE cafe_ops.rates SET value=$2,revision=revision+1 WHERE key=$1 RETURNING *',
          [key, value],
        );
        await writeLog(c, req.actor.email, 'rate.changed', key, why, row, result.rows[0]);
      });
      res.json({ ok: true });
    }),
  );
};
