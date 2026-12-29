'use strict';
// Restricted database operator tool, not an HTTP endpoint. Never retries a send.
require('dotenv').config();
const { pool } = require('../db');
const gifts = require('../lib/gifts');
async function review() {
  const [action, request, status, caseId] = process.argv.slice(2);
  if (action === 'list') {
    const { rows } = await pool.query(
      `select 'G'||e.id as request_id,g.code,g.item->>'provider' as provider,g.item->>'label' as product,e.state,e.updated_at from cafe_ops.entries e join cafe_ops.gifts g using(code) where e.state in ('checking','queued') order by e.updated_at limit 200`,
    );
    console.table(rows);
    return;
  }
  if (
    action !== 'confirm' ||
    !/^G[a-f0-9]{32}$/.test(request) ||
    !['failed', 'delivered'].includes(status) ||
    !caseId ||
    !/^[-A-Za-z0-9_:.]{4,90}$/.test(caseId) ||
    process.env.GIVEAWAY_REVIEW !== 'verified'
  )
    throw Error('review');
  const changed = await gifts.resolve(
    pool,
    request.slice(1),
    status,
    'Provider verification case: ' + caseId,
  );
  console.log(changed ? 'Confirmed.' : 'No change: not awaiting verification.');
}
review()
  .catch(() => {
    console.error('Review failed. Read docs/Community.md and check database access.');
    process.exitCode = 1;
  })
  .finally(() => pool.end());
