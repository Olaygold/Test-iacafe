
const express = require("express");
const router = express.Router();
const fetch = require("node-fetch");
const { pool } = require("../db");
const crypto = require("crypto");
const bcrypt = require("bcrypt");

const VTU_BASE = "https://vtu.ng/wp-json/api/v2";
const TOKEN = process.env.VTU_TOKEN;
const PROVIDER = "vtu";

/**
 * USER DISCOUNTS Configuration (in %)
 * Standard: 0.6%
 * StarTimes: 1.0%
 */
const USER_DISCOUNTS = {
    'dstv': 0.6,
    'gotv': 0.6,
    'startimes': 1.0,
    'showmax': 0.6,
    'default': 0.6
};

const toMoney = (n) => {
    const x = parseFloat(n);
    return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};

const onlyDigits = (s) => String(s || "").replace(/\D/g, "");
const TV_SERVICES = new Set(["dstv", "gotv", "startimes", "showmax"]);
const clampId = (s) => (s.length > 48 ? s.slice(0, 48) : s);

if (!TOKEN) console.warn("⚠️ VTU_TOKEN is not set");

async function getVariationMeta(service_id, variation_id) {
    try {
        const r = await fetch(
            `${VTU_BASE}/variations/tv?service_id=${encodeURIComponent(service_id)}`,
            { headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" }, timeout: 20000 }
        );
        const text = await r.text();
        const json = JSON.parse(text || "{}");
        const list = Array.isArray(json.content) ? json.content : Array.isArray(json.data) ? json.data : [];
        const found = list.find((p) => String(p.variation_id ?? p.variationId ?? p.id ?? "") === String(variation_id));
        if (!found) return null;
        const price = toMoney(found.amount ?? found.price ?? found.selling_price ?? found.variation_amount ?? 0);
        const name = found.name || found.plan_name || found.product_name || found.variation_name || found.package_bouquet || String(variation_id);
        return { price, name };
    } catch (e) {
        console.warn("getVariationMeta error:", e.message);
        return null;
    }
}

router.get("/variations", async (req, res) => {
    try {
        const service_id = String(req.query.service_id || "").toLowerCase();
        if (!service_id) return res.status(400).json({ success: false, msg: "service_id is required" });
        const r = await fetch(`${VTU_BASE}/variations/tv?service_id=${encodeURIComponent(service_id)}`, {
            headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" },
            timeout: 20000,
        });
        const text = await r.text();
        let json = {};
        try { json = JSON.parse(text); } catch {}
        if (!r.ok) return res.status(r.status).json({ success: false, msg: json.message || "Failed to load" });
        const list = Array.isArray(json.content) ? json.content : Array.isArray(json.data) ? json.data : [];
        const normalized = list.map(p => ({
            variation_id: String(p.variation_id ?? p.variationId ?? p.id ?? ""),
            name: p.name || p.plan_name || "Package",
            price: toMoney(p.amount ?? p.price ?? 0),
        }));
        res.json({ success: true, variations: normalized });
    } catch (e) {
        res.status(500).json({ success: false, msg: "Server error" });
    }
});

router.post("/verify", async (req, res) => {
    try {
        if (!req.session?.user) return res.status(401).json({ success: false, msg: "Unauthorized" });
        const customer_id = onlyDigits(req.body?.customer_id);
        const service_id = String(req.body?.service_id || "").toLowerCase();
        if (!customer_id || !service_id) return res.status(400).json({ success: false, msg: "Missing fields" });
        const r = await fetch(`${VTU_BASE}/verify-customer`, {
            method: "POST",
            headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ customer_id, service_id }),
            timeout: 20000,
        });
        const text = await r.text();
        let json = {};
        try { json = JSON.parse(text); } catch {}
        res.json({ success: r.ok, msg: json.message || "Done", data: {...json.data, discount_rate:req.rates['web_'+service_id]} });
    } catch (e) {
        res.status(500).json({ success: false, msg: "Server error" });
    }
});

