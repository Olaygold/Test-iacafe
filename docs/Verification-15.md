# IA Café · Atlas 15 RC2 | release evidence

**Decision: staging only. No hosted purchase is verified.** The hosted commit, Render variables, provider statements, balance, credentials, callback delivery, database permissions, recovery copy and actual failed order were unavailable. There is no live deployment in this package. See `START-HERE.md` for staging and recovery gates.

## Why services can be enabled and still fail

The service switches are one layer of authorization. In the regression, all ten were true. With `NODE_ENV=production` and `CHECKOUT_ENABLED` absent, every tested configuration row was held. With the global hold removed in a test environment, web airtime configuration could pass while developer airtime still required upstream fulfillment, the managed catalogue had zero eligible plans, and a non-HTTPS CK origin was rejected. Those are controlled test cases, not results from your hosted account.

The production boundary and individual service controls are in `lib/serviceGate.js`. Health is owner-only, under Operations → Checkout health. `lib/serviceHealth.js` checks named prerequisites and selected table presence. It does not execute a test order or validate credentials. Signals are best-effort, aggregate HTTP outcomes after authentication, not a debit log. Authentication, middleware and early developer denials may not produce signals. A bank timeout and a backend error can both occur after an upstream call. Compare wallet deltas, immutable request records and provider history. Never infer a refund from HTTP or a failed label alone.

## Findings, repairs and acceptance evidence

|Area / issue|Expected behavior|Local result and repair|Release gate|
|---|---|---|---|
|CK always left customer waiting; fixed callback host|Use configured HTTPS origin and confirm via provider history|PASS, mocked immediate verified success, pending, mismatch and concurrent cancellation. Callback only prompts lookup. Original debit retained and separate return posted once.|Verify callback and documented response variants against supplier.|
|A2C could send before reservation; message substrings could imply credit|One transfer per authorized session; credit only on matching positive evidence|PASS, web/API shared dispatch register. Parallel callers sent once. Wrong reference, timeout, text alone, 202 and forced persistence failure stayed open. OTP flag strings do not authorize skipping.|Real OTP/transfer schema and manual recovery for unmatched claims not approved. No automatic resend, release or backfill.|
|Bank failure previously credited without a distinct return row|Validate original wallet decrease including fee before credit|PASS, concurrent signed failures produced one credit; unrelated or missing debit evidence refused. 202 no longer carries `success:true`. Confirmed withdrawal failure is `refunded` with `wallet_refund` entry.|Verify constraints, actual PluzzPay transaction identifiers and receipt handling.|
|Premium data held a connection during supplier I/O and overwrote the original balance on returns|Preserve original debit and log a separate verified credit|Connection released during request. PASS for replay, price change and uncertainty. Direct Premium refund path not individually proven with a provider fixture.|Verify supplier semantics, especially rejection vs. ambiguous duplicate.|
|Customer, staff and API vocabulary differed|One display/filter mapping with a review fallback; status alone never authorizes money|Shared module `public/js/payment-state.js`, SQL adapter `lib/paymentState.js`. Separate reversed and refunded. Browser and backend tests passed for exercised states.|Reconcile historic labels and raw types in hosted schema.|
|Inconsistent payment submission|Bound wait; no browser retry; no accepted-but-unconfirmed success|PASS for shared submit concurrency and invalid JSON. Cross-service POST wrapper, service-specific finality, amount, PIN, meter, account and recipient controls. Data and PIN journey fixtures cover pending/failure/success.|No cross-tab idempotency guarantee for different client references. Remaining specialist confirmation and receipt views are not identical.|
|Staff menu links vanished in detached templates|Only granted destinations, including logout|First mobile staff test failed. Changed filtering to exact relative routes. PASS on rerun, including denied hash, menu and Escape. Server authorization tested independently.|Exercise real staff roles, mobile keyboards and screen readers.|
|Night theme left light cards with pale text|Readable controls and consistent persistent theme|Visual review initially failed. Corrected legacy backgrounds and tokens. Manual recheck of six fixture screens and automated width/theme assertions passed. Missing Plan Centre overview data in the UI fixture was corrected; the test now requires rendered metrics.|Not a complete contrast or accessibility certification.|

## Thirteen-phase checklist

