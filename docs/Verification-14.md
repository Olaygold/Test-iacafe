# IA Café 14 RC1 — repair checklist and verification

**Decision: staging only.** No hosted database, Render runtime, provider credentials, customer statement or verified production backup was available. Tests used disposable PostgreSQL databases and simulated upstream responses. Zero live purchases or refunds were attempted. Local results do not resolve a real customer's order. The supplied ten disabled switches explain a checkout block, not the state of an earlier debit. Neither the reason for the pause nor the current production configuration was verified.

## What was traced and changed

Web airtime: `public/js/airtime.js` → `lib/serviceGate.js` → `routes/airtime.js` → rate check, reference advisory lock, user lock and PIN → pending debit and watch committed together → one send claim → `lib/airDelivery.js` → `lib/settle.js` → transaction status trigger, notification and referral hook. Developer airtime: `API/controllers/airtime.js` → `_createOrder.js` → same watch and provider interpretation → API state, ledger and webhook outbox. The status worker uses history only. `server/plans/webhook.js` authenticates the original bytes before dispatch. `server/delivery.admin.js` exposes evidence, checks and alerts to the owner. A lookup returning HTTP 200 is not in itself proof of a purchase.

| Situation | Required effect | Observed locally / repair |
|---|---|---|
| 2FAST synchronous airtime success without echoed ID | Do not leave a valid direct response pending solely for missing echo | PASS: recognized the documented shape; conflicting echo or nested status held. History still needs matching details. |
| Duplicate reference, timeout, network error, malformed or contradictory response | No second sale, no speculative refund | PASS for tested shapes. Removed automatic cross-provider resend. Unknowns retain the debit; aged attempts go to review. |
| Signed event, wrong amount or late contradiction | No duplicate return or state overwrite | PASS: wrong amount held, concurrent duplicate failures returned money once, late conflicting success entered audit. |
| Two checkers or duplicate developer order | One debit, no repeat purchase | PASS: competing history claims made one lookup; API lookup and wallet agreed. |
| Older eligible web purchase | History must match before success; no new debit | PASS: pending history held; matching positive history succeeded. No unrestricted historical settlement. |
| Managed web data refund | Entire transaction rolls back if credit ledger cannot be written | PASS: injected database constraint returned 503, status and charge stayed open. After removing the test constraint, two concurrent callbacks produced one return and one matching ledger row. |
| Data catalogue and pricing | Preserve active plans, hold unsafe prices, identify missing supply | PASS on fixtures: pricing, credentials, synchronization, stale and missing plans, cost proof and publication. Added per-network reasons and prevented a slower previous network response from replacing the latest one. No production plan was imported or enabled. |
| Giveaway draw and payout | One entry per signed-in account and per phone; notify affected accounts separately | PASS: three entrants received notices, one winner and two misses, plus closure and delivery. A separate competing history check settled once. Guest receipt reload tested; no external guest messaging claim. |
| Failed checks during development | Resolve the cause, rerun | Community test initially lacked its required private socket variable. An early assertion checked a web refund against an API fixture; a separate web fixture now forces rollback and verifies the credit. A concurrent browser run exceeded its navigation timeout. The same browser suite passed alone and in the final serial run. |

### Status and accounting rules

Pending/processing mean not final. Review is a monitoring state, not proof of failure. Direct airtime outcomes use service-specific fields. Uncertain, duplicate-reference and unsupported results stay open. Confirmed success is terminal. A verified refund in the new web airtime and managed data paths credits the original debit amount under lock, records a separate wallet return and retains the original charge. Existing API names (`processing-api`, `completed-api`, `refunded-api`) and historical rows remain intact. A status label of failed or reversed alone does not authorize a credit. Conflicting evidence requires investigation; no free-form approve or force-refund button was added. Not every legacy service uses the new watch model. The audit trigger records ledger status changes going forward, not a retroactive history of all provider requests.

## Thirteen-phase checklist

