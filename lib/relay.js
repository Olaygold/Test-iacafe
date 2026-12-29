const crypto = require('node:crypto');
module.exports = (req, secret) => {
  if (!secret || secret.length < 32 || !req.rawBody) return false;
  const at = req.get('X-IA-Time') || '',
    sig = req.get('X-IA-Signature') || '';
  if (
    !/^\d{10}$/.test(at) ||
    Math.abs(Date.now() / 1000 - Number(at)) > 300 ||
    !/^\w{64}$/.test(sig) ||
    !/^[a-f0-9]+$/.test(sig)
  )
    return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(at + '.')
    .update(req.rawBody)
    .digest();
  if (!crypto.timingSafeEqual(expected, Buffer.from(sig, 'hex'))) return false;
  return true;
};
