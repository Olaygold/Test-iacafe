# IA Café • Settlement 07 | Update from Settlement 06

## Deploy once

1. Back up the code and database. Compare any local edits, and check for off-system refunds before enabling money movement. Use Monitor first on a staging copy without live wallet access. If credits have been paid manually and are not recorded in IA Café, reconcile those before Automatic runs.
2. Merge `server.js`, `server/` and `admin/` from the ZIP into your existing project at `package.json`. Preserve the other files. Include the new `server/dispatch/receipt.js`. There are nine application files. `Settlement-07/` is documentation and local test results only.
3. Deploy together and restart all instances. Open `/healthz/settlement` and check for `IA Cafe • Settlement 07`. Refresh Transaction Centre. No SQL, dependencies or new keys. Existing settings stay in place. In Automatic mode eligible parked 247API data orders receive a fresh history check without pressing Verify backlog. The worker can credit real wallets.

## What to look for

- **Failed** filters orders where history signalled failure, including those awaiting confirmation. The local order can still be processing. Open the row for the last HTTP result, reference, debit and linked credits where available. The recorded debit is a ledger difference, not an instruction to refund. A manual or inline refund might have no separate credit record.
- **Confirming failure** means leave the worker to check again. A newly supported structured 247API data failure needs two matching history checks at least five minutes apart plus a verified original debit, one eligible route and no conflicting evidence or linked credit. The existing narrow one-check rule remains for its original complete evidence. A successful refund updates the API order, debit, return record, credit and wallet in the same transaction. The refund is the proven deduction, not the provider cost.
- **Conflicting** means the order status and text disagree. Look for a duplicate, timeout or processing warning. The next check is shown while scheduled. Conflicting responses cannot trigger payment just by repeating. After repeated uncertainty the worker escalates for review. Some earlier records have no detailed warning saved; the detail is recorded on a new check.
- **Not found** is not failure. A missing 2FAST receipt cannot establish whether the original contract delivered. Confirm the merchant account, provider ID and provider ledger before taking financial action. Do not buy again. Unsupported references, private delivery, previously failed checkouts and archived orders retain the 06 safeguards.
- **Order totals and refunds** expands local counts. Tap the same provider filter again to return to Unsettled. Inspect receipt is a preview, not a settlement. Verify & apply uses your active settings and may credit a wallet. Monitor records checks but cannot complete or refund through this worker.

If anything is unexpected, pause verification and settlement and drain workers. Do not mix versions, delete events or restore stale wallet balances. Reconcile outstanding credits before restarting automatic jobs. Checkout and specialist jobs are separate.

Checks are from local PostgreSQL, stubbed HTTP and browser fixtures, not a production settlement report. The screenshots in this package are illustrative; their sample warning messages are not diagnoses of specific live transactions.
