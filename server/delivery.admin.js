'use strict';
const air = require('../lib/airDelivery');
const plans = require('./plans/orders');
module.exports = ({ router, pool, allow, handle, check, writeLog }) => {
  router.get('/health',allow('owner'),handle(async(req,res)=>res.json(await require('../lib/serviceHealth').snapshot(pool))));
  async function info(id) {
    check(/^[1-9]\d{0,17}$/.test(String(id)));
    const { rows } = await pool.query(
      `select t.id,t.uid,t.status,t.type,t.order_id,t.reference,t.transaction_ref,t.request_id,t.provider,t.phone,t.service_id,t.amount,w.reference air_ref,d.reference data_ref,coalesce(w.state,x.state) state,coalesce(w.attempts,x.attempts) attempts,coalesce(w.checked,x.checked) checked,w.note
 from transactions t left join cafe_ops.air_watch w on w.uid=t.uid::text and w.request=t.request_id and ((t.type='airtime' and w.channel='web' and w.reference=t.transaction_ref) or (t.type='airtime_api_debit' and w.channel='api'))
 left join cafe_ops.dp_orders d on d.uid=t.uid::text and d.request=t.request_id and ((t.type='data' and d.channel='web') or (t.type='data_api_debit' and d.channel='api')) left join cafe_ops.dp_checks x on x.reference=d.reference where t.id=$1`,
      [id],
    );
    check(rows.length === 1, 409, 'Order missing or ambiguous. Escalate for review.');
    const t = rows[0];
    if(t.type==='data'&&/^CK_[a-f0-9]{28}$/.test(t.request_id)&&t.status==='pending'&&!t.data_ref){t.ck=true;t.state='pending';t.note='ClubKonnect history only';}

    // Atlas 13.1 stored the same web ID three times. Never guess a missing identifier or assume an API or bulk order.
    if (
      t.type === 'airtime' &&
      t.provider === 'VTU 3' &&
      !t.air_ref &&
      !t.transaction_ref &&
      t.request_id === t.reference &&
      t.order_id === t.request_id &&
      /^req_[A-Za-z0-9_-]{5,46}$/.test(t.request_id) &&
      t.status === 'pending'
    ) {
      t.legacy = true;
      t.state = 'pending';
      t.note = 'Earlier checkout · success enquiry only';
    }
    return t;
  }
  router.get(
    '/delivery',
    allow('owner'),
    handle(async (req, res) => {
      const t = await info(req.query.id);
      const timeline = (
        await pool.query(
          `select created_at,actor,action,reason,previous->>'status' as before,current_value->>'status' as after from cafe_ops.audit where subject=$1 and action in ('order.status','order.enquiry','order.reconciled','order.decided') order by id desc limit 25`,
          [t.id],
        )
      ).rows;
      res.json({
        reference: t.air_ref || t.data_ref || (t.legacy||t.ck ? t.request_id : null),
        state: t.state,
        checks: t.attempts,
        checked: t.checked,
        note: t.note,
        timeline,
        canCheck:
          ['pending', 'review'].includes(t.state) &&
          ['pending', 'processing', 'processing-api'].includes(t.status.toLowerCase()),
      });
    }),
  );
  router.post(
    '/delivery',
    allow('owner'),
    handle(async (req, res) => {
      const t = await info(req.body.id);
      check(
        ['pending', 'review'].includes(t.state) &&
          ['pending', 'processing', 'processing-api'].includes(t.status.toLowerCase()),
        409,
        'No eligible pending order.',
      );
      await writeLog(
        pool,
        req.actor.email,
        'order.enquiry',
        t.id,
        'Provider history only',
        { status: t.status },
        null,
      );
      if (t.legacy) {
        const result = await air
          .contact({ ...t, reference: t.request_id, network: t.service_id }, true)
          .catch(() => 'pending');
        if (result === 'success') {
          const tx = await require('../lib/settle').settle(
            pool,
            { request_id: t.request_id, order_id: t.request_id, uid: t.uid, provider: t.provider },
            'success',
            'Delivery confirmed by provider history',
            { source: 'owner_history' },
          );
          if (tx)
            await require('../lib/rewards')
              .record(pool, t.uid, t.request_id)
              .catch(() => console.error('Referral review required'));
        }
        await writeLog(
          pool,
          req.actor.email,
          'order.enquiry',
          t.id,
          result === 'success' ? 'History matched' : 'No confirmed delivery',
          null,
          { status: (await info(t.id)).status },
        );
      } else if (t.air_ref)
        check(
          (await air.check(pool, t.air_ref, true)) !== 'not_due',
          409,
          'Recently checked. Wait 30 seconds.',
        );
      else if(t.ck){const claim=await pool.query(`update transactions set last_ck_check_at=now() where id=$1 and status='pending' and coalesce(last_ck_check_at,to_timestamp(0))<now()-interval '30 seconds'`,[t.id]);check(claim.rowCount,409,'Recently checked. Wait 30 seconds.');await require('../lib/ck').verify(pool,{ref:t.request_id,uid:t.uid,actor:req.actor.email});}
      else if (t.data_ref) {
        const claim = await pool.query(
          `update cafe_ops.dp_checks set checked=now() where reference=$1 and state='pending' and checked<now()-interval '30 seconds' returning reference`,
          [t.data_ref],
        );
        check(claim.rowCount, 409, 'Recently checked. Wait 30 seconds.');
        await plans.review(pool, t.data_ref);
      } else check(false, 409, 'Independent provider evidence required.');
      res.json({ status: (await info(t.id)).status });
    }),
  );
  router.get(
    '/readiness',
    allow('owner'),
    handle(async (req, res) => {
      const p =
        (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').trim().toLowerCase() === 'amaksub'
          ? 'VTU 3'
          : 'VTU 2';
      const flag = (k) => (process.env[k] === 'true' ? 'Enabled' : 'Held');
      const rows = (
        await pool.query(
          'select provider,settings,verified,count(*)::int n from cafe_ops.dp_plans where sellable group by provider,settings,verified',
        )
      ).rows;
      const live = rows.filter(require('./plans/store').verified).reduce((sum, r) => sum + r.n, 0);
      const paused = await pool.query('select service from cafe_ops.switches where not enabled union all select \'tv\' where not exists(select 1 from cafe_ops.switches where service=\'tv\')');
      res.json([
        { control: 'Server checkout', state: flag('CHECKOUT_ENABLED') },
        { control: 'Developer fulfillment', state: flag('FULFILL_UPSTREAM') },
        {
          control: 'Airtime · ' + (p === 'VTU 3' ? '2FAST' : '247API'),
          state: air.ready(p) ? 'Key set · not a balance check' : 'Key missing',
        },
        { control: 'Airtime monitor', state: flag('AIRTIME_REQUERY_ENABLED') },
        { control:'Cable TV',state:process.env.VTU_TOKEN?.trim()?'Token set · verify a subscriber before enabling tv':'VTU_TOKEN missing' },
        { control: 'Budget Data plans', state: live + ' eligible before service holds' },
        { control: 'Scheduled jobs', state: flag('JOBS_ENABLED') },
        {
          control: 'Paused services',
          state: paused.rowCount + ' of ' + require('../lib/serviceGate').services.length,
        },
      ]);
    }),
  );
  router.get(
    '/giveaways',
    allow('owner'),
    handle(async (req, res) => {
      if (!(await pool.query("select to_regclass('cafe_ops.gifts') as name")).rows[0].name)
        return res.json([]);
      res.json(
        (
          await pool.query(
            `select g.code,g.mode,g.ends,g.closed,g.slots,g.returned,count(e.id)::int entries,count(*) filter(where e.state='delivered')::int delivered,count(*) filter(where e.state='missed')::int missed,count(*) filter(where e.state='failed')::int failed,count(*) filter(where e.state='checking')::int checking,count(*) filter(where e.state='queued')::int queued from cafe_ops.gifts g left join cafe_ops.entries e using(code) group by g.code order by g.created_at desc limit 100`,
          )
        ).rows,
      );
    }),
  );
  router.get(
    '/alerts',
    allow('owner'),
    handle(async (req, res) => {
      const list = [];
      const add = (title, n, action) => {
        if (+n) list.push({ title, count: +n, action });
      };
      const q = async (sql) => (await pool.query(sql)).rows[0].n;
      if (process.env.NODE_ENV === 'production' && process.env.CHECKOUT_ENABLED !== 'true')
        add('Checkout held by server configuration', 1, 'switches');
      if (process.env.AIRTIME_REQUERY_ENABLED !== 'true')
        add(
          'Automatic airtime checks disabled · review open orders',
          await q("select count(*) n from cafe_ops.air_watch where state='pending'"),
          'review',
        );
      add(
        'Wallet differences to investigate · 7 days',
        await q(
          "with last as (select distinct on(uid) uid,balance_after from transactions where created_at>=now()-interval '7 days' order by uid,created_at desc,id desc) select count(*) n from last l join users u on l.uid=u.uid where l.balance_after<>u.balance",
        ),
        'finance',
      );
      add(
        'Paused services',
        await q('select count(*) n from cafe_ops.switches where not enabled'),
        'switches',
      );
      add(
        'Orders open over 15 minutes',
        await q(
          "select count(*) n from transactions where lower(status) in ('pending','processing','processing-api','review','under_review') and created_at<now()-interval '15 minutes'",
        ),
        'review',
      );
      add(
        'Airtime checks overdue or exhausted',
        await q(
          "select count(*) n from cafe_ops.air_watch where state='review' or (state='pending' and due<now()-interval '5 minutes')",
        ),
        'review',
      );
      add(
        'Data checks exhausted',
        await q("select count(*) n from cafe_ops.dp_checks where state='pending' and attempts>=12"),
        'review',
      );
      add(
        'Conflicting delivery evidence · last 24 h',
        await q(
          "select count(*) n from cafe_ops.audit where action='order.conflict' and created_at>now()-interval '24 hours'",
        ),
        'audit',
      );
      add(
        'Unavailable or blocked managed plans',
        await q('select count(*) n from cafe_ops.dp_plans where sellable is not true'),
        'plans',
      );
      add(
        'Data catalogue alerts · last 24 h',
        await q(
          "select count(*) n from cafe_ops.dp_events where kind='alert' and at>now()-interval '24 hours'",
        ),
        'plans',
      );
      add(
        'Failed webhook deliveries',
        await q("select count(*) n from webhook_outbox where status in ('failed','dead')"),
        'deliveries',
      );
      if (process.env.JOBS_ENABLED === 'true' || process.env.GIVEAWAYS_ENABLED === 'true')
        add(
          'Giveaway deliveries waiting over 15 minutes',
          await q(
            "select count(*) n from cafe_ops.entries where state='checking' and updated_at<now()-interval '15 minutes'",
          ),
          'giveaways',
        );
      res.json(list);
    }),
  );
};
