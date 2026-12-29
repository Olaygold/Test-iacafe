'use strict';
const valid = (s) =>
  typeof s === 'string' && s.length <= 254 && /^[^\s<>@,;:]+@[^\s<>@,;:]+\.[^\s<>@,;:]+$/.test(s);
function config() {
  const e = process.env,
    from = (e.EMAIL_FROM || '').trim(),
    addr = from.match(/^[^<>\r\n,]+<([^<>]+)>$/)?.[1] || from;
  const owner = (e.ADMIN_EMAIL || '').trim().toLowerCase(),
    support = (e.SUPPORT_EMAIL || 'iaworld.ng@gmail.com').trim().toLowerCase();
  const mode = ['live', 'test'].includes(e.EMAIL_MODE) ? e.EMAIL_MODE : 'off';
  const sender = valid(addr) && !/[\r\n]/.test(from);
  return {
    mode,
    from: sender ? from : '',
    owner: valid(owner) ? owner : '',
    support: valid(support) ? support : '',
    key: !!e.RESEND_API_KEY?.trim(),
    webhook: !!e.RESEND_WEBHOOK_SECRET?.trim(),
  };
}
const mask = (s) =>
  valid(s) ? s.slice(0, 1).replace(/[^a-z0-9]/i, '*') + '•••@' + s.split('@')[1].toLowerCase() : 'invalid';
const categories = [
  'password-reset',
  'welcome',
  'security',
  'support',
  'bot-otp',
  'withdrawal',
  'bank-verification',
  'ticket',
  'epin',
  'receipt',
  'campaign',
  'test',
  'general',
];
const states = [
  'sending',
  'accepted',
  'delivered',
  'delayed',
  'bounced',
  'complained',
  'failed',
  'unknown',
  'blocked',
  'suppressed',
];
const errors = {
  configuration: 'Check EMAIL_FROM and the Resend key.',
  paused: 'Sending is disabled or paused.',
  invalid: 'Check the recipient and message format.',
  rejected: 'Provider rejected the message. Check sender verification and attachment size.',
  auth: 'Check provider access and verified sender.',
  limited: 'Provider rate limit. Hold further sends.',
  timeout: 'No confirmation received. Check Resend before sending again.',
  upstream: 'Provider unavailable. Delivery uncertain.',
  bounced: 'Mailbox rejected this email.',
  complained: 'Recipient reported spam. Stop contacting this mailbox.',
  suppressed: 'Provider suppressed delivery.',
  failed: 'Delivery failed after submission.',
  stale: 'Worker stopped before confirmation. Check Resend.',
};
module.exports = { valid, mask, config, categories, states, errors };
