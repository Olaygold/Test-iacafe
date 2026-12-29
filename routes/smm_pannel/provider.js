// routes/smm_pannel/provider.js
const axios = require('axios');

const BASE_URL = process.env.SMM_API_URL; // e.g. 'https://exosupplier.com/api/v2'
const API_KEY  = process.env.SMM_API_KEY; // your provider key

function formEncode(obj) {
  const params = new URLSearchParams();
  Object.entries(obj).forEach(([k, v]) => {
    if (v !== undefined && v !== null) params.append(k, v);
  });
  return params;
}

async function fetchServicesFromProvider() {
  if (!BASE_URL || !API_KEY) throw new Error('SMM_API_URL or SMM_API_KEY missing');
  // Many SMM panels use POST with form-encoded {key, action: 'services'}
  const res = await axios.post(BASE_URL, formEncode({ key: API_KEY, action: 'services' }), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 30000
  });
  // Expecting array of services as you pasted
  return res.data;
}

async function placeOrderWithProvider({ service, link, quantity, comments }) {
  if (!BASE_URL || !API_KEY) throw new Error('SMM_API_URL or SMM_API_KEY missing');

  const payload = {
    key: API_KEY,
    action: 'add',
    service, // provider service id
    link,
    quantity
  };
  if (comments) payload.comments = comments;

  const res = await axios.post(BASE_URL, formEncode(payload), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 30000
  });
  return res.data; // Usually { order: <id> } or { error: "..." }
}

// Optional: query order status if you want to build requery later
async function getOrderStatusFromProvider(orderId) {
  const res = await axios.post(BASE_URL, formEncode({
    key: API_KEY,
    action: 'status',
    order: orderId
  }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }});
  return res.data;
}

module.exports = {
  fetchServicesFromProvider,
  placeOrderWithProvider,
  getOrderStatusFromProvider
};