router.post("/purchase", async (req, res) => {
    const client = await pool.connect();
    try {
        if (!req.session?.user) return res.status(401).json({ success: false, msg: "Unauthorized" });
        const uid = req.session.user.uid;
        const customer_id = onlyDigits(req.body?.customer_id);
        const service_id = String(req.body?.service_id || "").toLowerCase();
        const variation_id = String(req.body?.variation_id || "");
        const pin = String(req.body?.pin || "");
        const sub_type_raw = String(req.body?.subscription_type || "").toLowerCase();
        let amount = req.body?.amount != null ? toMoney(req.body.amount) : null;

        if (!customer_id || !service_id || !variation_id) return res.status(400).json({ success: false, msg: "Missing fields" });
        if (!TV_SERVICES.has(service_id)) return res.status(400).json({ success: false, msg: "Unsupported service" });

        const subscription_type = ["change", "renew"].includes(sub_type_raw) ? sub_type_raw : "change";
        let verifyData = {};
        if (subscription_type === "renew" && ["dstv", "gotv", "startimes"].includes(service_id)) {
            try {
                const vRes = await fetch(`${VTU_BASE}/verify-customer`, {
                    method: "POST",
                    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
                    body: JSON.stringify({ customer_id, service_id }), timeout: 20000
                });
                verifyData = (await vRes.json())?.data || {};
                amount = toMoney(verifyData.renewal_amount || amount || 0);
            } catch (e) {}
        }

        const meta = await getVariationMeta(service_id, variation_id);
        const basePrice = toMoney(subscription_type === "renew" ? amount : meta?.price);
        if (basePrice <= 0) return res.status(400).json({ success: false, msg: "Invalid price" });

        // Apply specific User Discount
        const discountPercent = req.rates['web_'+service_id];
        const discountAmount = toMoney(basePrice * (discountPercent / 100));
        const amountToDeduct = toMoney(basePrice - discountAmount);

        await client.query("BEGIN");
        const userRes = await client.query("SELECT balance, pin, is_locked FROM users WHERE uid=$1 FOR UPDATE", [uid]);
        const user = userRes.rows[0];
        if (!user || user.is_locked) { await client.query("ROLLBACK"); return res.status(403).json({ success: false, msg: "Account locked" }); }
        if (!(await bcrypt.compare(pin, user.pin || ""))) { await client.query("ROLLBACK"); return res.status(400).json({ success: false, msg: "Invalid PIN" }); }
        if (user.balance < amountToDeduct) { await client.query("ROLLBACK"); return res.status(402).json({ success: false, msg: "Insufficient balance" }); }

        const requestId = clampId(`tv_${uid}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`);
        const payload = { request_id: requestId, customer_id, service_id, variation_id, subscription_type };
        if (subscription_type === "renew" && amount) payload.amount = amount;

        const central=require('../server/settlement/services');
        if(central.selected('web','tv',PROVIDER)){
          const after=toMoney(user.balance-amountToDeduct);
          await client.query(`INSERT INTO transactions (request_id,uid,provider,type,status,amount,amount_charged,discount,balance_before,balance_after,product,service_id,reference,variation_id,customer_id,created_at) VALUES($1::text,$2,$3,'tv','processing',$4,$5,$6,$7,$8,$9,$10,$1::text,$11,$12,now())`,[requestId,uid,PROVIDER,basePrice,amountToDeduct,discountAmount,user.balance,after,`TV - ${service_id}`,service_id,variation_id,customer_id]);
          await client.query('UPDATE users SET balance=$1 WHERE uid=$2',[after,uid]);
          const job=await central.reserve(client,{source:'web',service:'tv',vendor:PROVIDER,uid,client:requestId,ref:requestId,customer:customer_id,serviceId:service_id,variation:variation_id,gross:basePrice,debit:amountToDeduct});
          await client.query('COMMIT');
          await central.send('web',job.origin_id,()=>require('../API/utils/provider_vtu').tv(payload));
          return res.status(202).json({success:true,msg:'Delivery is being verified.',request_id:requestId,trx:{status:'processing',amount_charged:amountToDeduct,discount:discountAmount}});
        }
        let apiJson = {};
        try {
            const pRes = await fetch(`${VTU_BASE}/tv`, {
                method: "POST",
                headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
                body: JSON.stringify(payload), timeout: 25000
            });
            apiJson = await pRes.json();
        } catch (e) { console.error("API error", e.message); }

        const trx = apiJson.data || {};
        const statusMap = { "completed-api": "success", "processing-api": "processing", "failed": "failed", "success": "success" };
        const status = statusMap[trx.status] || "processing";

        let balanceAfter = user.balance;
        if (["success", "processing"].includes(status)) {
            balanceAfter = toMoney(user.balance - amountToDeduct);
            await client.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);
        }

        await client.query(
            `INSERT INTO transactions (request_id, uid, provider, type, status, amount, amount_charged, discount, balance_before, balance_after, product, service_id, reference, variation_id, customer_id, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())`,
            [requestId, uid, PROVIDER, "tv", status, basePrice, amountToDeduct, discountAmount, user.balance, balanceAfter, `TV - ${service_id}`, service_id, trx.request_id || requestId, variation_id, customer_id]
        );

        await client.query("COMMIT");
        res.json({ success: true, msg: apiJson.message || "Order placed", trx: { status, amount_charged: amountToDeduct, discount: discountAmount } });
    } catch (e) {
        await client.query("ROLLBACK");
        res.status(500).json({ success: false, msg: "Server error" });
    } finally { client.release(); }
});

module.exports = router;
