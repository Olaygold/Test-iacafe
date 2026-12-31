# Which path owns a transaction?

`server/dispatch/` now houses the history worker, status parser, specialist scheduler, provider mappings, case handling and financial adapters. The route and controller files remain at their old paths for existing callers. There is no second generic requery timer. A submitted sale is never reissued by the history worker.

| Path | Settlement 04 behavior |
|---|---|
| Website and API airtime / data | Checks enabled 247API and 2FAST routes, plus supported VTU.ng routes. The website contract airtime account is not automatically a 2FAST API account. Unmatched contract orders need separate evidence. |
| 247API and 2FAST failure | A matching final provider failure or reversal can return one journalled original debit. 247API sparse failure receipts need the bound API reference, amount, product and journal evidence. The paired 200 fail/failed server-error format is accepted only in the narrow matching API case. HTTP errors, lookup errors and Not Found are not payment failures. A discounted supplier price is not the customer debit. |
| VTU.ng | API betting, API cable, standard data, eligible airtime, and website TV confirmations are checked here. Verified API reversals need exact identity, value, product where applicable, one attempt and one debit. Failure text alone does not give broad financial authority. Website TV is confirmation-only. |
| Status pages and VTU callback | API order reads no longer settle payments. Requery, admin auto-verify and authenticated VTU callbacks can request a history check, not directly credit a wallet. The legacy admin manual action is blocked for managed cases. The bulk verify endpoint requests a scan rather than settling inside the browser request. |
| Power | Central specialist jobs for legacy VTU electricity and token repair. AutoSync uses its original verified callback. Private delivery data is not shown by receipt preview. |
| Social orders | One specialist sync job with stored status reads; API reconciliation uses the linked order. Cancellation and refill are distinct actions. Website social orders are not automatically granted the API wallet refund policy. |
| Giveaway, bulk, schedules | Giveaway queue and reserve expiry use specialist jobs; held claims have separate checks. Bulk and scheduler remain independent products. Eligible reversals use their own debit records. Existing checkout routing, sales and enabled schedules continue separately. |
| Funding and withdrawals | PluzzPay and Aspfiy callback adapters, duplicate deposit-reference guard and shared withdrawal lock. Funding is not a purchase. Missing callbacks do not create credits. A transfer whose receipt cannot be matched needs investigation. |
| PINs, legacy and unsupported services | PIN checks do not issue replacements. Existing encrypted exam recovery is optional. Retired JO time-only refunds and the old CK timer are disabled. Unmapped statuses, missing references, unproven debits, unsupported providers and legacy rows may require review. No generic financial rights for a new service. |

## Limits and interpretation

The default 30-day Unsettled view includes open states, unknown statuses and review cases, including some failed orders with apparent debit evidence. It may also show an exception on a final order, such as missing tokens or late delivery. Counts overlap. The scanner handles supported open states, not arbitrary strings. Extending the view to 90 days does not force the 30-day scanner to settle older orders. Repeated absence is not proof of non-delivery.

Automatic applies to eligible history jobs, not every ledger entry. Monitor only is not a global emergency stop: direct checkout, specialist tasks, funding callbacks, transfers, giveaways, existing service-specific actions and manual reconciliation must keep their own safeguards. Full exclusive control of every IA Café writer, including older or external code and unsupported services, is **not** established by this release. Do not run unmanaged refund scripts against these orders. Any provider without an authenticated history or callback contract still needs an adapter.

Checks used a temporary PostgreSQL database, simulated provider responses, synthetic signed funding events and mocked browser data. No live site, live credentials or customer balances were used. The test logs include custom and legacy-mode tests as well as Automatic. Not every full checkout or provider payload has been tested. The release marker does not prove production readiness.
