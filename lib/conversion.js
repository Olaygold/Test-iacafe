'use strict';
const crypto = require('node:crypto');
const { atomic } = require('./settle');
const ref = () => 'C' + crypto.randomBytes(16).toString('hex');
const outcome = (body, reference, amount) => {
  const http = body?.[Symbol.for('ia.httpStatus')];
  if (
    http !== 200 ||
    (body.code != null && Number(body.code) !== 200) ||
    body.error ||
    body.success === false ||
    String(body.reference || body.data?.reference) !== reference
  )
    return 'pending';
  for (const o of [body, body.data].filter(Boolean)) {
    if (o === body.data && typeof o !== 'object') return 'pending';
    if (o.status != null && !/^(success|successful|completed)$/i.test(o.status)) return 'pending';
    if (
      (o.reference != null && o.reference !== reference) ||
      (o.amount != null && Number(o.amount) !== amount) ||
      o.success === false ||
      o.error
    )
      return 'pending';
  }
  return body.status &&
    !/\b(unsuccessful|failed|rejected|pending|processing|not successful)\b/i.test(String(body.message))
    ? 'success'
    : 'pending';
};
async function convert(pool, { uid, session, amount, pin, charges, channel, request }) {
  const reference = ref();
  request = request ?? reference;
  const { payout, chargePercent, flatFee, totalCharge } = charges;
  if (
    typeof request !== 'string' ||
    !/^[-a-zA-Z0-9_.:]{1,64}$/.test(request) ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !(payout > 0 && payout <= amount)
  )
    return { code: 400, msg: 'Invalid amount or reference.' };
  if (!require('./twofast').key()) return { code: 503, msg: 'Conversion unavailable. No transfer started.' };
  const pending = {
    code: 202,
    request_id: request,
    status: 'pending',
    msg: 'Transfer unconfirmed. Do not send again. Check conversion history or contact support.',
  };
  const claimed = await atomic(pool, async (c) => {
    const user = await c.query('select uid from users where uid=$1 and is_locked is not true for update', [
      uid,
    ]);
    if (!user.rowCount) return false;
    const active = await c.query(
      `select id from a2c_sessions where id=$1 and uid=$2 and otp_verified and client_id=$3 and phone_number=$4 and network_id=$5 and expires_at>now() and step<3 for update`,
      [session.id, uid, session.client_id, session.phone_number, session.network_id],
    );
    if (!active.rowCount || !session.client_id || session.client_id === 'pending_otp') return false;
    const keys = ['charge', 'flat', 'threshold'].map((x) => 'conversion.' + channel + '.' + x);
    await c.query('select key from cafe_ops.rates where key=any($1) for share', [keys]);
    const rate = await require('./rates').conversion(c, channel);
    if (
      chargePercent !== rate.charge ||
      flatFee !== (amount < rate.threshold ? rate.flat : 0) ||
      payout !==
        Number(
          (amount - Number((Number(((amount * rate.charge) / 100).toFixed(2)) + flatFee).toFixed(2))).toFixed(
            2,
          ),
        )
    )
      return false;
    const taken = await c.query(
      `select 1 from a2c_transactions where request_id=$1 union all select 1 from transactions where request_id=$1 union all select 1 from api_transactions where request_id=$1 limit 1`,
      [request],
    );
    if (taken.rowCount) return false;
    const subscriber = crypto
      .createHash('sha256')
      .update(String(session.phone_number).replace(/^\+?234/, '0'))
      .digest('hex');
    const row = await c.query(
      `insert into cafe_ops.conversion_claims(reference,uid,request,channel,session_key,subscriber,network,amount,payout) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing`,
      [reference, uid, request, channel, session.id, subscriber, session.network_name, amount, payout],
    );
    if (!row.rowCount) return false;
    await c.query(`update a2c_sessions set step=3,expires_at=now(),updated_at=now() where id=$1`, [
      session.id,
    ]);
    await c.query(
      `insert into cafe_ops.audit(actor,action,subject,reason) values('conversion','conversion.reserved',$1,$2)`,
      [reference, channel],
    );
    return true;
  });
  if (!claimed)
    return {
      code: 409,
      msg: 'Check previous transfers, your session and the current quote. Do not resubmit an outstanding transfer.',
    };
  try {
    const response = await require('../API/utils/provider_amaksub').a2cTransfer({
      networkId: session.network_id,
      phoneNumber: session.phone_number,
      identifier: session.client_id,
      amount,
      pin,
      reference,
    });
    if (outcome(response, reference, amount) !== 'success') return pending;
    return await atomic(pool, async (c) => {
      const claim = await c.query(
        `update cafe_ops.conversion_claims set state='success',updated_at=now() where reference=$1 and state='pending'`,
        [reference],
      );
      if (!claim.rowCount) return pending;
      const {
        rows: [wallet],
      } = await c.query(
        `update users set balance=balance+$2 where uid=$1 returning balance-$2 as previous,balance`,
        [uid, payout],
      );
      const before = Number(wallet.previous),
        after = Number(wallet.balance),
        network = session.network_name,
        phone = session.phone_number;
      const api = channel === 'api',
        product = 'Airtime conversion · ' + network;
      await c.query(
        `insert into a2c_transactions(request_id,uid,phone_number,network_id,network_name,amount,charge_percent,flat_fee,total_charge,payout_amount,balance_before,balance_after,status,provider,provider_response,message,completed_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'success','2FAST',$13,'Conversion credited',now())`,
        [
          request,
          uid,
          phone,
          session.network_id,
          network,
          amount,
          chargePercent,
          flatFee,
          totalCharge,
          payout,
          before,
          after,
          JSON.stringify({ reference, status: 'success' }),
        ],
      );
      if (api)
        await c.query(
          `insert into api_transactions(uid,request_id,category,service_id,product_name,status,amount,discount,amount_charged,initial_balance,final_balance,customer_id,meta_data) values($1,$2,'airtime_cash',$3,$4,'completed-api',$5,0,$6,$7,$8,$9,$10)`,
          [
            uid,
            request,
            network,
            product,
            payout,
            totalCharge,
            before,
            after,
            phone,
            JSON.stringify({
              provider: '2FAST',
              provider_request_id: reference,
              airtime_amount: amount,
              total_charge: totalCharge,
              payout,
            }),
          ],
        );
      await c.query(
        `insert into transactions(request_id,uid,type,status,amount,fee,balance_before,balance_after,product,phone,transaction_ref,message,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'Conversion credited',now())`,
        [
          request,
          uid,
          api ? 'airtime_cash_api_credit' : 'airtime_cash',
          api ? 'completed-api' : 'success',
          payout,
          totalCharge,
          before,
          after,
          product,
          phone,
          reference,
        ],
      );
      await c.query(
        `insert into cafe_ops.audit(actor,action,subject,reason) values('conversion','conversion.credited',$1,$2)`,
        [reference, channel],
      );
      if (api)
        await require('../API/controllers/_createOrder').fireWebhook(c, uid, 'transaction.status_changed', {
          request_id: request,
          category: 'airtime_cash',
          status: 'completed-api',
          airtime_amount: amount,
          total_charge: totalCharge,
          payout,
        });
      await c.query(
        `insert into notifications(uid,title,body,data) values($1,'Airtime conversion','Your wallet credit is confirmed. View Transactions for the receipt.',$2)`,
        [uid, JSON.stringify({ request_id: request })],
      );
      return {
        code: 200,
        success: true,
        msg: 'Wallet credited.',
        data: {
          request_id: request,
          phone,
          network,
          network_name: network,
          amount,
          airtime_amount: amount,
          charge_percent: chargePercent,
          flat_fee: flatFee,
          total_charge: totalCharge,
          payout,
          balance_before: before,
          balance_after: after,
          status: 'success',
        },
      };
    });
  } catch {
    return pending;
  }
}
async function recent(pool, uid, limit) {
  return (
    await pool.query(
      `select id::text,request_id,phone_number,network_name,amount,charge_percent,flat_fee,total_charge,payout_amount,balance_before,balance_after,status,message,created_at,completed_at from a2c_transactions where uid=$1 union all select reference,request,null,network,amount,null,null,amount-payout,payout,null,null,state,'Awaiting confirmation',created_at,null from cafe_ops.conversion_claims where uid=$1 and state='pending' order by created_at desc limit $2`,
      [uid, limit],
    )
  ).rows;
}
// Never treat a truthy string (including "false") as authorization to skip OTP.
function authorization(body, verify = false) {
  if (
    body?.[Symbol.for('ia.httpStatus')] !== 200 ||
    body.error ||
    body.success === false ||
    !/^success(ful)?$/i.test(body.status) ||
    (body.data?.status != null && !/^success(ful)?$/i.test(body.data.status))
  )
    return null;
  const skip = body.skip_otp === true;
  const identifier = body.identifier ?? body.data?.identifier;
  if (body.identifier != null && body.data?.identifier != null && body.identifier !== body.data.identifier)
    return null;
  if (
    (verify || skip) &&
    (!['string', 'number'].includes(typeof identifier) ||
      !String(identifier).trim() ||
      String(identifier) === 'pending_otp')
  )
    return null;
  return { skip, id: verify || skip ? String(identifier) : 'pending_otp' };
}
module.exports = { convert, recent, outcome, authorization };
