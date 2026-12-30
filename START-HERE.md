# IA Café 17 · Owner controls and route comparison

**Staging only.** No hosted database changes or live payment verification. Keep the previous commit and a tested database backup. Do not reset wallets or replay migrations to fix missing plans.

## Owner workflow

Sign in at `/admin` with the configured owner account. Open **Operations → Owner settings** (`/admin/operations#business`). Staff cannot publish the profile or decide payments.

- Set the customer-facing business name, support email, WhatsApp, Telegram, support hours, customer notice and supplementary terms. This is not a global rename of every asset, or a replacement for terms acceptance. Enter a reason and publish. Reload before editing a stale version.
- Pause new giveaway hosting or cap winners and total value. Existing funded prizes remain in progress. Use the owner shortcuts to manage service availability, rates, Budget Data, customers, maintenance, staff permissions and audit history. Secrets and global spending gates remain server settings.
- **Needs review** (`#review`): find the original transaction and choose View. For a qualifying debited airtime, managed Budget Data or Cable TV order at least ten minutes old, check the provider history independently. Verify recipient, amount, reference and final outcome. If unresolved, leave pending. Never purchase again to test. Approve only confirmed delivery; refund only confirmed failure. Enter the exact reference, a unique provider receipt or case ID and reason, confirm the evidence and review the decision before committing. This records the outcome; it does not dispatch another order. The app checks local records, not the authenticity of a provider case number.
- **Giveaways** (`#giveaways`) → Review prizes: check the specific entry. Eligible checks are at least ten minutes old. A failed prize releases eligible reserved funds to the host under the giveaway rules, not the entrant. Do not use another receipt or double-credit a wallet. Verify ledger and audit history. No arbitrary balance editing or reversing completed orders.

## Database check before staging

Run `deployment/07-owner-readonly.sql` in the matching Supabase SQL Editor. It only reads catalog metadata for 67 relations, combining runtime preflight fields, selected owner fields and older feature dependencies. Investigate **TABLE NOT FOUND** or **CHECK COLUMNS** for the affected features. Confirm against the actual application role. It does not verify permissions, triggers, types or data. The older disposable preview lacked seven legacy tables and fields in six others; that is not evidence about your hosted database. **Never run test/legacy-fixture.sql on a hosted database.** Do not create guessed tables. The earlier 014–016 check below is separate.

## 1. Get Render running first

There is no new required table, column or migration for this release. The earlier startup failure involved 25 fields from migrations 014–016. A code upload does not fix that database or role mismatch.

1. Verify that the SQL Editor project is the same one used by Render's `DATABASE_URL`. Run `deployment/05-check-014-016.sql` (read only). Do not post credentials.
2. **PRESENT_CHECK_RENDER_ROLE**: do not apply SQL. If Render still fails, check the target database, role permissions, RLS and startup logs. **STOP_…**: stop and investigate the reported discrepancy. **MATCH_014_016** only: after a tested backup, rehearse `deployment/06-guarded-014-016.sql` on a clone. If successful, schedule maintenance before applying it on the matching target. Recheck for `PRESENT_CHECK_RENDER_ROLE`, 0 missing new fields and 3 active triggers. Do not apply both the bundle and individual migrations.
3. Replace the app source on a staging branch, including deletions. Keep `.git`, environment variables, credentials and any external uploads separate. Render root must contain `package.json`. Build `npm ci`; start `node scripts/preflight.cjs --startup && npm start`. Check `/readyz` and the running commit. Do not skip preflight.
4. For isolated testing hold `CHECKOUT_ENABLED=false`, `FULFILL_UPSTREAM=false`, `JOBS_ENABLED=false`, `HUB_WORKER_ENABLED=false`, `AIRTIME_REQUERY_ENABLED=false`, `GIVEAWAYS_ENABLED=false`, `BOT_ENABLED=false`, `EMAIL_MODE=off`, `MAIL_WORKER_ENABLED=false`. Keep real settlement monitoring available for pre-existing live orders. Do not turn on global spending just to fetch plans.

## 2. Fetch Budget Data

Sign in with the configured **owner** account at `/admin/plan-centre`. **Reload saved view** only rereads the database. **Fetch plans** contacts the selected provider and imports a validated batch. **Original plans** shows old VTU 2/3 records read-only. Matching provider, network and code can retain a unique historical ID and prices, not a previous approval. Verify that the product still matches.

