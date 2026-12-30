-- Run against the intended project before 014. Aggregate-only, no writes.
BEGIN READ ONLY;
SET LOCAL statement_timeout='12s';
SELECT current_setting('server_version') AS postgres_version;
SELECT name AS object, to_regclass(name) IS NOT NULL AS present
FROM (VALUES ('public.transactions'),('public.api_transactions'),('public.notifications'),('cafe_ops.audit'),('cafe_ops.switches'),('cafe_ops.entries'),('cafe_ops.gifts'),('cafe_ops.dp_checks'),('cafe_ops.air_watch')) s(name);
SELECT service,enabled,revision FROM cafe_ops.switches ORDER BY 1;
SELECT subject AS service,created_at AS changed,current_value->>'enabled' AS enabled FROM cafe_ops.audit WHERE action='service.changed' ORDER BY created_at DESC LIMIT 20;
SELECT type,provider,status,count(*) AS orders,count(*) FILTER(WHERE created_at<now()-interval '15 minutes') AS older_than_15_min,
 count(*) FILTER(WHERE type='airtime' AND provider='VTU 3' AND status='pending' AND transaction_ref IS NULL AND request_id=reference AND order_id::text=request_id AND request_id ~ '^req_[A-Za-z0-9_-]{5,46}$') AS prior_airtime_lookup_candidates
FROM public.transactions WHERE lower(status) IN ('pending','processing','review','under_review','processing-api') GROUP BY 1,2,3 ORDER BY 4 DESC;
SELECT category,status,count(*) AS api_orders FROM public.api_transactions WHERE lower(status) IN ('pending','processing','processing-api','review') GROUP BY 1,2;
SELECT count(*) AS ambiguous_web_airtime_references FROM (SELECT request_id FROM public.transactions WHERE type='airtime' GROUP BY request_id HAVING count(*)>1) d;
SELECT conname,pg_get_constraintdef(oid) AS rule FROM pg_constraint WHERE conrelid='public.transactions'::regclass AND contype='c';
SELECT tgname,tgenabled FROM pg_trigger WHERE tgrelid='public.transactions'::regclass AND NOT tgisinternal;
COMMIT;
