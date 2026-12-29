# IA CAFÉ · deployment candidate · Atlas · staging handoff 11

**Do not deploy this snapshot to a live wallet.** This is a staging candidate based on `5f5d8fd`, not a production release. No live database, credentials, customer funds, repository settings or hosting were changed. This snapshot omits Git history; keep the existing private repository as the source of version history. Use a clean checkout to compare the complete tree. Do not overlay these files onto an old running installation: the retired provider modules must stay deleted.

**Release 11: read the [Data Plan Centre staging guide](docs/Data-Plan-Centre.md) before cutover.** Apply migration 012 after 011. Managed plans start disabled. Live provider contracts and actual charges are not certified.

**Previous release 10: see the [Email Centre setup and testing guide](docs/Email-Centre.md).** Migration 011 is required before deploying. Email is off by default.

**Previous release 9: [Community rollout](docs/Community.md).** Apply migration 010 only on a reviewed staging copy after earlier provisioning. Older acceptance counts apply to Atlas 8, not this build.

- [Atlas acceptance checklist and limitations](docs/Atlas.md) · [`test/templates.json`](test/templates.json) route map · [`test/atlas-results.json`](test/atlas-results.json) per-route evidence. Use `public/style.css` for styles, `public/js/atlas.js` for accessible dialog and feedback primitives, `public/js/navigation.js` for the customer shell and `admin/assets/partials/menu.html` for owner navigation. The scoped operations desk has separate permission checks.
- Additional checks with the Playwright setup below: `node test/atlas.cjs` (inspect the reported issues and generated JSON; output directory defaults to `/tmp/atlas`), `node test/journeys.cjs`, `node test/surfaces.cjs`, `node test/fragments.cjs` and `node test/interactions.cjs`. For the separate negative-access tests, supply `@electric-sql/pglite` in the external tooling directory and run `node test/vouchers.cjs` with that directory on NODE_PATH. Do not ship test dependencies as production dependencies.
- [Earlier Lagoon design and interface checks](docs/Lagoon.md)
- **[Start here: deployment, migration 009, checkout hold and readiness](docs/Deploy.md)**
- [Migration 008 and recovery procedures](docs/Fulfillment.md)
- [Compatibility and deployment gates](docs/Stage-2.md) · [Test evidence](docs/QA.md)
- [Implementation status, limitations and rollout](docs/Release.md)
- [Pre-change inventory](docs/Inventory.md) — heuristic, includes names of removed files and routes.
- [New staff, audit and rate schema](migrations/001_operations.sql) · [Additional provisioning](migrations/002_platform.sql) · [Optional lookup indexes](migrations/003_lookup_indexes.sql)
- Tests: `npm run check`, `CAFE_TEST_SOCKET=/tmp/iapg npm test`, `npm run layout` and `npm run offline` (same Playwright setup below).

## Local verification

Use a clean, isolated environment without production environment variables or `.env`, without access to real provider networks or production PostgreSQL. Use the lockfile; the clean runtime install used `npm ci --omit=dev --no-audit --no-fund` with lifecycle scripts enabled. For database tests use `npm ci --include=dev` on a separate test runner. Do not start the HTTP process to run tests.

1. `npm run check` parses first-party JavaScript and classic inline scripts without executing them. It is not a linter or a TypeScript check.
2. Run a **disposable** PostgreSQL cluster on a Unix socket below `/tmp`, port 5432, TCP disabled, with an isolated local role matching `$USER` and database creation rights. `CAFE_TEST_SOCKET=/tmp/iapg npm test` creates a random `qa_…` database, loads synthetic fixtures, then drops only that test database. No connection string is needed. Without this variable the integration suite is skipped. Do not substitute a production cluster or credentials.
3. Install Playwright in a separate tooling directory (`npm install --prefix /tmp/ia-tools playwright`), provide a compatible Chromium executable and run `NODE_PATH=/tmp/ia-tools/node_modules CHROME_PATH=/path/to/chromium npm run layout`. Use an isolated runner: the harness disables the Chromium sandbox and intercepts requests. It checks layout and console/page errors against fixtures, not live provider fulfilment or offline caching.

Start command for a **provisioned staging environment only**: `npm start`. Check migrations 001–009 and the deployment gates before starting it. The server binds `0.0.0.0` on `PORT`. `/healthz` is liveness; `/readyz` checks selected schema and service prerequisites. Neither proves integrations work. First read the release notes.
