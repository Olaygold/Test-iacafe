BEGIN;
CREATE SCHEMA IF NOT EXISTS cafe_ops;
REVOKE ALL ON SCHEMA cafe_ops FROM PUBLIC;
CREATE TABLE IF NOT EXISTS cafe_ops.staff (
 email text PRIMARY KEY CHECK(email=lower(email)), password_hash text NOT NULL,
 permissions text[] NOT NULL CHECK(permissions <@ ARRAY['overview','customers','orders','rates','audit']::text[]),
 active boolean NOT NULL DEFAULT true, revision int NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS cafe_ops.audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
 actor text NOT NULL, action text NOT NULL, subject text NOT NULL, reason text NOT NULL,
 previous jsonb, current_value jsonb);
CREATE OR REPLACE FUNCTION cafe_ops.append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Audit is append only'; END; $$;
CREATE OR REPLACE TRIGGER protect_log BEFORE UPDATE OR DELETE OR TRUNCATE ON cafe_ops.audit
 FOR EACH STATEMENT EXECUTE FUNCTION cafe_ops.append_only();
CREATE TABLE IF NOT EXISTS cafe_ops.rates (
 key text PRIMARY KEY, value numeric(12,2) NOT NULL CHECK(value>=0),
 unit text NOT NULL CHECK(unit IN ('%','NGN')), revision int NOT NULL DEFAULT 1,
 CHECK((unit='%' AND value<100) OR (unit='NGN' AND value<=1000000)));
ALTER TABLE cafe_ops.staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE cafe_ops.audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE cafe_ops.rates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA cafe_ops FROM PUBLIC;
-- Original defaults, only used to initialise empty keys. Compare to environment overrides before release.
INSERT INTO cafe_ops.rates(key,value,unit) VALUES
 ('airtime.web.amaksub',2.5,'%'),('airtime.web.247',2,'%'),
 ('airtime.api.amaksub.mtn',3,'%'),('airtime.api.amaksub.glo',4,'%'),('airtime.api.amaksub.airtel',2.5,'%'),('airtime.api.amaksub.9mobile',3.5,'%'),
 ('airtime.api.247.mtn',2.2,'%'),('airtime.api.247.glo',2.5,'%'),('airtime.api.247.airtel',2.5,'%'),('airtime.api.247.9mobile',2.5,'%'),
 ('manual-conversion.web.mtn',15,'%'),('manual-conversion.web.glo',15,'%'),('manual-conversion.web.airtel',30,'%'),('manual-conversion.web.9mobile',30,'%'),
 ('funding.pluzzpay.paga',1,'%'),('funding.pluzzpay.nomba',1.2,'%'),('funding.pluzzpay.bell',40,'NGN'),
 ('funding.aspfiy.default',1.1,'%'),('funding.aspfiy.safehaven',0.9,'%'),
 ('exam.web.markup',9,'%'),('withdrawal.web.percent',5,'%'),('withdrawal.web.flat',55,'NGN'),('withdrawal.web.threshold',1000,'NGN'),
 ('transfer.web.fee',0,'%'),('power.web',0.5,'%'),('epins.web',2,'%'),('epins.api',2.5,'%'),
 ('conversion.web.charge',10,'%'),('conversion.web.flat',50,'NGN'),('conversion.web.threshold',500,'NGN'),
 ('conversion.api.charge',8,'%'),('conversion.api.flat',0,'NGN'),('conversion.api.threshold',500,'NGN')
ON CONFLICT DO NOTHING;
INSERT INTO cafe_ops.rates(key,value,unit)
SELECT 'power.api.'||city||'-electric',CASE WHEN city='jos' THEN 0.6 ELSE 0.7 END,'%'
FROM unnest(ARRAY['ikeja','eko','kano','portharcourt','jos','ibadan','kaduna','abuja','enugu','benin','aba','yola']) city ON CONFLICT DO NOTHING;
COMMIT;