- **247API:** set `A247_API_KEY` or `API_247_API_KEY` in Render. First unconfigured import uses `GET /api/data_plans` with `Token`. Existing explicit routes and authentication are retained. If a previous incorrect route was saved, go to Settings, turn off Allow approved sales, select `/api/data_plans` and Token, preview, save and fetch again. A route change invalidates affected cost checks. Confirm the sale contract separately: default sends `plan`; only if the provider confirms the original GitHub `network` + `data_plan` payload, set `A247_DATA_PAYLOAD=legacy` before testing. There is no automatic second purchase.
- **2FAST:** set `TWOFAST_API_KEY` or `VTU3_API_KEY`. If the old code used `AMAKSUB_CONTRACT_ID` for an actual 2FAST key, confirm the credential with 2FAST and configure the correct variable. Never copy an unrelated contract ID. The default is MTN, Airtel and Glo. Existing non-missing 9mobile sources retain the fourth request; `TWOFAST_9MOBILE=true` opts in a new account with confirmed support. A failed network prevents partial publication. A missing explicit active status leaves a 2FAST plan unavailable.
- On error, record the provider, error label, HTTP status and time. Do not share keys or raw customer data. A failed import preserves the prior batch; authentication failures can hold sales. Check Settings, Sync history and Operations → Checkout health.
- **Publish:** View plans → Manage → confirm actual provider cost with evidence. Review web and API prices and fees. Save Settings → Allow approved sales after successful sync. Select eligible plans from one provider → Publish → preview and confirm. This approves and enables verified, non-loss plans. Check sellable counts, availability and the network list at `/data`. A stale batch, disabled provider, unverified cost, blocked network or global checkout hold can still prevent a sale. Review sync interval and job configuration before launch.
- The original Budget Data page `/data3` now redirects to `/data`. Other data storefronts and the unmanaged RBS catalogue are not sold. Old CK payment checks and historic refunds remain available.

## 3. Cable TV

Set `VTU_TOKEN` on the server. From Dashboard → Cable TV (`/tv`), verify a test subscriber and check packages, account and price. This read step does not purchase. The owner can enable **tv** in Operations → Availability. It starts paused if absent; the first confirmed enable writes one row in the existing switches table. Keep checkout held until provider tests are approved. Developer use additionally needs `read` and `cable` permissions and the fulfillment gate. See `/docs/cable`.

Test DStv, GOtv, StarTimes and Showmax coverage with the provider. Renewal requires a verified renewal price and matching package; Showmax uses change. Check discounts against actual provider costs. A timeout, conflicting receipt or missing request ID stays unconfirmed. Reconcile the original reference against the provider and wallet before any further action. **Do not repeat a pending payment.**

## 4. What was actually tested

Open `docs/IA-Cafe-17-Routes.xlsx`. The original checkout at `5f5d8fd` was inspected offline before startup, not run against live services. 497 original and 581 current method/path definitions; 446 shared, 51 original only and 135 new. Express matched sample paths for both inventories. A shared path may now be blocked or behave differently. Middleware prefixes are separate. Check retired data routes, betting, referral and withdrawal changes, and especially the missing `/api/webhooks/vtu` before switching integrations.

Local HTTP traces reached 298 matching paths and 11 router fixtures, including error cases. The remaining 272 have matcher evidence only. A response is not proof of successful delivery. Of the 309 reached, 277 saw at least one 2xx, including pending responses. The 103 read requests overlap these counts. No claim of full parity, live provider coverage or readiness.

Node 20, disposable PostgreSQL and Chromium: 48 core tests passed with owner browser mode; 103 extra GET assertions (97 HTTP 200, six expected redirects). Community, plan, TV, hub, mail, shared UI, journey and offline suites passed with simulated services. The managed Budget Data giveaway test checks reserve, unknown dispatch, owner refund, repeated decision and signed callback replay. Owner browser coverage includes publishing hours, mobile refund preview, back and confirmation. 286 scripts parsed and 87 HTML stylesheet checks passed.

To reproduce, use a disposable local PostgreSQL cluster only, test-only accounts and no real credentials. See test file prerequisites. Set NODE_ENV=test, CAFE_TEST_SOCKET and COMMUNITY_TEST_SOCKET to the local /tmp socket directory, PGHOST to that directory, USER and PGUSER to the isolated qa database creator, CHROME_PATH to Chromium. Install test dependencies. Run `npm run check`, `node test/design.cjs`, `OWNER_BROWSER=1 node --test test/*.test.js`, then `EXTRA_READS=0 node --test test/operations.test.js` separately with 0, 1, 2, 3. Run `BROWSER_QA=1 node test/plans.cjs` and repeat for community, hub and mail. Run shared, journeys and offline separately. Do not point any test at Render or Supabase.
