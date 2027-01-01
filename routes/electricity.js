
// routes/electricity.js
const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { pool } = require("../db");
const autosync = require("../API/utils/provider_autosync");
const vtu = require("../API/utils/provider_vtu");

const router = express.Router();

const VTU_PROVIDER = "vtu";
const AUTOSYNC_PROVIDER = "vtu 5";
const AUTOSYNC_PROVIDERS = new Set([AUTOSYNC_PROVIDER, "autosync"]);
const WORKER_INTERVAL_MS = 5 * 60 * 1000;
const MAX_REQUERY_ATTEMPTS = 288;

const DISCO_ALIASES = {
  "ikeja-electric": ["ikeja", "ikedc", "ie"],
  "eko-electric": ["eko", "ekedc"],
  "kano-electric": ["kano", "kedco"],
  "portharcourt-electric": ["portharcourt", "port-harcourt", "phed", "ph", "port"],
  "jos-electric": ["jos", "jed", "jedc"],
  "ibadan-electric": ["ibadan", "ibedc"],
  "kaduna-electric": ["kaduna", "kaedco"],
  "abuja-electric": ["abuja", "aedc"],
  "enugu-electric": ["enugu", "eedc"],
  "benin-electric": ["benin", "bedc"],
  "aba-electric": ["aba", "aple"],
  "yola-electric": ["yola", "yedc"],
};

