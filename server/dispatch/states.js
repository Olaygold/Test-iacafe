'use strict';
// A non-final label is a reason to investigate, not authority to credit.
const groups = {
  success: [
    'success',
    'successful',
    'completed',
    'complete',
    'delivered',
    'approved',
    'paid',
    'fulfilled',
    'succeeded',
  ],
  refunded: ['refunded', 'refund', 'reversed', 'returned', 'reversal'],
  pending: [
    'pending',
    'initiated',
    'waiting',
    'onhold',
    'queued',
    'awaitingconfirmation',
    'awaitingpaymentconfirmation',
    'unconfirmed',
    'awaitingprovider',
    'submitted',
  ],
  processing: [
    'processing',
    'inprocess',
    'inprogress',
    'underprocessing',
    'processingpayment',
    'sending',
    'running',
    'checking',
    'verifying',
    'timeout',
    'timedout',
  ],
  failed: ['failed', 'failure', 'fail', 'cancelled', 'canceled', 'declined', 'rejected', 'error', 'expired'],
};
const key = (v) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
    .replace(/^api|api$/g, '');
const state = (v) => Object.keys(groups).find((k) => groups[k].includes(key(v))) || 'review';
const open = (v) => ['processing', 'pending'].includes(state(v));
// Input is always a static column expression, never a client-supplied value.
const expr = (col) =>
  `regexp_replace(regexp_replace(lower(coalesce((${col})::text,'')),'[[:space:]_-]+','','g'),'^api|api$','','g')`;
const list = (names) =>
  names
    .flatMap((k) => groups[k])
    .map((k) => `'${k}'`)
    .join(',');
const isOpen = (col) => `${expr(col)} IN (${list(['pending', 'processing'])})`;
const classify = (col) =>
  `CASE ${Object.keys(groups)
    .map((k) => `WHEN ${expr(col)} IN (${list([k])}) THEN '${k}'`)
    .join(' ')} ELSE 'review' END`;
module.exports = { state, open, isOpen, classify };
