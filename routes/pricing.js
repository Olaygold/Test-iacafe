
const express = require('express');
const { pool } = require('../db');
const router = express.Router();

function ensureAuth(req, res, next) {
    if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
    next();
}

// ─────────────────────────────────────────────────────────────────────────────
// PROVIDER SWITCH
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_PROVIDER = (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').toLowerCase().trim();
const IS_AMAKSUB = DEFAULT_PROVIDER === 'amaksub';

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — Airtime
// ─────────────────────────────────────────────────────────────────────────────
const AIRTIME_DISCOUNT_USER = Number(process.env.AIRTIME_DISCOUNT_USER ?? (IS_AMAKSUB ? 2.5 : 2.0));
const AIRTIME_DISCOUNT_API = Number(process.env.AIRTIME_DISCOUNT_API ?? (IS_AMAKSUB ? 3.0 : 2.2));
const AIRTIME_API_DISCOUNTS_BY_NETWORK = IS_AMAKSUB ? { mtn: 3.0, glo: 4.0, airtel: 2.5, '9mobile': 3.5 } : { mtn: 2.2, glo: 2.5, airtel: 2.5, '9mobile': 2.5 };

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — Cable TV (Discounts in %)
// ─────────────────────────────────────────────────────────────────────────────
const CABLE_DISCOUNT_USER = 0.6; // 0.6%
const CABLE_DISCOUNT_API = 0.8;  // 0.8%
const CABLE_DISCOUNT_STARTIMES = 1.0; // 1.0%

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — Electricity (Discounts in %)
// ─────────────────────────────────────────────────────────────────────────────
const ELECTRICITY_DISCOUNT_USER = 0.5; // 0.5% for all Discos
const ELECTRICITY_DISCOUNT_API = 0.7;  // 0.7% standard API
const ELECTRICITY_API_DISCOUNTS_BY_DISCO = {
    'ikeja-electric': 0.7,
    'eko-electric': 0.7,
    'kano-electric': 0.7,
    'portharcourt-electric': 0.7,
    'jos-electric': 0.6, // Special 0.6% for API
    'ibadan-electric': 0.7,
    'kaduna-electric': 0.7,
    'abuja-electric': 0.7,
    'enugu-electric': 0.7,
    'benin-electric': 0.7,
    'aba-electric': 0.7,
    'yola-electric': 0.7
};

const ELECTRICITY_FEE_USER = Number(process.env.ELECTRICITY_FEE_USER ?? 10);
const ELECTRICITY_FEE_API = Number(process.env.ELECTRICITY_FEE_API ?? 0);
const BETTING_FEE_USER = Number(process.env.BETTING_FEE_USER ?? 10);
const BETTING_FEE_API = Number(process.env.BETTING_FEE_API ?? 0);

const EPINS_RETAIL_DEFAULT = { 100: 100, 200: 200, 500: 500 };
const EPINS_API_DEFAULT = { 100: 100, 200: 200, 500: 500 };

// ═════════════════════════════════════════════════════════════════════════════
// GET /pricing/meta (Public Access for SEO)
// ═════════════════════════════════════════════════════════════════════════════
router.get('/meta', (req, res) => {
    res.json({
        success: true,
        meta: {
            active_provider: IS_AMAKSUB ? 'amaksub' : 'legacy',
            airtime_discount_user: AIRTIME_DISCOUNT_USER,
            airtime_discount_api: AIRTIME_DISCOUNT_API,
            airtime_api_discounts_by_network: AIRTIME_API_DISCOUNTS_BY_NETWORK,
            airtime_min_amounts: { mtn: IS_AMAKSUB ? 50 : 10, airtel: 50, glo: 50, '9mobile': 50 },
            cable_discount_user: CABLE_DISCOUNT_USER,
            cable_discount_api: CABLE_DISCOUNT_API,
            cable_discount_startimes: CABLE_DISCOUNT_STARTIMES,
            electricity_discount_user: ELECTRICITY_DISCOUNT_USER,
            electricity_discount_api: ELECTRICITY_DISCOUNT_API,
            electricity_api_discounts_by_disco: ELECTRICITY_API_DISCOUNTS_BY_DISCO,
            electricity_fee_user: ELECTRICITY_FEE_USER,
            electricity_fee_api: ELECTRICITY_FEE_API,
            betting_fee_user: BETTING_FEE_USER,
            betting_fee_api: BETTING_FEE_API,
            epins_retail: EPINS_RETAIL_DEFAULT,
            epins_api: EPINS_API_DEFAULT
        },
        updatedAt: new Date().toISOString()
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /pricing/budget-data/plans (Public Access)
// ═════════════════════════════════════════════════════════════════════════════
router.get('/budget-data/plans', async (req, res) => {
    try {
        const networkId = req.query.network_id ? Number(req.query.network_id) : null;
        const params = [];
        const conds = ['active = TRUE'];
        if (Number.isFinite(networkId)) {
            params.push(networkId);
            conds.push(`network_id = $${params.length}`);
        }
        const where = `WHERE ${conds.join(' AND ')}`;
        const { rows } = await pool.query(
            `SELECT id, network_id, data_plan, name, user_price, api_user_price, network_name, data_type, validity FROM api247_data_plans ${where} ORDER BY network_id ASC, user_price ASC, name ASC`,
            params
        );
        const items = rows.map(r => ({
            id: r.id,
            network_id: r.network_id,
            network_name: r.network_name,
            data_plan: r.id,
            name: r.name,
            data_type: r.data_type,
            validity: r.validity,
            user_price: Number(r.user_price || 0),
            api_price: Number((r.api_user_price ?? r.user_price) || 0)
        }));
        res.json({ success: true, items, updatedAt: new Date().toISOString() });
    } catch (e) {
        console.error('pricing/budget-data/plans', e);
        res.status(500).json({ success: false, msg: 'Failed to load plans' });
    }
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /pricing/vtu-data/plans (Public Access)
// ═════════════════════════════════════════════════════════════════════════════
router.get('/vtu-data/plans', async (req, res) => {
    try {
        const serviceId = (req.query.service_id || '').trim();
        const params = [];
        const conds = [];
        if (serviceId) {
            params.push(serviceId);
            conds.push(`service_id = $${params.length}`);
        }
        const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
        const { rows } = await pool.query(
            `SELECT service_id, variation_id, name, price, reseller_price, availability, updated_at FROM data_plans ${where} ORDER BY service_id ASC, price ASC, name ASC`,
            params
        );
        const items = rows.map(r => ({
            service_id: r.service_id,
            variation_id: r.variation_id,
            name: r.name,
            availability: r.availability,
            retail_price: Number(r.price || 0),
            api_price: Number((r.reseller_price ?? r.price) || 0),
            updated_at: r.updated_at
        }));
        res.json({ success: true, items, updatedAt: new Date().toISOString() });
    } catch (e) {
        console.error('pricing/vtu-data/plans', e);
        res.status(500).json({ success: false, msg: 'Failed to load plans' });
    }
});

module.exports = router;
