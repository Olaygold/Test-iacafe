// Called only from the disposable PostgreSQL test harness.
const assert = require('node:assert/strict');
module.exports = async ({ run, pool, agent, post, base, app }) => {
  const before = (await agent.get(base + 'business').expect(200)).body;
  const cfg = {
    ...before,
    brand: 'QA Café',
    address: 'support@example.test',
    hosting: false,
    slots: 6,
    budget: 5000,
    reason: 'Test new profile',
  };
  await post(agent, 'business', { ...cfg, slots: 101 }).expect(400);
  await post(agent, 'business', cfg).expect(200);
  await post(agent, 'business', cfg).expect(409);
  assert.equal((await agent.get(base + 'business')).body.brand, 'QA Café');
  await run(
    `insert into users(uid,email,balance,full_name) values('resolve','decisions@example.test',1000,'QA Wallet')`,
  );
  const wallet = async () =>
    Number((await run(`select balance from users where uid='resolve'`)).rows[0].balance);
  async function debit(type, request, ref, provider, amt = 70) {
    const t = (
      await run(
        `insert into transactions(uid,type,request_id,transaction_ref,amount,amount_charged,status,balance_before,balance_after,provider,created_at) select uid,$1,$2,$3,100,$4,$5,balance,balance-70,$6,now()-interval '20 minutes' from users where uid='resolve' returning id`,
        [type, request, ref, amt, type === 'data' ? 'PROCESSING' : 'processing', provider],
      )
    ).rows[0];
    await run("update users set balance=balance-70 where uid='resolve'");
    return t.id;
  }
  const get = async (id) => (await agent.get(base + 'decision?id=' + id).expect(200)).body.order;
  const decide = (o, decision, evidence) =>
    post(agent, 'decision', {
      ...o,
      decision,
      evidence,
      reason: 'Verified provider statement',
      confirm: true,
    });
  const tv = 'TV_' + 'c'.repeat(32),
    id = await debit('tv', tv, tv, 'vtu'),
    o = await get(id);
  assert(o);
  await decide({ ...o, reference: 'wrong' }, 'refund', 'case-123').expect(409);
  await decide(o, 'refund', '').expect(400);
  const race = await Promise.all([decide(o, 'refund', 'case-123'), decide(o, 'refund', 'case-123')]);
  assert.deepEqual(race.map((x) => x.status).sort(), [200, 409]);
  assert.equal(await wallet(), 1000);
  assert.equal(await get(id), null);
  const a = await debit('airtime', 'air-decision', 'AIR-12345', 'VTU 3');
  await run(
    `insert into cafe_ops.air_watch(reference,channel,uid,request,provider,note) values('AIR-12345','web','resolve','air-decision','VTU 3','response_unconfirmed')`,
  );
  const air = await get(a);
  assert(air);
  await decide(air, 'approve', 'case-123').expect(409);
  await decide(air, 'approve', 'case-air').expect(200);
  assert.equal(await wallet(), 930);
  assert.equal(
    (await run(`select state from cafe_ops.air_watch where reference='AIR-12345'`)).rows[0].state,
    'success',
  );
  const d = await debit('data', 'plan-123', 'plan-123', 'VTU 2');
  await run(
    `with s as (insert into cafe_ops.dp_sources(provider,network,code,category,volume,validity,quote,available,metadata) values('247api',1,'case','SME','1GB','day',5000,true,'{}') returning sid), p as (insert into cafe_ops.dp_catalogue(name) values('QA') returning id) insert into cafe_ops.dp_orders(reference,channel,request,uid,id,sid,amount,snapshot) select 'D-owner','web','plan-123','resolve',p.id,s.sid,7000,'{}' from p,s; insert into cafe_ops.dp_checks(reference,state) values('D-owner','pending')`,
  );
  const data = await get(d);
  assert(data);
  await decide(data, 'refund', 'case-plan').expect(200);
  assert.equal(await wallet(), 930);
  assert.equal(
    (await run(`select state from cafe_ops.dp_checks where reference='D-owner'`)).rows[0].state,
    'refunded',
  );
  const api = require('../API/controllers/_createOrder');
  for (const decision of ['approve', 'refund']) {
    const request_id = 'cable-' + decision;
    const r = await api.createOrder({
      uid: 'resolve',
      category: 'cable',
      product_name: 'TV',
      request_id,
      service_id: 'dstv',
      customer_id: '00000001',
      variation_id: 'basic',
      baseAmount: 50,
      discountPercent: 0,
      meta_data: { provider_request_id: 'TV' + (decision === 'approve' ? 'a' : 'b').repeat(32) },
    });
    assert(r.ok);
    await run(`update transactions set created_at=now()-interval '20 minutes' where request_id=$1`, [
      request_id,
    ]);
    const apiOrder = await get(
      (await run('select id from transactions where request_id=$1', [request_id])).rows[0].id,
    );
    assert(apiOrder);
    await decide(apiOrder, decision, 'proof-' + decision).expect(200);
    await decide(apiOrder, decision, 'retry-' + decision).expect(409);
  }
  assert.equal(await wallet(), 880);
  const bad = 'TV_' + 'd'.repeat(32);
  assert.equal(await get(await debit('tv', bad, bad, 'vtu', 99)), null);
  assert.equal((await run(`select * from cafe_ops.audit where action='order.decided'`)).rowCount, 5);
  if (process.env.OWNER_BROWSER) {
    const code = 'TV_' + 'e'.repeat(32);
    await debit('tv', code, code, 'vtu');
    await require('./owner-browser.cjs')(app, code);
    assert.equal(await wallet(), 810);
  }
};
