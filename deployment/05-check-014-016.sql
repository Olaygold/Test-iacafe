-- Read-only catalog query. Run in the intended Supabase SQL Editor as project owner. No customer data.
-- Checks existence, NOT Render role access. Only MATCH_014_016 qualifies for the companion script.
WITH required(group_id,rel,cols) AS (VALUES
    ('base','public.transactions','id uid type status'),
    ('base','public.notifications','uid title body data'),
    ('base','cafe_ops.audit','actor action subject reason previous current_value'),
    ('base','cafe_ops.entries','id code phone state updated_at evidence'),
    ('base','cafe_ops.gifts','code uid nonce mode item slots unit created_at ends closed returned'),
    ('base','cafe_ops.qr_images','id image expires'),
    ('new','cafe_ops.air_watch','reference uid request channel provider state attempts due checked note'),
    ('new','cafe_ops.entries','participant_uid air_due air_checks'),
    ('new','cafe_ops.conversion_claims','reference uid request channel session_key subscriber network amount payout state created_at updated_at')),
missing AS (
 SELECT group_id,rel||'.'||col AS field FROM required CROSS JOIN LATERAL unnest(string_to_array(cols,' ')) x(col)
 WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass(rel) AND a.attname=col AND a.attnum>0 AND NOT a.attisdropped)
),
flags AS (SELECT
 (SELECT string_agg(field,', ' ORDER BY field) FROM missing WHERE group_id='base') AS missing_base,
 (SELECT count(*) FROM missing WHERE group_id='new') AS missing_new,
 to_regclass('cafe_ops.air_watch') IS NOT NULL AS watch_exists,
 to_regclass('cafe_ops.conversion_claims') IS NOT NULL AS claims_exist,
 (SELECT count(*) FROM pg_trigger WHERE (tgrelid,tgname) IN ((to_regclass('public.transactions'),'cafe_delivery_status'),(to_regclass('cafe_ops.entries'),'notify_entry'),(to_regclass('cafe_ops.gifts'),'notify_host')) AND tgenabled IN ('O','A')) AS active_triggers,
 (EXISTS (SELECT FROM pg_trigger WHERE (tgrelid,tgname) IN ((to_regclass('public.transactions'),'cafe_delivery_status'),(to_regclass('cafe_ops.entries'),'notify_entry'),(to_regclass('cafe_ops.gifts'),'notify_host'))) OR to_regprocedure('cafe_ops.capture_status()') IS NOT NULL OR to_regprocedure('cafe_ops.notify_gift()') IS NOT NULL OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='cafe_ops' AND c.relname IN ('gift_checks','gift_participant','air_due','conversion_open_subscriber','conversion_by_user'))) AS prior_objects)
SELECT CASE WHEN current_setting('server_version_num')::int < 140000 THEN 'STOP_VERSION'
 WHEN missing_base IS NOT NULL THEN 'STOP_BASE'
 WHEN missing_new=0 AND active_triggers=3 THEN 'PRESENT_CHECK_RENDER_ROLE'
 WHEN missing_new=25 AND NOT watch_exists AND NOT claims_exist AND NOT prior_objects THEN 'MATCH_014_016'
 ELSE 'STOP_PARTIAL' END AS result,missing_base,missing_new,watch_exists,claims_exist,active_triggers FROM flags;
