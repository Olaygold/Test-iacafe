# Lagoon · interface handoff 5

Replace the previous source tree rather than copying over it. Check [Deploy.md](Deploy.md) before starting the app. No new migrations or provider changes are required by the interface **relative to handoff 4**. A new staging environment still needs the compatible base schema and reviewed migrations 001–009.

## Where to edit

- `public/style.css` is the only web stylesheet. Start with the shared colour and type tokens at the top. The local Bootstrap compatibility rules, icon font, route-scoped form and table rules and `data-ui` helpers follow. Look for `.harbour`, `.lagoon`, `.console`, `.public-landing` and `.access` near the end for the new layouts. Keep each document's root classes; these isolate rules so that common class names across tools do not collide. Keep styling in this file. JavaScript still controls runtime state such as visibility and chart values.
- The home illustration is `public/images/lagoon.webp`; the brand mark is `public/images/cafe.svg`. DM Sans, Bootstrap Icons and Lucide license notices accompany the local assets. Serve CSS with compression and check versioned asset paths on the staging host.
- Customer home: `/dashboard`. Test the balance eye, service expansion, keyboard search (`/`), PIN prompt on a new test account, priority announcements and notification updates. The wallet history preview links to `/transactions`. The operations summary is `/admin/operations`; owner-only tools remain separate. Primary screens have new layouts; secondary forms and legacy tools reuse shared styling while preserving their route-specific structure.
- Offline worker v4 caches only `/offline.html`, `/style.css` and the DM Sans font. It does not cache customer responses, queue orders or make payments offline. Test updates with an old client and confirm the user reconnects before checking history.

## Verification

Run `node test/design.cjs` and `npm run check` in the project root. See [QA.md](QA.md) for fixture-based browser and database tests. Browser checks cover selected states, not every form or permission. Verify large balances, long names, keyboard access, production data, device font scaling, screen readers and actual Android/iOS browsers before release. The preview uses fictional data, never a live customer's wallet.
