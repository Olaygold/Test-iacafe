'use strict';
const { Router } = require('express'),
  { randomUUID } = require('node:crypto'),
  multer = require('multer'),
  rateLimit = require('express-rate-limit');
const { config, valid, categories, states, errors } = require('../email/config'),
  { atomic } = require('../lib/settle'),
  { writeLog } = require('./operations');
const { pool } = require('../db');
const router = Router();
const check = (test, msg, status = 400) => {
  if (!test) throw Object.assign(Error(msg), { mailStatus: status });
};
const wrap = (fn) => async (req, res) => {
  try {
    const data = await fn(req, res);
    if (!res.headersSent) res.json({ success: true, ...data });
  } catch (e) {
    const status = e.mailStatus || (e.mailCode ? 502 : 503);
    if (status === 503) console.error('Mail console unavailable', e.code || e.name);
    res
      .status(status)
      .json({
        success: false,
        msg:
          e.mailStatus || e.mailCode
            ? e.message
            : 'Mail console unavailable. Check migration 011 and database permissions.',
      });
  }
};
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const a = req.session?.admin;
  if (
    !config().owner ||
    a?.role !== 'admin' ||
    a.email !== config().owner ||
    !Number.isFinite(a.loginTime) ||
    Date.now() - a.loginTime >= 28800000
  )
    return res.status(403).json({ msg: 'Owner sign-in required.' });
  if (req.method !== 'GET' && req.get('x-ia-console') !== '1') return res.sendStatus(403);
  next();
});
const limit = rateLimit({
  windowMs: 600000,
  max: 10,
  message: { msg: 'Please wait before sending again.' },
});
const audit = (db, req, action, subject, before = null, after = null) =>
  writeLog(
    db,
    req.session.admin.email,
    'mail.' + action,
    subject,
    'Email centre: ' + action,
    before,
    after,
  );
