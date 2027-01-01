# IA Café | Settlement 08 — Check & settle

Update from Settlement 06 or 07. No migration, dependency install or new keys required. This is a project update, not a standalone app.

## Deploy

1. Back up code and database. Compare local changes and test on an isolated staging copy. Before allowing refunds, reconcile manual or external payments and confirm each history credential sees the same merchant account that took the purchase, especially 2FAST contract airtime.
2. Merge the 12 application files under `admin/`, `server/` and `server.js` into the project beside `package.json`. Keep all other files, including environment settings. `Settlement-08/` is documentation only. Stop old workers, deploy together, restart all instances and check `/healthz/settlement` reads `IA Cafe • Settlement 08`. Existing settlement rules can still run until changed.
3. Refresh **Admin → Transaction automation**. Select **Start check & settle** once and confirm **Enable & start**. This enables shared verification, settlement and retail returns, including existing configured services, and queues eligible parked orders for fresh checks. It does not enable new bulk sales or change the configured source/provider list. Confirm **Automatic settlement on** and a recent scan. The server runs without the page open.

## What happens

- The new first-response policy covers eligible open website and developer API airtime and data orders on 247API and 2FAST from the last 30 days. History uses the saved provider and order reference. Checking never buys again. Older orders and specialist services retain separate rules.
- Verified delivery completes an open order. Processing remains open for another check. A confirmed failure or an explicit transaction-not-found receipt returns the proven wallet deduction once, not the supplier price or face value. A plain 404, timeout, credential error or conflicting records do not authorize this refund. Unclear orders can require review.
- **Missing orders can still deliver after a refund, at your expense.** The worker checks refunded orders for late delivery and flags detected cases in Results. It does not charge the user again. Reconcile with the supplier.
- The fast scan runs about every five seconds. A completed purchase log permits early checks; orders without one normally wait two minutes. Checkout, queue depth, rate limits and response time affect timing. The first qualifying response can settle in the same check. Do not resend purchases.
- **Unsettled** lists open orders. Expand one for evidence and a targeted check where available. **Results** shows automated deliveries and refunds. Search uses order ID or phone. The display covers up to two years; this is not a two-year refund policy.
- **Pause settlement** stops shared automatic settlement and refunds, including scheduled-order settlement; monitoring continues. Checkout and independent specialist jobs are separate. For rollback, pause, drain workers, reconcile posted credits and restore the previous code together. Never reset wallet balances or delete return records.

Checks are local, using disposable PostgreSQL data, intercepted provider responses, simulated browser orders and mocked startup dependencies. They are not production results.
