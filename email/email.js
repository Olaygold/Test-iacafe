'use strict';
const axios = require('axios'),
  { randomUUID } = require('node:crypto'),
  { atomic } = require('../lib/settle');
const { valid, mask, config, categories, errors } = require('./config');
const failure = (code) =>
  Object.assign(
    Error(
      code === 'configuration'
        ? 'Email service not configured'
        : errors[code] || 'Email delivery not confirmed',
    ),
    { mailCode: code },
  );
function payload(m, c, kind) {
  if (
    !valid(m.to) ||
    typeof m.subject !== 'string' ||
    !m.subject.trim() ||
    m.subject.length > 300 ||
    /[\r\n]/.test(m.subject) ||
    typeof m.html !== 'string' ||
    !m.html ||
    m.cc ||
    m.bcc ||
    (m.replyTo && !valid(m.replyTo))
  )
    throw failure('invalid');
  const body = {
    from: c.from,
    to: [m.to],
    subject: m.subject,
    html: m.html,
    tags: [{ name: 'category', value: kind }],
  };
  if (m.replyTo || c.support) body.reply_to = m.replyTo || c.support;
  if (m.attachments?.length) {
    let bytes = 0;
    body.attachments = m.attachments.map((a) => {
      if (!a.filename || (!Buffer.isBuffer(a.content) && typeof a.content !== 'string'))
        throw failure('invalid');
      const content = Buffer.isBuffer(a.content) ? a.content.toString('base64') : a.content;
      bytes += content.length;
      if (!content || bytes > 32000000) throw failure('invalid');
      return {
        filename: a.filename.replace(/[\r\n/\\]/g, '_').slice(0, 140),
        content,
        ...(a.contentId ? { content_id: a.contentId } : {}),
      };
    });
  }
  return body;
}
async function sendEmail(
  m,
  { pool = require('../db').pool, id = randomUUID(), campaign = null, attempt = 1 } = {},
) {
  const cfg = config();
  let category = m.category || m.tags?.[0] || m.tag;
  if (!categories.includes(category)) category = 'general';
  const control = (await pool.query('select transactional,campaigns,welcome from cafe_ops.mail_control'))
    .rows[0];
  const test = category === 'test' && cfg.owner && m.to === cfg.owner;
  let code,
    state = 'sending',
    body;
  if (!cfg.key || !cfg.from || !cfg.owner) code = 'configuration';
  else if (
    cfg.mode === 'off' ||
    (!test &&
      (cfg.mode !== 'live' ||
        (category === 'campaign' ? !control.campaigns : !control.transactional) ||
        (category === 'welcome' && !control.welcome)))
  )
    code = 'paused';
  else
    try {
      body = payload(m, cfg, category);
    } catch {
      code = 'invalid';
    }
  if (code) state = 'blocked';
  const saved = await pool.query(
    `insert into cafe_ops.mail_log(id,category,recipient,state,error_code,campaign_id,attempts) values($1,$2,$3,$4,$5,$6,$7)
 on conflict(id) do update set state=excluded.state,error_code=excluded.error_code,attempts=excluded.attempts,updated_at=now()
 where mail_log.category='campaign' and mail_log.campaign_id=excluded.campaign_id and mail_log.attempts<excluded.attempts and mail_log.provider_id is null`,
    [id, category, mask(m.to), state, code || null, campaign, attempt],
  );
  if (!saved.rowCount) throw failure('stale');
  if (code) throw failure(code);
  let provider;
  try {
    const result = await axios.post('https://api.resend.com/emails', body, {
      timeout: 15000,
      maxRedirects: 0,
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
        'Idempotency-Key': 'ia-mail-' + id,
      },
    });
    if (typeof result.data?.id !== 'string' || !result.data.id) throw Error();
    provider = result.data.id;
  } catch (err) {
    const status = err.response?.status;
    code = [401, 403].includes(status)
      ? 'auth'
      : status === 429
        ? 'limited'
        : status >= 500
          ? 'upstream'
          : !status || [408, 409].includes(status)
            ? 'timeout'
            : 'rejected';
    state = ['timeout', 'upstream'].includes(code) ? 'unknown' : 'failed';
  }
  await atomic(pool, async (c) => {
    await c.query(
      'update cafe_ops.mail_log set provider_id=$2,state=$3,error_code=$4,updated_at=now() where id=$1',
      [id, provider || null, provider ? 'accepted' : state, code || null],
    );
    if (provider) await require('./events').reconcile(c, provider);
  });
  if (code) throw failure(code);
  return { id: provider, logId: id };
}
async function welcome(user) {
  const pool = require('../db').pool;
  if (config().mode !== 'live') return;
  if (
    (await pool.query('select welcome and transactional as active from cafe_ops.mail_control')).rows[0]
      ?.active
  )
    await sendEmail({
      category: 'welcome',
      to: user.email,
      subject: 'Welcome to IA CAFÉ',
      html: require('./templates').welcome(user.full_name),
    });
}
module.exports = { sendEmail, welcome };
