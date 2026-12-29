
// server/josseyfey-data.admin.js — Admin CRUD + per-network type disable (case-insensitive)
const express = require('express');
const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();

// Parse NUMERIC -> float
types.setTypeParser(1700, v => (v === null ? null : parseFloat(v)));

function requireAdmin(req, _res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') return next({ code: 401 });
  next();
}
function allowSort(sort, allowed) {
  const [col, dirRaw] = String(sort || '').split(':');
  const column = allowed.includes(col) ? col : allowed[0];
  const dir = (dirRaw || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  return { column, dir };
}
function paged(q) {
  const page = Math.max(1, parseInt(q.page || '1', 10));
  const pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize || '20', 10)));
  const offset = (page - 1) * pageSize;
  return { page, pageSize, offset };
}
function parseBool(v) {
  if (v === undefined) return undefined;
  const s = String(v).toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

// Ensure schema

// server/josseyfey-data.admin.js
async function ensureSchema() {
  const client = await pool.connect();
  try {
    await client.query(`
      ALTER TABLE public.josseyfey_data 
        ADD COLUMN IF NOT EXISTS active boolean DEFAULT true NOT NULL, 
        ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now() NOT NULL, 
        ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now() NOT NULL;
      
      CREATE UNIQUE INDEX IF NOT EXISTS idx_josseyfey_data_service_id_unique ON public.josseyfey_data(service_id);
      CREATE INDEX IF NOT EXISTS idx_josseyfey_data_network_type ON public.josseyfey_data(UPPER(network), UPPER(type));
      CREATE INDEX IF NOT EXISTS idx_josseyfey_data_active ON public.josseyfey_data(active);
      
      CREATE TABLE IF NOT EXISTS public.josseyfey_data_type_flags (
        network varchar(20) NOT NULL,
        type varchar(20) NOT NULL,
        disabled boolean DEFAULT false NOT NULL,
        updated_at timestamptz DEFAULT now() NOT NULL,
        PRIMARY KEY (network, type)
      );
    `);
    
    await client.query(`
      INSERT INTO public.josseyfey_data_type_flags(network, type) 
      SELECT DISTINCT UPPER(network), UPPER(type) 
      FROM public.josseyfey_data 
      ON CONFLICT (network, type) DO NOTHING;
    `);
  } finally {
    client.release(); //  <--  this single line stops the leak
  }
}

/* TYPE FLAGS (per network) */
router.get('/types', requireAdmin, async (req, res) => {
  try {
    const nw = String(req.query.network || '').trim().toUpperCase();
    if (!nw) return res.json({ success: true, types: [] });

    await pool.query(`
      INSERT INTO public.josseyfey_data_type_flags(network, type)
      SELECT DISTINCT UPPER(network), UPPER(type)
      FROM public.josseyfey_data
      WHERE UPPER(network) = $1
      ON CONFLICT (network, type) DO NOTHING;
    `, [nw]);

    const r = await pool.query(`
      SELECT type, disabled, updated_at
      FROM public.josseyfey_data_type_flags
      WHERE UPPER(network) = $1
      ORDER BY type;
    `, [nw]);

    res.json({ success: true, types: r.rows });
  } catch (e) {
    console.error('types list error', e);
    res.status(500).json({ success: false, msg: 'Failed to load types' });
  }
});

router.patch('/types/:network/:type', requireAdmin, async (req, res) => {
  try {
    const network = String(req.params.network).toUpperCase();
    const type = String(req.params.type).toUpperCase();
    const disabled = parseBool(req.body.disabled);

    if (disabled === undefined) return res.status(400).json({ success: false, msg: 'disabled must be boolean' });

    const r = await pool.query(`
      INSERT INTO public.josseyfey_data_type_flags(network, type, disabled, updated_at)
      VALUES ($1,$2,$3,now())
      ON CONFLICT (network, type)
      DO UPDATE SET disabled = EXCLUDED.disabled, updated_at = now()
      RETURNING network, type, disabled, updated_at;
    `, [network, type, disabled]);

    res.json({ success: true, type: r.rows[0] });
  } catch (e) {
    console.error('types patch error', e);
    res.status(500).json({ success: false, msg: 'Failed to update type' });
  }
});

/* PLANS CRUD */
router.get('/', requireAdmin, async (req, res) => {
  const { q, network, type } = req.query;
  const active = parseBool(req.query.active);
  const effective = parseBool(req.query.effective); // final visibility

  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, [
    'updated_at','id','network','type','plan','service_id','amount_user','amount_api','validity','active'
  ]);

  const conds = [], params = [];

  if (q) {
    params.push(`%${q.toUpperCase()}%`);
    const idx = params.length;
    conds.push(`(UPPER(jd.plan) ILIKE $${idx} OR UPPER(jd.service_id) ILIKE $${idx} OR UPPER(jd.network) ILIKE $${idx})`);
  }
  if (network) { params.push(network.toUpperCase()); conds.push(`UPPER(jd.network) = $${params.length}`); }
  if (type)    { params.push(type.toUpperCase()); conds.push(`UPPER(jd.type) = $${params.length}`); }
  if (active !== undefined)   { params.push(active);   conds.push(`jd.active = $${params.length}`); }
  if (effective !== undefined) {
    params.push(effective);
    conds.push(`(jd.active AND NOT COALESCE(tf.disabled,false)) = $${params.length}`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  try {
    const total = await pool.query(`
      SELECT COUNT(*)::int AS c
      FROM public.josseyfey_data jd
      LEFT JOIN public.josseyfey_data_type_flags tf
        ON UPPER(tf.network) = UPPER(jd.network) AND UPPER(tf.type) = UPPER(jd.type)
      ${where}
    `, params);

    const data = await pool.query(`
      SELECT
        jd.id, jd.network, jd.plan, jd.type, jd.service_id,
        jd.amount_user, jd.amount_api, jd.validity,
        jd.active, jd.created_at, jd.updated_at,
        COALESCE(tf.disabled, false) AS type_disabled,
        (jd.active AND NOT COALESCE(tf.disabled, false)) AS effective_active
      FROM public.josseyfey_data jd
      LEFT JOIN public.josseyfey_data_type_flags tf
        ON UPPER(tf.network) = UPPER(jd.network) AND UPPER(tf.type) = UPPER(jd.type)
      ${where}
      ORDER BY ${column} ${dir}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, pageSize, offset]);

    res.json({ success: true, data: data.rows, page, pageSize, total: total.rows[0].c });
  } catch (e) {
    console.error('josseyfey list error', e);
    res.status(500).json({ success: false, msg: 'Failed' });
  }
});

router.post('/', requireAdmin, async (req, res) => {
  try {
    let { network, plan, type, service_id, amount_user, amount_api, validity, active } = req.body || {};
    if (!network || !plan || !type || !service_id || amount_user == null || amount_api == null || !validity) {
      return res.status(400).json({ success: false, msg: 'Missing fields' });
    }
    network = String(network).toUpperCase();
    type = String(type).toUpperCase();

    const r = await pool.query(`
      INSERT INTO public.josseyfey_data
        (network, plan, type, service_id, amount_user, amount_api, validity, active, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8, true), now(), now())
      RETURNING *;
    `, [network, plan, type, service_id, Number(amount_user), Number(amount_api), validity, active]);

    await pool.query(`
      INSERT INTO public.josseyfey_data_type_flags(network, type) VALUES ($1,$2)
      ON CONFLICT (network, type) DO NOTHING;
    `, [network, type]);

    res.json({ success: true, plan: r.rows[0] });
  } catch (e) {
    const msg = e.code === '23505' ? 'service_id already exists' : 'Insert failed';
    console.error('josseyfey create error', e);
    res.status(400).json({ success: false, msg });
  }
});

router.patch('/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const fields = ['network','plan','type','service_id','amount_user','amount_api','validity','active'];
    const set = [], params = [];

    for (const f of fields) {
      if (req.body[f] !== undefined) {
        let val = req.body[f];
        if (f === 'network' || f === 'type') val = String(val).toUpperCase();
        if (f === 'amount_user' || f === 'amount_api') val = Number(val);
        set.push(`${f} = $${params.push(val)}`);
      }
    }
    if (!set.length) return res.status(400).json({ success: false, msg: 'No fields' });
    set.push(`updated_at = now()`);

    const r = await pool.query(
      `UPDATE public.josseyfey_data SET ${set.join(', ')} WHERE id = $${params.push(id)} RETURNING *`,
      params
    );
    if (!r.rows.length) return res.status(404).json({ success: false, msg: 'Not found' });

    if (req.body.type || req.body.network) {
      const network = (req.body.network ? String(req.body.network).toUpperCase() : r.rows[0].network);
      const type = (req.body.type ? String(req.body.type).toUpperCase() : r.rows[0].type);
      await pool.query(`
        INSERT INTO public.josseyfey_data_type_flags(network, type) VALUES ($1,$2)
        ON CONFLICT (network, type) DO NOTHING;
      `, [network, type]);
    }

    res.json({ success: true, plan: r.rows[0] });
  } catch (e) {
    const msg = e.code === '23505' ? 'service_id already exists' : 'Update failed';
    console.error('josseyfey update error', e);
    res.status(400).json({ success: false, msg });
  }
});

router.patch('/:id/toggle', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const r = await pool.query(`
      UPDATE public.josseyfey_data
      SET active = NOT active, updated_at = now()
      WHERE id = $1
      RETURNING id, active;
    `, [id]);
    if (!r.rows.length) return res.status(404).json({ success: false, msg: 'Not found' });
    res.json({ success: true, id: r.rows[0].id, active: r.rows[0].active });
  } catch (e) {
    console.error('josseyfey toggle error', e);
    res.status(500).json({ success: false, msg: 'Toggle failed' });
  }
});

router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(`DELETE FROM public.josseyfey_data WHERE id=$1`, [req.params.id]);
    res.json({ success: true, deleted: r.rowCount });
  } catch (e) {
    console.error('josseyfey delete error', e);
    res.status(500).json({ success: false, msg: 'Delete failed' });
  }
});

module.exports = router;
