# IA CAFÉ · API order details

For the original **Test-iacafe 6e028b6** with the redesigned admin. No SQL, new packages, environment variables or Settlement Centre. This is a patch, not the full project. If using a different version, merge changes instead of replacing customized files.

1. Back up your code. Merge the five files under `App/` into the folder containing `server.js`, preserving their paths. Add the new `server/api-orders.read.js` and update `server/transactions.admin.js`, `admin/assets/records.js`, `admin/transactions.html`, and `admin/pending-transactions.html`. Do not replace whole folders. Deploy the frontend and backend together and refresh the admin page.
2. Sign in as owner. Open **Transactions → Wallet ledger** or **Pending orders** and click **View** on an API debit or credit. The drawer now puts the linked API order at the top. Scroll down for provider, service, developer, wallet and refund information. A wallet request is matched by UID, request ID and category/direction, not numeric API ID alone. Ambiguous legacy IDs are not guessed.
3. **Transactions → API transactions** (`/admin/transactions?tab=api`) lists developer orders directly, including those without a wallet match. Search for a stored request ID, phone or provider reference. Filter by date (WAT), category, developer or status. The Refunds filter includes partial refunds, which may also appear under Completed. The API detail viewer has no action that moves funds. Existing wallet actions remain unchanged.

The viewer uses stored data, not live provider calls. Missing values cannot be reconstructed. Only selected metadata is transferred from the API order; no raw provider response, power token value, PIN list or credentials. Existing staff permissions are not expanded. API orders and their matching wallet records are two views of the same activity, not figures to add together.

Screenshots are synthetic examples. Tests used an isolated PostgreSQL fixture, a simulated admin session and Chromium. Validate one known order in staging before live release. To roll back, restore the four original files and remove the new reader together.
