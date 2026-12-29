const user = {
  uid: 'A10684',
  full_name: 'Ada Okafor',
  email: 'ada@example.test',
  pin: true,
  phone: '08000000000',
  balance: 24850.5,
  hasPin: true,
  referral_count: 8,
  transaction_count: 124,
  deposit_total: 92500,
  created_at: '2026-01-19',
};
const transactions = [
  ['airtime', 'MTN Nigeria', 500, 14],
  ['data', 'Airtel · 2 GB', 1200, 63],
  ['fund', 'Bank transfer', 20000, 104],
  ['electricity', 'Abuja Electricity', 5000, 1460],
  ['transfer_out', 'Transfer to Kola', 2000, 1560],
  ['epin', 'MTN Nigeria', 1000, 2840],
].map(([type, product, amount, min], i) => ({
  type,
  product,
  amount,
  amount_charged: amount,
  id: i + 1,
  transaction_ref: 'IA-86813' + i,
  status: i === 3 ? 'pending' : i === 5 ? 'failed' : 'success',
  created_at: new Date(Date.now() - min * 60000).toISOString(),
}));
const plans = ['500 MB', '1 GB', '2 GB', '3 GB', '5 GB', '10 GB'].map((name, i) => ({
  name,
  data_plan: 100 + i,
  data_type: ['SME', 'SME', 'Gifting', 'SME', 'Corporate', 'Corporate'][i],
  validity: i < 2 ? '7 days' : '30 days',
  user_price: [350, 650, 1250, 1800, 3000, 5800][i],
}));
const fixtures = {
  '/api/dashboard': { success: true, user, transactions },
  '/api/user/balance': { success: true, balance: user.balance },
  '/api/notifications': [],
  '/api/announcements': [],
  '/api/247/plans': { success: true, data: plans },
  '/api/transactions/list': { success: true, data: transactions, total: 6, hasMore: false },
  '/api/transfer/saved': {
    success: true,
    data: ['Chidi Onyeka', 'Amaka Eze', 'Tola Davies', 'Femi Bola'].map((full_name, i) => ({
      full_name,
      id: i + 1,
      recipient_uid: 'A100' + i,
    })),
  },
  '/api/transfer/recent': {
    success: true,
    data: [
      {
        type: 'transfer_in',
        product: 'Transfer from Amaka Eze',
        amount: 3500,
        status: 'success',
        created_at: transactions[0].created_at,
      },
    ],
  },
  '/api/transfer/config': {
    success: true,
    data: { fee_percent: 0, min_amount: 50, max_amount: 100000, external_sites: [] },
  },
  '/api/profile/me': { success: true, user },
  '/api/v2/airtime/config': {
    code: 'success',
    data: { discount_percent: 2, min_amounts: { mtn: 50, glo: 50, airtel: 50, '9mobile': 50 } },
  },
  '/api/referral/overview': {
    success: true,
    reward: 120,
    stats: { total: 8 },
    referrals: [],
    referral_link: 'https://example.test/register?ref=qa',
    total_earned: 960,
  },
  '/api/smm/services': { success: true, services: [] },
  '/exampins/products': { success: true, products: [] },
  '/exampins/my-pins': { success: true, orders: [] },
};
fixtures['/api/transactions/1'] = { success: true, tx: transactions[0] };
fixtures['/api/withdrawal/config'] = { flat: 55, percent: 5, threshold: 1000 };
fixtures['/api/epins/config'] = { rate: 2 };
fixtures['/api/tickets/mine'] = { success: true, tickets: [] };
const sampleOrders = [
  {
    id: 30,
    request_id: 'IA-723105',
    type: 'exampin',
    status: 'success',
    product: 'WAEC Result Checker',
    issued: 2,
    units: 2,
    amount: 6400,
    created_at: transactions[0].created_at,
  },
  {
    id: 32,
    request_id: 'IA-341911',
    type: 'epin',
    status: 'processing',
    product: 'MTN Recharge',
    issued: 0,
    quantity: 10,
    amount: 1000,
    created_at: transactions[1].created_at,
  },
];
fixtures['/api/epins/library'] = { success: true, orders: sampleOrders };
fixtures['/exampins/products'] = {
  success: true,
  products: ['WAEC Result Checker', 'NECO Result Token', 'NABTEB Result Checker'].map((card_name, i) => ({
    card_name,
    availability: 'In stock',
    card_type_id: i + 1,
    price: [3200, 1400, 1800][i],
  })),
};
fixtures['/api/admin/vouchers'] = {
  success: true,
  orders: sampleOrders,
  counts: [
    { orders: 2, type: 'epin', issued: 25 },
    { orders: 1, type: 'exampin', issued: 2 },
  ],
  products: fixtures['/exampins/products'].products.map((p) => ({ ...p, user_price: p.price })),
};
fixtures['/api/admin/ops/me'] = { owner: true, email: 'qa@example.test', permissions: [] };
fixtures['/api/admin/ops/overview'] = {
  users: 1,
  unlocked: 1,
  liabilities: 25,
  api_orders: 0,
  active_month: 1,
  ledger: { orders: 1, successful: 1, failed: 0, pending: 0, returned: 0, volume: 50 },
};
fixtures['/api/admin/ops/activity'] = [];
fixtures['/api/maintenance/status'] = {
  success: true,
  maintenance: { message: 'This service is temporarily unavailable.' },
};
fixtures['/api/jossyfey/plans'] = {
  success: true,
  data: plans.map((x) => ({
    ...x,
    plan: x.name,
    amount_user: x.user_price,
    network: 'MTN',
    type: x.data_type,
    service_id: x.data_plan,
  })),
};
fixtures['/api/rbs/plans'] = fixtures['/api/247/plans'];
fixtures['/api/data/ck/fee-meta'] = { status: true, info: {provider: 'ClubKonnect'} };
fixtures['/api/data/ck/plans'] = {
  success: true,
  plans: plans.map((x) => ({ ...x, price: x.user_price, category: x.data_type, plan_code: x.data_plan })),
};
module.exports = fixtures;
fixtures['/api/admin/push/dashboard'] = {
  success: true,
  stats: { total: 12, recentDeliveries: 2, activeAutomations: 0, bySegment: [] },
};
fixtures['/api/admin/push/templates'] = { success: true, templates: [] };
fixtures['/api/admin/push/automation'] = { success: true, rules: [] };
fixtures['/api/admin/push/logs'] = { success: true, logs: [], total: 0 };
fixtures['/api/admin/transactions/summary'] = {
  success: true,
  totals: {
    total_today: 1,
    total_week: 4,
    total_month: 7,
    total_all: 13,
    sum_today: 0,
    sum_week: 0,
    sum_month: 0,
    sum_all: 0,
  },
};
fixtures['/api/admin/push/logs'].stats = [];
fixtures['/api/tickets/events/1'] = {
  success: true,
  event: {
    name: 'Community night',
    venue: 'Abuja',
    starts_at: '2027-02-01T18:00:00Z',
    description: 'Entry from 6pm',
  },
  ticket_types: [{ id: 1, price: '1500', name: 'Standard entry', quantity_total: 25, quantity_sold: 4 }],
};
fixtures['/api/pricing/meta'] = {
  success: true,
  meta: {
    airtime_api_discounts_by_network: { mtn: 2, glo: 2, airtel: 2, '9mobile': 2 },
    electricity_api_discounts_by_disco: { 'abuja-electric': 1 },
    electricity_discount_user: 0.5,
    airtime_discount_user: 2,
    epins_retail: 2,
    epins_api: 3,
    withdrawal: { percent: 5, flat: 55, threshold: 1000 },
    transfer: 0,
    conversion_user: { charge: 15 },
    conversion_api: { charge: 15 },
  },
};
fixtures['/api/pricing/budget-data/plans'] = { success: true, items: plans };
fixtures['/api/fund/fee-meta'] = { status: true, paga_pct: 1, palmpay_pct: 1, safehaven_pct: 1 };
fixtures['/api/a2c/config'] = {
  success: true,
  data: { charge_percent: 15, flat_fee: 10, flat_fee_threshold: 500, min_amount: 100, max_amount: 10000 },
};
fixtures['/api/community/options']={signedIn:true,items:[{key:'mtn',label:'MTN airtime',kind:'airtime',rate:2.5},{key:'plan-1',label:'MTN · 2 GB · 30 days',kind:'data',price:50000}]};

fixtures['/api/support/address']={address:'support@example.test'};
fixtures['/api/admin/email/summary']={success:true,control:{transactional:true,campaigns:false,welcome:false,revision:1,running:false},configuration:{owner:'owner@example.test',support:'support@example.test',from:'mail@example.test',mode:'test',key:true,webhook:true},categories:['receipt','ticket','withdrawal'],states:['accepted','delivered','bounced','failed'],counts:{total:5,delivered:3,issues:1,pending:1}};
fixtures['/api/admin/email/activity']={success:true,items:[],more:false};fixtures['/api/admin/email/campaigns']={success:true,campaigns:[]};fixtures['/api/admin/email/issues']={success:true,groups:[]};
