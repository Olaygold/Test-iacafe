'use strict';
const { Webhook } = require('standardwebhooks');
const { atomic } = require('../lib/settle');
const levels = ['accepted', 'delayed', 'delivered', 'failed', 'suppressed', 'bounced', 'complained'];
const types = {
  'email.sent': 'accepted',
  'email.delivery_delayed': 'delayed',
  'email.delivered': 'delivered',
  'email.failed': 'failed',
  'email.suppressed': 'suppressed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
};
// Signed events can arrive before the send API returns. Reconcile both sides without downgrading a final state.
async function reconcile(c, provider) {
  const row = (
    await c.query('select state from cafe_ops.mail_log where provider_id=$1 for update', [provider])
  ).rows[0];
  if (!row) return;
  const latest = (
    await c.query(
      'select state from cafe_ops.mail_events where provider_id=$1 order by array_position($2::text[],state) desc limit 1',
      [provider, levels],
    )
  ).rows[0];
  if (!latest || levels.indexOf(latest.state) <= levels.indexOf(row.state)) return;
  await c.query(
    'update cafe_ops.mail_log set state=$2,error_code=$3,updated_at=now() where provider_id=$1',
    [provider, latest.state, levels.indexOf(latest.state) > 2 ? latest.state : null],
  );
}
const handler = (pool) => async (req, res) => {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) return res.sendStatus(503);
  const id = req.get('svix-id');
  let evt;
  try {
    evt = new Webhook(secret).verify(req.body, {
      'webhook-id': id,
      'webhook-timestamp': req.get('svix-timestamp'),
      'webhook-signature': req.get('svix-signature'),
    });
  } catch {
    return res.sendStatus(400);
  }
  if (!Object.hasOwn(types, evt?.type)) return res.sendStatus(204);
  const provider = evt.data?.email_id;
  if (typeof provider !== 'string' || !provider || provider.length > 160 || id.length > 160)
    return res.sendStatus(400);
  try {
    await atomic(pool, async (c) => {
      const result = await c.query(
        'insert into cafe_ops.mail_events(event_id,provider_id,state) values($1,$2,$3) on conflict do nothing',
        [id, provider, types[evt.type]],
      );
      if (!result.rowCount) return;
      await c.query('update cafe_ops.mail_control set event_at=now()');
      await reconcile(c, provider);
    });
    res.sendStatus(204);
  } catch {
    res.sendStatus(503);
  }
};
module.exports = { handler, reconcile };
