const serviceEngine=require('../../server/settlement/services');
const settlementCentre=require('../../server/settlement/store');

const { badRequest, payReq, conflict } = require('../utils/errors');
const { createOrder, updateStatus, refund } = require('./_createOrder');
const responders = require('../utils/responders');
const vtu = require('../utils/provider_vtu');
const crypto = require('crypto');
const { parseProviderError } = require('../utils/provider_errors');

const isTruthy = (v) => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());

/**
 * API DISCOUNTS Configuration (in %)
 * Standard: 0.8%
 * StarTimes: 1.0%
 */
const API_DISCOUNTS = {
    'dstv': 0.8,
    'gotv': 0.8,
    'startimes': 1.0,
    'showmax': 0.8,
    'default': 0.8
};

// Supported cable services
const CABLE_SERVICES = new Set(['dstv', 'gotv', 'startimes', 'showmax']);

const CABLE_MAP = {
    'dstv': 'dstv', 'd-stv': 'dstv', 'multichoice': 'dstv',
    'gotv': 'gotv', 'go-tv': 'gotv',
    'startimes': 'startimes', 'star-times': 'startimes', 'star': 'startimes',
    'showmax': 'showmax', 'show-max': 'showmax'
};

const DISPLAY_NAMES = {
    'dstv': 'DStv', 'gotv': 'GOtv', 'startimes': 'StarTimes', 'showmax': 'Showmax'
};