|Phase|Implemented or exercised|Still required|
|---|---|---|
|1 · Transaction engine|Wallet reservations, provider-specific outcomes, callback checks, owner enquiry, expiry and review coverage for selected flows.|Reconcile the actual incident, including older open orders. Confirm every supplier's serialization and delivery evidence.|
|2 · Service audit|See per-test register for airtime, managed/legacy/Premium/CK data, power, exam and recharge PINs, conversion, social, spin, transfers, funding, bank, referrals, giveaways and tickets. Cable and betting are unavailable, not invented successes.|No working cable or betting adapter established. Closed routes must remain held unless valid contracts and provider tests exist. No claim of unsupported gift-card fulfillment.|
|3 · Admin|Operations and specialist tools use the same grouped navigation and appearance controls. Overview, Transactions, Services & providers, Users & accounts, Finance, Marketing, System. Limited staff get granted actions only.|Audit all old deep links, specialist controls, roles and historical tools on the deployed revision.|
|4 · Plan Centre|Customer `/data` uses the managed Project Data screen. Removed redundant catalogue picker and alternative VTU 2 form. Old `/data3` and `/data4` redirect; old API compatibility kept. Retained Premium and CK because their data sources differ. Sync, pricing, alerts, duplicate suppression and publication tested.|Business mapping is inferred; confirm the deployed Project Data identity and any VTU.ng relationship. No blanket Jossyfey retirement or provider deletion. Validate real stock, cost, credentials and margins.|
|5 · Shared checkout|One submission guard used by 13 call sites, shared result and history components. Local service-specific quote and receipt tests.|Finish remaining specialist flow consolidation and verify supported external methods end to end.|
|6 · Wallet|Selected one-time debit, separate return, concurrent callbacks, bank fees, conversion and rollback tests passed.|Statements, ledger totals, negative/duplicate cases and legacy reconciliation need controlled hosted review.|
|7 · Referrals and giveaways|Eligibility, invitation infrastructure, duplicate blocks, entrant/host notices, concurrent draws, reward delivery, returns and guest receipt tests.|Real delivery, escalation and offline communication unverified. Guest receipts do not imply individual email or SMS.|
|8 · Design|One stylesheet for 92 documents. Shared control geometry, colors, cards, tables, receipts, status, focus, reduced motion, dark/light/system storage. Customer and staff shells reuse tokens.|Legacy selectors remain; real hardware, accessibility and exhaustive cross-page visual sign-off outstanding.|
|9 · Monitoring|Owner diagnosis, missing dependencies, selected worker switches, pending conversions, aged ledger and alert checks.|No external uptime/paging or verified supplier-balance monitoring.|
|10 · Integrity|Scoped owner/staff routes, server pricing, locked reservations, encrypted PIN access, webhook fixtures, audit and duplicate checks.|Independent deployment review, grants, backups, incident handoff and hosted logging review outstanding.|
|11 · QA|PostgreSQL integration, browser fixtures, offline, registration, login, API and worker tests below.|Provider sandboxes, real settlement, load, slow networks and multi-device checks not verified.|
|12 · Database|Migration 016 replayed on isolated PostgreSQL. Read-only diagnostic ran with ten enabled switches and zero ledger rows in that disposable copy. No customer database was changed.|Check 001–015, base tables, grants, indexes, status constraints, backup restoration and hosted Node version before activation.|
|13 · Delivery|Versioned source, SQL, test cases, guide and evidence. Previous archive preserved.|No repository push, Render deployment, production activation or actual customer remediation performed.|

## Test environment and evidence register

Node 20.20.2, isolated PostgreSQL 19, Linux headless Chromium. No paid provider call. Only use disposable databases and test credentials: `NODE_ENV=test`, `CAFE_TEST_SOCKET`, `COMMUNITY_TEST_SOCKET` and `PGHOST` set to the private database socket; set `CHROME_PATH` to the test browser. The database suites create and remove test databases. Run the suites serially. The historical JSON snapshots and earlier guides are not RC2 evidence.

For each named PASS below the scenario is the expected invariant; the observed result is that its asserted checks passed, with no unresolved assertion error. Negative cases, upstream timeouts and database errors are deliberately injected; the repair for failed development passes is recorded above. These are test cases or grouped checks, not counts of successful sales. The Node count includes the parent integration suite.

### Test register

