-- Local disposable regression harness only. Not a deployment migration.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin boolean default false,ADD COLUMN IF NOT EXISTS is_verified boolean default false, ADD COLUMN IF NOT EXISTS api_discount_percent numeric, ADD COLUMN IF NOT EXISTS whatsapp_number text;
ALTER TABLE maintenance ADD COLUMN id serial,ADD COLUMN message text,ADD COLUMN info_message text,ADD COLUMN start_time timestamptz,ADD COLUMN end_time timestamptz,ADD COLUMN duration_minutes integer,ADD COLUMN exempted_users text[],ADD COLUMN created_at timestamptz,ADD COLUMN updated_at timestamptz;
ALTER TABLE smm_services ADD COLUMN fx_rate_used numeric;
ALTER TABLE referrals ADD COLUMN created_at timestamptz;
ALTER TABLE virtual_accounts ADD COLUMN created_at timestamptz;
ALTER TABLE withdrawal_accounts ADD COLUMN account_name text,ADD COLUMN is_default boolean,ADD COLUMN created_at timestamptz;
CREATE TABLE announcement_dismissals(announcement_id integer,uid text);
CREATE TABLE saved_recipients(id serial,uid text,recipient_uid text,label text,created_at timestamptz);
CREATE TABLE connected_accounts(id serial,uid text,site_key text,site_name text,account_id text,label text,verified boolean,created_at timestamptz);
CREATE TABLE api_price_rules(id serial, scope text,uid text,category text,service_id text,variation_id text,price_mode text,value numeric,active boolean,created_at timestamptz);
CREATE TABLE referral_transactions(uid text,created_at timestamptz,amount numeric,type text);
CREATE TABLE terms_acceptance(user_uid text,accepted_at timestamptz,accepted boolean);
CREATE TABLE smm_sync_log(fx_rate numeric,total_services int,inserted int,updated int,synced_at timestamptz);
    CREATE TABLE IF NOT EXISTS a2c_transactions(id serial,request_id text unique,uid text,phone_number text,network_id int,network_name text,amount numeric,charge_percent numeric,flat_fee numeric,total_charge numeric,payout_amount numeric,balance_before numeric,balance_after numeric,status text,provider text,provider_response jsonb,message text,completed_at timestamptz,created_at timestamptz default now());