function pickStatusFromVTU(resp) {
    const parts = [
        resp?.status, resp?.message, resp?.msg,
        resp?.data?.status, resp?.data?.Status, resp?.data?.message
    ].filter(Boolean).map(s => String(s).toLowerCase());

    if (parts.some(s => /delivered|success|completed|approved|successful/.test(s))) return 'success';
    if (parts.some(s => /fail|error|declin|reject|cancel/.test(s))) return 'failed';
    if (parts.some(s => /pending|process|queue|in[-_\s]?progress/.test(s))) return 'pending';
    return 'pending';
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function requeryUntilFinal(providerRequestId, tries = 3, baseDelay = 700) {
    if(settlementCentre.active())return {status:'pending',raw:null};
    for (let i = 0; i < tries; i++) {
        await sleep(baseDelay * Math.pow(2, i));
        try {
            const rq = await vtu.requery(providerRequestId);
            const status = pickStatusFromVTU(rq);
            if (status === 'success' || status === 'failed') return { status, raw: rq };
        } catch (_) {}
    }
    return { status: 'pending', raw: null };
}

function makeProviderRequestId(uid, clientReqId, maxLen = 40) {
    const safeUid = String(uid).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'u';
    const safeClient = String(clientReqId).replace(/[^a-zA-Z0-9]/g, '');
    const hash = crypto.createHash('sha1').update(`${uid}:${clientReqId}`).digest('hex').slice(0, 10);
    let out = `${safeUid}-${safeClient}-${hash}`.toLowerCase();
    if (out.length > maxLen) {
        const keep = Math.max(8, maxLen - (safeUid.length + 1 + hash.length + 1));
        out = `${safeUid}-${safeClient.slice(0, keep)}-${hash}`.toLowerCase();
    }
    return out;
}

function displayName(sid) {
    return DISPLAY_NAMES[sid] || String(sid).toUpperCase();
}

function getInput(req) {
    if (req.input && Object.keys(req.input).length > 0) return req.input;
    return { ...req.query, ...req.params, ...req.body };
}

function normalizeCableService(value) {
    if (!value) return null;
    const v = String(value).toLowerCase().trim().replace(/[\s_]+/g, '-');
    if (CABLE_MAP[v]) return CABLE_MAP[v];
    if (CABLE_SERVICES.has(v)) return v;
    return null;
}

exports.create = async (req, res) => {
    try {
        const input = getInput(req);
        const {
            request_id, requestId, ref,
            customer_id, customerId, smart_card, smartCard, smartcard, iuc, iuc_number, decoder_number,
            service_id, serviceId, provider, platform, cable_type,
            variation_id, variationId, plan_id, planId, bouquet, package_id,
            amount, amt, price, force
        } = input;

        const reqId = request_id || requestId || ref;
        const custId = customer_id || customerId || smart_card || smartCard || smartcard || iuc || iuc_number || decoder_number;
        const serviceValue = service_id || serviceId || provider || platform || cable_type;
        const varId = variation_id || variationId || plan_id || planId || bouquet || package_id;
        const amountValue = amount || amt || price;

        if (!reqId || !custId || !serviceValue || !varId) {
            return res.status(400).json({ success: false, error: { code: 'missing_fields', message: 'Required fields missing' } });
        }

        const uid = req.api?.uid || req.user?.uid;
        if (!uid) return res.status(401).json({ success: false, error: { code: 'unauthorized', message: 'No user in request' } });

        const sid = normalizeCableService(serviceValue);
        if (!sid) return res.status(400).json({ success: false, error: { code: 'invalid_service_id', message: 'Invalid cable service ID' } });

        const cleanCustomerId = String(custId).trim().replace(/\D/g, '');
        const cleanVariationId = String(varId).trim();
        let price_value = Number(amountValue);

        if (!price_value || Number.isNaN(price_value) || price_value <= 0) {
            try {
                const j = await vtu.variationsTV(sid);
                const list = j?.data || j?.variations || j || [];
                const plan = Array.isArray(list) ? list.find(v => String(v.variation_id) === String(cleanVariationId)) : null;
                if (plan) price_value = Number(plan.price ?? plan.amount ?? plan.api_price);
            } catch (_) {}
        }

        if (!price_value || Number.isNaN(price_value) || price_value <= 0) {
            return res.status(400).json({ success: false, error: { code: 'invalid_variation_id', message: 'Invalid variation_id or amount required' } });
        }

        // Apply API Discount
        const discountPercent = req.rates['api_'+sid];
        const discountFactor = discountPercent / 100;

        const providerRequestId = makeProviderRequestId(uid, reqId);
        const r = await createOrder({
      centreService:!!serviceEngine.selected('api','cable','vtu'),
            uid, category: 'cable', product_name: 'Cable TV', service_id: sid, request_id: reqId,
            baseAmount: Number(price_value), customer_id: cleanCustomerId, variation_id: cleanVariationId,
            discountPercent: discountFactor,
            meta_data: { provider: 'vtu', provider_request_id: providerRequestId, discount_percent: discountPercent }
        });

        if (r.duplicate) return conflict(res);
        if (r.insuff) return payReq(res, 'insufficient_funds', 'Insufficient balance');

        const nameForUser = displayName(sid);
        const forceValue = force || input.force;
        const fulfillUpstream = isTruthy(process.env.FULFILL_UPSTREAM) || isTruthy(req.query?.force) || isTruthy(forceValue);

        if (!fulfillUpstream) {
            await updateStatus(uid, reqId, 'processing-api', { provider: 'vtu', note: 'upstream disabled' });
            return res.status(202).json(responders.processing('Cable TV', nameForUser, {
                order_id: r.order_id, amount: Number(price_value), amount_charged: r.amount_charged.toFixed(2),
                discount: r.discount.toFixed(2), request_id: reqId
            }));
        }

        if (!String(process.env.VTU_TOKEN || '').trim()) {
            await refund(uid, reqId, 'provider_not_configured', { provider: 'vtu' });
            return res.status(401).json({ success: false, error: { code: 'unauthorized', message: 'Missing API key' } });
        }

        const payload = { request_id: providerRequestId, customer_id: cleanCustomerId, service_id: sid, variation_id: cleanVariationId };
        if (amountValue && Number(amountValue) > 0) payload.amount = Number(amountValue);

        let provResp;
        try {
            if(r.centreService)return serviceEngine.api(res,r,reqId,()=>vtu.tv(payload));
      provResp = await vtu.tv(payload);
        } catch (e) {
            const pe = parseProviderError(e);
            if(settlementCentre.active())return settlementCentre.pending(res,reqId);
            await refund(uid, reqId, 'provider_error', { provider: 'vtu', provider_request_id: providerRequestId, provider_error_code: pe.code });
            return res.status(pe.httpStatus || 422).json({ success: false, error: { code: pe.code || 'provider_error', message: pe.displayMessage } });
        }

        let outcome = pickStatusFromVTU(provResp);
        if (outcome === 'pending') {
            const rq = await requeryUntilFinal(providerRequestId, 3, 700);
            if (rq.status !== 'pending') {
                outcome = rq.status;
                if (rq.raw) provResp = rq.raw;
            }
        }

        if (outcome === 'success') {
            await updateStatus(uid, reqId, 'completed-api', { provider: 'vtu', provider_request_id: providerRequestId, provider_response: provResp });
            return res.json(responders.completed('Cable TV', nameForUser, {
                order_id: r.order_id, amount: Number(price_value), amount_charged: r.amount_charged.toFixed(2),
                discount: r.discount.toFixed(2), request_id: reqId
            }));
        }

        if (outcome === 'failed') {
            if(settlementCentre.active())return settlementCentre.pending(res,reqId);
            await refund(uid, reqId, 'provider_failed', { provider: 'vtu', provider_request_id: providerRequestId, provider_response: provResp });
            return res.status(422).json({ success: false, error: { code: 'provider_failed', message: provResp?.message || 'Failed' } });
        }

        await updateStatus(uid, reqId, 'processing-api', { provider: 'vtu', provider_request_id: providerRequestId, provider_response: provResp });
        return res.status(202).json(responders.processing('Cable TV', nameForUser, {
            order_id: r.order_id, amount: Number(price_value), amount_charged: r.amount_charged.toFixed(2),
            discount: r.discount.toFixed(2), request_id: reqId
        }));

    } catch (e) {
        console.error('cable.create', e);
        res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
    }
};
