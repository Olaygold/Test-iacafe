# IA CAFÉ • staging and release runbook

**Decision: isolated staging only.** This is a source replacement, not a database backup. The local test database is synthetic. This build does not include a hosted database, a Render deployment, owner approvals or provider accounts. It is not safe to use customer funds to discover missing configuration.

## 1. Prepare a separate environment

- Keep the repository private. Revoke the exposed exam-provider and Resend keys before issuing replacements. Do not reuse credentials from older archives. Keep credentials in the host's secret manager, not in source, chat or build logs.
- Use a new checkout with the contents of `Iacafe/` at the service root. Do not overlay it on the old application. Build against a supported Node 22 release (tested on 22.24.0). `npm ci --omit=dev --no-audit --no-fund` installs the locked runtime dependencies. Run `npm run check`.
- Use a separate, restricted staging project with no existing customer balances, live callbacks or live provider keys. Restrict access at the proxy and block provider egress while testing. Do not point DNS at staging. The legacy APK has not been rebuilt or verified for distribution.
- Review the existing schema and demonstrate a backup restore before any production change. The migrations extend an existing database; **they do not build the full legacy schema from scratch**. A schema-only comparison can be done using the SQL below. Export the result, not the database contents. Do not share production connection strings, keys, data rows, function bodies, defaults or secrets.

```sql
SELECT table_schema, table_name, column_name, data_type, udt_name, is_nullable
FROM information_schema.columns
WHERE table_schema IN ('public','cafe_ops')
ORDER BY table_schema, table_name, ordinal_position;
```

## 2. Stage the database

Read [Stage-2](Stage-2.md) and [Fulfillment](Fulfillment.md). Review 001 and 002 against the existing schema. Run only needed 003 statements outside a transaction. Get explicit approval for the historical referral backfill in 004. Review 005 through 008 in sequence, then run `009_reconciliation.sql` on the staging database. No migration runs during server startup. Keep `cafe_ops` outside the browser-facing API. Review ownership, grants, sequence access and RLS with the actual runtime role. `npm run preflight` does not establish that every policy or trigger is correct.

## 3. Configure staging

`render.yaml` is an optional blueprint, **not a deployed service**. It expects this directory as the repository root. It uses `npm start` and `/readyz`. Auto-deploy and checkout start off. Set these variables in the hosting service:

| Variables | Requirement |
|---|---|
| `NODE_ENV`, `PUBLIC_ORIGIN` | `production` for HTTPS cookies and startup checks. Public origin must be a canonical HTTPS origin without trailing slash; reset links use it. Set the staging origin, not the live domain. |
| `DATABASE_URL`, `PG_CA_PEM` | A staging PostgreSQL URL with certificate validation. Provide the CA when the platform requires it. Never disable validation. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` | Owner account and bcrypt hash, cost at least 10. Generate privately. Do not set the legacy plaintext fallback. |
| `SESSION_SECRET`, `EPINS_KEY` | Independent secrets. At least 32 random characters for sessions; 64 hexadecimal characters for the voucher key. Preserve existing encryption keys when working with real encrypted data. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Separate test credentials and verified sender. Use only controlled test inboxes. |
| `JOBS_ENABLED`, `BOT_ENABLED`, `FULFILL_UPSTREAM`, `CHECKOUT_ENABLED` | Set all four explicitly to `false` initially. Hold mode rejects production startup if queued work, bot or developer fulfilment are enabled. |
| `SMM_PARTIAL_FINAL` | Leave unset or `false` unless the supplier confirms partial is irrevocably final and unfilled units determine the refund. |
| `AIRCASH_<NETWORK>_ACTIVE`, `AIRCASH_<NETWORK>_RECIPIENT` | Manual conversion has no default payout recipients. Enable a network only with an approved 11-digit local mobile number and a verified relay. Network names: MTN, GLO, AIRTEL, 9MOBILE. |

Read [Release](Release.md) for the callback and worker contracts. Run `npm run preflight` with the actual runtime role. It checks configuration, required columns, selected table privileges, switch and rate records and voucher uniqueness in a read-only transaction. A missing requirement exits nonzero. In production mode `npm start` also runs the preflight through npm's `prestart` lifecycle. Do **not** start via `node server.js`, `npm run start:all` or disabled npm lifecycle scripts; those bypass the startup hook.

## 4. Verify before any real intake

1. Check `/healthz` is `OK`, `/readyz` returns `{"ready":true}`, and a new checkout with the hold enabled returns 503. The hold covers the paths in `lib/serviceGate.js`, not all writes. It deliberately leaves callbacks, review, history and settlement accessible. It is not a replacement for isolating staging, stopping existing intake, pausing legacy administrative actions or monitoring money already in transit.
2. Confirm HTTPS and the single trusted reverse-proxy hop, secure cookies, customer login, admin roles, reset links and session revocation. Confirm that no customer receives test mail.
3. In Operations → Availability, pause all unapproved services before any change to `CHECKOUT_ENABLED`. Default database switches are enabled. With only test suppliers and test wallets, verify each route individually: success, explicit decline, timeout, duplicate submit, callback retry, missing reference and interrupted local save. Reconcile actual supplier statements against both the order and ledger. Never treat a pending acknowledgement as settlement.
4. Use Operations → Needs review → View to record a case or escalation. For eligible successful orders in Transactions, owner-only statement matching accepts supplier cost, commission **not already included in cost**, evidence reference and reason. The financial report and CSV show matched contribution (charges minus cost plus commission) and unmatched counts. Unmatched figures are not estimated. Reversals and changes to request, status or charge exclude the match. These notes never alter wallet balances. Do not put confidential data in reasons. Contribution is not net profit.
5. Test the configured worker on one instance. Verify message retries, subscriptions and terminal partial-delivery policy. Confirm the physical-device flows and obtain original Android source and signing continuity before publishing a new APK. No source Android project was present here.
6. Require owner sign-off after a production-equivalent rehearsal. If any check fails, keep intake isolated, pause scheduled work, retain receipt and ledger data, and revert only to a reviewed compatible build. Do not replay unconfirmed purchases or reverse balances on age alone.
