'use strict';
const { atomic, returnDebit } = require('../lib/settle');
const one = async (c, q, a = []) => {
  const { rows } = await c.query(q, a);
  return rows.length === 1 ? rows[0] : null;
};
// Versioned business settings. Only owner-written snapshots under this exact key are read.
async function profile(c) {
  const x = await one(
    c,
    `select id::text revision,current_value from cafe_ops.audit where action='business.published' and subject='public-profile' order by id desc limit 1`,
  );
  return {
    brand: 'IA Café',
    address: require('../email/config').config().support,
    whatsapp: '2348156108288',
    telegram: 'iacafevtu1',
    notice: '',
    hours: '',
    terms: '',
    hosting: true,
    slots: 100,
    budget: 1000000,
    ...x?.current_value,
    revision: x?.revision || '0',
  };
}
exports.profile = profile;
exports.mount = ({ router, pool, allow, handle, check, reason, writeLog }) => {
  const route = (verb, path, fn) =>
    router[verb](
      '/' + path,
      allow('owner'),
      handle(async (req, res) => res.json(await fn(req, verb === 'get' ? req.query : req.body))),
    );
  route('get', 'business', () => profile(pool));
  route('post', 'business', async (req, b) =>
    atomic(pool, async (c) => {
      const why = reason(b);
      await c.query("select pg_advisory_xact_lock(hashtext('owner-business'))");
      const prev = await profile(c);
      check(b.revision === prev.revision, 409, 'Settings changed. Reload first.');
      const v = {};
      for (const [k, max] of Object.entries({
        brand: 48,
        address: 180,
        whatsapp: 15,
        telegram: 32,
        notice: 220,
        hours: 100,
        terms: 1600,
      })) {
        check(
          typeof b[k] === 'string' && b[k].length <= max && !/[\x00-\x08\x0b-\x1f]/.test(b[k]),
          400,
          'Check ' + k,
        );
        v[k] = b[k].trim();
      }
      check(
        v.brand &&
          require('../email/config').valid(v.address) &&
          /^[1-9]\d{7,14}$/.test(v.whatsapp) &&
          /^[a-zA-Z0-9_]{5,32}$/.test(v.telegram),
        400,
        'Check email, international digits and Telegram handle.',
      );
      check(
        typeof b.hosting === 'boolean' &&
          Number.isInteger(b.slots) &&
          b.slots > 0 &&
          b.slots <= 100 &&
          Number.isInteger(b.budget) &&
          b.budget > 0 &&
          b.budget <= 1000000,
        400,
        'Use 1–100 winners and ₦1–1,000,000.',
      );
      Object.assign(v, { hosting: b.hosting, slots: b.slots, budget: b.budget });
      await writeLog(c, req.actor.email, 'business.published', 'public-profile', why, prev, v);
      return profile(c);
    }),
  );
  const apiTypes = ['airtime_api_debit', 'data_api_debit', 'cable_api_debit'];
  const validate = (b) => {
    const why = reason(b);
    check(
      ['approve', 'refund'].includes(b.decision) &&
        b.confirm === true &&
        typeof b.evidence === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._:/-]{5,99}$/.test(b.evidence) &&
        typeof b.reference === 'string' &&
        b.reference.length > 0,
      400,
      'Confirm the outcome and enter the provider reference, case ID and reason.',
    );
    return why;
  };
  const once = async (c, b) => {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['decision:' + b.evidence.toLowerCase()]);
    check(
      !(await one(
        c,
        `select 1 from cafe_ops.audit where action in ('order.decided','gift.decided') and lower(current_value->>'evidence')=lower($1) limit 1`,
        [b.evidence],
      )),
      409,
      'Evidence already used. Review the original decision.',
    );
  };
  async function pending(c, id, lock = false) {
    check(/^[1-9]\d{0,17}$/.test(String(id)));
    const t = await one(
      c,
      `select id,uid,type,status,request_id,provider,transaction_ref,amount,amount_charged,balance_before,balance_after,created_at from transactions where id=$1 and created_at<=now()-interval '10 minutes' and lower(status) in ('pending','processing','processing-api') ${lock ? 'for update' : ''}`,
      [id],
    );
    if (!t?.request_id) return null;
    const api = apiTypes.includes(t.type),
      kind = api ? t.type.split('_')[0] : t.type,
      channel = api ? 'api' : 'web';
    const args = [t.uid, t.request_id];
    const order = api
      ? await one(
          c,
          `select category,amount_charged,meta_data,initial_balance,final_balance from api_transactions where uid=$1 and request_id=$2 and status='processing-api'`,
          args,
        )
      : null;
    if (
      api &&
      (!order ||
        order.category !== kind ||
        t.status !== 'processing-api' ||
        order.meta_data?.partial_refund ||
        Number(order.amount_charged) !== Number(t.amount) ||
        Number(order.initial_balance) !== Number(t.balance_before) ||
        Number(order.final_balance) !== Number(t.balance_after))
    )
      return null;
    const amount = api ? order.amount_charged : t.amount_charged;
    const cents = (x) => Math.round(Number(x) * 100);
    if (
      !(cents(amount) > 0 && Number.isSafeInteger(cents(amount))) ||
      t.balance_before == null ||
      t.balance_after == null ||
      cents(t.balance_before) - cents(t.balance_after) !== cents(amount)
    )
      return null;
    if (
      await one(
        c,
        `select 1 from transactions where uid=$1 and ((request_id=$2 and id::text<>$3::text) or (type='wallet_refund' and message='Return for transaction #'||$3::text)) limit 1`,
        [...args, String(id)],
      )
    )
      return null;
    let reference;
    if (kind === 'airtime') {
      const w = await one(
        c,
        `select reference,provider from cafe_ops.air_watch where uid=$1 and request=$2 and channel=$3 and state in ('pending','review') and note not in ('awaiting_response','sending','checking')`,
        [...args, channel],
      );
      if (
        !w ||
        w.reference !== (api ? order.meta_data?.provider_request_id : t.transaction_ref) ||
        (!api && t.provider !== w.provider)
      )
        return null;
      reference = w.reference;
    } else if (kind === 'data') {
      const d = await one(
        c,
        `select o.reference,o.amount from cafe_ops.dp_orders o join cafe_ops.dp_checks x using(reference) where o.uid=$1 and o.request=$2 and o.channel=$3 and x.state='pending'`,
        [...args, channel],
      );
      if (
        !d ||
        d.amount !== cents(amount) ||
        (!api && (t.status !== 'PROCESSING' || t.transaction_ref !== t.request_id))
      )
        return null;
      reference = d.reference;
    } else if (
      kind === 'tv' &&
      !api &&
      t.provider === 'vtu' &&
      t.request_id === t.transaction_ref &&
      /^TV_[a-f0-9]{32}$/.test(t.request_id)
    )
      reference = t.request_id;
    else if (kind === 'cable' && api && /^TV[a-f0-9]{32}$/.test(order.meta_data?.provider_request_id))
      reference = order.meta_data.provider_request_id;
    else return null;
    return {
      id: t.id,
      uid: t.uid,
      request: t.request_id,
      status: t.status,
      kind,
      api,
      reference,
      amount: String(amount),
    };
  }
  route('get', 'decision', async (_, b) => ({ order: await pending(pool, b.id) }));
  route('post', 'decision', async (req, b) => {
    const why = validate(b),
      actor = req.actor.email,
      approve = b.decision === 'approve',
      o = await pending(pool, b.id);
    check(o, 409, 'Not eligible. Refresh and review the order.');
    async function guard(c) {
      if (o.api)
        await c.query('select id from api_transactions where uid=$1 and request_id=$2 for update', [
          o.uid,
          o.request,
        ]);
      const fresh = await pending(c, b.id, true);
      check(
        fresh &&
          JSON.stringify(fresh) === JSON.stringify(o) &&
          b.reference === o.reference &&
          b.amount === o.amount &&
          b.request === o.request &&
          b.status === o.status,
        409,
        'Order or reference changed. Reopen the record.',
      );
      await once(c, b);
    }
    const status = o.api
      ? approve
        ? 'completed-api'
        : 'refunded-api'
      : o.kind === 'data'
        ? approve
          ? 'SUCCESS'
          : 'REFUNDED'
        : approve
          ? 'success'
          : 'refunded';
    async function log(c) {
      let result;
      if (o.kind === 'airtime')
        result = await c.query(
          `update cafe_ops.air_watch set state=$2,checked=now(),note='owner_evidence' where reference=$1 and state in ('pending','review') and note not in ('awaiting_response','sending','checking')`,
          [o.reference, approve ? 'success' : 'refunded'],
        );
      if (o.kind === 'data')
        result = await c.query(
          `update cafe_ops.dp_checks set state=$2,checked=now() where reference=$1 and state='pending'`,
          [o.reference, approve ? 'delivered' : 'refunded'],
        );
      check(!result || result.rowCount === 1, 409, 'Provider outcome changed.');
      await writeLog(
        c,
        actor,
        'order.decided',
        String(o.id),
        why,
        { status: o.status },
        { status, reference: o.reference, evidence: b.evidence, amount: o.amount },
      );
    }
    if (o.api) {
      const api = require('../API/controllers/_createOrder');
      const x = approve
        ? await api.updateStatus(o.uid, o.request, status, {}, log, guard)
        : await api.refund(o.uid, o.request, 'verified_refund', {}, log, guard);
      check(approve ? x : x?.refunded, 409, 'Order already resolved.');
    } else {
      await atomic(pool, async (c) => {
        await guard(c);
        if (!approve)
          await returnDebit(
            c,
            (await c.query('select * from transactions where id=$1', [o.id])).rows[0],
            o.amount,
          );
        await c.query('update transactions set status=$2,message=$3 where id=$1', [
          o.id,
          status,
          approve ? 'Delivery confirmed after review' : 'Wallet refunded after review',
        ]);
        await log(c);
      });
      if (approve && ['data', 'airtime'].includes(o.kind))
        await require('../lib/rewards')
          .record(pool, o.uid, o.request)
          .catch(() => console.error('Review referral credit'));
    }
    return { status, amount: o.amount };
  });
  route('get', 'prizes', async (_, b) => {
    check(/^[A-F0-9]{14}$/.test(b.code));
    return (
      await pool.query(
        `select e.id,e.state,e.updated_at,right(e.phone,4) as ending,g.item->>'label' as prize,g.unit/100.0 as amount,coalesce(o.reference,'G'||e.id) as reference,e.state='checking' and e.updated_at<now()-interval '10 minutes' and (g.item->>'kind'='airtime' or x.state='pending') as eligible from cafe_ops.entries e join cafe_ops.gifts g using(code) left join cafe_ops.dp_orders o on o.channel='gift' and o.request=e.id left join cafe_ops.dp_checks x on x.reference=o.reference where g.code=$1 order by (e.state='checking') desc,e.updated_at desc limit 100`,
        [b.code],
      )
    ).rows;
  });
  route('post', 'prizes', async (req, b) => {
    const why = validate(b);
    check(/^[0-9a-f]{32}$/.test(b.id));
    const state = b.decision === 'approve' ? 'delivered' : 'failed';
    const ok = await require('../lib/gifts').resolve(
      pool,
      b.id,
      state,
      'Owner: ' + b.evidence,
      async (c, g) => {
        check(g.code === b.code, 409, 'Gift changed');
        await once(c, b);
        if (g.item.kind === 'data') {
          const r = await c.query(
            `update cafe_ops.dp_checks x set state=$3,checked=now() from cafe_ops.dp_orders o where x.reference=o.reference and o.channel='gift' and o.request=$1 and x.reference=$2 and x.state='pending' and o.amount=$4`,
            [b.id, b.reference, state === 'delivered' ? 'delivered' : 'refunded', g.unit],
          );
          check(r.rowCount === 1, 409, 'No matching pending gift order.');
        } else
          check(g.item.kind === 'airtime' && b.reference === 'G' + b.id, 409, 'Check provider reference.');
        await writeLog(
          c,
          req.actor.email,
          'gift.decided',
          b.id,
          why,
          { status: 'checking' },
          { status: state, evidence: b.evidence, reference: b.reference, code: g.code },
        );
      },
    );
    check(ok, 409, 'Prize changed or is less than ten minutes old.');
    return { status: state };
  });
};
