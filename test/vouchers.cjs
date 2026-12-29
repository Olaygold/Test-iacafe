// Optional PGlite fixture, no provider calls, no application database.
const assert = require('node:assert/strict'),
  express = require('express'),
  request = require('supertest'),
  bcrypt = require('bcrypt'),
  { PGlite } = require('@electric-sql/pglite');
(async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE transactions(id bigint,uid text,request_id text,type text,product text,status text,created_at timestamptz default now(),amount numeric,amount_charged text,quantity integer,units text,value numeric,transaction_ref text,reference text);
CREATE TABLE users(uid text,pin text,is_locked boolean DEFAULT false); CREATE TABLE epin_vouchers(id serial,uid text,request_id text,service_type text,serial text,instruction text,pin_cipher bytea,pin_iv bytea,pin_tag bytea);
INSERT INTO transactions(id,uid,request_id,type,product,status) VALUES (1,'qa','one','exampin','Exam','success'),(2,'qa','two','epin','Recharge','processing'),(3,'other','three','epin','Other','success');
INSERT INTO epin_vouchers(uid,request_id,service_type,serial) VALUES ('qa','one','exampin','A'),('qa','one','exampin','B'),('other','one','exampin','foreign'),('qa','two',NULL,'C'),('other','three',NULL,'D');`);
    await db.query('INSERT INTO users(uid,pin) VALUES ($1,$2)', ['qa', await bcrypt.hash('1234', 4)]);
    const app = express();
    app.use(express.json(), (req, res, next) => {
      req.session = req.get('x-qa') ? { user: { uid: 'qa' } } : {};
      next();
    });
    const codec = { readIssued: () => 'DEMO-ONLY' };
    require('../server/vouchers').mount(
      app,
      db,
      (req, res, next) => (req.get('x-admin') ? next() : res.sendStatus(403)),
      { epins: codec, exampins: codec },
    );
    const api = request(app);
    await api.get('/api/epins/library').expect(401);
    const list = await api.get('/api/epins/library?q=Exam').set('x-qa', '1').expect(200);
    assert.equal(list.body.orders.length, 1);
    assert.equal(list.body.orders[0].issued, 2);
    assert(!list.text.includes('DEMO-ONLY'));
    const unlock = (id, pin = '1234') => api.post('/api/epins/unlock').set('x-qa', '1').send({ id, pin });
    await unlock(1, '2222').expect(403);
    await unlock(2).expect(404);
    await unlock(3).expect(404);
    const response = await unlock(1).expect(200);
    assert.match(response.headers['cache-control'], /no-store/);
    assert.deepEqual(
      response.body.cards.map((c) => c.serial),
      ['A', 'B'],
    );
    await api.get('/api/admin/vouchers').expect(403);
    const staff = await api.get('/api/admin/vouchers').set('x-admin', '1').expect(200);
    assert(!staff.text.includes('DEMO-ONLY'));
    assert(!staff.text.includes('serial'));
    assert.equal(staff.body.products, null);
    await db.exec('UPDATE users SET is_locked=true');
    await unlock(1).expect(403);
    console.log(
      'PASS: account-scoped history, two-card retrieval, pending/locked restrictions, owner summary without PINs, optional catalogue',
    );
  } finally {
    await db.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