| Phase | Current state | Still required before full sign-off |
|---|---|---|
| 1. Transaction engine | Web/API airtime, scheduled checks, owner enquiry, verified callbacks, audited ledger changes and selected refund paths repaired locally | Reconcile real outstanding cases, confirm supplier contracts and escalation rules; map remaining ledgers and test crash boundaries. |
| 2. Service coverage | Local scenarios for airtime, data, electricity, vouchers, exams, conversion, social, transfers, funding, withdrawals, spin, referral, gifts, bulk and schedules | External outcomes unverified. Cable/TV, betting and legacy developer `/data` are still unavailable. No active gift-card integration verified. RBS and other legacy paths need dedicated end-to-end confirmation. |
| 3. Admin | Transaction and pending review links routed to Operations; owner timeline, alerts, availability diagnostics, giveaways | Remaining specialist pages still have distinct layouts. Finish the shared shell, permissions matrix, reporting and financial sign-off. |
| 4. Plans | Managed catalogue and 11 owner tabs tested; inactive editor removed from navigation; no data dropped | Confirm the live Project Data URL and VTU.ng identity; review actual provider catalogue, duplicates, account cost, Jossyfey dependency and historical access. |
| 5. Checkout | Shared airtime delivery and stronger data return logic; server rates and stale quote checks | Finish cross-service checkout/receipt consistency, verification and funding options. |
| 6. Wallet | Atomic rollback/replay tests on selected debit, funding, return, transfer and API paths | Verify real statements, fee treatment, all reconciliation gaps and account-level balances. |
| 7. Giveaways/referrals | Signed-in notices, draw eligibility, receipt refresh, owner totals, reward/withdrawal tests | Confirm guest communication policy, real delivery channels and anti-abuse requirements. A guest phone is not proof of identity. |
| 8. Responsive UI | Targeted Chromium checks below | Not all screens, native devices, Safari, assistive technology or network conditions tested. |
| 9. Alerts | Operational holds, old orders, exhausted checks, conflicts, plan alerts, webhook failures, balance differences and giveaway checks | Supplier balance feeds, complete job health, paging and escalation thresholds remain open. |
| 10. Integrity | Server price checks, owner checks, service gates including developer methods, locking, reference matching and signed events | Verify restricted production role, key provisioning, logging and dependency maintenance. No live security certification. |
| 11. QA | Repeatable local suites and scoped browser checks | True provider sandbox, recovery drill, load and physical devices not verified. |
| 12. Database | 014 and 015 replayed on isolated PostgreSQL; aggregate check executed | Confirm hosted schema, triggers, grants, RLS, backup and restore. |
| 13. Delivery | Source, migrations, test cases and staging instructions packaged | No push, production activation, hosted smoke test or customer-level reconciliation performed. |

## Final local test register

Node 20.20.2, local PostgreSQL and headless Chromium. The main Node suite reported **42 passed, zero failed, zero skipped** including its parent test. Other suites report groups, not individual test counts; do not sum them into a marketing total. All 260 JS/CJS scripts passed `node --check`. The design check counted 94 HTML documents with the shared stylesheet; it is not visual proof for every page.

Run only on a private disposable PostgreSQL instance as a test role allowed to create disposable databases. Set `NODE_ENV=test`, `CAFE_TEST_SOCKET` and `COMMUNITY_TEST_SOCKET` to the isolated socket, `PGHOST` to the socket, the test OS user and database role to `qa`, `BROWSER_QA=1` and `CHROME_PATH` to a compatible local Chromium binary. The harness requires Playwright and Supertest; keep test tooling separate from the production deployment. Run `node --test test/operations.test.js`, then `node test/<suite>.cjs` separately for hub, plans, community, mail and design. Do not supply hosted URLs or real supplier credentials.

Additional isolated browser smoke: airtime, Budget data, giveaways, Operations overview, availability, transactions and giveaway report, each at 320, 390 and 1280 CSS pixels. All 21 samples had zero document-width overflow and no observed HTTP or page errors. Authenticated test sessions were supplied by a local fixture, not a hosted login. These checks were for layout and navigation, not real sales.

