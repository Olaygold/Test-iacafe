
// server/ck.admin.js
const express = require("express");
const router = express.Router();
const fetch = require("node-fetch"); // v2
const { pool } = require("../db");
const qs = require("querystring");

// ENV for CK
const CK_USER_ID = process.env.CLUBKONNECT_USER_ID;
const CK_API_KEY = process.env.CLUBKONNECT_API_KEY;
const CK_BASE = "https://www.nellobytesystems.com";

function adminAuth(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== "admin") {
    return res.status(401).json({ success: false, msg: "Unauthorized" });
  }
  next();
}
const buildCKUrl = (path, params) => `${CK_BASE}${path}?${qs.stringify(params)}`;
const isCK = (request_id) => typeof request_id === "string" && request_id.startsWith("CK_");
function mapProviderStatus(p) {
  const code = String(p?.statuscode || "").trim();
  const s = (p?.status || p?.orderstatus || "").toString().toUpperCase();
  if (code === "200" || s === "ORDER_COMPLETED") return "completed";
  if (s === "ORDER_RECEIVED" || s === "ORDER_ONHOLD" || s === "ORDER_PROCESSING") return "pending";
  if (s === "ORDER_CANCELLED") return "cancelled";
  if (s.includes("FAIL")) return "failed";
  return "pending";
}

/* ================= CK PLANS (unchanged structure) ================= */

// GET /api/admin/ck/plans
router.get("/plans", adminAuth, async (req, res) => {
  try {
    const { network, q, active, page = 1, pageSize = 200 } = req.query;
    const vals = [];
    let where = "WHERE 1=1";
    if (network && ["01","02","03","04"].includes(network)) { vals.push(network); where += ` AND network_code=$${vals.length}`; }
    if (active === "true" || active === "false") { vals.push(active === "true"); where += ` AND active=$${vals.length}`; }
    if (q) { vals.push(`%${q}%`); where += ` AND (name ILIKE $${vals.length} OR plan_code ILIKE $${vals.length})`; }
    const limit = Math.min(Number(pageSize) || 200, 500);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const { rows } = await pool.query(
      `SELECT id, network_code, plan_code, name, validity, category,
              provider_price::numeric(14,2) AS provider_price,
              COALESCE(sell_price, provider_price)::numeric(14,2) AS sell_price,
              active
       FROM clubkonnect_data_plans
       ${where}
       ORDER BY network_code ASC, provider_price ASC, name ASC
       LIMIT ${limit} OFFSET ${offset}`,
      vals
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// PATCH /api/admin/ck/plan/:id
router.patch("/plan/:id", adminAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ success:false, msg:"Invalid id" });
    const { sell_price, active, name, validity, category } = req.body || {};
    const vals = []; const sets = [];
    if (sell_price === null || sell_price === "" || sell_price === undefined) {
      sets.push(`sell_price=NULL`);
    } else if (Number.isFinite(Number(sell_price))) {
      vals.push(Number(sell_price)); sets.push(`sell_price=$${vals.length}`);
    }
    if (active === true || active === false) { vals.push(!!active); sets.push(`active=$${vals.length}`); }
    if (typeof name === "string") { vals.push(name); sets.push(`name=$${vals.length}`); }
    if (typeof validity === "string") { vals.push(validity); sets.push(`validity=$${vals.length}`); }
    if (typeof category === "string") { vals.push(category); sets.push(`category=$${vals.length}`); }

    if (!sets.length) return res.json({ success: true, msg: "No changes" });
    vals.push(id);
    await pool.query(
      `UPDATE clubkonnect_data_plans
         SET ${sets.join(", ")}, last_refreshed=NOW()
       WHERE id=$${vals.length}`,
      vals
    );
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success:false, msg:"Server error" });
  }
});