const SERVICES = new Map(
  Object.entries(DISCO_ALIASES).flatMap(([id, aliases]) =>
    [id, ...aliases].map((alias) => [alias, id])
  )
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function clean(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  return text && !/^(null|undefined)$/i.test(text) ? text : null;
}

function meterType(value) {
  const type = (clean(value) || "").toLowerCase();
  if (/^pre[-_]?paid$/.test(type)) return "prepaid";
  if (/^post[-_]?paid$/.test(type)) return "postpaid";
  return null;
}

function meterInput(body) {
  const { customer_id, service_id, variation_id } = body || {};

  if (
    typeof customer_id === "number" &&
    (!Number.isSafeInteger(customer_id) || customer_id < 0)
  ) {
    return null;
  }

  // Strings preserve leading zeros in meter numbers.
  const meter = (clean(customer_id) || "").replace(/[\s-]/g, "");
  const service = SERVICES.get(
    (clean(service_id) || "").toLowerCase().replace(/[\s_]+/g, "-")
  );
  const type = meterType(variation_id);

  if (!/^\d+$/.test(meter) || !service || !type) return null;

  return {
    customer_id: meter,
    service_id: service,
    variation_id: type,
  };
}

function amountInKobo(value) {
  const text = clean(value);
  if (!text || text.length > 64) return null;

  const match = /^(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(text);
  if (!match) return null;

  const fraction = (match[2] ?? match[3] ?? "").padEnd(3, "0");
  const kobo = Number(`${match[1] ?? "0"}${fraction.slice(0, 2)}`)
    + (fraction[2] >= "5" ? 1 : 0);

  return Number.isSafeInteger(kobo) && kobo > 0 ? kobo : null;
}

function exactKobo(value) {
  const text = clean(value);
  if (!text || text.length > 64) return null;

  // Accept stored values like "995.00" and "995.0000", without rounding.
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(text);
  if (!match) return null;

  return BigInt(match[1]) * 100n
    + BigInt((match[2] || "").padEnd(2, "0"));
}

function money(kobo) {
  const digits = String(kobo).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function fail(res, status, msg) {
  return res.status(status).json({ success: false, msg });
}

function isAutoSyncOrder(order) {
  return AUTOSYNC_PROVIDERS.has(order?.provider);
}

function providerMetadata(value) {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function providerReference(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    !/[^a-z0-9._-]/i.test(value)
    ? value
    : null;
}

function publicTransaction(tx) {
  if (!isAutoSyncOrder(tx)) return tx;

  return {
    ...tx,
    provider: "vtu",
    provider_response: null,
    message: typeof tx.message === "string"
      ? tx.message.replace(/\bAutoSync(?:NG)?\b/gi, "provider")
      : tx.message,
  };
}

// ── Database helpers ────────────────────────────────────────────────────────

function logError(step, error) {
  console.error(`[electricity ${step}]`, {
    code: error?.code ?? null,
    name: error?.name ?? "Error",
  });
}

async function dbQuery(db, step, sql, params = []) {
  try {
    return await db.query(sql, params);
  } catch (error) {
    console.error(`[electricity SQL: ${step}]`, {
      code: error?.code ?? null,
      parameter: error?.code === "42P08"
        ? String(error.message || "").match(/\$\d+/)?.[0] ?? null
        : null,
      position: error?.position ?? null,
      column: error?.column ?? null,
      constraint: error?.constraint ?? null,
    });
    throw error;
  }
}

async function inTransaction(step, work) {
  const db = await pool.connect();
  let releaseError;

  try {
    await dbQuery(db, `${step} begin`, "BEGIN");
    const result = await work(db);
    await dbQuery(db, `${step} commit`, "COMMIT");
    return result;
  } catch (error) {
    try {
      await dbQuery(db, `${step} rollback`, "ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    db.release(releaseError);
  }
}

// ── Provider configuration and meter verification ─────────────────────────

const TOKEN_CONFIG_ERROR = "Set a valid AUTOSYNC_TOKEN in the server environment.";
const PIN_CONFIG_ERROR = "AUTOSYNC_PIN is not set in the server environment.";
const SECRET_CONFIG_ERROR = "AUTOSYNC_WEBHOOK_SECRET is missing or invalid";
const METER_NOT_FOUND = "Customer not found with provided details.";

const SAFE_PROVIDER_MESSAGES = new Set([
  TOKEN_CONFIG_ERROR,
  PIN_CONFIG_ERROR,
  SECRET_CONFIG_ERROR,
  METER_NOT_FOUND,
  "Provider rejected the meter details.",
  "AutoSync did not confirm that the meter is valid.",
  "AutoSync returned invalid JSON.",
  "AutoSync request timed out.",
  "Could not complete the AutoSync request.",
]);

function logProviderError(step, error) {
  const message = error?.message;
  const safe = typeof message === "string" && (
    SAFE_PROVIDER_MESSAGES.has(message) || /^AutoSync HTTP \d{3}$/.test(message)
  );

  console.error(`[electricity AutoSync ${step}]`, {
    status: error?.status ?? null,
    reason: safe ? message : (error?.code ?? error?.name ?? "Error"),
  });
}

function assertPurchaseConfig() {
  autosync.assertElectricityPurchaseConfig();

  const secret = (process.env.AUTOSYNC_WEBHOOK_SECRET || "").trim();
  if (!/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error(SECRET_CONFIG_ERROR);
  }
}

async function verifyMeter(input) {
  const { data } = await autosync.verifyElectricity(input);
  const outstanding = data.outstanding_amount ?? null;

  return {
    is_valid: true,
    customer_name: clean(data.customer_name),
    customer_address: clean(data.customer_address),
    customer_phone: clean(data.customer_phone),
    customer_district: clean(data.customer_district),
    meter_number: input.customer_id,
    meter_type: input.variation_id,
    type: clean(data.type) ?? input.variation_id,
    disco: clean(data.disco) ?? input.service_id,
    service_band: clean(data.service_band) ?? clean(data.band),
    minimum_payable: data.minimum_payable ?? null,
    outstanding_amount: outstanding,
    outstanding_balance: outstanding,
  };
}

function verificationError(res, error) {
  if (error?.status === 404 && error.message === METER_NOT_FOUND) {
    return fail(res, 404, "Meter not found");
  }

  logProviderError("verify", error);

  if ([400, 422].includes(error?.status)) {
    return fail(res, 400, "Provider rejected the meter details");
  }
  if ([401, 403].includes(error?.status)) {
    return fail(res, 502, "Electricity provider authentication failed");
  }
  if (error?.message === TOKEN_CONFIG_ERROR) {
    return fail(res, 502, "Electricity verification is not configured");
  }

  return fail(res, 502, "Electricity verification is temporarily unavailable");
}

// ── Settlement shared by the purchase response and webhook ─────────────────

function autoSyncToken(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^(?:\d{20}|\d{4}(?:[- ]\d{4}){4})$/.test(text) ? text : null;
}

function legacyToken(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^(?:\d{20}|\d{4}(?:[-\s]\d{4}){3,4}|\d{3,6}(?:-\d{3,6}){2,6})$/.test(text)
    ? text
    : null;
}

function readUnits(value) {
  return clean(value)?.match(/^(\d+(?:\.\d+)?)(?:\s*kwh)?$/i)?.[1] ?? null;
}

async function saveOutcome(
  order,
  outcome,
  { legacy = false, verifyLockedOrder = null } = {}
) {
  return inTransaction("settlement", async (db) => {
    const { rows: [tx] } = await dbQuery(
      db,
      "lock electricity order",
      `SELECT * FROM transactions
       WHERE id = $1 AND uid = $2 AND request_id = $3
         AND provider = $4 AND type = 'electricity'
       FOR UPDATE`,
      [order.id, order.uid, order.request_id, order.provider]
    );

    if (!tx) {
      if (verifyLockedOrder) return null;
      throw new Error("Electricity order not found");
    }

    const centre=require('../server/settlement/store');
    if(centre.active()){
      const collision=await db.query(`select ${centre.heldSQL} held from public.transactions where ia_settle_id=$1`,[tx.ia_settle_id]);
      if(collision.rows[0]?.held!==false)return verifyLockedOrder?null:tx;
    }
    const autoOrder = isAutoSyncOrder(tx);
    if (legacy && tx.provider !== VTU_PROVIDER) return tx;

    const meta = providerMetadata(tx.provider_response);
    const incomingRef = providerReference(outcome?.provider_reference);
    const savedRef = meta.provider_reference ?? null;

    // The existing webhook checks its URL secret and hash first. Its callback
    // then checks the references and full recharge amount against this locked row.
    if (verifyLockedOrder && (
      !autoOrder || !incomingRef || verifyLockedOrder(tx) !== true
    )) {
      return null;
    }

    if (autoOrder && savedRef !== null && incomingRef && savedRef !== incomingRef) {
      console.warn("[electricity settlement] Conflicting provider reference");
      return verifyLockedOrder ? null : tx;
    }

    const result = outcome?.status === "success" ? "success"
      : outcome?.status === "failed" ? "failed"
      : "processing";

    const processing = tx.status === "processing" || (autoOrder && tx.status === "pending");
    const completed = tx.status === "success";
    const type = meterType(tx.variation_id);
    const acceptsToken = autoOrder ? type === "prepaid" : type !== "postpaid";
    const parseToken = autoOrder ? autoSyncToken : legacyToken;

    const existingToken = acceptsToken ? parseToken(tx.token) : null;
    const existingUnits = readUnits(tx.units);
    const incomingToken = result === "success" && acceptsToken
      ? parseToken(outcome?.token)
      : null;
    const incomingUnits = result === "success" ? readUnits(outcome?.units) : null;

    // A later successful delivery can fill missing fields, but cannot replace
    // a valid token or reopen a settled order.
    const addDelivery = completed && result === "success" && Boolean(
      (!existingToken && incomingToken) ||
      (!existingUnits && incomingUnits) ||
      (autoOrder && !savedRef && incomingRef)
    );

    const legacyTokenRetry = legacy && completed && acceptsToken && !existingToken;

    if (!processing && !addDelivery && !legacyTokenRetry) {
      if (
        (completed && result === "failed") ||
        (tx.status === "refunded" && result === "success")
      ) {
        console.warn("[electricity settlement] Conflicting final outcome; review required");
      }
      return tx;
    }

    const completing = result === "success" && (processing || addDelivery);
    const refunding = processing && result === "failed";

    let status = tx.status;
    let charged = tx.amount_charged;
    let message = tx.message;
    let token = tx.token;
    let units = tx.units;

    if (refunding) {
      const chargedKobo = exactKobo(tx.amount_charged);
      const rechargeKobo = exactKobo(tx.amount);

      if (
        chargedKobo === null || rechargeKobo === null ||
        chargedKobo <= 0n || chargedKobo > rechargeKobo
      ) {
        throw Object.assign(new Error("Invalid stored wallet charge"), {
          code: "INVALID_STORED_CHARGE",
        });
      }

      // The order is locked and still open. Credit only the original charge.
      const credit = await dbQuery(
        db,
        "wallet refund",
        `UPDATE users
         SET balance = balance + $1::numeric
         WHERE uid = $2 AND balance IS NOT NULL`,
        [tx.amount_charged, tx.uid]
      );

      if (credit.rowCount !== 1) throw new Error("Could not credit wallet");

      status = "refunded";
      charged = "0.00";
      token = null;
      units = null;
      message = "Provider failed; wallet refunded";
    } else if (completing) {
      status = "success";
      token = completed
        ? (existingToken ?? incomingToken)
        : (incomingToken ?? existingToken);
      units = completed
        ? (existingUnits ?? incomingUnits)
        : (incomingUnits ?? existingUnits);
      message = type === "prepaid" && !token
        ? "Completed; prepaid token not available yet"
        : "Completed";
    } else if (processing && autoOrder) {
      message = "Awaiting provider confirmation";
    }

    const params = [
      status, charged, message, token, units,
      (completing ? outcome?.customerName : null) ?? tx.customer_name,
      (completing ? outcome?.customerAddress : null) ?? tx.customer_address,
      (completing ? outcome?.band : null) ?? tx.band,
      tx.id, tx.uid, tx.request_id, tx.provider,
    ];

    const extraSets = [];

    if (legacy) {
      extraSets.push(
        "requery_attempts = COALESCE(requery_attempts, 0) + 1",
        "last_requery_at = NOW()"
      );
    }

    if (completing || refunding) {
      extraSets.push("resolved_at = COALESCE(resolved_at, NOW())");
    }

    if (autoOrder) {
      // Preserve request_ref and save only the fields needed for reconciliation.
      const next = { ...meta, backend: "autosync", status: result };
      if (incomingRef) next.provider_reference = incomingRef;
      if (verifyLockedOrder) next.webhook_confirmed_at = new Date().toISOString();
      if (refunding) next.refunded_amount = String(tx.amount_charged);

      params.push(JSON.stringify(next));
      extraSets.push(`provider_response = $${params.length}::jsonb`);
    }

    const { rows: [saved] } = await dbQuery(
      db,
      "save electricity outcome",
      `UPDATE transactions
       SET status = $1,
           amount_charged = $2,
           message = $3,
           token = $4,
           units = $5,
           customer_name = $6,
           customer_address = $7,
           band = $8,
           updated_at = NOW()${extraSets.length ? `, ${extraSets.join(", ")}` : ""}
       WHERE id = $9 AND uid = $10 AND request_id = $11
         AND provider = $12 AND type = 'electricity'
       RETURNING *`,
      params
    );

    if (!saved) throw new Error("Could not save electricity outcome");
    return saved;
  });
}

// Internal function called by routes/autosync_webhook.js.
// Do not mount it as a public route.
router.applyAutoSyncWebhook = async (order, outcome, verifyLockedOrder) => {
  if (typeof verifyLockedOrder !== "function") {
    throw new TypeError("A webhook order check is required");
  }

  if (!isAutoSyncOrder(order) || !["success", "failed"].includes(outcome?.status)) {
    return null;
  }

  return saveOutcome(order, outcome, { verifyLockedOrder });
};

// ── Legacy VTU worker: excludes vtu 5 and historical autosync orders ─────────

const VTU_SUCCESS = new Set([
  "success", "successful", "completed-api", "completed",
  "complete", "delivered", "done",
]);

const VTU_FAILURE = new Set([
  "failed", "failed-api", "fail", "failure", "unsuccessful",
  "rejected", "declined", "cancelled", "canceled",
  "refund", "refunded", "refunded-api", "reversed",
]);

async function requeryLegacyVtu(order) {
  if (order.provider !== VTU_PROVIDER) return { status: "processing" };

  try {
    const response = await vtu.requery(order.request_id);
    const data = response?.data || {};

    if (data.request_id !== order.request_id) {
      return { status: "processing" };
    }

    const status = (clean(data.status) || "").toLowerCase();
    if (VTU_FAILURE.has(status)) return { status: "failed" };
    if (!VTU_SUCCESS.has(status)) return { status: "processing" };

    const meta = data.meta_data || {};

    return {
      status: "success",
      token: [
        meta.electricity_token, meta.token, meta.vend_token, meta.vending_token,
        meta.meter_token, meta.credit_token, meta.recharge_token, meta.std_token,
        meta.prepaid_token, data.electricity_token, data.token, data.vend_token,
      ].map(legacyToken).find(Boolean) ?? null,
      units: [meta.units, meta.electricity_units, meta.kwh, data.units]
        .map(readUnits).find((value) => value !== null) ?? null,
      customerName: clean(meta.customer_name) ?? clean(data.customer_name),
      customerAddress: clean(meta.customer_address) ?? clean(data.customer_address),
      band: clean(meta.band) ?? clean(data.band),
    };
  } catch {
    return { status: "processing" };
  }
}

const LEGACY_FILTER = `
  type = 'electricity'
  AND provider = $2
  AND LEFT(request_id::text, 5) = 'elec_'
  AND COALESCE(requery_attempts, 0) < $1
`;

let workerInterval = null;
let workerStartup = null;
let workerRunning = false;

async function runRequeryWorker() {
  if (workerRunning || !(process.env.VTU_TOKEN || "").trim()) return;
  workerRunning = true;

  try {
    const params = [MAX_REQUERY_ATTEMPTS, VTU_PROVIDER];

    const { rows: pending } = await dbQuery(
      pool,
      "legacy pending orders",
      `SELECT id, uid, request_id, provider
       FROM transactions
       WHERE ${LEGACY_FILTER} AND status = 'processing'
       ORDER BY last_requery_at ASC NULLS FIRST, created_at ASC
       LIMIT 100`,
      params
    );

    const { rows: missingTokens } = await dbQuery(
      pool,
      "legacy missing tokens",
      `SELECT id, uid, request_id, provider
       FROM transactions
       WHERE ${LEGACY_FILTER}
         AND status = 'success'
         AND LOWER(BTRIM(COALESCE(variation_id::text, '')))
             NOT IN ('postpaid', 'post-paid', 'post_paid')
         AND LOWER(BTRIM(COALESCE(token::text, '')))
             IN ('', 'null', 'undefined', 'successful', 'success')
       ORDER BY last_requery_at ASC NULLS FIRST, created_at DESC
       LIMIT 20`,
      params
    );

    for (const order of [...pending, ...missingTokens]) {
      try {
        const centre=require('../server/settlement/store');
        if(centre.active()){
          const eligible=await pool.query(`select ${centre.heldSQL} held from public.transactions where id=$1 and uid=$2 and request_id=$3 and type='electricity'`,[order.id,order.uid,order.request_id]);
          if(eligible.rowCount!==1||eligible.rows[0].held!==false)continue;
        }
        const native=require('../server/settlement/native');
        await native.note(pool,'web',order.uid,order.request_id,'power_check');
        const outcome=await requeryLegacyVtu(order);
        await native.note(pool,'web',order.uid,order.request_id,'power_result',{status:outcome.status,tokenPresent:!!outcome.token});
        if(require('../server/settlement/store').active()&&outcome.status==='failed')outcome.status='processing';
        await saveOutcome(order,outcome,{legacy:true});
      } catch (error) {
        logError("legacy requery", error);
      }
      await sleep(2000);
    }
  } catch (error) {
    logError("worker", error);
  } finally {
    workerRunning = false;
  }
}

function stopWorker() {
  if (workerStartup) clearTimeout(workerStartup);
  if (workerInterval) clearInterval(workerInterval);
  workerStartup = null;
  workerInterval = null;
}

function startWorker() {
  stopWorker();

  workerStartup = setTimeout(() => {
    workerStartup = null;
    void runRequeryWorker();
  }, 10_000);

  workerInterval = setInterval(runRequeryWorker, WORKER_INTERVAL_MS);
  workerStartup.unref?.();
  workerInterval.unref?.();
}

// ── Existing frontend routes ──────────────────────────────────────────────

router.post("/verify", async (req, res) => {
  if (!req.session?.user?.uid) return fail(res, 401, "Unauthorized");

  const input = meterInput(req.body);
  if (!input) return fail(res, 400, "Invalid input");

  try {
    const data = await verifyMeter(input);data.discount_rate=req.rates.web_power;
    return res.json({ success: true, msg: "Verified", data });
  } catch (error) {
    return verificationError(res, error);
  }
});

router.post("/purchase", async (req, res) => {
  try {
    const uid = req.session?.user?.uid;
    if (!uid) return fail(res, 401, "Unauthorized");

    const input = meterInput(req.body);
    const kobo = amountInKobo(req.body?.amount);
    const walletPin = req.body?.pin;

    if (!input || kobo === null) return fail(res, 400, "Invalid input");

    const { rows: [account] } = await dbQuery(
      pool,
      "load wallet account",
      "SELECT pin, is_locked FROM users WHERE uid = $1",
      [uid]
    );

    if (!account || account.is_locked) return fail(res, 403, "Account locked");

    if (
      typeof walletPin !== "string" ||
      !walletPin ||
      Buffer.byteLength(walletPin, "utf8") > 72 ||
      !account.pin ||
      !(await bcrypt.compare(walletPin, account.pin))
    ) {
      return fail(res, 400, "Invalid PIN");
    }

    try {
      assertPurchaseConfig();
    } catch (error) {
      logProviderError("config", error);
      return fail(res, 503, "Electricity purchases are temporarily unavailable");
    }

    let meter;
    try {
      meter = await verifyMeter(input);
    } catch (error) {
      return verificationError(res, error);
    }

    const discountKobo = Number((BigInt(kobo)*BigInt(Math.round(req.rates.web_power*100))+5000n)/10000n);
    const amount = money(kobo);
    const discount = money(discountKobo);
    const charged = money(kobo - discountKobo);

    const requestId = `elec_${crypto.randomBytes(16).toString("hex")}`;
    const requestRef = crypto.createHash("sha256")
      .update(requestId)
      .digest("hex")
      .slice(0, 20);

    const created = await inTransaction("purchase", async (db) => {
      const { rows: [locked] } = await dbQuery(
        db,
        "lock wallet",
        "SELECT balance, pin, is_locked FROM users WHERE uid = $1 FOR UPDATE",
        [uid]
      );

      if (!locked || locked.is_locked) return { status: 403, msg: "Account locked" };
      if (locked.pin !== account.pin) return { status: 400, msg: "Invalid PIN" };

      const { rows: [debit] } = await dbQuery(
        db,
        "wallet debit",
        `UPDATE users
         SET balance = balance - $1::numeric
         WHERE uid = $2 AND balance >= $3::numeric
         RETURNING balance`,
        [charged, uid, charged]
      );

      if (!debit) return { status: 402, msg: "Insufficient balance" };

      const { rows: [order] } = await dbQuery(
        db,
        "order insert",
        `INSERT INTO transactions (
           request_id, uid, provider, type, status,
           amount, amount_charged, discount, balance_before, balance_after,
           product, service_id, reference, message,
           customer_id, customer_name, customer_address, band, variation_id,
           provider_response, requery_attempts, created_at, updated_at
         ) VALUES (
           $1, $2, $3, 'electricity', 'processing',
           $4, $5, $6, $7, $8,
           $9, $10, $11, 'Order processing',
           $12, $13, $14, $15, $16,
           $17::jsonb, 0, NOW(), NOW()
         )
         RETURNING *`,
        [
          requestId, // request_id and reference use separate SQL parameters.
          uid,
          AUTOSYNC_PROVIDER,
          amount,
          charged,
          discount,
          locked.balance,
          debit.balance,
          `Electricity - ${input.service_id}`,
          input.service_id,
          requestId,
          input.customer_id,
          meter.customer_name,
          meter.customer_address,
          meter.service_band,
          input.variation_id,
          JSON.stringify({ backend: "autosync", request_ref: requestRef }),
        ]
      );

      if (!order) throw new Error("Could not create electricity order");
      return { order };
    });

    if (!created.order) return fail(res, created.status, created.msg);

    // The order and matching request_ref are saved before the provider call.
    // AutoSync uses the server's merchant PIN, never the customer's wallet PIN.
    let outcome = { status: "processing" };

    try {
      const result = await autosync.purchaseElectricity({
        ...input,
        request_ref: requestRef,
        amount,
      });

      if (["success", "failed", "processing"].includes(result?.status)) {
        outcome = result;
      }
    } catch (error) {
      logProviderError("purchase outcome unconfirmed", error);
    }

    let saved = created.order;
    try {
      saved = (await saveOutcome(created.order, outcome)) ?? created.order;
    } catch (error) {
      // The purchase may already have been accepted. Return the existing order
      // ID so the customer can check it rather than submitting another purchase.
      logError("save purchase outcome", error);
    }

    const completed = saved.status === "success";
    const refunded = saved.status === "refunded";

    return res.json({
      success: !refunded,
      msg: completed ? "Completed" : refunded ? "Provider failed" : "Processing",
      trx: {
        request_id: saved.request_id,
        status: saved.status,
        amount: Number(saved.amount),
        amount_charged: Number(saved.amount_charged),
        discount: Number(saved.discount),
        token: completed ? (saved.token ?? null) : null,
        units: completed ? (saved.units ?? null) : null,
      },
    });
  } catch (error) {
    logError("purchase", error);
    return fail(res, 500, "Server error");
  }
});

router.get("/status/:requestId", async (req, res) => {
  try {
    const uid = req.session?.user?.uid;
    if (!uid) return fail(res, 401, "Unauthorized");

    const { rows: [tx] } = await dbQuery(
      pool,
      "read order status",
      `SELECT * FROM transactions
       WHERE request_id = $1 AND uid = $2 AND type = 'electricity'`,
      [req.params.requestId, uid]
    );

    if (!tx) return fail(res, 404, "Not found");

    return res.json({ success: true, transaction: publicTransaction(tx) });
  } catch (error) {
    logError("status", error);
    return fail(res, 500, "Server error");
  }
});

router.get("/transactions", async (req, res) => {
  try {
    const uid = req.session?.user?.uid;
    if (!uid) return fail(res, 401, "Unauthorized");

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
    const { rows } = await dbQuery(
      pool,
      "list orders",
      `SELECT * FROM transactions
       WHERE uid = $1 AND type = 'electricity'
       ORDER BY id DESC
       LIMIT $2`,
      [uid, limit]
    );

    return res.json({ success: true, transactions: rows.map(publicTransaction) });
  } catch (error) {
    logError("transactions", error);
    return fail(res, 500, "Server error");
  }
});

router.startWorker = startWorker;
router.stopWorker = stopWorker;
router.runRequeryWorker = runRequeryWorker;

if(!require('../server/settlement/store').active())startWorker();
module.exports = router;