Provider references reviewed: [2FAST API](https://www.2fast.com.ng/docs), [247API airtime](https://www.247api.com.ng/documentation/airtime-request), [247API transactions](https://www.247api.com.ng/documentation/transactions-request). Enrolled account behavior remains to be verified.

### Operations and transaction integration

- PASS · admin sign-in, allowlisted rights and revocation
- PASS · rate validation, stale edits, checkout propagation, append-only audit
- PASS · wallet adjustment: duplicate debit, overdraft and audit
- PASS · API concurrent reservations, overdraft, refund replay and terminal state
- PASS · airtime: validation, stale rate, simultaneous submit, rejection, ambiguity
- PASS · signed relay settles once, duplicate refund is a no-op
- PASS · Airtime status checks: one enquiry under concurrency; no resale, audit trail and receipt notice
- PASS · 2FAST direct success without echo; strict history; signed callbacks; replay and mismatched target
- PASS · PluzzPay mock callback: signature and concurrent credit
- PASS · Aspfiy relay mock: duplicate payment credited once
- PASS · data: price visibility, PIN, stale quote, duplicate checkout, uncertain outcome and legacy mapping
- PASS · manual funding must include evidence; simultaneous retries produce one audit and one credit
- PASS · JO: duplicate reservation and unconfirmed delivery retain exactly one debit
- PASS · mock bank timeout leaves reservation; signed failure including fee reimbursed once
- PASS · lookup indexes build outside a transaction
- PASS · withdrawal: no refund on ambiguous result; simultaneous failures refund once; terminal success never refunded
- PASS · manual conversion: require receipt and link once before concurrent approval
- PASS · API authentication and locked user
- PASS · transaction rollback on write failure
- PASS · spin quote, PIN, replay, purchase and play once
- PASS · referral events, delayed reward and concurrent withdrawal
- PASS · social order checkout, timeout, concurrent cancellation settlement and confirmed completion
- PASS · admin service controls, reports and review access
- PASS · internal transfer locks both wallets, single replay, external timeout reserves once
- PASS · CK pending order, mismatched evidence, ownership and verified cancellation race
- PASS · developer social reservation rolls back with order insert; ambiguity stays reserved
- PASS · API social status: single, bulk, cancel, worker, partial and ledger rollback
- PASS · retail ePIN: exact issuance, encrypted vault, replay, stale quote and ambiguous delivery
- PASS · API vouchers: scoped delivery recovery without plaintext transaction metadata
- PASS · exam PIN full batch required, no timeout refund or duplicate dispatch
- PASS · Issued web cards: retrieve both real encrypted formats from successful orders only
- PASS · electricity meter limits, server quote, concurrent submit, pending, explicit refund and token
- PASS · signed webhook subscription, individual delivery lease, retry and history
- PASS · transactional delivery queue: failed enqueue cannot commit an orphan debit
- PASS · Developer airtime: one debit, history settlement, matching API and wallet states
- PASS · owner reconciliation: costs, race, audit, pending restrictions and reversal exclusion
- PASS · email receipt: PIN, account-only PDF, actual card attachment and mail failures
- PASS · assembled Express application with local Postgres sessions: pages, admin, account and developer flows

### Plan Centre

- PASS · migration replay, pricing, test isolation, legacy ID, disabled imports, four networks
- PASS · credentials, timeout retries, partial network, duplicate/malformed feeds, non-overlap, last good
- PASS · controls, precedence, manual preservation, snapshots, stale confirmations
- PASS · HTTP owner → customer publication, custom mapping, equivalence rejection, group/individual priority
- PASS · web refund: forced ledger failure rolls back, duplicate signed callbacks credit once
- PASS · owner, CSRF header, public lists, web + developer debit, duplicate, pending, signed refund replay, immutable receipt
- PASS · 22 owner console states, edit/preview/cancel, calculator, confirmed snapshot
- PASS · loss block, required reason, changed and missing review, historical price
- PASS · redirect refusal, route allowlist, due-only jobs, key rotation hold
- PASS · stale hold, absent credential, independent recovery

### Giveaways and referrals

- PASS · migration twice, price, PIN, funds, concurrent reserve, guest joins, dispatch, draw, returns and unknown outcome
- PASS · event, stock, checkout, replay, QR decode, entry, duplicate and exit
- PASS · referral qualification, credit and competing wallet withdrawals
- PASS · price and plan APIs
- PASS · entrant, winner, non-winner and host notices; account duplicate and host held
- PASS · random selection, service pause, mocked airtime and data adapter arguments
- PASS · giveaway history claim under concurrency, one verification without redispatch
- PASS · mobile host, wallet confirmation, public guest receipt and reload
- PASS · PNG decode: URL, Unicode text, uploaded picture and guest retrieval
- PASS · five pricing tabs, amount preview, plan search
- PASS · real referral list, organiser inventory and buyer issuance

### Bulk, schedules and identity

- PASS · 2FAST dynamic primary key, fallback order and missing-key hold
- PASS · migration replay, owner gates, language persistence, community visibility, targeting/ack/expiry
- PASS · mocked OTP link/recovery and replay, Apple/Google JOSE signature + nonce, callback state consumption and login
- PASS · no public verification endpoint
- PASS · scoped API, tenant isolation, duplicate prevention, mixed networks, timeout hold, signed refund once and webhook outbox
- PASS · schedule preview/confirm, pause/resume, timezone and month-end, competing workers, history and cancel
- PASS · channel opt-in and withdrawal, concurrent notification workers
- PASS · managed data API, web PIN, scheduled data edit and channel-specific prices
- PASS · module reload: stale processing held, unsent service hold returned once
- PASS · history mismatch held, matching status settled without a second debit
- PASS · web PIN and insufficient balance hold
- PASS · insufficient scheduled funds pause and verified method disconnect
- PASS · registration hook binds verified number and rolls back mismatch
- PASS · group controls retain history and disabled link deletion
- PASS · isolated browser, 5 owner tabs, 5 customer pages and developer guide at 360 and 1280

### Mail

- PASS · owner access, header, disabled and owner-test mode
- PASS · attachments, signed events, replay, order, delivery issues, support routing
- PASS · controls, stale revisions, deduplication, concurrent queue, cancellation, 429 retry and unknown hold
- PASS · filtered activity, masked CSV and operator audits
- PASS · 24 responsive states, browser composition, scheduling toggle, error review, CSV download and test action
