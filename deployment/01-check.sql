-- Read only. Run in the database used by Render. Checks privileges of the CURRENT connection, not other roles.
WITH expected(tbl,cols) AS (VALUES
    ('dp_backups','seq state'),
    ('dp_catalogue','id web api active'),
    ('dp_checks','state checked'),
    ('dp_control','rev notified'),
    ('dp_events','seq kind details'),
    ('dp_gates','provider blocked'),
    ('dp_orders','reference snapshot amount'),
    ('dp_plans','id sellable profit cost'),
    ('dp_providers','id settings verified next_run lease lease_until auth_hold'),
    ('dp_routes','id sid'),
    ('dp_rules','seq formula'),
    ('dp_sources','sid network quote actual metadata'),
    ('hub_batches','id uid confirmed'),
    ('hub_campaigns','id starts expires'),
    ('hub_challenges','id expires binding'),
    ('hub_commands','uid nonce digest'),
    ('hub_control','config revision'),
    ('hub_groups','name blocked'),
    ('hub_identities','subject provider uid'),
    ('hub_inbox','uid campaign ack sms push mailed'),
    ('hub_items','id state reference next_check rechecks'),
    ('hub_kyc','id uid mode state'),
    ('hub_links','id enabled'),
    ('hub_people','uid tier lang blocked channels'),
    ('hub_schedules','id uid state next_run'),
    ('mail_campaigns','id subject content files created_by created_at due cancelled total template color'),
    ('mail_control','singleton transactional campaigns welcome revision worker_at event_at cleanup_at'),
    ('mail_events','event_id provider_id state received_at'),
    ('mail_log','id recipient category provider_id state error_code attempts created_at updated_at campaign_id'),
    ('mail_queue','id campaign_id recipient state due attempts first_try started')), missing AS (
 SELECT e.tbl,k.col FROM expected e CROSS JOIN LATERAL unnest(string_to_array(e.cols,' ')) AS k(col)
 WHERE NOT EXISTS(SELECT FROM information_schema.columns c WHERE c.table_schema='cafe_ops' AND c.table_name=e.tbl AND c.column_name=k.col)
)
SELECT current_database() AS db, current_user AS checked_role, current_setting('server_version') AS pg_version,
 EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='cafe_ops' AND c.relname='reconciliation') AS has_009_marker,
 EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='cafe_ops' AND c.relname='gifts') AS has_010_marker,
 CASE split_part(e.tbl,'_',1) WHEN 'mail' THEN '011' WHEN 'dp' THEN '012' ELSE '013' END AS migration,
 e.tbl, CASE WHEN c.oid IS NULL THEN 'ABSENT' WHEN NOT has_schema_privilege(n.oid,'USAGE') OR NOT has_table_privilege(c.oid,'SELECT') THEN 'CHECK ROLE' WHEN m.cols IS NOT NULL THEN 'CHECK COLUMNS' ELSE 'VISIBLE' END AS result,
 m.cols AS missing_or_hidden_columns
FROM expected e LEFT JOIN pg_namespace n ON n.nspname='cafe_ops' LEFT JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=e.tbl
LEFT JOIN (SELECT tbl,string_agg(col,', ' ORDER BY col) AS cols FROM missing GROUP BY tbl) m USING(tbl)
ORDER BY migration,e.tbl;
