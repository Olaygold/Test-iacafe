'use strict';
// A minimum runtime contract, not a schema installer. Never print customer rows or secrets.
const tables = {
 'cafe_ops.conversion_claims':'reference uid request channel session_key subscriber network amount payout state created_at updated_at',
 'cafe_ops.air_watch':'reference uid request channel provider state attempts due checked note','public.notifications':'uid title body data',
 'cafe_ops.hub_groups':'name blocked','cafe_ops.hub_control':'config revision','cafe_ops.hub_people':'uid tier lang blocked channels',
 'cafe_ops.hub_identities':'subject provider uid','cafe_ops.hub_challenges':'id expires binding',
 'cafe_ops.hub_schedules':'id uid state next_run','cafe_ops.hub_batches':'id uid confirmed',
 'cafe_ops.hub_items':'id state reference next_check rechecks','cafe_ops.hub_commands':'uid nonce digest',
 'cafe_ops.hub_links':'id enabled','cafe_ops.hub_campaigns':'id starts expires',
 'cafe_ops.hub_inbox':'uid campaign ack sms push mailed','cafe_ops.hub_kyc':'id uid mode state', 
  'cafe_ops.dp_plans':'id sellable profit cost','cafe_ops.dp_control':'rev notified', 'cafe_ops.dp_providers':'id settings verified next_run lease lease_until auth_hold',
  'cafe_ops.dp_sources':'sid network quote actual metadata', 'cafe_ops.dp_catalogue':'id web api active',
  'cafe_ops.dp_routes':'id sid','cafe_ops.dp_events':'seq kind details','cafe_ops.dp_backups':'seq state',
  'cafe_ops.dp_rules':'seq formula','cafe_ops.dp_gates':'provider blocked',
  'cafe_ops.dp_orders':'reference snapshot amount','cafe_ops.dp_checks':'state checked',
  'public.api247_data_plans':'id provider data_plan network_id user_price api_user_price name network_name data_type validity active', 
  'cafe_ops.mail_control':
    'singleton transactional campaigns welcome revision worker_at event_at cleanup_at',
  'cafe_ops.mail_log':
    'id recipient category provider_id state error_code attempts created_at updated_at campaign_id',
  'cafe_ops.mail_events': 'event_id provider_id state received_at',
  'cafe_ops.mail_queue': 'id campaign_id recipient state due attempts first_try started',
  'cafe_ops.mail_campaigns':
    'id subject content files created_by created_at due cancelled total template color',
  'public.users':
    'uid email password phone full_name pin balance is_locked auth_revision reset_token reset_expiry last_active_at webhook_events',
  'public.transactions':
    'id uid request_id type status service_id customer_id phone product reference order_id transaction_ref fee discount net_amount message extra band variation_id amount amount_charged balance_before balance_after provider created_at last_ck_check_at gross_amount package_name subscription_type customer_name customer_address token units value quantity',
  'public.api_transactions': 'uid request_id category status amount_charged meta_data updated_at',
  'public.smm_orders':
    'id uid request_id provider_order_id service_id quantity amount_ngn status start_count remains updated_at',
  'public.smm_services': 'id name cancelable refill active provider_service_id price_ngn_per_1k_api',
  'public.session': 'sid sess expire',
  'public.maintenance': 'is_active page_path',
  'public.epin_vouchers':
    'id uid request_id serial voucher_code pin_iv pin_cipher pin_tag service_name network instruction service_type',
  'public.user_webhooks': 'id uid events secret_enc active',
  'public.user_api_keys': 'id uid key_hash scopes active',
  'public.webhook_outbox': 'endpoint_id uid event payload delivery_lease next_attempt_at attempts status',
  'cafe_ops.rates': 'key value unit revision',
  'cafe_ops.staff': 'email permissions active revision password_hash',
  'cafe_ops.audit': 'actor action subject reason previous current_value',
  'cafe_ops.api_usage': 'uid key_id route status',
  'cafe_ops.switches': 'service enabled revision',
  'cafe_ops.social_orders': 'order_id request_id uid',
  'cafe_ops.reward_quotes': 'referral_id amount',
  'cafe_ops.voucher_receipts': 'channel uid request_id encrypted nonce tag',
  'cafe_ops.reconciliation':
    'transaction_id snapshot_status snapshot_request evidence stage charged provider_cost commission revision updated_at',
};
function config(env) {
  const errors = [];
  for (const field of [
    'DATABASE_URL',
    'ADMIN_EMAIL',
    'ADMIN_PASSWORD_HASH',
    'SESSION_SECRET',
    'EPINS_KEY',
    'PUBLIC_ORIGIN',
    'EMAIL_FROM',
    'RESEND_API_KEY',
  ])
    if (!env[field]?.trim()) errors.push(field);
  if (!/^postgres(ql)?:\/\//.test(env.DATABASE_URL || '')) errors.push('DATABASE_URL');
  if (!/^\S+@\S+\.\S+$/.test(env.ADMIN_EMAIL || '')) errors.push('ADMIN_EMAIL');
  if (!/^\$2[ab]\$(1[0-9]|2[0-9]|3[01])\$[./a-zA-Z0-9]{53}$/.test(env.ADMIN_PASSWORD_HASH || ''))
    errors.push('ADMIN_PASSWORD_HASH');
  if ((env.SESSION_SECRET || '').trim().length < 32) errors.push('SESSION_SECRET');
  if (!/^[a-fA-F0-9]{64}$/.test(env.EPINS_KEY || '')) errors.push('EPINS_KEY');
  try {
    const url = new URL(env.PUBLIC_ORIGIN);
    if (url.protocol !== 'https:' || url.origin !== env.PUBLIC_ORIGIN) throw Error();
  } catch {
    errors.push('PUBLIC_ORIGIN');
  }
  for (const key of ['JOBS_ENABLED', 'BOT_ENABLED', 'CHECKOUT_ENABLED', 'FULFILL_UPSTREAM'])
    if (!['true', 'false'].includes(env[key])) errors.push(key);
  if (
    env.CHECKOUT_ENABLED !== 'true' &&
    ['BOT_ENABLED', 'JOBS_ENABLED', 'FULFILL_UPSTREAM'].some((k) => env[k] === 'true')
  )
    errors.push('Disable jobs, bot and upstream during checkout hold');
  if (env.EMAIL_MODE != null && !['test', 'live', 'off'].includes(env.EMAIL_MODE))
    errors.push('EMAIL_MODE');
  if (env.MAIL_WORKER_ENABLED != null && !['true', 'false'].includes(env.MAIL_WORKER_ENABLED))
    errors.push('MAIL_WORKER_ENABLED');
  for(const key of ['HUB_WORKER_ENABLED','GIVEAWAYS_ENABLED','AIRTIME_REQUERY_ENABLED'])
    if(env[key]!=null && !['true','false'].includes(env[key]))errors.push(key);
  if (env.GIVEAWAYS_ENABLED==='true' && ['CHECKOUT_ENABLED','FULFILL_UPSTREAM','JOBS_ENABLED'].some(k=>env[k]!=='true'))
    errors.push('Keep GIVEAWAYS_ENABLED=false until checkout, fulfillment and jobs are enabled together');
  if (env.SUPPORT_EMAIL && !require('../email/config').valid(env.SUPPORT_EMAIL))
    errors.push('SUPPORT_EMAIL');
  return [...new Set(errors)];
}
async function schema(pool) {
  const c = await pool.connect(),
    issues = [];
  try {
    await c.query('BEGIN READ ONLY');
    await c.query("SET LOCAL statement_timeout='8s'");
    const cols = new Set(
      (
        await c.query(
          `SELECT table_schema||'.'||table_name||'.'||column_name AS col FROM information_schema.columns WHERE table_schema IN ('public','cafe_ops')`,
        )
      ).rows.map((x) => x.col),
    );
    const community = process.env.GIVEAWAYS_ENABLED==='true' || process.env.JOBS_ENABLED==='true' ? {
      'cafe_ops.gifts':'code uid nonce mode item slots unit created_at ends closed returned',
      'cafe_ops.entries':'id code phone state updated_at evidence participant_uid air_due air_checks',
      'cafe_ops.qr_images':'id image expires'
    } : {};
    for (const [table, names] of Object.entries({...tables,...community}))
      for (const name of names.split(' '))
        if (!cols.has(table + '.' + name)) issues.push(table + '.' + name);
    if (!issues.length) {
      if(!(await c.query("select 1 from pg_trigger where tgrelid='public.transactions'::regclass and tgname='cafe_delivery_status' and tgenabled in ('O','A')")).rowCount)issues.push('Apply 014_delivery_watch.sql: missing ledger trigger');
      const result = await c.query(`SELECT service FROM cafe_ops.switches`);
      for (const key of require('./serviceGate').services)
        if (key!=='tv'&&!result.rows.some((r) => r.service === key)) issues.push('Missing switch ' + key);
      const keys = (await c.query('SELECT key FROM cafe_ops.rates')).rows.map((r) => r.key);
      for (const key of ['spin.web.chance', 'epins.api', 'airtime.web.247'])
        if (!keys.includes(key)) issues.push('Missing rate ' + key);
      const unique = await c.query(
        `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0] WHERE i.indrelid='public.epin_vouchers'::regclass AND a.attname='voucher_code' AND i.indisunique AND i.indisvalid AND i.indimmediate AND i.indnkeyatts=1 AND i.indpred IS NULL`,
      );
      if (!unique.rowCount) issues.push('Missing unique epin_vouchers.voucher_code');
      for (const [table, ops] of Object.entries({
        ...Object.fromEntries(Object.keys(community).map(t=>[t,t.endsWith('qr_images')?['SELECT','DELETE','INSERT']:['SELECT','INSERT','UPDATE']])),
        ...Object.fromEntries(Object.keys(tables).filter(t=>t.startsWith('cafe_ops.hub_')).map(t=>[t,['SELECT',...(t.endsWith('_control')?[]:['INSERT']),'UPDATE',...(/_(challenges|identities|links)$/.test(t)?['DELETE']:[])]])),
        'cafe_ops.dp_control':['SELECT','UPDATE'], 'cafe_ops.dp_providers':['SELECT','UPDATE'],
        'cafe_ops.dp_catalogue':['SELECT','INSERT','UPDATE'], 'cafe_ops.dp_sources':['SELECT','INSERT','UPDATE'],
        'cafe_ops.dp_routes':['SELECT','INSERT','UPDATE'], 'cafe_ops.dp_rules':['SELECT','INSERT','UPDATE','DELETE'],
        'cafe_ops.dp_gates':['SELECT','INSERT','UPDATE','DELETE'], 'cafe_ops.dp_events':['SELECT','INSERT'],
        'cafe_ops.dp_backups':['SELECT','INSERT'],'cafe_ops.dp_orders':['SELECT','INSERT'],
        'cafe_ops.dp_checks':['SELECT','INSERT','UPDATE'], 'cafe_ops.dp_plans':['SELECT'],
        'cafe_ops.mail_control': ['SELECT', 'UPDATE'],
        'cafe_ops.mail_log': ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        'cafe_ops.mail_queue': ['SELECT', 'INSERT', 'UPDATE'],
        'cafe_ops.mail_events': ['SELECT', 'INSERT', 'DELETE'],
        'cafe_ops.mail_campaigns': ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        'public.session': ['SELECT', 'UPDATE', 'INSERT', 'DELETE'],
        'cafe_ops.air_watch':['SELECT','INSERT','UPDATE'],'public.notifications':['INSERT','SELECT'],
        'public.transactions': ['SELECT', 'INSERT', 'UPDATE'],
        'public.users': ['SELECT', 'UPDATE', 'INSERT'],
        'cafe_ops.reconciliation': ['SELECT', 'INSERT', 'UPDATE'],
        'cafe_ops.conversion_claims':['SELECT','INSERT','UPDATE'],
        'cafe_ops.audit': ['INSERT', 'SELECT'],
        'cafe_ops.voucher_receipts': ['INSERT', 'SELECT'],
        'public.webhook_outbox': ['INSERT', 'UPDATE', 'SELECT'],
      })) {
        const absent = await c.query(
          'SELECT op FROM unnest($2::text[]) op WHERE NOT has_table_privilege(current_user,$1,op)',
          [table, ops],
        );
        for (const row of absent.rows) issues.push('Missing ' + row.op + ' on ' + table);
      }
    }
    return issues;
  } finally {
    try {
      await c.query('ROLLBACK');
      c.release();
    } catch {
      c.release(true);
    }
  }
}
module.exports = { schema, config };
