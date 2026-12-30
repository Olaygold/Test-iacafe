// Read-only endpoint exercise on the disposable assembled app; no jobs, messages or provider calls.
module.exports = async ({ customer, visitor, owner, run }) => {
  const groups = [
    [
      visitor,
      '/',
      `login register privacy refunds services faq contact terms forgot about landing pricing developer admin maintenance`,
    ],
    [
      customer,
      '/',
      `receipt tickets/event tickets/mine tickets/scan tickets/manage tickets/staff-accept task betting spin/status exampins/my-pins`,
    ],
    [
      customer,
      '/api/',
      `epins/library v2/airtime/config v2/airtime/recent transactions transactions/list transactions/summary/by-type referral/overview referral/campaign/active electricity/transactions epins/config epins/transactions hub/context hub/bulk hub/schedules profile/me dev/deliveries dev/usage dev/api-keys dev/ip-allowlist dev/webhooks withdrawal/my-accounts withdrawal/recent smm/services smm/orders airtime-cash/meta 247/plans?network_id=1 announcements community/options pricing/meta pricing/budget-data/plans?network_id=1 maintenance/status a2c/config a2c/recent transfer/config transfer/saved transfer/connected transfer/recent check-pin user/balance profile/wa-status build-info`,
    ],
    [
      owner,
      '/api/admin/',
      `vouchers hub hub/people?q=QA price-rules api-keys webhooks virtual-accounts referrals referrals/transactions terms system/health analysis users transactions/summary transactions transactions/pending plan-centre/overview plan-centre/saved plan-centre/plans plan-centre/log?kind=history email/summary email/issues email/activity email/users email/campaigns smm/sync-log smm/categories notify/announcements manual-funding/recent maintenance/status maintenance/pages maintenance/list ops/finance ops/social ops/giveaways ops/deliveries ops/alerts`,
    ],
  ];
  await run(require('fs').readFileSync('test/legacy-fixture.sql', 'utf8'));
  const axios = require('axios'),
    get = axios.get,
    post = axios.post;
  axios.get = axios.post = async () => ({
    data: { balance: 100, wallet: 100, currency: 'NGN', status: 'success', data: { wallet_balance: 100 } },
  });
  try {
    for (const [agent, prefix, list] of [groups[Number(process.env.EXTRA_READS)]])
      for (const suffix of list.split(' ')) {
        const path = prefix + suffix;
        const r = await agent.get(path).timeout(4000);
        console.log('READ', r.status, path);
        require('node:assert/strict').equal(
          r.status,
          ['/privacy', '/refunds', '/services', '/faq', '/contact', '/receipt'].includes(path) ? 302 : 200,
          path,
        );
      }
  } finally {
    axios.get = get;
    axios.post = post;
  }
};
