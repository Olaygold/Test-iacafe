-- IA Café 15: inspect existing IA Café installations only. No updates, keys or customer details.
-- Assumes core schema and migrations 001/004. Run against the intended project, not an unrelated clone.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '12s';
SELECT name AS dependency, to_regclass(name) IS NOT NULL AS present
FROM unnest(ARRAY['public.users','public.transactions','public.api_transactions','public.notifications','public.a2c_sessions','public.a2c_transactions','public.exampin_products','public.epin_vouchers','public.withdrawal_accounts','public.clubkonnect_data_plans','public.josseyfey_data','public.josseyfey_data_type_flags','public.smm_services','public.smm_orders','public.virtual_accounts','public.airtime_sales','public.sms_inbox','cafe_ops.rates','cafe_ops.audit','cafe_ops.switches','cafe_ops.dp_plans','cafe_ops.dp_checks','cafe_ops.air_watch','cafe_ops.conversion_claims']) t(name) ORDER BY name;
SELECT service,enabled,revision FROM cafe_ops.switches ORDER BY 1;
SELECT wanted.key AS missing_price_rule FROM unnest(ARRAY['airtime.web.247','airtime.web.amaksub','power.web','transfer.web.fee','withdrawal.web.percent','withdrawal.web.flat','withdrawal.web.threshold','conversion.web.charge','conversion.web.flat','conversion.web.threshold','conversion.api.charge','conversion.api.flat','conversion.api.threshold','spin.web.chance']) wanted(key) WHERE NOT EXISTS(SELECT 1 FROM cafe_ops.rates r WHERE r.key=wanted.key AND r.value>=0);
SELECT type,provider,status,count(*) AS entries,count(*) FILTER (WHERE balance_before>balance_after) AS recorded_decreases,count(*) FILTER (WHERE balance_before<balance_after) AS recorded_increases,count(*) FILTER(WHERE balance_before IS NULL OR balance_after IS NULL) AS missing_balances FROM public.transactions WHERE created_at > now()-interval '24 hours' GROUP BY 1,2,3 ORDER BY 4 DESC;
SELECT category,status,count(*) AS api_entries FROM public.api_transactions WHERE created_at > now()-interval '24 hours' GROUP BY 1,2 ORDER BY 3 DESC;
SELECT subject AS service,reason,count(*) AS signals FROM cafe_ops.audit WHERE action='checkout.signal' AND created_at > now()-interval '24 hours' GROUP BY 1,2 ORDER BY 3 DESC;
SELECT tgname AS ledger_trigger,tgenabled FROM pg_trigger WHERE tgrelid='public.transactions'::regclass AND NOT tgisinternal;
SELECT conname,pg_get_constraintdef(oid) AS rule FROM pg_constraint WHERE conrelid='public.transactions'::regclass AND contype='c';
-- Last result for SQL editors that only show one grid. Counts include returns and other wallet movements.
SELECT (SELECT count(*) FROM cafe_ops.switches WHERE enabled) AS enabled_switches,
 (SELECT count(*) FROM cafe_ops.switches) AS expected_10,
 (SELECT count(*) FROM public.transactions WHERE created_at>now()-interval '24 hours') AS ledger_entries_24h,
 (SELECT count(*) FROM public.transactions WHERE lower(status) IN ('pending','processing','processing-api','review','under_review') AND created_at<now()-interval '15 minutes') AS older_open_entries,
 (SELECT count(*) FROM cafe_ops.audit WHERE action='checkout.signal' AND created_at>now()-interval '24 hours') AS checkout_signals_24h,
 to_regclass('cafe_ops.air_watch') IS NOT NULL AS watch_014,
 to_regclass('cafe_ops.conversion_claims') IS NOT NULL AS claims_016;
COMMIT;
