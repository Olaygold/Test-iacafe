# IA Café · Atlas 13 | Render activation

**Website online and real purchases enabled are two separate decisions.** This archive contains application source, not live credentials, customer records, provider balances, or a database backup. It is an update for an existing IA Café database. Do not use an empty project as the live database. Nothing runs SQL automatically on startup.

## What changed

- Dashboard → Pay for a service, All services and the service drawer: Bulk transactions (`/bulk`), Scheduler (`/schedules`) and Giveaways (`/giveaways`). Choose airtime or data inside Bulk and Scheduler. Existing public giveaway codes still work without login. Host requires a signed-in customer and wallet PIN.
- Removed the separate service banners, verifier, its provider endpoint, callback and owner controls. Account preferences are in Profile. API documentation: `/docs/automation`. Existing financial checks, PIN, login verification and order verification remain. No prior records are dropped. If upgrading by hand, remove obsolete `server/hub/kyc.js` from the source tree; never delete corresponding historical database records. If an older minimum-tier rule was active, pause automation for an owner policy review; no automatic bypass is included.

## A. Fix the Render prestart failure first

1. Preserve your last working commit, environment configuration and a **tested database backup**. Test on a masked staging copy first. Compare the Render `DATABASE_URL` target with the Supabase project and database. Do not share the password or connection string. Use a private repository. Replace the **application tree** with the contents of `Iacafe/` (not the parent folder) and keep deployment secrets in Render. Keep your existing database, `SESSION_SECRET` and `EPINS_KEY` intact; changing encryption secrets can make stored records unreadable.
2. In the correct project's SQL Editor, run `deployment/01-check.sql` (read-only). It reports 30 relations for migrations 011–013. The result applies to the SQL Editor's role; Render may use a different role. If the editor says VISIBLE but Render reports missing objects, check project, schema access, backend role, table and sequence permissions and RLS with your DBA. Do not grant access to public, anon or authenticated. Do not disable preflight or RLS.
3. Confirm prior migrations through 009 and 010 from migration history. The check's marker columns are clues, not proof. If 009 is missing, stop and reconcile earlier migrations. If 010 is absent, review `docs/Community.md` and `migrations/010_community.sql` against the existing tables, especially grants, users, events, tickets and referrals. Apply it only if missing, as the schema owner. This is required for giveaways. Do not blindly replay old SQL files.
4. If the email, plan-centre and hub objects are **absent** and the prerequisites are present, review and run the entire `deployment/02-apply-011-013.sql` once as schema owner, not in addition to individual 011–013 files. It wraps the three migrations in one transaction. For a partial upgrade, CHECK COLUMNS or CHECK ROLE, reconcile the specific missing migration or role first. Re-run the check. Review private role access as the application role. If anything fails, stop and retain the exact error, without secrets.

## B. Bring up the website with payments OFF

Render → web service → Settings. Root Directory: folder containing `package.json` (blank if at repository root; `Iacafe` if that is a committed subfolder). Node 22; Build Command `npm ci --omit=dev && npm run check`; Start Command `npm start`; Health Check Path `/readyz`. Existing services do not automatically inherit edits to `render.yaml`.

In Render → Environment, preserve valid existing required values: `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` (bcrypt), `SESSION_SECRET` (at least 32 characters), `EPINS_KEY` (64 hex characters), `PUBLIC_ORIGIN` (your canonical HTTPS origin without trailing slash), `EMAIL_FROM`, `RESEND_API_KEY`. See `docs/Deploy.md` for TLS and provider details. Configure the following initial state:

```dotenv
NODE_ENV=production
CHECKOUT_ENABLED=false
FULFILL_UPSTREAM=false
JOBS_ENABLED=false
HUB_WORKER_ENABLED=false
GIVEAWAYS_ENABLED=false
BOT_ENABLED=false
EMAIL_MODE=off
MAIL_WORKER_ENABLED=false
```

Deploy the reviewed commit using Manual Deploy → Deploy latest commit. `npm start` runs preflight automatically. Expect `Minimum schema and configuration passed` then a healthy service and HTTP 200 with `{"ready":true}` on `/readyz`. This does not certify payment services. Test a designated account: sign in, check wallet and transaction history against the backup, check the three tiles, access controls and logout. Check the previous Render warnings about dependency issues before opening to public traffic. The earlier log reported 22, including one critical; this release does not certify remediation. Avoid forced dependency updates on a live service.

## C. Activate the services only after testing

1. In `/admin/login` → `/admin/hub` → Feature settings, enable `bulk-airtime`, `bulk-data`, `scheduled-airtime`, `scheduled-data` as needed. Set conservative limits, keep English selected, enter an audit reason and save. Check account and group restrictions. Verify airtime and data switches and rates in `/admin/operations`. Turning on a tile is not payment authorization.
2. Configure authorized provider accounts. For 2FAST use `TWOFAST_API_KEY`, `AIRTIME_DEFAULT_PROVIDER=amaksub`, an approved `AMAKSUB_AIRTIME_TYPE`, and a separate `TWOFAST_WEBHOOK_SECRET`. Register the signed callback `https://YOUR-DOMAIN/api/webhooks/2fast-data` for supported events. For 247 use `A247_API_KEY` only if contracted. Confirm existing payment and funding callbacks separately. Restart all instances after environment changes. Never paste keys into source or chat.
3. Data Plan Management (`/admin/plan-centre`): verify credentials, synchronize, confirm plan IDs, actual vendor cost, fees and web/API prices; approve and publish eligible plans. Reverify after key changes. Do not assume legacy VTU 2/3 plans remain sellable. An empty list is not a successful sync. See `docs/Data-Plan-Centre.md`.
4. Before live spending, verify provider outcomes, signed callbacks, independent ledger balances, duplicate requests, failed/held purchases, sufficient funds, schedules and giveaway settlement using authorized test facilities. Verify restore, monitoring, access, reconciliation and support. No automated test should purchase from a real customer account. Use a single always-on instance initially; background jobs cannot run when the service sleeps. Review outstanding work before restarting workers.
5. **After approval only**, in a controlled maintenance window: `CHECKOUT_ENABLED=true` and `FULFILL_UPSTREAM=true` enable real financial operations site-wide. `HUB_WORKER_ENABLED=true` is required for bulk and scheduler execution and also starts the campaign worker. `JOBS_ENABLED=true` starts existing jobs, giveaway processing and developer webhook delivery. Check all existing jobs first. `GIVEAWAYS_ENABLED=true` requires checkout, fulfillment and jobs together. Enable giveaways last. Keep bot and email off until separately authorized. Redeploy after changes and monitor workers, pending results, balances and callback delivery. Do not use real supplier credentials on a staging copy.

**Stop condition:** If totals disagree, callbacks fail, or outcomes are uncertain, stop new spending and workers; set the flags back to the initial state together, preserve callback evidence, and reconcile all outstanding references. Never resend or refund solely because a request timed out. Roll back application code only after reviewing schema compatibility and in-flight orders. Do not restore an old database over new customer transactions.
