# IA CAFÉ · Atlas 11 | Data Plan Management

**Staging handoff • 29 December 2026**  
Owner page: `/admin/plan-centre` · Owner API: `/api/admin/plan-centre` · PostgreSQL 15+ · Node 20 tested

**Do not switch production traffic to this build yet.** This is working Express/PostgreSQL code, not a live deployment or provider certification. There was no hosted schema, business key or provider account available to authenticate here. No live purchase, refund, email, deployment, hosted SQL change or git push was performed.

## 1. Cutover plan — read before installing

The old public `api247_data_plans` table is preserved. The managed web, developer and giveaway paths no longer sell directly from its VTU 2 or VTU 3 rows. **Those products will disappear on this build until imported, verified, priced, approved and enabled.** Never point customers at a blank centre. Stage side by side with a private hostname, not as a live rolling replacement. Review active giveaways and pending orders before changing versions. Keep the existing service serving its customers until the cutover is ready. Do not run both generations of schedulers or take purchases on two deployments against one wallet.

1. Back up the database, application, encryption keys and environment using your secure deployment controls. Start on a private staging copy. Check previous migrations, particularly 010 and 011. If Atlas 10 is complete, **apply only `migrations/012_plan_centre.sql`** (identical to the standalone staging SQL). Run as the owner of the private `cafe_ops` schema. The migration is transactional and rerunnable. It inserts disabled provider configurations only, no customer plans or keys. This is not an installer for an empty project.
2. Compare existing columns and provider aliases before importing. The application uses numeric internal IDs and reserves the range starting at 1,500,000,000 for new catalogue IDs. Stop if the legacy table uses that range, has noninteger IDs, or uses a different provider naming convention. Investigate ambiguous rows rather than forcing an ID match. Read-only checks:

```sql
select current_database(), current_user, current_setting('server_version');
select provider, count(*), min(id), max(id) from public.api247_data_plans group by provider;
select provider,network_id,data_plan,count(*) from public.api247_data_plans
where provider in ('VTU 2','VTU 3') group by 1,2,3 having count(*)>1;
select column_name,data_type from information_schema.columns
where table_schema='public' and table_name='api247_data_plans' order by ordinal_position;
```

3. Use the application schema-owner role or an explicitly reviewed backend role with sufficient table, sequence, view and RLS access. Tables have RLS with no public client policies. Do **not** expose `cafe_ops` via Supabase's browser API, disable RLS, or grant access to `anon`/`authenticated`. Verify actual role visibility: `select id,alias from cafe_ops.dp_providers order by id` must return both providers. Run `npm ci`, `npm run preflight` and check `/readyz` with the actual service role, TLS and secrets. Test a manual snapshot and an import; preflight alone cannot prove all RLS policies or column types.
4. Retain the previous environment and TLS CA settings. For staging keep `CHECKOUT_ENABLED=false`, `FULFILL_UPSTREAM=false`, `JOBS_ENABLED=false`, `BOT_ENABLED=false`, `GIVEAWAYS_ENABLED=false`, `MAIL_WORKER_ENABLED=false`, `EMAIL_MODE=off`, `PLAN_ALERT_EMAIL=false`. Never use test fixture flags outside automated testing. The owner signs in via `/admin` with `ADMIN_EMAIL` and `ADMIN_PASSWORD_HASH`. Staff do not have access. Do not send API keys, PINs, screenshots of credentials or raw provider replies in chat.
5. After successful rehearsals, run the same migration under a controlled maintenance plan in production. Prepare and verify the catalogue with a restricted admin instance before moving traffic. Freeze old pricing/sync writes, compare IDs and both prices against production, reconcile outstanding orders and gifts, and review all open differences. Require an operator sign-off before enabling a data switch or any global wallet jobs. Do not change unrelated service toggles just to schedule a sync.

## 2. Provider checks — catalogue only

Use server environment secrets only. No key entry in the page. Configure `A247_API_KEY` (older `API_247_API_KEY` is a fallback) and `TWOFAST_API_KEY` **independently**. The old filename `provider_amaksub.js` points to 2FAST; this engine deliberately does not reuse unrelated contract IDs, base URL overrides or browser keys. The adapter uses fixed HTTPS origins with no redirects. Confirm the environment changes reached every app instance.

