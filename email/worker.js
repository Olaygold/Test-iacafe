'use strict';
const { atomic } = require('../lib/settle'),
  { sendEmail } = require('./email'),
  { config } = require('./config'),
  { message } = require('./templates');
async function clean(pool) {
  await atomic(pool, async (c) => {
    const due = await c.query(
      "update cafe_ops.mail_control set cleanup_at=now() where cleanup_at is null or cleanup_at<now()-interval '5 minutes'",
    );
    if (!due.rowCount) return;
    await c.query(
      "update cafe_ops.mail_log set state='unknown',error_code='stale',updated_at=now() where state='sending' and updated_at<now()-interval '5 minutes'",
    );
    await c.query(
      `update cafe_ops.mail_queue q set state=case when exists(select 1 from cafe_ops.mail_log l where l.id=q.id and l.provider_id is not null) then 'accepted' else 'unknown' end where q.state='sending' and q.started<now()-interval '5 minutes'`,
    );
    await c.query(
      `delete from cafe_ops.mail_campaigns m where due<now()-interval '7 days' and not exists(select 1 from cafe_ops.mail_queue q where q.campaign_id=m.id and q.state in ('queued','sending'))`,
    );
    await c.query("delete from cafe_ops.mail_events where received_at<now()-interval '90 days'");
    await c.query("delete from cafe_ops.mail_log where created_at<now()-interval '90 days'");
  });
}
async function tick(pool) {
  const control = (await pool.query('update cafe_ops.mail_control set worker_at=now() returning campaigns'))
    .rows[0];
  await clean(pool);
  const cfg = config();
  if (!control?.campaigns || cfg.mode !== 'live' || !cfg.key || !cfg.from || !cfg.owner) return false;
  const row = await atomic(pool, async (c) => {
    const pending = (
      await c.query(
        `select q.id,q.recipient,q.campaign_id,m.subject,m.content,m.files,m.template,m.color,q.attempts from cafe_ops.mail_queue q join cafe_ops.mail_campaigns m on m.id=q.campaign_id where q.state='queued' and q.due<=now() and not m.cancelled order by q.due,q.id limit 1 for update of q skip locked`,
      )
    ).rows[0];
    if (!pending) return;
    await c.query(
      `update cafe_ops.mail_queue set state='sending',attempts=attempts+1,started=now(),first_try=coalesce(first_try,now()) where id=$1`,
      [pending.id],
    );
    return pending;
  });
  if (!row) return false;
  let state = 'accepted';
  const attempt = row.attempts + 1;
  try {
    const user = await pool.query(
      'select 1 from users where lower(trim(email))=$1 and is_locked is not true and is_dummy is not true limit 1',
      [row.recipient],
    );
    if (!user.rowCount) state = 'skipped';
    else
      await sendEmail(
        {
          category: 'campaign',
          subject: row.subject,
          to: row.recipient,
          html: message(row.subject, row.content, row.color, row.template),
          attachments: row.files,
        },
        { pool, id: row.id, campaign: row.campaign_id, attempt },
      );
  } catch (e) {
    state =
      e.mailCode === 'limited' && attempt < 4
        ? 'queued'
        : e.mailCode === 'paused'
          ? 'queued'
          : ['rejected', 'invalid', 'auth', 'configuration', 'limited'].includes(e.mailCode)
            ? 'failed'
            : 'unknown';
  }
  await pool.query(
    `update cafe_ops.mail_queue q set state=case when $2='queued' and exists(select 1 from cafe_ops.mail_campaigns where id=q.campaign_id and cancelled) then 'cancelled' else $2 end, due=now()+($3::int * interval '1 second') where id=$1 and state='sending'`,
    [row.id, state, 30 * attempt],
  );
  return true;
}
function start(pool) {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await tick(pool);
    } catch {
      console.error('Mail worker deferred; check mail database and permissions');
    } finally {
      busy = false;
    }
  }, 1200).unref();
}
module.exports = { tick, start, clean };
