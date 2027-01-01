# IA CAFÉ · Enable verification from Admin

Patch for **IA-Cafe-Central-Full-App-Staging.zip** only. No new SQL or dependency. The matching Central 04 installation must already be present and readable by the backend, including `ia_settle.controls` and `jobs.absence_count`. If the settings read fails, startup stops instead of guessing which workers should run. Do not install on an older version or an unmigrated database.

1. Back up your code. On a separate test service and isolated database, merge the **contents** of `App/` into the folder that contains your existing `server.js`. Keep every other file. If you have made edits, merge them rather than overwriting them. Deploy the updated code. Do not upload these notes or test results into a public folder.
2. Sign in as owner. Open **Transactions → Settlement centre → Enable verification → Save setting**. The database saves your decision. There is no `.env` edit. An existing server-configured observe or pilot mode already owns startup and is not overridden. Unresolved managed orders block a new activation.
3. Stop intake, drain in-flight work and stop old workers. Restart all backend instances once, without mixing old and new workers. The app reads the selection before it loads the original purchase handlers. Refresh the page; expect **Verification**, **0 / 6**, **Disabled**. A persistent restart message means this instance has not loaded the saved setting.
4. Under **Providers**, enable one verified test account at a time and check its heartbeat. These changes persist and do not require restarts. Use **Pause all workers** in verification mode to pause the six provider/specialist switches. Re-enable individually. Scans continue; this does not return ownership to the old timers or stop in-flight work, callbacks, gift processing or other payments.

The new control cannot set pilot mode, enable engine refunds or change API credentials. Existing merchant keys must already be configured securely. Provider checks can issue real requests, and specialist workflows can write records. Do not enable against a live customer database based on these tests. No automatic production cutover or forced server restart is included.

Rollback in isolation: stop intake, pause all six workers, stop all instances and reconcile pending orders first. Restore the pre-test code and matching database snapshot together. Do not run an older checkout or refund worker against outstanding managed purchases.

## Files to merge

- `admin/assets/settlement.css`
- `admin/assets/settlement.js`
- `admin/settlement.html`
- `server/settlement/admin.js`
- `server/settlement/settings.js`
- `server/settlement/store.js`
- `server.js`
