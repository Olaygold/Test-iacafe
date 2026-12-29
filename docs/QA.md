# Local verification · 29 December 2026

Runtime: Node 22.24.0, isolated PostgreSQL 19 beta on a Unix socket. No customer data or live provider transactions.

| Check | Result |
|---|---|
| `CAFE_TEST_SOCKET=/tmp/iapg npm test` | 40 passed including the parent suite, 0 failed, 0 skipped |
| `npm run check` | 232 scripts parsed; syntax only |
| `node test/design.cjs` | 86 full HTML documents, one CSS file, no embedded style blocks or literal style attributes detected in first-party UI sources |
| `npm run layout` | 336 Chromium checks, no reported width, console or page errors in the final fixture run |
| `npm run offline` | Worker installed; navigation fallback, no offline wallet/API responses and reconnection passed |
| Static local link scan | 95 HTML files, 122 distinct literal targets, zero unresolved under file/alias heuristic |
| `git diff --check` | Passed for tracked changes |
| `npm ci --omit=dev --no-audit --no-fund` and `npm ls --omit=dev` | Clean Node 22.24.0 install, 586 packages with lifecycle scripts enabled; bcrypt round-trip passed. Deprecation warnings remain. |
| `unzip -t public/app.apk` | Archive integrity passed; no APK signature, installation or provenance assertion |

## Production-mode rehearsal

`test/production.cjs` ran in a separate process against the synthetic PostgreSQL fixture over a local Unix socket using the clean runtime dependency install. The test substitutes the DB connection, blocks outbound connections, imports the actual Express app with `NODE_ENV=production`, and listens on loopback only. It verifies configuration and schema checks, health, readiness, login page, denied anonymous admin access and three held checkout requests. It does **not** use real PostgreSQL TLS, hosted RLS, Render, a live supplier, or physical devices. The normal test harness runs it automatically when the isolated database tests are enabled. Use `CAFE_BUILD_DIR` only to point at a separate, trusted test copy of the same tree with clean production dependencies.

## Database, HTTP and unit checks

- configuration hold, named purchase groups and permitted callback path
- audited reconciliation with stale revisions, concurrent saves, pending-order restrictions, reversed and changed charge exclusion
- PIN-protected account email receipt and PDF attachment with mocked mail acceptance
- API Social Boost single and bulk status, worker retry, cancellation acknowledgement, partial policy, late reversal and rollback when local state cannot be saved

- kobo rounding and no silent price fallback
- retired services stop before purchase
- admin sign-in, allowlisted rights and revocation
- rate validation, stale edits, checkout propagation, append-only audit
- wallet adjustment: duplicate debit, overdraft and audit
- API concurrent reservations, overdraft, refund replay and terminal state
- airtime: validation, stale rate, simultaneous submit, rejection, ambiguity
- signed relay settles once, duplicate refund is a no-op
- PluzzPay mock callback: signature and concurrent credit
- Aspfiy relay mock: duplicate payment credited once
- data: price visibility, PIN, stale quote, duplicate checkout, uncertain outcome and legacy mapping
- manual funding must include evidence; simultaneous retries produce one audit and one credit
- JO: duplicate reservation and unconfirmed delivery retain exactly one debit
- mock bank timeout leaves reservation; signed failure including fee reimbursed once
- lookup indexes build outside a transaction
- withdrawal: no refund on ambiguous result; simultaneous failures refund once; terminal success never refunded
- manual conversion: require receipt and link once before concurrent approval
- API authentication and locked user
- transaction rollback on write failure
- spin quote, PIN, replay, purchase and play once
- referral events, delayed reward and concurrent withdrawal
- social order checkout, timeout, concurrent cancellation settlement and confirmed completion
- admin service controls, reports and review access
- internal transfer locks both wallets, single replay, external timeout reserves once
- CK pending order, mismatched evidence, ownership and verified cancellation race
- developer social reservation rolls back with order insert; ambiguity stays reserved
- retail ePIN receipt, concurrent wallet change, duplicate purchase, wrong PIN, incomplete delivery and timeout
- API voucher retrieval with account isolation, encrypted persistence and pending results
- exam issuance, stale quote, duplicate submission and incomplete batches
- electricity verification limits, replay, refund, timeout and token; browser confirmation and pending state
- transactional outbox enqueue failure rolls back the order and wallet debit; readiness fails without migration 008
- signed webhook subscription, individual delivery lease, retry and history
- assembled Express application with local Postgres sessions: pages, admin, account and developer flows
- isolated PostgreSQL and HTTP integration
- status ambiguity stays pending
