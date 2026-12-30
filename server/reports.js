'use strict';
const { atomic } = require('../lib/settle');
module.exports = ({ router, pool, allow, handle, check, reason, writeLog }) => {
  const reconciliation = require('./reconciliation');
  reconciliation.mount({ router, pool, allow, handle, check, reason, writeLog });
  const get = (path, role, fn) =>
    router.get(
      '/' + path,
      allow(role),
      handle(async (req, res) => res.json(await fn(req))),
    );
  get(
    'switches',
    'owner',
    async () =>
      (
        await pool.query(
          `select service,enabled,revision from cafe_ops.switches union all select 'tv',false,0 where not exists(select 1 from cafe_ops.switches where service='tv') order by service`,
        )
      ).rows,
  );
  router.post(
    '/switches',
    allow('owner'),
    handle(async (req, res) => {
      const { service, enabled, revision } = req.body,
        why = reason(req.body);
      check(typeof service === 'string' && typeof enabled === 'boolean' && Number.isInteger(revision));
      await atomic(pool, async (c) => {
        const changed =
          service === 'tv' && revision === 0 && enabled
            ? await c.query(
                `insert into cafe_ops.switches(service,enabled) values('tv',true) on conflict do nothing returning revision`,
              )
            : await c.query(
                'UPDATE cafe_ops.switches SET enabled=$2,revision=revision+1 WHERE service=$1 AND revision=$3 AND enabled<>$2 RETURNING revision',
                [service, enabled, revision],
              );
        check(changed.rowCount === 1, 409, 'Service changed. Refresh first.');
        await writeLog(
          c,
          req.actor.email,
          'service.changed',
          service,
          why,
          { enabled: !enabled, revision },
          { enabled, revision: revision + 1 },
        );
      });
      res.json({ ok: true });
    }),
  );
  get('order', 'orders', async (req) => {
    const id = String(req.query.id || '');
    check(/^\d{1,18}$/.test(id));
    const result = await pool.query(
      `SELECT id,uid,created_at,request_id,transaction_ref,provider,type,service_id,product,status,amount,amount_charged,discount,fee,net_amount,balance_before,balance_after FROM transactions WHERE id=$1`,
      [id],
    );
    check(result.rowCount, 404, 'Transaction not found');
    return result.rows;
  });
  get('customer', 'customers', async (req) => {
    const uid = String(req.query.uid || '');
    check(uid && uid.length <= 100);
    const profile = (
      await pool.query(
        'SELECT uid,full_name,email,phone,is_locked,balance,created_at,last_active_at FROM users WHERE uid=$1',
        [uid],
      )
    ).rows[0];
    check(profile, 404, 'Customer not found');
    const orders =
      req.actor.owner || req.actor.permissions.includes('orders')
        ? (
            await pool.query(
              'SELECT id,created_at,request_id,type,status,amount FROM transactions WHERE uid=$1 ORDER BY created_at DESC,id DESC LIMIT 10',
              [uid],
            )
          ).rows
        : null;
    return { profile, orders };
  });
  get('finance', 'owner', async (req) => {
    const days = Number(req.query.days || 7);
    check([1, 7, 30, 90].includes(days));
    const { rows } = await pool.query(
      `SELECT type,lower(status) AS status,count(*) AS orders,sum(amount) AS volume,sum(fee) AS recorded_fees,sum(discount) AS discounts,sum(net_amount) AS recorded_net FROM transactions WHERE created_at>=now()-$1*interval '1 day' GROUP BY type,lower(status) ORDER BY type,status`,
      [days],
    );
    const rewards = (
      await pool.query(
        `SELECT type,count(*) AS entries,sum(amount) AS amount FROM referral_ledger WHERE created_at>=now()-$1*interval '1 day' GROUP BY type ORDER BY type`,
        [days],
      )
    ).rows;
    const performance = (
      await pool.query(
        `SELECT COALESCE(provider::text,'Unspecified') AS provider,count(*) AS orders,count(*) FILTER(WHERE lower(status) IN ('success','successful','completed','delivered','completed-api','success-api')) AS successful,count(*) FILTER(WHERE lower(status) IN ('refunded','reversed','refunded-api')) AS returned,count(*) FILTER(WHERE lower(status) IN ('pending','processing','review','under_review','processing-api')) AS pending FROM transactions WHERE created_at>=now()-$1*interval '1 day' GROUP BY 1 ORDER BY 2 DESC`,
        [days],
      )
    ).rows;
    const gaps = (
      await pool.query(
        `WITH latest AS (SELECT DISTINCT ON (uid) uid,id,request_id,created_at,status,balance_after FROM transactions WHERE created_at>=now()-$1*interval '1 day' ORDER BY uid,created_at DESC,id DESC) SELECT l.id,l.uid,l.request_id,l.status,u.balance,l.balance_after,u.balance-l.balance_after AS difference FROM latest l JOIN users u ON u.uid=l.uid WHERE l.balance_after IS NOT NULL AND u.balance IS DISTINCT FROM l.balance_after ORDER BY abs(u.balance-l.balance_after) DESC,l.id LIMIT 50`,
        [days],
      )
    ).rows;
    return { rows, rewards, performance, gaps, margins: await reconciliation.summary(pool, days) };
  });
  const queries = {
    review: `SELECT id,created_at,request_id,uid,type,provider,amount,status,coalesce((SELECT stage FROM cafe_ops.reconciliation WHERE transaction_id=transactions.id AND snapshot_status=transactions.status),'unassigned') AS review_stage FROM transactions WHERE lower(status) IN ('processing','pending','review','under_review','processing-api') AND ($1='' OR request_id=$1 OR uid::text=$1 OR lower(type)=lower($1)) ORDER BY created_at,id`,
    api: `SELECT created_at,uid,request_id,category,service_id,status,amount_charged FROM api_transactions WHERE $1='' OR uid::text=$1 OR request_id=$1 ORDER BY created_at DESC,id DESC`,
    usage: `SELECT created_at,uid,key_id,route,status FROM cafe_ops.api_usage WHERE $1='' OR uid=$1 OR route=$1 ORDER BY created_at DESC,id DESC`,
    deliveries: `SELECT id,created_at,uid,event,status,attempts,next_attempt_at FROM webhook_outbox WHERE $1='' OR uid::text=$1 OR status=$1 ORDER BY created_at DESC,id DESC`,
    social: `SELECT id,created_at,uid,provider_order_id,quantity,status,amount_ngn AS amount FROM smm_orders WHERE $1='' OR uid::text=$1 OR id::text=$1 OR status=$1 ORDER BY created_at DESC,id DESC`,
  };
  for (const [name, sql] of Object.entries(queries))
    get(name, name === 'review' ? 'orders' : 'owner', async (req) => {
      const page = Number(req.query.page || 0);
      check(Number.isInteger(page) && page >= 0 && page < 10000);
      const { rows } = await pool.query(sql + ' LIMIT 26 OFFSET $2', [
        String(req.query.q || '')
          .trim()
          .slice(0, 100),
        page * 25,
      ]);
      return { rows: rows.slice(0, 25), more: rows.length > 25 };
    });
};
