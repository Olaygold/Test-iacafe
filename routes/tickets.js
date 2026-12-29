// routes/tickets.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const QRCode = require('qrcode');
const jose = require('jose');
const { pool } = require('../db');
const { sendEmail } = require('../email/email');

const router = express.Router();
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next()});
function visible({private_key_jwk,access_code_hash,verifier_salt,...rest},uid){return {...rest,can_manage:rest.owner_uid===uid}}

// --- Config ---
const FEE_RATE = 0.02; // 2% platform fee
const APP_BASE_URL = process.env.PUBLIC_ORIGIN || process.env.APP_BASE_URL || 'https://iacafe.com.ng';

// --- SSE broker (per-event) ---
const eventStreams = new Map(); // Map<eventId, Set<res>>
function sseAdd(eventId, res) {
  if (!eventStreams.has(eventId)) eventStreams.set(eventId, new Set());
  eventStreams.get(eventId).add(res);
}
function sseRemove(eventId, res) {
  const set = eventStreams.get(eventId);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) eventStreams.delete(eventId);
}
function sseBroadcast(eventId, data) {
  const set = eventStreams.get(eventId);
  if (!set) return;
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try { res.write(payload); } catch {}
  }
}

function makeRequestId(uid) {
  return `req_${uid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

// --- Helpers ---
function requireLogin(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}
function isAdmin(req) {
  return !!(req.session.admin && req.session.admin.role === 'admin');
}
async function canManageEvent(uid, eventId) {
  const { rows } = await pool.query('SELECT owner_uid FROM events WHERE id=$1', [eventId]);
  return rows[0] && rows[0].owner_uid === uid; // uid is TEXT
}
async function hasScanPerm(uid, eventId, mode) {
  // Owner
  if (await canManageEvent(uid, eventId)) return true;

  // Staff role
  const { rows } = await pool.query(
    'SELECT role FROM event_staff WHERE event_id=$1 AND uid=$2',
    [eventId, uid]
  );
  if (!rows[0]) return false;
  const role = rows[0].role;
  if (role === 'scanner_both' || role === 'manager') return true;
  if (mode === 'in' && role === 'scanner_in') return true;
  if (mode === 'out' && role === 'scanner_out') return true;
  return false;
}
function round2(n) { return Math.round(Number(n) * 100) / 100; }
function jtiHash(salt, jti) {
  return crypto.createHash('sha256').update(salt + jti).digest('hex');
}
async function eventKeys(eventId,db=pool) {
  const { rows } = await db.query(
    'SELECT public_key_jwk, private_key_jwk, verifier_salt FROM events WHERE id=$1',
    [eventId]
  );
  if (!rows[0]) throw new Error('Event not found');
  const pub = await jose.importJWK(rows[0].public_key_jwk, 'EdDSA');
  const priv = await jose.importJWK(rows[0].private_key_jwk, 'EdDSA');
  return { pub, priv, verifier_salt: rows[0].verifier_salt };
}
async function signTicketToken({ eventId, ticketId, ticketTypeId, jti, db=pool }) {
  const { priv } = await eventKeys(eventId,db);
  const now = Math.floor(Date.now() / 1000);
  const token = await new jose.SignJWT({ tid: ticketId, eid: eventId, jti, ttype: ticketTypeId })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt(now)
    .setIssuer('iacafe')
    .setExpirationTime('365d')
    .sign(priv);
  return token;
}

// --- Rate limiters ---
const unlockLimiter = rateLimit({ windowMs: 5 * 60 * 1000, max: 20, standardHeaders: true });
const scanLimiter = rateLimit({ windowMs: 10 * 1000, max: 300, standardHeaders: true }); // per IP

// --- Session helpers for private access ---
function ensureUnlockSession(req) {
  if (!req.session.tickets) req.session.tickets = {};
  if (!req.session.tickets.unlock) req.session.tickets.unlock = {};
  return req.session.tickets.unlock; // Map<eventId, true>
}

/* =========================
   EVENTS
========================= */

/* Create event */
router.post('/events', requireLogin, async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      name, description, venue, starts_at, ends_at, cover_image,
      visibility = 'public',
      access_code, // required if private
      reentry_policy = 'none', // none | one_time | timed
      reentry_until,           // if timed
      capacity
    } = req.body;

    if (!name?.trim() || !Date.parse(starts_at) || (ends_at&&!(Date.parse(ends_at)>Date.parse(starts_at))) || (capacity!=null&&(!Number.isInteger(capacity)||capacity<1))) return res.status(400).json({ success: false, msg: 'Check name, capacity and event dates' });
    if (!['public','private','unlisted'].includes(visibility)) return res.status(400).json({ success: false, msg: 'visibility invalid' });
    if (!['none','one_time','timed'].includes(reentry_policy)) return res.status(400).json({ success: false, msg: 'reentry_policy invalid' });
    if (visibility === 'private' && !access_code) return res.status(400).json({ success: false, msg: 'access_code required for private event' });

    // Generate Ed25519 keys per event
    const { publicKey, privateKey } = await jose.generateKeyPair('EdDSA');
    const public_key_jwk = await jose.exportJWK(publicKey);
    const private_key_jwk = await jose.exportJWK(privateKey);
    const verifier_salt = crypto.randomBytes(16).toString('hex');

    const access_code_hash = access_code ? await bcrypt.hash(access_code.toLowerCase(), 10) : null;

    const insert = `
      INSERT INTO events
       (owner_uid, name, description, venue, starts_at, ends_at, cover_image, visibility, access_code_hash,
        reentry_policy, reentry_until, capacity, is_active, verifier_salt, public_key_jwk, private_key_jwk)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE,$13,$14,$15)
      RETURNING *`;
    const vals = [
      req.session.user.uid, name, description || null, venue || null,
      starts_at, ends_at || null, cover_image || null, visibility, access_code_hash,
      reentry_policy, reentry_until || null, capacity || null,
      verifier_salt, public_key_jwk, private_key_jwk
    ];

    const { rows } = await client.query(insert, vals);
    res.json({ success: true, event: visible(rows[0],req.session.user.uid) });
  } catch (e) {
    console.error('Create event', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

/* Update event (owner/admin) */
router.patch('/events/:eventId', requireLogin, async (req, res) => {
  const client = await pool.connect();
  try {
    const eventId = Number(req.params.eventId);
    if (!(isAdmin(req) || await canManageEvent(req.session.user.uid, eventId))) {
      return res.status(403).json({ success: false, msg: 'Forbidden' });
    }
    const {
      name, description, venue, starts_at, ends_at, cover_image,
      visibility, access_code, reentry_policy, reentry_until, capacity, is_active
    } = req.body;

    const existing = await client.query('SELECT * FROM events WHERE id=$1', [eventId]);
    if (!existing.rows[0]) return res.status(404).json({ success: false, msg: 'Not found' });

    const e = existing.rows[0];
    let access_code_hash = e.access_code_hash;
    let vis = visibility ?? e.visibility;
    if(!['private','public','unlisted'].includes(vis)||(vis==='private'&&!access_code&&!access_code_hash))return res.status(400).json({msg:'Check visibility and access code'});
    if (vis === 'private' && access_code) {
      access_code_hash = await bcrypt.hash(access_code.toLowerCase(), 10);
    }
    if (vis !== 'private') {
      access_code_hash = null; // clear code when not private
    }

    const upd = await client.query(
      `UPDATE events SET
        name=COALESCE($2,name),
        description=COALESCE($3,description),
        venue=COALESCE($4,venue),
        starts_at=COALESCE($5,starts_at),
        ends_at=COALESCE($6,ends_at),
        cover_image=COALESCE($7,cover_image),
        visibility=COALESCE($8,visibility),
        access_code_hash=$9,
        reentry_policy=COALESCE($10,reentry_policy),
        reentry_until=COALESCE($11,reentry_until),
        capacity=COALESCE($12,capacity),
        is_active=COALESCE($13,is_active)
       WHERE id=$1 RETURNING *`,
      [
        eventId, name || null, description || null, venue || null, starts_at || null, ends_at || null, cover_image || null,
        vis, access_code_hash, reentry_policy || null, reentry_until || null, capacity || null, is_active
      ]
    );
    res.json({ success: true, event: visible(upd.rows[0],uid) });
  } catch (e) {
    console.error('Update event', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

/* List events (public, plus your own and staff) */
router.get('/events', requireLogin, async (req, res) => {
  try {
    const uid = req.session.user.uid; // TEXT
    const pubRes = await pool.query(
      `SELECT * FROM events
       WHERE is_active=TRUE AND visibility='public' AND (ends_at is null or ends_at>now())
       ORDER BY starts_at ASC`
    );
    const myRes = await pool.query(
      `SELECT e.* FROM events e
       WHERE e.owner_uid=$1
       UNION
       SELECT e.* FROM events e
       JOIN event_staff s ON s.event_id=e.id
       WHERE s.uid=$1
       ORDER BY starts_at ASC`,
      [uid]
    );

    // Merge, de-duplicate by id
    const mergedMap = new Map();
    for (const r of [...pubRes.rows, ...myRes.rows]) mergedMap.set(r.id, r);
    const events = Array.from(mergedMap.values());

    // Attach ticket types + remaining
    const ids = events.map(e => e.id);
    let ttypes = [];
    if (ids.length) {
      const inParams = ids.map((_, i) => `$${i + 1}`).join(',');
      const tRes = await pool.query(`SELECT * FROM ticket_types WHERE event_id IN (${inParams}) ORDER BY id ASC`, ids);
      ttypes = tRes.rows;
    }
    const grouped = events.map(e => ({
      ...visible(e,uid),
      ticket_types: ttypes.filter(t => t.event_id === e.id).map(t => ({
        ...t,
        remaining: t.quantity_total - t.quantity_sold
      }))
    }));
    res.json({ success: true, events: grouped });
  } catch (e) {
    console.error('List events', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* Get event details (respect private/unlisted) */
router.get('/events/:eventId', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const { rows } = await pool.query('SELECT * FROM events WHERE id=$1', [eventId]);
    const e = rows[0];
    if (!e) return res.status(404).json({ success: false, msg: 'Not found' });

    const unlocked = ensureUnlockSession(req)[eventId];
    const uid = req.session.user.uid; // TEXT
    const owner = e.owner_uid === uid;
    const staff = (await pool.query('SELECT 1 FROM event_staff WHERE event_id=$1 AND uid=$2', [eventId, uid])).rowCount > 0;

    if (e.visibility === 'private' && !unlocked && !owner && !staff && !isAdmin(req)) {
      return res.status(403).json({ success: false, msg: 'Access code required' });
    }
    // Unlisted: accessible via direct link; API returns details.

    const ttypes = await pool.query('SELECT * FROM ticket_types WHERE event_id=$1 ORDER BY id ASC', [eventId]);
    res.json({ success: true, event: visible(e,uid), ticket_types: ttypes.rows });
  } catch (e) {
    console.error('Event details', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* Unlock private event by access code */
router.post('/events/:eventId/unlock', unlockLimiter, requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const { code } = req.body;
    if (!code) return res.status(400).json({ success: false, msg: 'Code required' });

    const { rows } = await pool.query('SELECT visibility, access_code_hash FROM events WHERE id=$1', [eventId]);
    if (!rows[0]) return res.status(404).json({ success: false, msg: 'Not found' });
    if (rows[0].visibility !== 'private' || !rows[0].access_code_hash) {
      return res.status(400).json({ success: false, msg: 'Event is not private or code not set' });
    }

    const ok = await bcrypt.compare(code.toLowerCase(), rows[0].access_code_hash);
    if (!ok) return res.status(403).json({ success: false, msg: 'Invalid code' });

    ensureUnlockSession(req)[eventId] = true;
    req.session.save(() => res.json({ success: true, unlocked: true }));
  } catch (e) {
    console.error('Unlock', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* Add ticket type */
router.post('/events/:eventId/ticket-types', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    if (!(isAdmin(req) || await canManageEvent(req.session.user.uid, eventId))) {
      return res.status(403).json({ success: false, msg: 'Forbidden' });
    }
    const {
      name, level, price, quantity_total, per_user_limit,
      color_hex, sound_key, voice_phrase, zone, sale_starts, sale_ends
    } = req.body;
    if (!name?.trim() || !Number.isFinite(price)||price<0||price>10000000||!Number.isSafeInteger(quantity_total)||quantity_total<1||(per_user_limit!=null&&(!Number.isInteger(per_user_limit)||per_user_limit<1))) {
      return res.status(400).json({ success: false, msg: 'name, price, quantity_total required' });
    }
    const { rows } = await pool.query(
      `INSERT INTO ticket_types
        (event_id, name, level, price, quantity_total, per_user_limit, color_hex, sound_key, voice_phrase, zone, sale_starts, sale_ends)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
       [eventId, name, level || null, price, quantity_total, per_user_limit || null,
        color_hex || null, sound_key || null, voice_phrase || null, zone || null, sale_starts || null, sale_ends || null]
    );
    res.json({ success: true, ticket_type: rows[0] });
  } catch (e) {
    console.error('Add ticket type', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* List ticket types for event */
router.get('/events/:eventId/ticket-types', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const event=(await pool.query('select visibility,owner_uid from events where id=$1',[eventId])).rows[0];
    if(!event||(event.visibility==='private'&&event.owner_uid!==req.session.user.uid&&!isAdmin(req)&&!ensureUnlockSession(req)[eventId]))return res.status(403).json({msg:'Enter the access code first'});
    const { rows } = await pool.query('SELECT * FROM ticket_types WHERE event_id=$1 ORDER BY id ASC', [eventId]);
    res.json({ success: true, ticket_types: rows });
  } catch (e) {
    console.error('List types', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* =========================
   PURCHASE (wallet + 2% fee)
========================= */
router.post('/purchase', requireLogin, async (req, res) => {
  const client = await pool.connect();
  try {
    const { ticket_type_id, quantity: qtyRaw } = req.body;
    const quantity = qtyRaw;
    const {pin,nonce}=req.body,uid=req.session.user.uid;
    if(!Number.isInteger(quantity)||quantity>50||!/^[a-f0-9-]{32,40}$/i.test(nonce)||!Number.isFinite(req.body.quoted_price))return res.status(400).json({msg:'Check your quote and choose up to 50 tickets.'});
    if (!ticket_type_id || quantity < 1) {
      return res.status(400).json({ success: false, msg: 'ticket_type_id and quantity required' });
    }

    await client.query('BEGIN');

    const first=await client.query('insert into cafe_ops.ticket_receipts(uid,nonce) values($1,$2) on conflict do nothing',[uid,nonce]);
    if(!first.rowCount){const old=await client.query('select receipt from cafe_ops.ticket_receipts where uid=$1 and nonce=$2',[uid,nonce]);await client.query('COMMIT');return res.json(old.rows[0].receipt)}
    // 1) Lock the ticket type and its event row
    const ttRes = await client.query(
      `SELECT tt.*, 
              e.id AS event_id, e.owner_uid, e.is_active, e.starts_at, e.ends_at, e.visibility, e.capacity
       FROM ticket_types tt
       JOIN events e ON e.id = tt.event_id
       WHERE tt.id = $1
       FOR UPDATE OF tt, e`,
      [ticket_type_id]
    );
    const tt = ttRes.rows[0];
    if (!tt) throw new Error('Ticket type not found');
    if(tt.owner_uid===uid)throw Error('Organisers cannot buy their own tickets');
    if(tt.visibility==='private'&&!ensureUnlockSession(req)[tt.event_id])throw Error('Enter the access code first');
    if(!(Number(tt.price)>=0))throw Error('Invalid price');
    if (!tt.is_active) throw new Error('Event is not active');
    if (tt.sale_starts && new Date(tt.sale_starts) > new Date()) throw new Error('Sales not started');
    if (tt.sale_ends && new Date(tt.sale_ends) < new Date()) throw new Error('Sales ended');
    if (tt.ends_at && new Date(tt.ends_at) < new Date()) throw new Error('Event ended');

    // 2) Remaining on this ticket type (safe because tt is locked)
    const remaining = tt.quantity_total - tt.quantity_sold;
    if (remaining < quantity) throw new Error('Sold out');

    // 3) Event capacity across all types
    if (tt.capacity != null) {
      await client.query('SELECT id FROM ticket_types WHERE event_id = $1 FOR UPDATE', [tt.event_id]);
      const capRes = await client.query(
        'SELECT COALESCE(SUM(quantity_sold),0)::int AS sold FROM ticket_types WHERE event_id = $1',
        [tt.event_id]
      );
      const capRemaining = tt.capacity - capRes.rows[0].sold;
      if (capRemaining < quantity) throw new Error('Event capacity reached');
    }

    // 4) Per-user limit
    if (tt.per_user_limit) {
      const cntRes = await client.query(
        `SELECT COUNT(*)::int AS c
         FROM tickets
         WHERE owner_uid = $1 AND ticket_type_id = $2`,
        [req.session.user.uid, ticket_type_id]
      );
      if (cntRes.rows[0].c + quantity > tt.per_user_limit) {
        throw new Error(`Per-user limit is ${tt.per_user_limit}`);
      }
    }

    // 5) Lock buyer and organizer balances (users.uid is TEXT)
    const buyerRes = await client.query(
      'SELECT uid, email, balance,pin FROM users WHERE uid = $1 AND is_locked IS NOT TRUE FOR UPDATE',
      [req.session.user.uid]
    );
    if (!buyerRes.rows[0]) throw new Error('User not found');
    const buyer = buyerRes.rows[0];

    const total = round2(Number(tt.price) * quantity);
    if(total>0&&(!buyer.pin||typeof pin!=='string'||!/^\d{4}$/.test(pin)||!await bcrypt.compare(pin,buyer.pin)))throw Error('Check your wallet PIN.');
    if (Number(buyer.balance) < total) throw new Error('Insufficient balance');

    if(req.body.quoted_price != null && req.body.quoted_price !== Number(tt.price)){
      await client.query('ROLLBACK');
      return res.status(409).json({success:false,msg:'Ticket price changed. Refresh before buying.'});
    }
    const platform_fee = round2(total * FEE_RATE);
    const organizer_net = round2(total - platform_fee);

    const orgRes = await client.query('SELECT uid, balance FROM users WHERE uid = $1 FOR UPDATE', [tt.owner_uid]);
    const org = orgRes.rows[0];if(!org)throw Error('Organiser unavailable');

    const buyerReqId = makeRequestId(buyer.uid);
    const orgReqId   = makeRequestId(tt.owner_uid);

    // 6) Move money
    const buyer_before = Number(buyer.balance);
    const buyer_after = round2(buyer_before - total);
    await client.query('UPDATE users SET balance = $1 WHERE uid = $2', [buyer_after, buyer.uid]);

    const org_before = Number(org.balance);
    const org_after = round2(org_before + organizer_net);
    await client.query('UPDATE users SET balance = $1 WHERE uid = $2', [org_after, org.uid]);

    const ref = `TKT-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    await client.query(
      `INSERT INTO transactions (
         uid, request_id, type, status, amount, fee,
         balance_before, balance_after, transaction_ref
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        buyer.uid,
        buyerReqId,
        'ticket_purchase',
        'success',
        total,
        0,
        buyer_before,
        buyer_after,
        ref
      ]
    );
    await client.query(
      `INSERT INTO transactions (
         uid, request_id, type, status, amount, fee,
         balance_before, balance_after, transaction_ref
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        org.uid,
        orgReqId,
        'ticket_earning',
        'success',
        organizer_net,
        0,
        org_before,
        org_after,
        ref+'-ORG'
      ]
    );

    // 7) Update inventory
    await client.query(
      'UPDATE ticket_types SET quantity_sold = quantity_sold + $1 WHERE id = $2',
      [quantity, ticket_type_id]
    );

    // 8) Create order
    const orderRes = await client.query(
      `INSERT INTO ticket_orders (event_id, uid, total_amount, platform_fee, organizer_net, status, ref)
       VALUES ($1,$2,$3,$4,$5,'paid',$6)
       RETURNING *`,
      [tt.event_id, buyer.uid, total, platform_fee, organizer_net, ref]
    );
    const order = orderRes.rows[0];

    // 9) Create tickets + sign tokens
    const createdTickets = [];
    for (let i = 0; i < quantity; i++) {
      const jti = crypto.randomBytes(16).toString('hex');
      const tRes = await client.query(
        `INSERT INTO tickets (order_id, event_id, ticket_type_id, owner_uid, token_jti)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING *`,
        [order.id, tt.event_id, ticket_type_id, buyer.uid, jti]
      );
      const ticket = tRes.rows[0];
      const token = await signTicketToken({
        db:client,eventId: tt.event_id,
        ticketId: ticket.id,
        ticketTypeId: ticket_type_id,
        jti
      });
      createdTickets.push({ ...ticket, token });
    }

    const receipt={success:true,order_id:order.id,total,platform_fee,organizer_net,tickets:createdTickets.map(({id,status})=>({id,status}))};
    await client.query('update cafe_ops.ticket_receipts set receipt=$3 where uid=$1 and nonce=$2',[uid,nonce,receipt]);
    await client.query('COMMIT');

    if(!buyer.email)return res.json(receipt);
    // Email tickets (best-effort)
    try {
      const attachments=[];
      const imgs = await Promise.all(createdTickets.map(async (t) => {
        const content=await QRCode.toBuffer(t.token,{width:400,margin:4}); const contentId='ticket-'+t.id;attachments.push({filename:contentId+'.png',content,contentId}); const dataUrl='cid:'+contentId;
        return `<div style="margin:12px 0">
          <div style="font-weight:600">${String(tt.name).replace(/[<>&]/g,'')} - Ticket #${t.id}</div>
          <img src="${dataUrl}" width="360" height="360" style="border:1px solid #eee;border-radius:8px" />
        </div>`;
      }));
      await sendEmail({category:'ticket',attachments,

        to: buyer.email,
        subject: `Your tickets for ${tt.name}`,
        html: `
          <div style="font-family:system-ui,Arial;max-width:640px;margin:auto">
            <h2>🎟️ ${String(tt.name).replace(/[<>&]/g,'')}</h2>
            <p>Show this QR at the entrance. Keep it private.</p>
            ${imgs.join('')}
            <p style="color:#888;font-size:12px">Order #${order.id} — Ref ${ref}</p>
          </div>
        `
      });
    } catch (mailErr) {
      console.warn('Ticket email not confirmed. Ticket available in My Tickets.');
    }

    return res.json(receipt);
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Purchase error:', e.message);
    return res.status(400).json({ success: false, msg:e.code?'Unable to issue tickets. Check My Tickets.':e.message });
  } finally {
    client.release();
  }
});

/* My tickets */
router.get('/mine', requireLogin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT t.*, e.name AS event_name, tt.name AS ticket_name, tt.color_hex, tt.level
       FROM tickets t
       JOIN events e ON e.id=t.event_id
       JOIN ticket_types tt ON tt.id=t.ticket_type_id
       WHERE t.owner_uid=$1
       ORDER BY t.issued_at DESC`,
      [req.session.user.uid]
    );
    res.json({ success: true, tickets: rows });
  } catch (e) {
    console.error('Mine', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* Serve QR PNG */
router.get('/:ticketId/qr.png', requireLogin, async (req, res) => {
  try {
    const ticketId = Number(req.params.ticketId);
    const tRes = await pool.query(
      `SELECT t.*, e.id AS event_id
       FROM tickets t JOIN events e ON e.id=t.event_id
       WHERE t.id=$1`,
      [ticketId]
    );
    const t = tRes.rows[0];
    if (!t) return res.status(404).end();
    if (!(isAdmin(req) || t.owner_uid === req.session.user.uid || await canManageEvent(req.session.user.uid, t.event_id))) {
      return res.status(403).end();
    }
    const token = await signTicketToken({
      eventId: t.event_id, ticketId: t.id, ticketTypeId: t.ticket_type_id, jti: t.token_jti
    });
    const png = await QRCode.toBuffer(token, { width: 400, margin: 4 });
    res.set('Content-Type', 'image/png').send(png);
  } catch (e) {
    console.error('QR', e);
    res.status(500).end();
  }
});

/* =========================
   SCANNER: MANIFEST + STREAM + CLAIM
========================= */

/* Manifest for scanner (public key + used hashes + types meta + policy) */
router.get('/manifest/:eventId', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    // Staff or owner or admin can fetch manifest
    const allowed = isAdmin(req) || await canManageEvent(req.session.user.uid, eventId) ||
      (await pool.query('SELECT 1 FROM event_staff WHERE event_id=$1 AND uid=$2', [eventId, req.session.user.uid])).rowCount > 0;
    if (!allowed) return res.status(403).json({ success: false, msg: 'Forbidden' });

    const eRes = await pool.query('SELECT id, name, ends_at, reentry_policy, reentry_until, verifier_salt, public_key_jwk FROM events WHERE id=$1', [eventId]);
    const e = eRes.rows[0];
    if (!e) return res.status(404).json({ success: false, msg: 'Not found' });

    const usedRes = await pool.query('SELECT token_jti FROM tickets WHERE event_id=$1 AND status=$2', [eventId, 'used_in']);
    const used_hashes = usedRes.rows.map(r => jtiHash(e.verifier_salt, r.token_jti));

    const typesRes = await pool.query('SELECT id, name, level, color_hex, sound_key, voice_phrase, zone FROM ticket_types WHERE event_id=$1', [eventId]);
    const ticket_types = {};
    for (const t of typesRes.rows) {
      ticket_types[String(t.id)] = {
        name: t.name, level: t.level, color_hex: t.color_hex, sound_key: t.sound_key, voice_phrase: t.voice_phrase, zone: t.zone
      };
    }

    // Occupancy counts
    const inRes = await pool.query(`SELECT COUNT(*)::int AS c FROM tickets WHERE event_id=$1 AND status='used_in'`, [eventId]);
    const outRes = await pool.query(`SELECT COUNT(*)::int AS c FROM tickets WHERE event_id=$1 AND status='exited'`, [eventId]);

    res.json({
      success: true,
      event: { id: e.id, name: e.name, ends_at: e.ends_at },
      policy: { type: e.reentry_policy, until: e.reentry_until },
      public_key_jwk: e.public_key_jwk,
      salt: e.verifier_salt,
      used_hashes,
      ticket_types,
      occupancy: { in: inRes.rows[0].c, exited: outRes.rows[0].c, ts: Date.now() }
    });
  } catch (e) {
    console.error('Manifest', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* SSE stream for live updates */
router.get('/events/:eventId/stream', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    // only staff/owner/admin
    const allowed = isAdmin(req) || await canManageEvent(req.session.user.uid, eventId) ||
      (await pool.query('SELECT 1 FROM event_staff WHERE event_id=$1 AND uid=$2', [eventId, req.session.user.uid])).rowCount > 0;
    if (!allowed) return res.status(403).end();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(`event: hello\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

    sseAdd(eventId, res);
    req.on('close', () => sseRemove(eventId, res));
  } catch (e) {
    console.error('SSE', e);
    res.status(500).end();
  }
});

/* Scan claim (gate IN/OUT) */
router.post('/claim', scanLimiter, requireLogin, async (req, res) => {
  const client = await pool.connect();
  try {
    let { token, mode } = req.body; // mode: 'in' | 'out'
    token = (token || '').trim();
    if (!token || !['in','out'].includes(mode)) return res.status(400).json({ ok: false, reason: 'bad_request' });

    // Decode token to get eid/tid/jti safely
    let payload, eventId;
    try {
      const parts = token.split('.');
      if (parts.length !== 3) throw new Error('bad_jwt');
      const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      eventId = Number(body.eid);
      if (!eventId) throw new Error('no_eid');

      const { pub } = await eventKeys(eventId);
      const verified = await jose.jwtVerify(token, pub, { issuer: 'iacafe' });
      payload = verified.payload; // { tid, eid, jti, ttype }
    } catch {
      return res.status(400).json({ ok: false, reason: 'invalid_or_expired' });
    }

    if (!(await hasScanPerm(req.session.user.uid, eventId, mode)) && !isAdmin(req)) {
      return res.status(403).json({ ok: false, reason: 'forbidden' });
    }

    const { tid, eid, jti } = payload;
    if (Number(eid) !== Number(eventId)) {
      return res.status(400).json({ ok: false, reason: 'mismatch' });
    }

    await client.query('BEGIN');

    const evt = await client.query('SELECT is_active,ends_at,verifier_salt, reentry_policy, reentry_until FROM events WHERE id=$1 FOR UPDATE', [eventId]);
    if (!evt.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ ok: false, reason: 'event_not_found' }); }
    const ev = evt.rows[0];if(!ev.is_active||(ev.ends_at&&Date.parse(ev.ends_at)<Date.now())){await client.query('ROLLBACK');return res.status(409).json({ok:false,reason:'event_closed'})}

    const tRes = await client.query(
      `SELECT id, status FROM tickets WHERE id=$1 AND event_id=$2 AND token_jti=$3 FOR UPDATE`,
      [tid, eventId, jti]
    );
    const t = tRes.rows[0];
    if (!t) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, reason: 'not_found' });
    }

    let result = 'invalid';

    if (mode === 'in') {
      if (t.status === 'issued') {
        await client.query(
          `UPDATE tickets SET status='used_in', used_in_at=NOW() WHERE id=$1`,
          [t.id]
        );
        result = 'ok';
      } else if (t.status === 'exited') {
        const now = new Date();
        if (ev.reentry_policy === 'none') {
          result = 'reentry_denied';
        } else if (ev.reentry_policy === 'one_time') {
          await client.query(
            `UPDATE tickets SET status='used_in', used_in_at=NOW(), reentry_count=reentry_count+1 WHERE id=$1`,
            [t.id]
          );
          result = 'ok_reentry';
        } else if (ev.reentry_policy === 'timed') {
          if (ev.reentry_until && new Date(ev.reentry_until) >= now) {
            await client.query(
              `UPDATE tickets SET status='used_in', used_in_at=NOW(), reentry_count=reentry_count+1 WHERE id=$1`,
              [t.id]
            );
            result = 'ok_reentry';
          } else {
            result = 'reentry_window_closed';
          }
        } else {
          result = 'reentry_denied';
        }
      } else if (t.status === 'used_in') {
        result = 'already_in';
      } else if (t.status === 'revoked') {
        result = 'revoked';
      } else if (t.status === 'refunded') {
        result = 'refunded';
      }
    } else if (mode === 'out') {
      if (t.status === 'used_in') {
        await client.query(
          `UPDATE tickets SET status='exited', exited_at=NOW() WHERE id=$1`,
          [t.id]
        );
        result = 'ok_exit';
      } else if (t.status === 'exited') {
        result = 'already_out';
      } else if (t.status === 'issued') {
        result = 'not_in_yet';
      } else if (t.status === 'revoked') {
        result = 'revoked';
      } else if (t.status === 'refunded') {
        result = 'refunded';
      }
    }

    await client.query(
      `INSERT INTO ticket_scan_logs (event_id, ticket_id, scanned_by, gate_mode, result, ip, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [eventId, t.id, req.session.user.uid, mode, result, (req.ip||'').toString(), (req.headers['user-agent']||'').toString()]
    );

    await client.query('COMMIT');

    // Push SSE updates to scanners
    try {
      const { verifier_salt } = await eventKeys(eventId);
      const hash = jtiHash(verifier_salt, jti);
      if (result === 'ok' || result === 'ok_reentry') {
        sseBroadcast(eventId, { type: 'used_in_add', hash, tid: t.id, ts: Date.now() });
      } else if (result === 'ok_exit') {
        sseBroadcast(eventId, { type: 'used_in_remove', hash, tid: t.id, ts: Date.now() });
      }
      sseBroadcast(eventId, { type: 'hint_refresh', ts: Date.now() });
    } catch {}

    res.json({ ok: ['ok','ok_reentry','ok_exit'].includes(result), result, ticketId: t.id });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Claim', e);
    res.status(500).json({ ok: false, reason: 'server_error' });
  } finally {
    client.release();
  }
});

/* =========================
   STAFF INVITES / ROLES
========================= */

/* Create staff invite */
router.post('/events/:eventId/staff/invite', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const { role = 'scanner_both', ttl_minutes = 60 } = req.body;
    if (!(isAdmin(req) || await canManageEvent(req.session.user.uid, eventId))) {
      return res.status(403).json({ success: false, msg: 'Forbidden' });
    }
    if (!['scanner_in','scanner_out','scanner_both','manager'].includes(role)) {
      return res.status(400).json({ success: false, msg: 'Invalid role' });
    }
    const token = crypto.randomBytes(18).toString('hex');
    const expires_at = new Date(Date.now() + Math.max(10, Math.min(1440, ttl_minutes)) * 60 * 1000);
    await pool.query(
      `INSERT INTO event_staff_invites (event_id, role, token, expires_at)
       VALUES ($1,$2,$3,$4)`,
      [eventId, role, token, expires_at]
    );
    const url = `${APP_BASE_URL}/tickets/staff-accept?token=${token}`;
    res.json({ success: true, invite: { role, token, expires_at, url } });
  } catch (e) {
    console.error('Invite staff', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* Accept staff invite */
router.post('/staff/accept', requireLogin, async (req, res) => {
  const client = await pool.connect();
  try {
    const { token } = req.body;
    if (!token) return res.status(400).json({ success: false, msg: 'Token required' });

    await client.query('BEGIN');
    const invRes = await client.query(
      'SELECT * FROM event_staff_invites WHERE token=$1 FOR UPDATE',
      [token]
    );
    const inv = invRes.rows[0];
    if (!inv) { await client.query('ROLLBACK'); return res.status(404).json({ success: false, msg: 'Invite not found' }); }
    if (new Date(inv.expires_at) < new Date()) {
      await client.query('DELETE FROM event_staff_invites WHERE token=$1', [token]);
      await client.query('COMMIT');
      return res.status(400).json({ success: false, msg: 'Invite expired' });
    }

    await client.query(
      `INSERT INTO event_staff (event_id, uid, role)
       VALUES ($1,$2,$3)
       ON CONFLICT (event_id, uid) DO UPDATE SET role=EXCLUDED.role`,
      [inv.event_id, req.session.user.uid, inv.role]
    );
    await client.query('DELETE FROM event_staff_invites WHERE token=$1', [token]);
    await client.query('COMMIT');

    res.json({ success: true, event_id: inv.event_id, role: inv.role });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Accept staff', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    client.release();
  }
});

/* List staff */
router.get('/events/:eventId/staff', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    if (!(isAdmin(req) || await canManageEvent(req.session.user.uid, eventId))) {
      return res.status(403).json({ success: false, msg: 'Forbidden' });
    }
    const { rows } = await pool.query(
      `SELECT s.uid, s.role, u.full_name, u.email, u.phone
       FROM event_staff s JOIN users u ON u.uid=s.uid
       WHERE s.event_id=$1
       ORDER BY s.created_at ASC`,
      [eventId]
    );
    res.json({ success: true, staff: rows });
  } catch (e) {
    console.error('List staff', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* Remove staff */
router.delete('/events/:eventId/staff/:uid', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const uid = req.params.uid; // TEXT uid
    if (!(isAdmin(req) || await canManageEvent(req.session.user.uid, eventId))) {
      return res.status(403).json({ success: false, msg: 'Forbidden' });
    }
    await pool.query('DELETE FROM event_staff WHERE event_id=$1 AND uid=$2', [eventId, uid]);
    res.json({ success: true });
  } catch (e) {
    console.error('Remove staff', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* =========================
   DASHBOARD / STATS
========================= */

/* Event stats (owner/staff) */
router.get('/events/:eventId/stats', requireLogin, async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    if (!(isAdmin(req) || await canManageEvent(req.session.user.uid, eventId) ||
      (await pool.query('SELECT 1 FROM event_staff WHERE event_id=$1 AND uid=$2', [eventId, req.session.user.uid])).rowCount > 0)) {
      return res.status(403).json({ success: false, msg: 'Forbidden' });
    }

    const totals = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status IN ('issued','used_in','exited'))::int AS tickets_total,
         COUNT(*) FILTER (WHERE status='used_in')::int AS inside_now,
         COUNT(*) FILTER (WHERE status='exited')::int AS exited_total
       FROM tickets WHERE event_id=$1`,
      [eventId]
    );
    const perType = await pool.query(
      `SELECT tt.id, tt.name, tt.price,
              tt.quantity_total, tt.quantity_sold,
              COUNT(t.*)::int AS issued_tickets,
              COUNT(t.*) FILTER (WHERE t.status='used_in')::int AS inside_now
       FROM ticket_types tt
       LEFT JOIN tickets t ON t.ticket_type_id=tt.id
       WHERE tt.event_id=$1
       GROUP BY tt.id
       ORDER BY tt.id ASC`,
      [eventId]
    );
    res.json({ success: true, totals: totals.rows[0], per_type: perType.rows });
  } catch (e) {
    console.error('Stats', e);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* =========================
   DEBUG (optional; remove later)
========================= */
router.post('/debug/verify', requireLogin, async (req, res) => {
  try {
    const token = (req.body.token || '').trim();
    const parts = token.split('.');
    if (parts.length !== 3) return res.status(400).json({ ok: false, err: 'bad_jwt' });
    const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const { pub } = await eventKeys(Number(body.eid));
    await jose.jwtVerify(token, pub, { issuer: 'iacafe' });
    res.json({ ok: true, eid: body.eid, tid: body.tid, ttype: body.ttype });
  } catch (e) {
    res.status(400).json({ ok: false, err: e.message });
  }
});

/* =========================
   CLEANUP (optional)
========================= */
function initCleanup() {
  try {
    const cron = require('node-cron');
    if(require('../lib/jobs'))cron.schedule('15 3 * * *', async () => {
      try {
        await pool.query('DELETE FROM event_staff_invites WHERE expires_at < NOW()');
        await pool.query(
          `UPDATE events SET reentry_policy='none'
           WHERE ends_at IS NOT NULL AND ends_at < NOW()`
        );
        await pool.query(
          `UPDATE events SET is_active=FALSE
           WHERE ends_at IS NOT NULL AND ends_at < NOW() - INTERVAL '30 days'`
        );
      } catch (err) {
        console.warn('Tickets cleanup failed:', err.message);
      }
    }, { timezone: 'UTC' });
  } catch (err) {
    console.warn('node-cron not available for tickets cleanup');
  }
}

module.exports = { router, initCleanup };