| Provider | Contract and evidence | Remaining live check |
| --- | --- | --- |
| 247API · VTU 2 | [Authentication](https://www.247api.com.ng/documentation) permits Token or Bearer. [Data documentation](https://www.247api.com.ng/documentation/data-request) displays `/api/data_plans` but examples use `/api/data/data_plans`. Without credentials the first returned JSON 401 and the second HTML 302. | In Provider Settings leave disabled, choose the documented GET path and scheme, save, then Test connection. Start with `/api/data_plans`; **401 is not proof**. Record which route, scheme and payload actually work. The published example is malformed; the strict parser accepts an array of documented records only. An unfamiliar envelope is rejected, never guessed. |
| 2FAST · VTU 3 | [Official docs](https://www.2fast.com.ng/docs). Bearer JSON POST `https://2fast.com.ng/api/data-plans`, one request per network: 1 MTN, 2 Airtel, 3 Glo, 4 9mobile. Unauthenticated request returned JSON 401. | Verify four successful envelopes, corresponding networks, exact counts, string plan IDs including leading zeros, `our_price`, `telecom_price`, status and route characteristics. An unsupported or malformed network prevents the whole batch. |

**Test connection** reads and validates but does not import, enable, or purchase. A rejected credential or redirect can put the provider on hold. If the authenticated contract differs, leave it disabled. Review only redacted field names, types, counts and HTTP statuses with your provider. Update the adapter and tests before allowing that contract; never add an arbitrary endpoint box or bypass validation.

**Sync now** publishes a complete validated batch to private storage, not to customers. An exact unique provider + network + original code can retain the old internal ID and copy valid old website/API prices as manual values. Check the previous name, type and validity in notes. The engine never approves a legacy match. Ambiguous matches get no automatic legacy ID. Compare the old and new lists, including unmatched IDs:

```sql
select l.id,l.provider,l.network_id,l.data_plan,l.name,l.user_price,l.api_user_price,
       p.name as imported,p.web/100.0 as web,p.api/100.0 as api,p.approved,p.sellable
from public.api247_data_plans l left join cafe_ops.dp_plans p
on p.id=l.id and p.alias=l.provider and p.network=l.network_id and p.code=l.data_plan::text
where l.provider in ('VTU 2','VTU 3') order by l.provider,l.id;
```

Missing plans stay in the database. Cost, identity, delivery or availability changes can withdraw approval without changing the selling price. Credentials are bound to the successful sync. Rotation requires a new sync and cost review. Malformed batches roll back; transient sync failures keep the last validated data until the stale threshold. Missing keys, authentication refusal and redirects hold sales until a successful sync. Leases exclude concurrent imports for five minutes and expire after crashes. Transient reads have bounded retries; purchases do not.

## 3. Operate the catalogue

1. **Verify cost first.** Open a plan → Manage. Never infer 2FAST's wallet debit from either price label. For 2FAST, Check wallet history accepts a completed local reference matched to the same mapping. It performs a read, not a purchase. A positive wallet delta must agree with the amount or amount plus fee; a datashare fee alone is not plan cost. For other evidence, independently inspect a completed transaction or provider statement. Verify cost records the basis, amount, owner attestation, evidence reference and reason. External statements are **human-verified**, not automatically authenticated by this app. Do not approve a cost without sufficient evidence. Changing cost suspends all linked plans. Use no personal data or credentials in free text.
2. **Pricing.** The console accepts naira and percentages. Storage and detailed audit JSON use integer kobo and basis points. Website and developer prices are independent. Priority: manual → individual → selected group → category → network → provider. Most recent active rule breaks ties. A fixed sale replaces percentage and fixed change; otherwise apply signed percentage to cost, round to a kobo, then add the signed adjustment. Apply the greater of minimum sale and cost + fees + optional minimum profit, then round upward to the increment. Example: ₦260 + 10% + ₦2 = ₦288, rounded up in ₦5 steps = ₦290; ₦3 costs leave ₦27 net. Fees here mean **additional** costs, not charges already in the verified debit. Break-even = verified cost + additional fees. The worse channel determines the loss flag. Manual prices remain untouched by rules. Retiring a rule does not reprice automatically. Review the preview and explicitly recalculate. Changed prices require reapproval. No automatic resale repricing on sync.
3. **Review and release.** Check both charge amounts, the original mapping, network, volume, category, validity and service conditions. Select Approve, then Enable, and separately enable the provider. Category/network pauses preserve individual settings. All gates, freshness, credential binding and the global data switch are rechecked before wallet acceptance. A loss requires explicit owner confirmation with a detailed reason, then approval. Notes, display order, descriptions and manual prices are editable. Linked custom plans start disabled; remapping requires a verified equivalent and explicit equivalence confirmation. No automatic cross-provider matching or failover.
4. **Snapshots.** Preview is non-mutating. A revision-bound digest protects the confirmation. A new automatic snapshot precedes committed edits, changed imports and restores. Inspect a saved record; compare all or enter specific plan IDs, review full differences, then confirm. Selective restoration applies catalogue controls and mapping only. Full restoration includes rules, gates and settings, disables newer plans rather than deleting them, and never rewinds live provider observations, wallet records or historical charges. Changed evidence, stale routes and old loss overrides require review. Keep offsite database backups; monitor snapshot growth and transaction duration on the real catalogue size.
5. **Scheduling and alerts.** Manual, 15 min, 30 min, hourly, 6 h, 12 h or daily. Set freshness longer than the schedule plus outage tolerance. Scheduling uses the existing single `JOBS_ENABLED=true` worker; that switch also enables other jobs and requires live checkout per existing preflight. Leave off in staging. Dashboard alerts and history are always available. Optional owner-only digest: `PLAN_ALERT_EMAIL=true` with live transactional email configured and enabled, on the jobs instance. Not tested with live Resend. No Telegram integration was added.

## 4. Settlement and rollback

- Web `/api/247` and developer `/devapi/v1/budget-data` use internal IDs. Legacy `/api/rbs` historically translates an unambiguous 247 code; VTU 4 remains on its original registry path. Public pricing and giveaway fulfilment use the managed gates. The old parallel pricing/sync write surfaces are retired. No new RBS adapter or RBS plan management is included.
- `dp_orders` keeps a private immutable charge-time record, separate from `dp_checks` status. Prices, provider code, cost basis, route, reference and fees do not change retrospectively. On uncertainty **do not resend**, create a replacement request, manually force an outcome in the old admin, or credit a wallet based on an HTTP error. Check Price Monitoring → Transaction evidence → Check status. Jobs retry status reads only, up to 12 recorded checks before manual review. Automatic failover is deliberately absent. Monitor pending orders and reconcile with provider statements, including orders already pending at cutover.
- 247API: POST `/api/data`, matching `request-id` and affirmative status; [read-only status](https://www.247api.com.ng/documentation/transactions-request) via `/api/transaction/{id}`. Its [webhook documentation](https://www.247api.com.ng/documentation/webhooks) does not establish signature verification. No unsigned callback or unverified failure can trigger a refund. Ambiguous/failed 247API outcomes require independent reconciliation; there is no automatic negative settlement contract here.
- 2FAST: POST `/api/data`, one unique reference, history via POST `/api/transaction-history`. Configure `TWOFAST_WEBHOOK_SECRET` separately and register `https://YOUR-DOMAIN/api/webhooks/2fast-data` **only after checking existing webhook routing**. This endpoint handles managed data only. Do not replace an existing account-wide callback without preserving other products. Raw signed data events require a matching reference, phone, network, type and volume; signature freshness is five minutes. Only a matching signed terminal failure can initiate the managed automatic refund. Failed signature, duplicate, pending, conflicting event or 404 is not proof of a refundable order. Keep workers and clocks synchronized. A confirmed debit that differs from the approved cost withdraws related plans for review.
- Rollback: hold data checkout and schedules. Capture a manual snapshot, check outstanding references and keep the correct settlement path available. Prefer restoring reviewed settings. If reverting application code, keep the old checkout held until its catalogue and all outstanding orders have been reconciled; the old service does not enforce new gates. Do not drop the private tables or revert wallet history.

## 5. What was checked

Disposable PostgreSQL 19, synthetic fixtures, simulated provider transport, isolated sessions. `npm test` **41/41** regression checks; `node test/plans.cjs` with browser QA passed the scenarios below. `node test/syntax.cjs` parsed 263 scripts; `node test/design.cjs` checked 91 HTML documents. Separate community and email backend suites passed. Some pre-existing suites deliberately exercise the old test fixtures; the new managed suite exercises the actual managed handlers with stubbed provider HTTP. Screenshots show test data only, not hosted performance.

```text
PASS migration replay, pricing, test isolation, legacy ID, disabled imports, four networks
PASS credentials, timeout retries, partial network, duplicate/malformed feeds, non-overlap, last good
PASS controls, precedence, manual preservation, snapshots, stale confirmations
PASS HTTP owner → customer publication, custom mapping, equivalence rejection, group/individual priority
PASS owner, CSRF header, public lists, web + developer debit, duplicate, pending, signed refund replay, immutable receipt
PASS 22 owner console states, edit/preview/cancel, calculator, confirmed snapshot
PASS loss block, required reason, changed and missing review, historical price
PASS redirect refusal, route allowlist, due-only jobs, key rotation hold
PASS stale hold, absent credential, independent recovery
```

For isolated repeat testing, use an empty disposable PostgreSQL socket under `/tmp`, a role allowed to create/drop **test** databases and no production secrets: `NODE_ENV=test USER=qa CAFE_TEST_SOCKET=/tmp/your-test-socket node test/plans.cjs`. Optional `BROWSER_QA=1` needs Playwright available in the test environment and `CHROME_PATH` pointing to a disposable Chromium binary. Never run QA against a hosted wallet database.

**Not established:** production schema compatibility, live provider payloads/keys, wallet cost basis for your account, signed live callbacks, hosted job coordination, production load or real-money delivery. Validate all of these with vendor-supported staging or approved evidence before release. Do not purchase just to test a catalogue.

**Extension points.** `server/plans/adapters.js` contains isolated provider registrations, network maps and parsers. `sync.js`, `pricing.js`, `manage.js`, `store.js`, `orders.js`, `webhook.js` and `admin.js` separate transport, publication, billing and admin responsibilities. `cafe_ops.dp_providers`, `dp_sources`, `dp_catalogue`, `dp_routes`, `dp_rules`, `dp_gates`, `dp_backups`, `dp_events`, `dp_orders` and `dp_checks` persist the engine. The `dp_plans` view derives margins and gates. A future provider needs a reviewed adapter, registry alias, migration row, provider-specific outcome evidence, UI registration and contract tests; there is deliberately no arbitrary URL or executable configuration in the browser.
