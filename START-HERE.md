# IA Café • Transaction Centre 03.3

1. Use on Automation 03 (including its database migration), 03.1 or 03.2. If still on 01 or 02, stop: this is not the base upgrade. Back up the current code and database.
2. Merge the **contents** of Files into the project root. Keep other files. Deploy the web and API services together and restart all workers. No additional SQL, packages or Termux commands. Do not apply 03.1 or 03.2 afterwards.
3. Open **Admin → Transaction automation → Automation**. Confirm the worker is online, check selected providers and use Monitor only first to inspect history against known orders. Then choose **Automatic → Save mode → Confirm**. This authorizes real wallet credits. The engine runs without this page open. Previous settings are preserved until saved. Provider “configured” only means a key is available.

### Outcomes
- Successful delivery: complete the matching order and API debit if applicable. No second charge.
- Pending / processing, including Laplace: keep the existing pending or processing-api status, show Pending in the Centre, check the same reference again. No purchase retry. Confirmed pending replies keep checking hourly after shorter delays, up to seven days from tracking, then review.
- Confirmed failure: mark a qualifying order refunded/refunded-api and return its actual debit once. Automatic mode does not require a second failed receipt. Custom mode retains 03.2's stricter two-check 247API rule. Wallet changes, audit and notice are committed together. Compare the Refunded and automatic refunds filters separately from Failed.
- Unknown, missing or conflicting evidence: retry or review; never treat a network failure as a failed purchase. Automatic mode requeues up to 500 selected recent review or monitor matches for fresh history on save. Older orders without a matching attempt or debit may still require reconciliation. Never blindly refund a past order.

### Coverage
New terminal-failure credits cover eligible website and developer API airtime/data with a single recorded 247API or 2FAST attempt, matching receipt, correct account configuration and proven debit. 2FAST uses the main Transactions page's verifyTransaction helper and nested order status, not its manual refund function. Website contract airtime is a different account path. Keep the original account keys in place; do not switch accounts with open orders. Missing keys, different provider costs and multiple routes can prevent automatic settlement.

The specific 247API HTTP 200 fail/failed order with paired “SERVER ERROR. This provider system returned a server error.” messages can qualify **only** in Automatic mode for a bound API order: matching generated reference, amount, phone and plan metadata where applicable, single pending/timeout/reset journal and verified ledger. Generic server errors do not qualify. A sparse receipt without recipient evidence is not enough for a web order. Success requires matching delivery details. No real historical refund is confirmed by this package.

Bulk and scheduler remain separate with their verified reversal rules. Cable, PINs, electricity, betting, SMM, funding, giveaways and other services retain existing specialist processing or monitoring; the new failure rule is not universal. See ADDING-A-SERVICE.md. Monitor only stops central automatic settlement, not checkout or specialist jobs. To roll back, save Monitor only, stop workers and restore the previous code; never reverse posted wallet entries by restoring an old live balance.

Checks are local with simulated provider responses, a test PostgreSQL database and mocked browser data. No live credentials or production deployment were used.
