-- IA Cafe Atlas 13. Run the entire file as schema owner after backup, in the correct project.
-- PostgreSQL 15+. Requires existing IA Cafe schema through 009. Separately verify 010 (community).
-- Uses the Atlas 13 migrations 011, 012, 013 under ONE transaction. No wallet or customer writes.
-- Reinstalls plan history triggers/view and applies private table ACLs/RLS. No runtime role grants.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
 IF current_setting('server_version_num')::int < 150000 THEN RAISE EXCEPTION 'Requires PostgreSQL 15 or newer'; END IF;
 IF to_regclass('public.users') IS NULL OR to_regclass('cafe_ops.reconciliation') IS NULL OR to_regclass('cafe_ops.audit') IS NULL THEN RAISE EXCEPTION 'Missing IA Cafe base schema through 009. Stop and check database and migration history.'; END IF;
 IF NOT pg_try_advisory_xact_lock(851299013) THEN RAISE EXCEPTION 'Migration already running'; END IF;
END $guard$;

-- 011_mail
-- After Atlas 9. No credentials, demo users, existing emails or automatic campaigns are installed.

CREATE TABLE IF NOT EXISTS cafe_ops.mail_control (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), transactional boolean NOT NULL DEFAULT true,
 campaigns boolean NOT NULL DEFAULT false, welcome boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1, worker_at timestamptz, event_at timestamptz, cleanup_at timestamptz
);
INSERT INTO cafe_ops.mail_control(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS cafe_ops.mail_log (
 id uuid PRIMARY KEY, category text NOT NULL, recipient text NOT NULL, state text NOT NULL,
 provider_id text UNIQUE, error_code text, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), campaign_id uuid, attempts integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS mail_log_time ON cafe_ops.mail_log(created_at DESC);
CREATE INDEX IF NOT EXISTS mail_log_campaign ON cafe_ops.mail_log(campaign_id);
CREATE TABLE IF NOT EXISTS cafe_ops.mail_events (
 event_id text PRIMARY KEY, provider_id text NOT NULL, state text NOT NULL, received_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_event_lookup ON cafe_ops.mail_events(provider_id);
CREATE TABLE IF NOT EXISTS cafe_ops.mail_campaigns (
 id uuid PRIMARY KEY, subject text NOT NULL, content text NOT NULL, files jsonb NOT NULL DEFAULT '[]',
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), due timestamptz NOT NULL,
 cancelled boolean NOT NULL DEFAULT false, total integer NOT NULL, template text NOT NULL, color text NOT NULL
);
CREATE TABLE IF NOT EXISTS cafe_ops.mail_queue (
 id uuid PRIMARY KEY, campaign_id uuid NOT NULL REFERENCES cafe_ops.mail_campaigns ON DELETE CASCADE,
 recipient text NOT NULL, state text NOT NULL DEFAULT 'queued', due timestamptz NOT NULL,
 attempts integer NOT NULL DEFAULT 0, first_try timestamptz, started timestamptz, UNIQUE(campaign_id,recipient)
);
CREATE INDEX IF NOT EXISTS mail_queue_due ON cafe_ops.mail_queue(state,due);
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['mail_control','mail_log','mail_events','mail_campaigns','mail_queue'] LOOP
 EXECUTE format('REVOKE ALL ON cafe_ops.%I FROM PUBLIC',t);
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON cafe_ops.%I FROM %I',t,r); END IF;
 END LOOP;
 END LOOP;
END $$;


-- 012_plan_centre
-- Atlas 11. Run after 011 as the schema owner. No changes to legacy rows or wallets.

CREATE SCHEMA IF NOT EXISTS cafe_ops;
SET LOCAL search_path=cafe_ops,pg_catalog;
CREATE TABLE IF NOT EXISTS dp_control(singleton boolean primary key default true check(singleton),rev bigint not null default 1);
INSERT INTO dp_control DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS dp_providers(id text primary key,alias text unique not null,settings jsonb not null default '{"enabled":false,"minutes":0,"stale":48,"low":500,"rise":500,"fee":0,"auth":"Bearer"}',verified text,attempt timestamptz,success timestamptz,error text,http int,last_count int,next_run timestamptz,updated timestamptz default now());
ALTER TABLE dp_providers ADD COLUMN IF NOT EXISTS auth_hold boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS lease uuid, ADD COLUMN IF NOT EXISTS lease_until timestamptz;
ALTER TABLE dp_control ADD COLUMN IF NOT EXISTS notified bigint NOT NULL DEFAULT 0;
INSERT INTO dp_providers(id,alias) values('247api','VTU 2'),('2fast','VTU 3') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS dp_sources(sid bigint generated always as identity primary key,provider text not null references dp_providers,network int not null check(network between 1 and 4),code text not null,category text not null,volume text not null,validity text not null,quote int not null check(quote>0),telecom int,available boolean not null,missing boolean not null default false,metadata jsonb not null,basis text check(basis in ('quote','telecom','actual')),actual int check(actual>0),evidence text,verified_at timestamptz,increased boolean default false,created timestamptz default now(),seen timestamptz default now(),unique(provider,network,code));
CREATE TABLE IF NOT EXISTS dp_catalogue(id int generated by default as identity(start with 1500000000) primary key,name text not null,description text default '',notes text default '',priority int default 0,approved boolean not null default false,active boolean not null default false,web int check(web between 1 and 20000000),api int check(api between 1 and 20000000),manual_web boolean default false,manual_api boolean default false,fee int not null default 0 check(fee>=0),loss_reason text,custom boolean not null default false,created timestamptz default now(),updated timestamptz default now());
CREATE TABLE IF NOT EXISTS dp_routes(id int primary key references dp_catalogue,sid bigint not null references dp_sources,unique(id,sid));
CREATE INDEX IF NOT EXISTS dp_reverse ON dp_routes(sid);
CREATE TABLE IF NOT EXISTS dp_rules(seq int generated by default as identity primary key,provider text not null references dp_providers,scope text not null,network int,category text,ids int[],channel text not null check(channel in ('web','api')),formula jsonb not null,created timestamptz default now(),enabled boolean default true);
CREATE TABLE IF NOT EXISTS dp_gates(provider text references dp_providers,network int default 0,category text default '',blocked boolean not null,primary key(provider,network,category));
CREATE TABLE IF NOT EXISTS dp_events(seq bigint generated always as identity primary key,at timestamptz default clock_timestamp(),kind text not null,actor text not null,reason text not null,provider text references dp_providers,id int references dp_catalogue,details jsonb default '{}');
CREATE TABLE IF NOT EXISTS dp_backups(seq bigint generated always as identity primary key,at timestamptz default now(),actor text not null,reason text not null,rev bigint not null,state jsonb not null);
CREATE TABLE IF NOT EXISTS dp_orders(reference text primary key,channel text not null,request text not null,uid text not null,id int not null references dp_catalogue,sid bigint not null references dp_sources,amount int not null,snapshot jsonb not null,at timestamptz default now(),unique(channel,uid,request));
CREATE TABLE IF NOT EXISTS dp_checks(reference text primary key references dp_orders,state text not null,actual int,checked timestamptz default now(),attempts int default 0);
CREATE OR REPLACE FUNCTION dp_keep() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'Immutable plan history'; END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['dp_orders','dp_events','dp_backups'] LOOP
 EXECUTE format('drop trigger if exists dp_keep on %I',t);
 EXECUTE format('create trigger dp_keep before update or delete on %I for each row execute function dp_keep()',t);
 END LOOP;
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='cafe_ops' AND left(tablename,3)='dp_' LOOP
 EXECUTE format('alter table %I enable row level security',t);
 EXECUTE format('revoke all on %I from public',t);
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('revoke all on %I from anon',t); END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('revoke all on %I from authenticated',t); END IF;
 END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS dp_recent ON dp_events(kind,seq desc);
CREATE INDEX IF NOT EXISTS dp_changes ON dp_events(id,seq desc);
CREATE INDEX IF NOT EXISTS dp_filters ON dp_sources(provider,network,category,validity,volume);
CREATE INDEX IF NOT EXISTS dp_provider_code ON dp_sources(code);
CREATE INDEX IF NOT EXISTS dp_amount ON dp_catalogue(active,web,api);
CREATE INDEX IF NOT EXISTS dp_names ON dp_catalogue USING gin(to_tsvector('simple',name));
CREATE INDEX IF NOT EXISTS dp_pending ON dp_checks(state,checked);
CREATE OR REPLACE VIEW dp_plans WITH(security_invoker=true) AS
WITH catalogue AS (select c.*,s.*,p.alias,p.settings,case when p.auth_hold then null else p.verified end verified,p.success,p.error,
 case s.basis when 'quote' then s.quote when 'actual' then s.actual when 'telecom' then s.telecom end cost,
 c.fee+coalesce((p.settings->>'fee')::int,0) fees,
 coalesce(p.success<now()-make_interval(hours=>(p.settings->>'stale')::int),true) stale,
 exists(select 1 from dp_gates g where g.provider=s.provider and g.network in (0,s.network) and g.category in ('',s.category) and g.blocked) blocked
 from dp_catalogue c join dp_routes r using(id) join (select sid,provider,network,code,category,volume,validity,quote,telecom,available,missing,metadata,basis,actual,evidence,verified_at,increased,seen from dp_sources) s using(sid) join dp_providers p on p.id=s.provider),
 evaluated as(select *,web-cost gross,web-cost-fees net,api-cost-fees api_net,least(web,api)-cost-fees worst,
 (active and approved and available and not missing and not stale and not blocked and cost>0 and web>0 and api>0 and verified is not null and (settings->>'enabled')::boolean) ready from catalogue)
 select *,coalesce(ready and (worst>=0 or loss_reason is not null),false) sellable,
 case when cost is null then 'unverified' when web is null or api is null then 'unpriced' when worst<0 then 'loss' when worst=0 then 'zero' when worst<(settings->>'low')::int then 'low' else 'profitable' end profit from evaluated;
REVOKE ALL ON dp_plans FROM public;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON dp_plans FROM anon; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON dp_plans FROM authenticated; END IF;
END $$;


-- 013_hub
-- After 012. Private app tables, no new login roles, no customer or wallet changes.

SET LOCAL search_path=cafe_ops,pg_catalog;
CREATE TABLE IF NOT EXISTS hub_control(singleton boolean primary key default true check(singleton),revision int not null default 1,config jsonb not null default '{"languages":["en"],"features":[],"batchLimit":50,"dailyLimit":100,"maxKobo":5000000,"kycMode":"sandbox","tier":0,"level":"","cost":0,"retention":90}');
INSERT INTO hub_control DEFAULT VALUES ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS hub_groups(name text primary key,blocked text[] not null default '{}');
CREATE TABLE IF NOT EXISTS hub_people(uid text primary key references public.users(uid),lang text,blocked text[] not null default '{}',tier int not null default 0 check(tier between 0 and 3),group_name text not null default 'standard');
CREATE TABLE IF NOT EXISTS hub_identities(provider text,subject text,uid text not null references public.users(uid),verified_at timestamptz default now(),primary key(provider,subject),unique(uid,provider));
CREATE TABLE IF NOT EXISTS hub_challenges(id text primary key,provider text not null,binding text not null,purpose text not null,subject text,uid text references public.users(uid),nonce text,tries int not null default 0,expires timestamptz not null,created timestamptz default now());
CREATE INDEX IF NOT EXISTS hub_otp_rate ON hub_challenges(subject,created);
CREATE TABLE IF NOT EXISTS hub_kyc(id uuid primary key,uid text not null references public.users(uid),mode text not null,level text not null,state text not null,ref_enc text,retry boolean default false,cost int not null,created timestamptz default now(),updated timestamptz default now(),last_event bigint not null default 0);
CREATE UNIQUE INDEX IF NOT EXISTS hub_active_kyc ON hub_kyc(uid,mode) WHERE state in ('pending','verified','review');
CREATE INDEX IF NOT EXISTS hub_recent_kyc ON hub_kyc(uid,created desc);
CREATE TABLE IF NOT EXISTS hub_links(id uuid primary key,label text not null,description text not null,icon text not null,url text not null,position int not null,audience text not null,enabled boolean not null);
CREATE TABLE IF NOT EXISTS hub_campaigns(id uuid primary key,title text not null,body text not null,kind text not null,segment text not null,action text,image text,url text,priority int not null,frequency text not null,starts timestamptz not null,expires timestamptz not null,active boolean default true,created timestamptz default now(),mail boolean default false);
CREATE TABLE IF NOT EXISTS hub_inbox(campaign uuid references hub_campaigns,uid text references public.users(uid),seen timestamptz,ack timestamptz,mailed text,primary key(campaign,uid));
ALTER TABLE hub_people ADD COLUMN IF NOT EXISTS channels text[] not null default '{}';
ALTER TABLE hub_inbox ADD COLUMN IF NOT EXISTS sms text, ADD COLUMN IF NOT EXISTS push text;
CREATE INDEX IF NOT EXISTS hub_recipient ON hub_inbox(uid,ack);
CREATE TABLE IF NOT EXISTS hub_schedules(id uuid primary key,uid text not null references public.users(uid),channel text not null,key_id int,kind text not null,quote jsonb not null,tz text not null,anchor timestamp not null,next_run timestamptz not null,ends timestamptz,frequency text not null,every_n int not null,remaining int not null,behaviour text not null,notify text not null,reminded boolean default false,state text not null default 'active',revision int default 1,previous timestamptz,created timestamptz default now());
CREATE INDEX IF NOT EXISTS hub_due ON hub_schedules(next_run) where state='active';
CREATE INDEX IF NOT EXISTS hub_owned_schedules ON hub_schedules(uid,created desc);
CREATE TABLE IF NOT EXISTS hub_batches(id uuid primary key,uid text not null references public.users(uid),channel text not null,key_id int,kind text not null,total int not null,confirmed timestamptz,created timestamptz default now(),schedule uuid references hub_schedules,occurrence timestamptz,unique(schedule,occurrence));
CREATE INDEX IF NOT EXISTS hub_owned_batches ON hub_batches(uid,created desc);
CREATE TABLE IF NOT EXISTS hub_items(id uuid primary key,batch uuid not null references hub_batches,position int not null,quote jsonb not null,state text not null check(state in ('draft','queued','processing','successful','failed','pending_verification','refunded')),reference text unique not null,reason text,updated timestamptz default now(),unique(batch,position));
ALTER TABLE hub_items ADD COLUMN IF NOT EXISTS rechecks int not null default 0, ADD COLUMN IF NOT EXISTS next_check timestamptz not null default now()+interval '2 minutes';
CREATE INDEX IF NOT EXISTS hub_rechecks ON hub_items(next_check) where state='pending_verification' and rechecks<12;
CREATE INDEX IF NOT EXISTS hub_queue ON hub_items(state,updated);
CREATE TABLE IF NOT EXISTS hub_commands(uid text references public.users(uid),channel text,nonce text,digest text not null,result jsonb,created timestamptz default now(),primary key(uid,channel,nonce));
DO $$ DECLARE t text; BEGIN FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='cafe_ops' AND left(tablename,4)='hub_' LOOP
 EXECUTE format('alter table %I enable row level security',t);EXECUTE format('revoke all on %I from public',t);
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN EXECUTE format('revoke all on %I from anon',t); END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE format('revoke all on %I from authenticated',t); END IF;
END LOOP; END $$;


SET LOCAL search_path=pg_catalog,public;
DO $check$ DECLARE bad text; BEGIN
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
 SELECT string_agg(tbl||'.'||col,', ') INTO bad FROM missing;
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'Incomplete Atlas 13 requirements: %',bad; END IF;
END $check$;
COMMIT;
SELECT '011-013: required columns visible to migration role. Run Render preflight separately.' AS result;