#### `node --test test/operations.test.js`

- PASS · kobo rounding and no silent price fallback
- PASS · retired services stop before purchase
- PASS · isolated PostgreSQL and HTTP integration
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
- PASS · conversion claim: one send across concurrent requests, timeout and ambiguous evidence held, matched credit atomic
- PASS · all ten switches on does not bypass the production hold, missing receipts or a bad origin
- PASS · conversion OTP: dynamic identifier must accompany authorized skip or verification
- PASS · status ambiguity stays pending

#### `node test/plans.cjs`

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

#### `node test/community.cjs`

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

#### `node test/hub.cjs`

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

#### `node test/mail.cjs`

- PASS · owner access, header, disabled and owner-test mode
- PASS · attachments, signed events, replay, order, delivery issues, support routing
- PASS · controls, stale revisions, deduplication, concurrent queue, cancellation, 429 retry and unknown hold
- PASS · filtered activity, masked CSV and operator audits
- PASS · 24 responsive states, browser composition, scheduling toggle, error review, CSV download and test action

#### `node test/journeys.cjs`

- PASS · data2 pending recipient, quote and single submit
- PASS · data2 failure recipient, quote and single submit
- PASS · data2 success recipient, quote and single submit
- PASS · data pending recipient, quote and single submit
- PASS · data failure recipient, quote and single submit
- PASS · data success recipient, quote and single submit
- PASS · datack pending recipient, quote and single submit
- PASS · datack failure recipient, quote and single submit
- PASS · datack success recipient, quote and single submit
- PASS · exam pending
- PASS · exam failure
- PASS · exam success
- PASS · epins pending
- PASS · epins failure
- PASS · epins success
- PASS · PIN reveal, copy and close
- PASS · Account and admin navigation, cancel sync

#### `node test/shared.cjs`

- PASS · limited staff: unauthorized hash, mobile menu filtering and close
- PASS · persisted theme and 360px width data
- PASS · persisted theme and 360px width airtime
- PASS · persisted theme and 360px width transactions
- PASS · persisted theme and 360px width electricity
- PASS · persisted theme and 360px width dashboard
- PASS · persisted theme and 360px width admin/plan-centre
- PASS · concurrent submit and non-JSON reply: single POST, neither shows success

#### `node test/offline.cjs`

- PASS · installed, offline fallback, no wallet/API responses offline, reconnected

#### `node test/design.cjs`

- PASS · 92 HTML documents, one stylesheet

#### Supplemental verification

- PASS · `node test/syntax.cjs`: 282 scripts parsed. No runtime execution implied.
- PASS · isolated local HTTP smoke: 12 screens × 320, 390 and 1280 pixels. Dashboard shortcuts/search, airtime, Project Data, electricity, history, giveaways, Plan Centre and five Operations panels. Zero reported page errors, HTTP errors or horizontal page overflow across 36 checks. Zero-funded local fixtures; not a privileged hosted preview. Additional checks covered template changes and release-specific server branches separately.
- PASS · `deployment/04-checkout-readonly.sql` and migration 016 replay on a disposable copy. A missing legacy table in a fixture is not evidence of its status in Supabase.
- PASS on scoped reruns · `test/layout.cjs`: the first 384-check run found 320/375px header overflow and an out-of-scope theme function in admin sign-in and guides. Narrow public headers now place appearance inside the menu and call the shared module. The subsequent six-width run reached 369 checks without a recorded layout issue before the Chromium target crashed while closing the desktop admin dialog. The first five widths completed. The entire desktop set then passed independently (`LAYOUT_WIDTH=1366 node test/layout.cjs`, 64 checks, zero issues). All six widths covered across runs, **not** a clean uninterrupted pass.
- PASS · `node test/public-layout.cjs`: 132 targeted light/dark checks on 11 public, sign-in and documentation pages at 320, 375, 390, 430, 768 and 1366px. Verifies width, script errors and mobile theme access, not automatic contrast or device certification.

## Review decision

The 45-test engine run had zero reported failures or skips. Other suites reported 10 plan groups, 11 community groups, 15 hub groups, 5 mail groups, 17 browser journey checks and 8 shared-control checks. These results do not establish provider uptime, actual delivery, a complete live upgrade or readiness to accept money. Do not release if a gate on the checklist is unresolved for the service being sold.