router.get(
  '/summary',
  wrap(async () => {
    const control = (
      await pool.query(
        "select *,coalesce(worker_at>now()-interval '2 minutes',false) as running from cafe_ops.mail_control",
      )
    ).rows[0];
    const counts = (
      await pool.query(
        `select count(*)::int total,count(*) filter(where state='delivered')::int delivered,count(*) filter(where state in ('accepted','sending','delayed'))::int pending,count(*) filter(where state not in ('accepted','delivered','sending','delayed'))::int issues from cafe_ops.mail_log where created_at>=now()-interval '24 hours'`,
      )
    ).rows[0];
    return { control, counts, configuration: config(), categories, states };
  }),
);
router.post(
  '/settings',
  wrap((req) =>
    atomic(pool, async (c) => {
      const { transactional, campaigns, welcome, revision } = req.body;
      check(
        [transactional, campaigns, welcome].every((v) => typeof v === 'boolean') &&
          Number.isInteger(revision),
        'Check your settings.',
      );
      const prev = (
        await c.query(
          'select revision,transactional,campaigns,welcome from cafe_ops.mail_control for update',
        )
      ).rows[0];
      check(prev.revision === revision, 'Settings changed. Refresh first.', 409);
      const next = (
        await c.query(
          'update cafe_ops.mail_control set transactional=$1,campaigns=$2,welcome=$3,revision=revision+1 returning revision,transactional,campaigns,welcome',
          [transactional, campaigns, welcome],
        )
      ).rows[0];
      await audit(c, req, 'settings', 'delivery', prev, next);
      return { control: next };
    }),
  ),
);
router.post(
  '/test',
  limit,
  wrap(async (req) => {
    await audit(pool, req, 'test', 'owner');
    await require('../email/email').sendEmail({
      to: config().owner,
      category: 'test',
      subject: 'IA CAFÉ • Mail test',
      html: require('../email/templates').test(),
    });
    return { msg: 'Accepted by Resend. Check the owner inbox and activity for delivery.' };
  }),
);
const fields = [
  'created_at',
  'category',
  'recipient',
  'state',
  'error_code',
  'attempts',
  'id',
  'provider_id',
  'updated_at',
];
router.get(
  '/issues',
  wrap(async (req) => {
    const { days = '7' } = req.query;
    check(['1', '7', '30', '90'].includes(days), 'Invalid period.');
    const result = await pool.query(
      `select state,error_code,count(*)::int amount,max(updated_at) latest from cafe_ops.mail_log where created_at>=now()-$1::int*interval '1 day' and state not in ('sending','accepted','delivered','delayed') group by state,error_code order by amount desc,latest desc`,
      [days],
    );
    return {
      groups: result.rows.map((row) => ({
        ...row,
        detail: errors[row.error_code] || 'Check the provider for details.',
      })),
    };
  }),
);
async function activity(req, csv = false) {
  const { state = '', category = '', days = '7', q = '', issue = '' } = req.query;
  check(!issue || Object.hasOwn(errors, issue), 'Invalid issue type.');
  check(
    ['1', '7', '30', '90'].includes(days) &&
      (!category || categories.includes(category)) &&
      (!state || state === 'issues' || states.includes(state)) &&
      typeof q === 'string' &&
      q.length <= 100,
    'Check filters.',
  );
  const offset = csv ? 0 : Number(req.query.offset || 0);
  check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 1000000, 'Invalid page.');
  const limit = csv ? 10000 : 25;
  const { rows } = await pool.query(
    `select ${fields.join(',')} from cafe_ops.mail_log where created_at>=now()-$1::int*interval '1 day' and ($2='' or category=$2) and ($3='' or state=$3 or ($3='issues' and state not in ('sending','accepted','delivered','delayed'))) and ($4='' or position(lower($4) in lower(recipient||' '||id::text||' '||coalesce(provider_id,'')))>0) and ($7='' or error_code=$7) order by created_at desc,id desc limit $5 offset $6`,
    [days, category, state, q.trim(), limit + 1, offset, issue],
  );
  return {
    more: rows.length > limit,
    items: rows.slice(0, limit).map((r) => ({ ...r, detail: errors[r.error_code] || '' })),
  };
}
router.get(
  '/activity',
  wrap((req) => activity(req)),
);
router.get(
  '/activity.csv',
  wrap(async (req, res) => {
    const { items, more } = await activity(req, true);
    check(!more, 'Over 10,000 rows. Narrow the filters.', 413);
    await audit(pool, req, 'export', 'masked activity', null, { rows: items.length });
    const safe = (v) =>
      '"' +
      String(v instanceof Date ? v.toISOString() : (v ?? ''))
        .replace(/[\r\n]/g, ' ')
        .replace(/^([\s]*[=+@-])/, "'$1")
        .replaceAll('"', '""') +
      '"';
    const cols = [...fields, 'detail'];
    res
      .type('text/csv')
      .attachment('ia-cafe-mail.csv')
      .send(
        '\ufeff' +
          [cols.join(','), ...items.map((r) => cols.map((k) => safe(r[k])).join(','))].join('\r\n'),
      );
  }),
);
router.get(
  '/users',
  wrap(async (req) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2 || q.length > 100) return { data: [] };
    return {
      data: (
        await pool.query(
          `select uid,full_name,email from users where is_locked is not true and is_dummy is not true and email is not null and (position(lower($1) in lower(full_name||' '||email||' '||uid))>0) order by email limit 12`,
          [q],
        )
      ).rows,
    };
  }),
);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 3, fileSize: 2 * 1024 * 1024, fields: 10, fieldSize: 50000 },
}).array('attachments', 3);
router.post(
  '/send',
  limit,
  (req, res, next) =>
    upload(req, res, (e) => (e ? res.status(400).json({ msg: 'Maximum 3 files of 2 MB each.' }) : next())),
  wrap(async (req) => {
    const {
      subject,
      body,
      recipientsType,
      emails = '',
      schedule,
      nonce,
      layout = 'default',
      color = '#076552',
    } = req.body;
    check(
      typeof subject === 'string' &&
        subject.trim() &&
        subject.length <= 160 &&
        !/[\r\n]/.test(subject) &&
        typeof body === 'string' &&
        body.trim() &&
        body.length <= 12000,
      'Enter a subject and message.',
    );
    check(
      ['default', 'minimal'].includes(layout) &&
        /^#[0-9a-f]{6}$/i.test(color) &&
        ['all', 'custom'].includes(recipientsType) &&
        typeof emails === 'string' &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(nonce),
      'Invalid notice settings.',
    );
    check(!req.body.cc && !req.body.recurring, 'Only one-time, private notices are supported.');
    const all = recipientsType === 'all';
    check(!all || req.body.confirmAll === 'SEND ALL', 'Confirm the full audience first.');
    const due = schedule ? Date.parse(schedule) : Date.now();
    check(
      Number.isFinite(due) && (!schedule || due > Date.now()) && due <= Date.now() + 90 * 86400000,
      'Schedule within the next 90 days.',
    );
    const selected = [
      ...new Set(
        emails
          .split(',')
          .map((v) => v.trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    check(
      all || (selected.length > 0 && selected.length <= 200 && selected.every(valid)),
      'Choose 1 to 200 registered recipients.',
    );
    const files = (req.files || []).map((f) => {
      const b = f.buffer;
      check(
        (/\.pdf$/i.test(f.originalname) && b.subarray(0, 5).toString() === '%PDF-') ||
          (/\.png$/i.test(f.originalname) && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ||
          (/\.jpe?g$/i.test(f.originalname) && b.length > 2 && b.readUInt16BE(0) === 0xffd8),
        'Use PDF, JPEG or PNG attachments only.',
      );
      return { filename: f.originalname.replace(/[^a-z0-9_.-]/gi, '_'), content: b.toString('base64') };
    });
    const cfg = config();
    check(cfg.mode === 'live' && cfg.from && cfg.key, 'Live mail is not configured.', 409);
    return atomic(pool, async (c) => {
      const ready = (
        await c.query(
          "select campaigns and worker_at>now()-interval '2 minutes' as ok from cafe_ops.mail_control for update",
        )
      ).rows[0];
      check(ready?.ok, 'Enable notices and start the email worker first.', 409);
      const prev = (await c.query('select total from cafe_ops.mail_campaigns where id=$1', [nonce]))
        .rows[0];
      if (prev) return { msg: 'Already recorded.', total: prev.total };
      const list = (
        await c.query(
          `select distinct lower(trim(email)) as address from users where email is not null and is_locked is not true and is_dummy is not true and ($1 or lower(trim(email))=any($2::text[])) limit 10001`,
          [all, selected],
        )
      ).rows
        .map((x) => x.address)
        .filter(valid);
      check(
        list.length && list.length <= 10000 && (all || list.length === selected.length),
        'No eligible audience, unknown account or more than 10,000 recipients.',
      );
      await c.query(
        'insert into cafe_ops.mail_campaigns(id,subject,content,files,created_by,due,total,template,color) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [
          nonce,
          subject.trim(),
          body,
          JSON.stringify(files),
          cfg.owner,
          new Date(due),
          list.length,
          layout,
          color,
        ],
      );
      await c.query(
        'insert into cafe_ops.mail_queue(id,campaign_id,recipient,due) select id,$1,email,$2 from unnest($3::uuid[],$4::text[]) as t(id,email)',
        [nonce, new Date(due), list.map(() => randomUUID()), list],
      );
      await audit(c, req, 'queue', nonce, null, { total: list.length, scheduled: !!schedule });
      return { msg: `Queued ${list.length} individual notices.`, total: list.length };
    });
  }),
);
router.get(
  '/campaigns',
  wrap(async () => ({
    campaigns: (
      await pool.query(
        `select m.id,m.subject,m.due,m.cancelled,m.total,count(*) filter(where q.state='queued')::int waiting,count(*) filter(where q.state='accepted')::int accepted,count(*) filter(where q.state='sending')::int sending,count(*) filter(where q.state in ('failed','unknown','skipped'))::int issues from cafe_ops.mail_campaigns m join cafe_ops.mail_queue q on q.campaign_id=m.id group by m.id order by m.created_at desc limit 100`,
      )
    ).rows,
  })),
);
router.delete(
  '/campaigns/:id',
  wrap((req) =>
    atomic(pool, async (c) => {
      const id = req.params.id;
      check(/^[0-9a-f-]{36}$/i.test(id), 'Invalid notice.');
      const r = await c.query(
        'update cafe_ops.mail_campaigns set cancelled=true where id=$1 and not cancelled',
        [id],
      );
      check(r.rowCount, 'Not available.', 404);
      const stopped = await c.query(
        "update cafe_ops.mail_queue set state='cancelled' where campaign_id=$1 and state='queued'",
        [id],
      );
      await audit(c, req, 'cancel', id, null, { count: stopped.rowCount });
      return { msg: `Cancelled ${stopped.rowCount} queued emails. In-flight sends cannot be recalled.` };
    }),
  ),
);
module.exports = router;
