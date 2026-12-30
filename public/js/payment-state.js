(() => {
  'use strict';
  // Ledger vocabulary only. Never use a history label to authorize money movement.
  const groups = {
    successful: [
      'success',
      'successful',
      'succeed',
      'succeeded',
      'completed',
      'complete',
      'done',
      'delivered',
      'completed-api',
      'success-api',
      'completedapi',
      'successapi',
    ],
    pending: ['pending', 'waiting', 'awaiting', 'queued', 'initiated', 'pending-api', 'pending-verification'],
    processing: [
      'processing',
      'processing-api',
      'processingapi',
      'in-progress',
      'inprogress',
      'process',
      'running',
    ],
    failed: ['fail', 'failed', 'failure', 'rejected', 'declined', 'cancelled', 'canceled', 'failed-api'],
    refunded: ['refunded', 'refund', 'refunded-api', 'refundedapi', 'refund-api', 'refundapi'],
    reversed: ['reversed', 'reversal', 'reversed-api', 'reversedapi'],
    review: [
      'review',
      'under-review',
      'requires-review',
      'needs-review',
      'unknown',
      'unconfirmed',
      'ambiguous',
      'error',
    ],
  };
  const index = new Map(Object.entries(groups).flatMap(([key, list]) => list.map((value) => [value, key])));
  const normalize = (value) =>
    String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[ _]+/g, '-');
  const state = (value) => index.get(normalize(value)) || 'review';
  const label = (value) =>
    ({
      successful: 'Successful',
      pending: 'Pending',
      processing: 'Processing',
      failed: 'Failed',
      refunded: 'Refunded',
      reversed: 'Reversed',
      review: 'Requires review',
    })[state(value)];
  const open = (value) => ['pending', 'processing', 'review'].includes(state(value));
  const tone = (v) =>
    ({
      successful: 'success',
      pending: 'pending',
      processing: 'pending',
      review: 'pending',
      refunded: 'refunded',
      reversed: 'reversed',
      failed: 'failed',
    })[state(v)];
  const api = {
    state,
    label,
    open,
    tone,
    groups,
    filter: (value) => index.get(normalize(value)) || String(value).toLowerCase(),
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.IAState = Object.freeze(api);
})();