// POST /api/admin/ck/plans/reprice  { mode: 'tiers'|'add'|'percent', add?, percent? }
router.post("/plans/reprice", adminAuth, async (req, res) => {
  try {
    const { mode = "tiers", add, percent } = req.body || {};
    if (mode === "tiers") {
      await pool.query(
        `UPDATE clubkonnect_data_plans
         SET sell_price = provider_price + CASE WHEN provider_price <= 1000 THEN 10 WHEN provider_price <= 5000 THEN 20 ELSE 30 END,
             last_refreshed=NOW()
         WHERE active=TRUE`
      );
    } else if (mode === "add") {
      if (!Number.isFinite(Number(add))) return res.status(400).json({ success:false, msg:"Invalid add" });
      await pool.query(
        `UPDATE clubkonnect_data_plans SET sell_price = provider_price + $1, last_refreshed=NOW() WHERE active=TRUE`,
        [Number(add)]
      );
    } else if (mode === "percent") {
      if (!Number.isFinite(Number(percent))) return res.status(400).json({ success:false, msg:"Invalid percent" });
      await pool.query(
        `UPDATE clubkonnect_data_plans
         SET sell_price = ROUND((provider_price * (1 + ($1/100.0)))::numeric, 2), last_refreshed=NOW()
         WHERE active=TRUE`,
        [Number(percent)]
      );
    }
    res.json({ success:true });
  } catch (e) {
    res.status(500).json({ success:false, msg:"Server error" });
  }
});

// POST /api/admin/ck/plans/sync (best effort from CK V2)
router.post("/plans/sync", adminAuth, async (_req, res) => {
  try {
    if (!CK_USER_ID) return res.status(400).json({ success:false, msg:"Missing CK_USER_ID" });
    const url = `${CK_BASE}/APIDatabundlePlansV2.asp?${qs.stringify({ UserID: CK_USER_ID })}`;
    const data = await (await fetch(url, { method:"GET", timeout:20000 })).json().catch(()=> ({}));
    const netMap = { MTN:"01", GLO:"02", "9MOBILE":"03", ETISALAT:"03", AIRTEL:"04" };
    let upserts = 0;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const k of Object.keys(data || {})) {
        const net = netMap[k.toUpperCase()] || null;
        if (!net) continue;
        const items = Array.isArray(data[k]) ? data[k] : [];
        for (const it of items) {
          const code = String(it.code || it.plan_code || "").trim();
          const name = String(it.name || "").trim();
          const pp = Number(it.price || it.provider_price || 0);
          if (!code || !name || !Number.isFinite(pp)) continue;
          const validity = it.validity || null, category = it.category || null;
          await client.query(
            `INSERT INTO clubkonnect_data_plans
               (network_code, plan_code, name, validity, category, provider_price, sell_price, active, last_refreshed)
             VALUES ($1,$2,$3,$4,$5,$6,
               ($6 + CASE WHEN $6 <= 1000 THEN 10 WHEN $6 <= 5000 THEN 20 ELSE 30 END),
               TRUE, NOW())
             ON CONFLICT (network_code, plan_code)
             DO UPDATE SET
               name=EXCLUDED.name, validity=EXCLUDED.validity, category=EXCLUDED.category,
               provider_price=EXCLUDED.provider_price, sell_price=EXCLUDED.sell_price,
               active=TRUE, last_refreshed=NOW()`,
            [net, code, name, validity, category, pp]
          );
          upserts++;
        }
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK"); throw e;
    } finally {
      client.release();
    }
    res.json({ success:true, count: upserts });
  } catch (e) {
    res.status(500).json({ success:false, msg:"Sync failed" });
  }
});

/* ================= CK TRANSACTIONS (request_id only) ================= */

for(const action of ['inspect','requery'])router.post('/tx/'+action,adminAuth,async(req,res)=>{
 const ref=req.body?.request_id;if(!isCK(ref))return res.status(400).json({success:false,msg:'Enter a CK reference'});
 try{const result=await require('../lib/ck').verify(pool,{ref,inspect:action==='inspect',actor:req.session.admin.email});if(!result)return res.status(404).json({success:false,msg:'Transaction not found'});return res.json(result);}
 catch{return res.status(503).json({success:false,msg:'No matching provider confirmation available.'});}
});
module.exports=router;
