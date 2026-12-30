'use strict';
// Expose configuration names, aggregate counts and outstanding conversion references only. No key material or transaction payloads.

function evaluate(env, switches, plans, rates) {
  const isSet = (k) => !!env[k]?.trim();
  const on = (k) => env[k] === 'true';
  const live = env.NODE_ENV !== 'production' || on('CHECKOUT_ENABLED');
  const fast = (env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').trim().toLowerCase() === 'amaksub';
  const airKey = fast ? require('./twofast').key(env) : isSet('A247_API_KEY') || isSet('API_247_API_KEY');
  const rows = [];
  function add(service, route, requirements, watch = '') {
    const enabled = service === 'global' || switches.find((x) => x.service === service)?.enabled === true;
    const reasons = [];
    if (!live) reasons.push('CHECKOUT_ENABLED held');
    if (!enabled) reasons.push('Service paused');
    for (const [ok, why] of requirements) if (!ok) reasons.push(why);
    rows.push({
      route,
      service,
      setting: reasons.length ? 'Blocked' : 'Prerequisites present',
      action: reasons.join(' · ') || 'Verify provider account and funding',
      confirmation: watch || 'Review provider evidence',
    });
  }
  const need = (k) => [isSet(k), k + ' missing'];
  const vault = [/^[a-f0-9]{64}$/i.test(env.EPINS_KEY || ''), 'PIN vault unavailable'];
  const api = [/^(true|1|yes|on)$/i.test(env.FULFILL_UPSTREAM?.trim() || ''), 'FULFILL_UPSTREAM held'];
  const air = [!!airKey, fast ? 'TWOFAST_API_KEY missing' : 'A247_API_KEY missing'];
  const airMonitor = [
    on('AIRTIME_REQUERY_ENABLED') ? 'Monitor enabled' : 'Monitor off',
    fast && !isSet('TWOFAST_WEBHOOK_SECRET') ? 'Signed callback not configured' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const price = (...keys) => [
    !rates || keys.every((k) => rates.has(k)),
    'Pricing missing · check Service rates',
  ];
  const data = [plans > 0, 'No eligible managed plans · open Plan Centre'];
  add(
    'airtime',
    fast ? 'Airtime · 2FAST' : 'Airtime · 247API',
    [air, price(fast ? 'airtime.web.amaksub' : 'airtime.web.247')],
    airMonitor,
  );
  add('airtime', 'Developer airtime', [air, api], airMonitor);
  const jobs = on('JOBS_ENABLED') ? 'Jobs enabled' : 'Scheduled checks off';
  add('data', 'Managed data', [data], jobs);
  add('data', 'Developer data', [data, api], jobs);
  add(
    'data',
    'ClubKonnect',
    [
      need('CLUBKONNECT_API_KEY'),
      need('CLUBKONNECT_USER_ID'),
      [!!require('./ck').callbackOrigin(env), 'Set a valid HTTPS callback origin'],
    ],
    jobs,
  );
  add('data', 'Premium data', [need('DATAVTU_KEY')]);
  add(
    'electricity',
    'Electricity',
    [
      price('power.web'),
      [
        /^\S+$/.test((env.AUTOSYNC_TOKEN || '').trim().replace(/^Bearer(?:\s+|$)/i, '')),
        'AUTOSYNC_TOKEN missing or malformed',
      ],
      need('AUTOSYNC_PIN'),
      [
        /^[a-f0-9]{64}$/i.test(env.AUTOSYNC_WEBHOOK_SECRET?.trim() || ''),
        'AUTOSYNC_WEBHOOK_SECRET must be 64 hex characters',
      ],
    ],
    'Signed AutoSync callback',
  );
  add(
    'epins',
    'Recharge PINs',
    [
      [
        ['API247_KEY', 'A247_API_KEY', 'API_247_KEY', 'API247_TOKEN'].some(isSet),
        '247 PIN credential missing',
      ],
      vault,
    ],
    'Verify PIN issuance',
  );
  add(
    'exam',
    'Exam PINs',
    [
      [
        /^https:\/\//.test(env.EXAMPIN_BASE) &&
          !(env.NODE_ENV === 'production' && env.EXAMPIN_BASE.includes('sandbox')),
        'Check EXAMPIN_BASE',
      ],
      [isSet('EXAMPIN_TOKEN') || isSet('EXAMPIN_TOKENg'), 'EXAMPIN_TOKEN missing'],
      vault,
    ],
    'Verify entire batch',
  );
  const smm = [[/^https:\/\//i.test(env.EXO_API_URL), 'Check EXO_API_URL'], need('EXO_API_KEY')];
  add('social', 'Social orders', smm, jobs);
  add('social', 'Developer social orders', [...smm, api], jobs);
  add('epins', 'Developer recharge PINs', [
    [isSet('A247_API_KEY') || isSet('API_247_API_KEY'), '247 PIN credential missing'],
    vault,
    api,
  ]);
  add('electricity', 'Developer electricity', [
    [['AUTOSYNC_TOKEN', 'AUTOSYNC_API_KEY', 'AUTOSYNC_API_TOKEN'].some(isSet), 'AutoSync token missing'],
    [isSet('AUTOSYNC_PIN') || isSet('AUTOSYNC_TRANSACTION_PIN'), 'AutoSync PIN missing'],
    api,
  ]);
  for (const channel of ['web', 'api'])
    add('conversion', 'Airtime conversion · ' + channel, [
      [!!require('./twofast').key(env), 'TWOFAST_API_KEY missing'],
      price(...['charge', 'flat', 'threshold'].map((k) => 'conversion.' + channel + '.' + k)),
    ]);
  add('conversion', 'Manual conversion', [
    [
      ['MTN', 'AIRTEL', 'GLO', '9MOBILE'].some(
        (n) =>
          on('AIRCASH_' + n + '_ACTIVE') &&
          /^0[789]\d{9}$/.test(env['AIRCASH_' + n + '_RECIPIENT']?.trim() || ''),
      ),
      'No active receiving line',
    ],
  ]);
  add('withdrawal', 'Withdrawal', [
    need('PLUZZPAY'),
    price(...['percent', 'flat', 'threshold'].map((k) => 'withdrawal.web.' + k)),
  ]);
  add('transfer', 'Internal transfer', [price('transfer.web.fee')], 'Wallet ledger');
  add('transfer', 'External transfer', [
    need('WEALTH_TRADING_API_KEY'),
    [
      /^https:\/\//i.test(env.WEALTH_TRADING_URL || 'https://wealth.iacafe.com.ng'),
      'Check WEALTH_TRADING_URL',
    ],
  ]);
  add('spin', 'Spin chances', [price('spin.web.chance')], 'Wallet ledger');
  add(
    'global',
    'Virtual account setup',
    [
      need('ASPFIY_API_KEY'),
      need('ASPFIY_SECRET_KEY'),
      [/^https:\/\//i.test(env.ASPFIY_WEBHOOK_URL), 'Check ASPFIY_WEBHOOK_URL'],
    ],
    'Verify deposit webhook separately',
  );
  return rows;
}
async function snapshot(pool) {
  const switches = (await pool.query('select service,enabled from cafe_ops.switches')).rows;
  const catalogue = (
    await pool.query(
      'select provider,settings,verified,count(*)::int n from cafe_ops.dp_plans where sellable group by provider,settings,verified',
    )
  ).rows;
  const plans = catalogue.filter(require('../server/plans/store').verified).reduce((n, p) => n + p.n, 0);
  const history = (
    await pool.query(
      `select type,coalesce(provider,'Unspecified') provider,${require('./paymentState').sql()} outcome,count(*)::int orders,min(created_at) oldest from transactions where created_at>now()-interval '24 hours' group by 1,2,3 order by 4 desc limit 80`,
    )
  ).rows;
  const checks = (
    await pool.query(
      `select channel,provider,state,note,count(*)::int orders,max(checked) last_check from cafe_ops.air_watch where state in ('review','pending') group by 1,2,3,4 order by 5 desc`,
    )
  ).rows;
  const declines = (
    await pool.query(
      `select subject service,reason,count(*)::int events,max(created_at) latest from cafe_ops.audit where action='checkout.signal' and created_at>now()-interval '24 hours' group by 1,2 order by 4 desc`,
    )
  ).rows;
  const rates = new Set(
    (await pool.query('select key from cafe_ops.rates where value>=0')).rows.map((r) => r.key),
  );
  const conversions = (
    await pool.query(
      `select reference,channel,amount,payout,state,created_at from cafe_ops.conversion_claims where state='pending' order by created_at limit 100`,
    )
  ).rows;
  const routes = evaluate(process.env, switches, plans, rates);
  const dependencies = {
    'Airtime conversion · web': ['a2c_sessions', 'a2c_transactions'],
    'Airtime conversion · api': ['a2c_sessions', 'a2c_transactions'],
    'Manual conversion': ['airtime_sales', 'sms_inbox'],
    'Exam PINs': ['exampin_products', 'epin_vouchers'],
    'Recharge PINs': ['epin_vouchers'],
    ClubKonnect: ['clubkonnect_data_plans'],
    'Premium data': ['josseyfey_data', 'josseyfey_data_type_flags'],
    Withdrawal: ['withdrawal_accounts'],
    'Social orders': ['smm_services', 'smm_orders'],
    'Developer social orders': ['smm_services', 'smm_orders'],
    'Virtual account setup': ['virtual_accounts'],
  };
  const missing = new Set(
    (
      await pool.query(
        `select name from unnest($1::text[]) as deps(name) where to_regclass('public.'||name) is null`,
        [[...new Set(Object.values(dependencies).flat())]],
      )
    ).rows.map((x) => x.name),
  );
  for (const row of routes) {
    const absent = (dependencies[row.route] || []).filter((k) => missing.has(k));
    if (absent.length) {
      row.action =
        (row.setting === 'Blocked' ? row.action + ' · ' : '') + 'Missing tables: ' + absent.join(', ');
      row.setting = 'Blocked';
    }
  }
  return { routes, history, checks, declines, conversions };
}
function observe(pool, key, req, res) {
  if (!req.session?.user?.uid && !req.path.toLowerCase().startsWith('/devapi/')) return;
  res.once('finish', () => {
    if (!req.session?.user?.uid && !req.api?.uid) return;
    const code = res.statusCode;
    const reason =
      res.locals.checkoutHold ||
      {
        202: 'Confirmation outstanding',
        400: 'Request rejected or returned · inspect ledger',
        401: 'Authentication required',
        402: 'Insufficient wallet balance',
        403: 'Account or authorization check',
        409: 'Duplicate or changed quote',
        422: 'Rejected · inspect transaction',
        429: 'Rate limit',
        503: 'Service or confirmation unavailable',
      }[code] ||
      (code >= 500 ? 'Backend error' : null);
    if (reason)
      pool
        .query(
          `insert into cafe_ops.audit(actor,action,subject,reason) values('checkout','checkout.signal',$1,$2)`,
          [key, reason],
        )
        .catch(() => console.warn('Checkout signal unavailable'));
  });
}
module.exports = { evaluate, snapshot, observe };
