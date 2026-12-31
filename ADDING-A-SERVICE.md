# Extending the existing engine

If a new service writes a normal website `transactions` row or `api_transactions` row, the centre can list it through the existing queries (subject to date and mirror filters). For central monitoring with an existing 247API or 2FAST history format:

1. Add a unique lowercase service key and display label in `Files/server/dispatch/services.js` under `labels`, e.g. `new_service: 'New service'`. Use this key as the website type or API category. The settings form and server allowlist read this registry. Deployment does not automatically enable it.
2. Save the real provider reference and pending order. For website use the exact provider and request_id. For API use processing-api and meta_data.provider plus meta_data.provider_request_id. When the original send has stopped and an order is still uncertain, call the helper in the same transaction as the pending state write. For example from a routes file:

```js
const {track} = require('../server/dispatch/services');
await track(client, {
  origin: 'web', id: order.id, kind: 'new_service',
  provider: 'VTU 2', reference: order.request_id,
  phone: order.phone, network: verifiedNetwork,
  providerAmount: originalSupplierCost, product: order.product
});
```

Use server-side values only. The helper checks the original order and avoids duplicate queue entries. It does not purchase, debit or credit. It schedules initial tracking after two minutes. Add a bounded backfill for crash recovery if checkout and tracking are separate commits. Enable the new service, provider and source in Automation → Advanced settings on staging.

3. New kinds are monitoring-only. The worker routes final results to review until you implement a service-specific adapter. For a new provider or different customer identifier add a dedicated authenticated history lookup, mapping and evidence validation. For settlement, separately implement status transitions, lock checks, idempotent ledger accounting and notifications. Do not reuse a phone check for a meter or smartcard. A distinct source table needs a dashboard mapping as well.
4. Test success, pending, 404, authentication errors, wrong references, different beneficiaries and amounts, crash recovery, refund races, and post-refund success. Only one resolver may own financial settlement. Keep other services and the default wallet safeguards intact.
