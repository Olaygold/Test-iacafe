# IA Café • Settlement 04.1

Use this one ZIP, not 04 followed by another install. If already on unmodified 04, only server.js and server/dispatch/{confirmation,inspect,worker}.js changed. The admin page still labels the series 04. Check /healthz/settlement for **04.1**.

The worker requests fresh history for eligible parked 2FAST API airtime and 247API website/API data checks in batches of up to 100 per scan. Verification and settlement must be enabled for those sources, gateways and services. Inspect is read-only. Monitor does not complete orders. If you only want confirmations, use Custom with verification and settlement enabled and refunds off. Do not enable Automatic just to fix successful orders: it can issue credits.

A provider price can differ from the local data price. A numeric airtime volume alone is not evidence of a data purchase. The new confirmation route checks a fresh positive provider response, exact reference, linked original order and balance movement. It does not buy again or change the wallet. Ambiguous records, unsupported custom references on sparse receipts, conflicting details and prior credits may still require review. Do not resend or manually refund based on a pending label. The pass is rate limited; inspect the timeline for receipt_recheck_041 and check the actual order status. Local database tests used synthetic receipts, not production. Browser checks are inherited from the unchanged 04 interface.

**Project-root overlay, not a separate application.** Requires Automation 03 database and the existing IA Café project with Automation 02 routes and assets. Includes the 03 code changes through 03.3. Do not reinstall older updates. No new SQL or npm modules. No Termux steps.

## Before production

- Back up code and data. Compare project changes first, particularly `server.js`, `db.js`, API, provider and funding changes. Keep existing files that are not in the ZIP. Do not upload `.env` or credentials.
- Confirm payment callback configuration **before** replacing a live version. PluzzPay now requires signed requests using `PLUZZPAY` and a supported signature header. An IP match or query parameter alone is no longer accepted. Keep `PLUZZPAY_WEBHOOK_TOKEN` and check the existing IP allowlist. Aspfiy requires `ASPFIY_SECRET_KEY` and its signature header. If the provider is not sending these, new credits can be blocked. Test a signed callback for each active provider on staging. Do not disable verification.
- Keep original provider credentials, including VTU_TOKEN, 247API and 2FAST account bindings. A configured key is not proof of authentication. Never change the account used to verify an in-flight order. SMM requires EXO_API_URL, EXO_API_KEY and SMM_AUTO_SYNC not disabled. The API and website social-order status pages now read stored results.
- Use Monitor only on staging. Keep real wallets out of tests. Existing switches are retained. A deployment does not automatically enable refunds. If migrating live from 03, pause bulk/scheduled sales if appropriate and disable automatic completion/refunds first. Do not run two releases' workers together.

## Install

1. Merge the ZIP at the folder that contains **package.json**. `server.js` and `db.js` sit next to it. Merge `API/`, `admin/`, `routes/` and `server/`. Do not create a new `Files/` or `Automation04/` subfolder. Include every file, including `server/dispatch/adapters/`. Commit and deploy the correct project branch. Restart every web/API process with the same release.
2. Open **/healthz/settlement** on the deployed site. Expect `IA Cafe • Settlement 04.1`. A 404 or other page means this server build is not confirmed. On **/admin/transaction-centre**, expect **Settlement 04 · Connected** and **Unsettled**. If the page still says “Engine settings”, the old page is being served. Check the deployed commit and project root before testing real transactions. The marker shows the code version, not provider connectivity.
3. Confirm a recent heartbeat and full scan. In **Automation**, review the enabled providers, sources and services. Check a known test receipt against the original provider. Only if automatic refunds are intended, choose **Automatic → Save mode → Confirm**. This authorizes real credits, including eligible existing orders. Automatic selection includes airtime, data, betting and cable TV; existing source and gateway restrictions still apply. For additional settings see `Settlement-04/COVERAGE.md`.

## Verify

In staging, check one successful, one pending and one confirmed failed order for every active provider, including the API debit, wallet, ledger, order history and receiving webhook. Confirm one credit only after a repeated check. The customer must not make a second purchase. Test a restart, an invalid signature and an unknown ID. A pending order normally enters the central queue after two minutes plus one scan (around 15 seconds when healthy); verification is rate limited. If a row is still not picked up, open its reason. Do not assume a refund is outstanding from the row label alone.

Rollback: choose Monitor only, pause new sales/traffic if needed, drain and stop 04 processes, restore your prior code and restart one version. Reconcile in-flight wallet entries; never reverse an applied credit by restoring a stale balance. Specialist jobs, checkout, payouts and signed callbacks operate independently of the history mode.
