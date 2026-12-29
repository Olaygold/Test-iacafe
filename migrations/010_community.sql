BEGIN;
CREATE TABLE IF NOT EXISTS cafe_ops.gifts(
 code text primary key, uid text not null, nonce text not null, unique(uid,nonce),
 mode text not null check(mode in ('instant','draw')), item jsonb not null,
 slots integer not null check(slots between 1 and 100), unit integer not null check(unit>0),
 created_at timestamptz default now(), ends timestamptz not null, closed boolean default false not null,
 returned integer default 0 not null check(returned between 0 and slots));
CREATE INDEX IF NOT EXISTS gift_host_history ON cafe_ops.gifts(uid,created_at DESC);
CREATE INDEX IF NOT EXISTS gift_open ON cafe_ops.gifts(ends) WHERE NOT closed;
CREATE TABLE IF NOT EXISTS cafe_ops.entries(
 id text primary key, code text references cafe_ops.gifts not null,phone text not null, unique(code,phone),
 state text not null check(state in ('entered','missed','queued','checking','delivered','failed')),
 updated_at timestamptz default now(), evidence text);
CREATE INDEX IF NOT EXISTS gift_queue ON cafe_ops.entries(state,updated_at);
CREATE TABLE IF NOT EXISTS cafe_ops.qr_images(id text primary key, image bytea not null, expires timestamptz default now()+interval '7 days');
CREATE TABLE IF NOT EXISTS cafe_ops.ticket_receipts(uid text, nonce text, receipt jsonb, primary key(uid,nonce));
CREATE TABLE IF NOT EXISTS public.events(id serial primary key,owner_uid text not null,name text not null,description text,venue text,starts_at timestamptz not null,ends_at timestamptz,cover_image text,visibility text,access_code_hash text,reentry_policy text,reentry_until timestamptz,capacity integer,is_active boolean default true,verifier_salt text,public_key_jwk jsonb, private_key_jwk jsonb,created_at timestamptz default now());
CREATE TABLE IF NOT EXISTS public.ticket_types(id serial primary key,event_id integer references events,name text,level text,price numeric(14,2) check(price>=0),quantity_total int check(quantity_total>0),quantity_sold int default 0,per_user_limit int,color_hex text,sound_key text,voice_phrase text,zone text,sale_starts timestamptz,sale_ends timestamptz);
CREATE TABLE IF NOT EXISTS public.ticket_orders(id serial primary key,event_id integer references events,uid text,total_amount numeric,platform_fee numeric,organizer_net numeric,status text,ref text unique,created_at timestamptz default now());
CREATE TABLE IF NOT EXISTS public.tickets(id serial primary key,order_id integer references ticket_orders,event_id integer references events,ticket_type_id int references ticket_types,owner_uid text,token_jti text unique,status text default 'issued',issued_at timestamptz default now(),used_in_at timestamptz,exited_at timestamptz,reentry_count int default 0);
CREATE TABLE IF NOT EXISTS public.ticket_scan_logs(id bigserial primary key,event_id int,ticket_id int,scanned_by text,gate_mode text,result text,ip text,user_agent text,created_at timestamptz default now());
CREATE TABLE IF NOT EXISTS public.event_staff(event_id int references events,uid text,role text, created_at timestamptz default now(),primary key(event_id,uid));
CREATE TABLE IF NOT EXISTS public.event_staff_invites(event_id int references events,role text,token text primary key,expires_at timestamptz);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS referred_by text, ADD COLUMN IF NOT EXISTS is_dummy boolean default false;
CREATE TABLE IF NOT EXISTS public.referrals(id bigserial primary key,referrer_uid text not null,referred_uid text not null unique,status text default 'pending',transaction_count integer default 0,total_spent numeric default 0,qualified_at timestamptz,credited_at timestamptz,disqualified_at timestamptz,expires_at timestamptz,created_at timestamptz default now());
CREATE TABLE IF NOT EXISTS public.referral_ledger(id bigserial primary key,uid text,amount numeric,type text,referral_id bigint,created_at timestamptz default now());
CREATE UNIQUE INDEX IF NOT EXISTS community_referrer_pair ON public.referrals(referrer_uid,referred_uid);
CREATE INDEX IF NOT EXISTS community_pending ON public.referrals(referred_uid,status);
CREATE INDEX IF NOT EXISTS community_ledger ON public.referral_ledger(uid);
CREATE INDEX IF NOT EXISTS community_tickets ON public.tickets(owner_uid,issued_at DESC);
CREATE INDEX IF NOT EXISTS community_inventory ON public.ticket_types(event_id);
DO $$ DECLARE t text; role_name text; BEGIN
FOREACH t IN ARRAY ARRAY['events','ticket_types','tickets','ticket_orders','ticket_scan_logs','event_staff','event_staff_invites','referrals','referral_ledger'] LOOP
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated','public'] LOOP
 IF role_name='public' OR EXISTS(SELECT FROM pg_roles WHERE rolname=role_name) THEN EXECUTE format('REVOKE ALL ON public.%I FROM %s',t,role_name); END IF;
 END LOOP;
END LOOP; END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA cafe_ops FROM PUBLIC;
COMMIT;
