# IA CAFÉ · static inventory

Literal route fragments, not resolved URLs. Includes comments and templates. SQL names are heuristic, not a live schema.

File|Lines|Forms|Buttons|Timers|Route fragments|Possible SQL names
---|---:|---:|---:|---:|---|---
API/controllers/_createOrder.js|783|0|0|0||api_transactions, information_schema.columns, known, transactions, users
API/controllers/a2c.js|1048|0|0|0||a2c_sessions, a2c_transactions, api_transactions, database, information_schema.columns, step, the, transactions, users
API/controllers/airtime.js|777|0|0|0||airtime_provider_attempts, api_transactions, these
API/controllers/betting.js|900|0|0|1||api_transactions, exiting
API/controllers/budget_data.js|755|0|0|0||api247_data_plans, outgoing
API/controllers/cable.js|213|0|0|0||
API/controllers/data.js|446|0|0|0||VTU, multiple
API/controllers/electricity.js|526|0|0|1||api_transactions, pg_attribute, transactions
API/controllers/epins.js|430|0|0|0||multiple, network
API/controllers/meta.js|4|0|0|0||
API/controllers/orders.js|673|0|0|0||VTU, api_transactions, database, if, multiple, provider, with
API/controllers/providers.js|497|0|0|0||multiple, provider
API/controllers/smm.js|1544|0|0|1||API, GET, REQUEST, api_transactions, groups, prices, smm_orders, smm_orders.status, smm_services
API/controllers/verify_customer.js|324|0|0|0||
API/controllers/wallet.js|521|0|0|0||api_transactions, authenticated, multiple, users
API/index.js|181|0|0|0|all /debug, all /ping, all /whoami, all /wallet, all /balance, all /wallet/transactions, all /wallet/summary, all /providers, all /variations, all /verify-customer, all /verify, all /airtime, all /data, all /electricity, all /cable, all /tv, all /betting, all /epins, all /orders/:request_id, all /order, all /requery, all /status, all /budget-data/plans, all /budget-data, all /smm/services, all /smm/order, all /smm/orders, all /smm/status/:id, all /smm/status, all /smm/refill, all /smm/refill-status, all /smm/cancel, all /a2c/config, all /a2c/check-session, all /a2c/request-otp, all /a2c/verify-otp, all /a2c/transfer, all /a2c/recent|
API/middleware/auth.js|154|0|0|0||Authorization, api, body, last, multiple, query, req.input, user_api_keys, user_ip_allowlist, users
API/middleware/ratelimit.js|64|0|0|1||multiple, universalParser
API/middleware/universalParser.js|170|0|0|0||headers, req.input
API/utils/errors.js|6|0|0|0||
API/utils/pricing.js|14|0|0|0||
API/utils/provider_247.js|251|0|0|0||
API/utils/provider_amaksub.js|201|0|0|0||
API/utils/provider_autosync.js|282|0|0|0||
API/utils/provider_errors.js|72|0|0|0||
API/utils/provider_rbs.js|231|0|0|0||
API/utils/provider_registry.js|142|0|0|0||users
API/utils/provider_vtu.js|76|0|0|0||process.env.VTU_TOKEN.
API/utils/responders.js|17|0|0|0||
API/utils/upstream.js|141|0|0|0||
API/utils/webhooks.js|245|0|0|0||ENV, SKIP, user_webhooks, webhook_outbox
admin/247api-plans.html|1042|0|43|0||
admin/_shell.html|50|0|1|0||
admin/airtime-cash.html|121|0|5|0||
admin/analysis.html|493|0|3|0||
admin/api-keys.html|595|0|7|0||
admin/assets/css/admin.css|376|0|0|0||
admin/assets/js/admin-common.js|87|0|0|0||
admin/assets/js/admin-dashboard.js|356|0|0|1||
admin/assets/js/admin.js|216|0|0|0||
admin/assets/js/pages/247api-plans.js|1109|0|7|0||
admin/assets/js/pages/airtime-cash.js|261|0|3|0||
admin/assets/js/pages/dashboard.js|184|0|0|1||
admin/assets/js/pages/manual-funding.js|140|0|0|0||
admin/assets/js/pages/notifications.js|284|0|3|0||
admin/assets/js/pages/pending-transactions.js|379|0|2|1||
admin/assets/js/pages/pricing.js|1249|0|1|0||
admin/assets/js/pages/provider-sync.js|1406|0|9|1||
admin/assets/js/pages/spin-chance.js|128|0|1|0||
admin/assets/partials/menu.html|211|0|3|0||
admin/bot-manager.html|968|0|8|2||
admin/ck-plans.html|238|0|6|0||
admin/ck-transactions.html|128|0|2|0||
admin/dashboard.html|408|0|3|0||
admin/data-plans.html|549|0|11|0||
admin/emails.html|923|1|6|0||
admin/josseyfey-data.html|604|0|11|0||
admin/jossyfey-refund.html|709|0|7|0||
admin/login.html|93|1|1|0||
admin/maintenance.html|1184|1|16|0||
admin/manual-funding.html|134|1|5|0||
admin/notifications.html|199|2|8|0||
admin/pending-transactions.html|118|0|7|0||
admin/pricing.html|564|0|16|0||
admin/provider-sync.html|659|0|29|0||
admin/push-notifications.html|827|1|12|0||
admin/referrals.html|579|0|3|0||
admin/sessions.html|517|0|4|0||
admin/smm-pricing.html|765|0|10|0||
admin/spin-chance.html|109|0|10|0||
admin/transactions.html|850|0|18|0||
admin/user.html|819|0|12|0||
controllers/login.js|48|0|0|0||PostgreSQL, users
controllers/register.js|42|0|0|0||users
db.js|53|0|0|1||
email/email.js|69|0|0|0||
fire.js|19|0|0|0||
lib/notifyHub.js|41|0|0|1||
m.js|106|0|0|0||Supabase, Supabase..., URLs, pg_tables
mailer.js|12|0|0|0||
middleware/maintenance.js|95|0|0|0||maintenance
package.json|52|0|0|0||
pool.js|14|0|0|0||
public/404.html|70|0|1|0||
public/CSS/docs-style.css|1139|0|0|0||
public/CSS/style.css|1075|0|0|0||
public/about.html|1626|0|1|0||
public/airtime-cash.html|212|0|11|0||
public/airtime-to-cash.html|685|0|13|0||
public/airtime.html|1401|0|14|0||
public/betting.html|191|0|6|0||
public/check.js|52|0|0|0||
public/components/fab.html|4|0|0|0||
public/components/header.html|24|0|3|0||
public/components/loader.js|68|0|0|0||
public/components/navbar.html|1100|0|12|0||
public/components/offcanvas.html|70|0|2|0||
public/components/processing.html|11|0|0|0||
public/css/docs-style.css|1131|0|0|0||
public/css/style.css|94|0|0|0||
public/dashboard.html|1229|0|12|1||
public/data.html|181|0|11|0||
public/data2.html|200|0|7|0||
public/data3.html|1390|0|20|0||
public/data4.html|171|0|11|0||
public/datack.html|195|0|10|0||
public/developer.html|419|0|5|0||
public/docs/a2c.html|1481|0|9|0||
public/docs/airtime.html|539|0|9|0||
public/docs/betting.html|1027|0|5|0||
public/docs/budget-data.html|222|0|3|0||
public/docs/cable.html|209|0|3|0||
public/docs/components/footer.html|7|0|0|0||
public/docs/components/sidebar.html|88|0|1|0||
public/docs/data.html|265|0|3|0||
public/docs/electricity.html|260|0|3|0||
public/docs/epins.html|202|0|2|0||
public/docs/getting-started.html|458|0|5|0||
public/docs/js/docs-layout.js|197|0|0|0||
public/docs/orders.html|184|0|3|0||
public/docs/smm.html|1011|0|12|0||
public/docs/verify.html|166|0|3|0||
public/docs/webhooks.html|268|0|3|0||
public/electricity.html|1458|0|14|0||
public/epins.html|1646|0|14|0||
public/exam.html|988|0|20|0||
public/forgot.html|77|1|1|0||
public/fund.html|1530|1|11|0||
public/josseyfey-data.html|1|0|0|0||
public/js/airtime-cash.js|298|0|0|1||
public/js/airtime-to-cash.js|722|0|0|2||
public/js/airtime.js|768|0|0|0||
public/js/app.js|90|0|0|0||
public/js/auth.js|629|0|1|0||
public/js/betting.js|319|0|0|0||
public/js/cable-tv.js|815|0|0|0||
public/js/cache-buster.js|44|0|0|1||
public/js/common.js|85|0|0|0||
public/js/dashboard.js|426|0|0|2||
public/js/data-247.js|784|0|1|0||
public/js/data-ck.js|301|0|2|0||
public/js/data-jossyfey.js|313|0|2|0||
public/js/data-rbs.js|289|0|2|0||
public/js/data.js|315|0|2|1||
public/js/devdocs.js|240|0|0|0||
public/js/electricity.js|756|0|0|0||
public/js/epins.js|1116|0|3|1||
public/js/exampins.js|901|0|9|0||
public/js/features.js|146|0|0|0||
public/js/forgot.js|74|0|0|0||
public/js/landing.js|79|0|0|2||
public/js/pricing.js|458|0|0|0||
public/js/profile.js|1151|0|4|0||
public/js/push-notifications.js|316|0|0|0||
public/js/referrals.js|185|0|1|0||
public/js/reset.js|148|0|0|0||
public/js/social-boost.js|1188|0|3|1||
public/js/spin.js|741|0|0|0||
public/js/support.js|409|0|0|0||
public/js/task-hub.js|121|0|0|0||
public/js/tickets/event.js|137|0|0|0||
public/js/tickets/list.js|60|0|0|0||
public/js/tickets/manage.js|168|0|2|0||
public/js/tickets/scanner.js|270|0|0|0||
public/js/transactions.js|1046|0|1|0||
public/js/transfer.js|1328|0|2|1||
public/js/virtual-accounts.js|743|0|2|0||
public/js/withdraw.js|858|0|0|0||
public/landing.html|357|0|3|0||
public/login.html|1737|1|6|0||
public/maintenance.html|1269|0|1|2||
public/manifest.json|47|0|0|0||
public/more.html|294|0|3|0||
public/nav.js|113|0|2|0||
public/offline.html|23|0|0|0||
public/pricing.html|1322|0|5|0||
public/profile.html|2005|0|34|2||
public/receipt.html|382|0|9|0||
public/refer.html|1654|0|10|0||
public/register.html|1227|1|6|0||
public/resettoken.html|87|1|1|0||
public/service-worker.js|114|0|0|0||
public/social-boost.html|1360|0|17|0||
public/spin.html|1093|0|7|0||
public/support.html|874|1|12|0||
public/sw.js|19|0|0|0||
public/task.html|87|0|1|0||
public/terms.html|264|0|1|0||
public/tickets/event.html|86|0|3|0||
public/tickets/index.html|60|0|2|0||
public/tickets/manage.html|113|0|4|0||
public/tickets/mine.html|85|0|3|0||
public/tickets/scan.html|74|0|5|0||
public/tickets/staff-accept.html|42|0|0|0||
public/transactions.html|1265|0|24|0||
public/transfer.html|1471|0|38|0||
public/tv.html|1433|0|8|0||
public/withdraw.html|1364|0|20|0||
routes/airtime-cash.js|327|0|0|0|post /create, post /i-sent, get /status, get /admin, get /admin/sms, post /admin/approve, post /admin/reject, post /admin/link|airtime_sales, sms_inbox, transactions, users
routes/airtime-to-cash.js|724|0|0|0|get /config, post /start, post /verify-otp, post /transfer, get /recent, post /check-session|a2c_sessions, a2c_transactions, active, balance, session, transactions, users
routes/airtime.js|864|0|0|0|get /config, post /, get /recent, post /webhook|airtime_provider_attempts, transaction, transactions, users
routes/announcements.js|53|0|0|0|get /, post /:id/dismiss|announcement_dismissals, announcements
routes/aspfiy-webhook.js|581|0|0|0|get /, post /|Aspfiy, campaign_participants, campaign_referrals, campaigns, dynamic_accounts, transactions, user, users, virtual_accounts
routes/autosync_webhook.js|227|0|0|0|post /:secret|api_transactions, transactions
routes/betting.js|392|0|0|0|post /verify, post /fund, get /recent, get /status, post /webhook|transactions, users
routes/bot.js|567|0|0|0|get /status, get /qr, get /admin/stats-summary, post /admin/broadcast, post /generate-link-code, get /user/by-whatsapp/:number, get /user/by-phone/:phone, get /user/by-email/:email, get /user/:uid, get /balance/:uid, post /link-whatsapp, post /unlink-whatsapp, post /verify-link-code, post /send-otp, post /verify-otp, get /transactions/:uid, get /transaction/:uid/:ref, get /transaction/latest-problem/:uid, get /referrals/:uid, get /ticket/:id/:uid, get /admin/user/:phone, get /admin/tickets/open, post /admin/ticket/resolve/:id, get /admin/stats, get /bot-enabled, post /toggle, get /human-chats|SET, bot_settings, referrals, tickets, transactions, users, whatsapp
routes/data.247api.js|641|0|0|1|get /plans, post /purchase|GET, SKIP, api247_data_plans, provider, public.transactions, public.users, wallet
routes/data.clubkonnect.js|433|0|0|0|get /plans, post /plans/upsert, get /fee-meta, post /buy, all /callback, get /requery|SET, clubkonnect_data_plans, env, if, local, to, transaction, transactions, users
routes/data.js|222|0|0|0|get /refresh-plans, get /plans, post /purchase|VTU, balance, data_plans, transactions, users
routes/data.rbsapi.js|460|0|0|1|get /plans, post /purchase|DB, SKIP, api247_data_plans, public.transactions, public.users, the
routes/data2.js|378|0|0|1|get /plans, post /purchase|SKIP, public.josseyfey_data, public.josseyfey_data_type_flags, public.transactions, public.users
routes/deposit.js|395|0|0|0|get /, post /|PluzzPay, provider, transactions, users, virtual_accounts_legacy, webhook
routes/dev.js|332|0|0|0|get /api-keys, post /api-keys, delete /api-keys/:id, get /ip-allowlist, put /ip-allowlist, get /webhooks, post /webhooks, delete /webhooks/:id, post /webhooks/test|SESSION_SECRET, SET, user_api_keys, user_ip_allowlist, user_webhooks
routes/electricity.js|865|0|0|1|post /verify, post /purchase, get /status/:requestId, get /transactions|transactions, users
routes/epins.js|1167|0|0|0|post /purchase, get /transactions, get /request/:request_id, post /reveal, post /pdf, post /email|epin_vouchers, information_schema.columns, provider., transactions, users
routes/exampins.js|731|0|0|1|get /sync-products, get /products, get /my-pins, get /view/:requestId, post /purchase|NaijaResultPins..., SET, epin_vouchers, local, transactions, users
routes/forgot.js|35|0|0|0|post /|
routes/fund.js|337|0|0|0|get /fee-meta, get /get-va, post /paga, post /palmpay, post /safehaven|Aspfiy, DB, dynamic_accounts, firstName, users, virtual_accounts
routes/jossefey.js|234|0|0|1|get /plans, post /purchase|SET, data_plans, jossefey_data_plan, transactions, users
routes/maintenance.js|425|0|0|0|get /status, get /balance, get /pages, get /list, post /set, post /clear, post /clear-all, post /update, post /delete|SET, const, maintenance, public, users
routes/migrate.js|156|0|0|0|get /profile-dev|api_keys, pg_attribute, pg_constraint, webhooks
routes/notifications.js|71|0|0|0|get /, post /mark-all-read, post /:id/read, get /stream|notifications
routes/pricing.js|156|0|0|0|get /meta, get /budget-data/plans, get /vtu-data/plans|api247_data_plans, data_plans
routes/profile.js|176|0|0|0|get /me, post /password, post /pin/update, post /phone|error, flag, locked., phone, transactions, users
routes/push-notifications.js|278|0|0|0|get /vapid-public-key, post /subscribe, post /unsubscribe, post /send-notification, get /subscription-stats|SET, database, push_subscriptions, subscription
routes/referral.js|1187|0|0|0|get /overview, post /register, post /record-transaction, post /withdraw, get /campaign/active, post /campaign/join/:campaignId, get /campaign/my-stats/:campaignId, get /campaign/leaderboard/:campaignId, post /campaign/qualify, post /admin/campaign/create, get /admin/campaign/all, put /admin/campaign/end/:campaignId, post /admin/campaign/add-dummy, put /admin/campaign/update-dummy/:id, delete /admin/campaign/delete-dummy/:id, get /admin/campaign/dummies/:campaignId, get /admin/campaign/leaderboard/:campaignId, get /admin/referrals, post /admin/run-cron|campaign, campaign_participants, campaign_referrals, campaigns, dummy, last, ledger, now, referral_ledger, referrals, transaction, transactions, users
routes/requery.js|482|0|0|1|post /manual|SKIP, const, epin_vouchers, transactions, transactions.meta_data, users
routes/smm_pannel/index.js|784|0|0|0|get /services, post /order, get /orders, get /status/:id, post /refill, post /cancel|DB, ExoSupplier., admin, database, our, provider, smm_orders, smm_services, smm_services.price_ngn_per_1k, transactions, users, wallet
routes/smm_pannel/provider.js|59|0|0|0||
routes/spin.js|317|0|0|0|get /status, post /spin, post /buy, post /redeem-referral|information_schema.columns, last_daily_spin_at, transactions, users
routes/support.js|37|0|0|0|post /contact|
routes/tickets.js|1007|0|0|1|post /events, patch /events/:eventId, get /events, get /events/:eventId, post /events/:eventId/unlock, post /events/:eventId/ticket-types, get /events/:eventId/ticket-types, post /purchase, get /mine, get /:ticketId/qr.png, get /manifest/:eventId, get /events/:eventId/stream, post /claim, post /events/:eventId/staff/invite, post /staff/accept, get /events/:eventId/staff, delete /events/:eventId/staff/:uid, get /events/:eventId/stats, post /debug/verify|OF, SET, event, event_staff, event_staff_invites, events, inventory, ticket_orders, ticket_scan_logs, ticket_types, tickets, transactions, users
routes/transactions.js|437|0|0|0|get /list, get /:id, get /summary/by-type, post /:id/email|epin_vouchers, transactions, users
routes/transfer.js|746|0|0|0|get /config, post /verify, post /send, post /send-external, get /qr, get /saved, post /saved, delete /saved/:id, get /connected, post /connected, delete /connected/:id, get /recent|SET, connected_accounts, notifications, saved_recipients, transactions, users
routes/tv.js|185|0|0|0|get /variations, post /verify, post /purchase|transactions, users
routes/webhooks.airtime.js|246|0|0|0|post /|airtime_sales, back, sms_inbox, transactions, users
routes/webhooks.vtu.js|280|0|0|0|post /|epin_vouchers, fields, message, transactions, users
routes/withdrawal.js|653|0|0|0|get /refresh-banks, get /banks, post /lookup-account, post /save-account-init, post /verify-account-token, get /my-accounts, post /request, get /recent|PluzzPay, SET, banks_cache, transactions, users, withdrawal_accounts
server.js|1720|0|0|6|use /api/webhooks/aspfiy, use /api/webhooks/vtu, use /webhooks/autosync, use /api/withdrawal/webhook, use /admin/assets, use /api/fund, use /api/v2/airtime, use /api/transactions, use /api/referral, use /api/data, use /betting, use /spin, use /api/electricity, use /api/tv, use /api/epins, use /api/requery, use /api/profile, use /api/dev, use /api/jossyfey, use /api/withdrawal, use /api/smm, use /api/data/ck, use /api/airtime-cash, use /airtime-callback, use /api/247, use /api/notifications, use /api/announcements, use /api/tickets, use /api/pricing, use /api/rbs, use /exampins, use /api/support, use /api/maintenance, use /devapi/v1, use /api, use /api/a2c, use /api/transfer, use /api/bot, use /api/admin, use /api/admin/data-plans, use /api/admin/price-rules, use /api/admin/api-keys, use /api/admin/webhooks, use /api/admin/virtual-accounts, use /api/admin/referrals, use /api/admin/terms, use /api/admin/sessions-admin, use /api/admin/system, use /api/admin/analysis, use /api/admin/users, use /api/admin/transactions, use /api/admin/josseyfey-data, use /api/admin/jossyfey, use /api/admin/email, use /api/admin/smm, use /api/admin/ck, use /api/admin/247api-plans, use /api/admin/notify, use /api/admin/users-search, use /api/admin/manual-funding, use /api/admin/spin, use /api/admin/tokens, use /api/admin/maintenance, use /api/admin/push, use /api/admin/pricing, use /api/admin/provider-sync, get /, get /login, get /register, get /terms, get /forgot, get /about, get /landing, get /pricing, get /maintenance, get /reset/:token, get /dashboard, get /${page}, get /tickets, get /tickets/${page}, get /app, get /developer, get /docs/${page}, use /docs/components, use /docs/js, get /admin, get /admin/${page}, get /admin/pricing, get /admin/provider-sync, get /admin/campaign, get /admin/partials/nav.html, get /admin/transactions/pending, get /admin/push-notifications, get /admin/bot-manager, post /register, post /login, post /forgot, post /reset/:token, get /logout, post /admin/login, get /admin/logout, get /api/dashboard, get /api/check-pin, post /api/set-pin, get /api/user/balance, get /api/profile/wa-status, post /api/profile/unlink-whatsapp, get /api/build-info, get /api/force-refresh, get /healthz, get /keep-alive|campaign_participants, campaign_referrals, campaigns, last, referral_ledger, referrals, the, transaction, transactions, users, v4
server/analysis.js|420|0|0|0|get /|Exampin, transactions, users
server/api-keys.admin.js|52|0|0|0|get /, patch /:id|failed, public.user_api_keys, public.users
server/api247-plans.admin.js|524|0|0|0|get /, post /, patch /:id, delete /:id, get /meta/distincts, get /rules, post /rules, delete /rules/:id, get /merges, post /merges, delete /merges/:id, post /bulk-action, post /bulk-action/undo, post /sync-manual, get /diagnostics|SET, cast, public.api247_data_plans, public.plan_merge_members, public.plan_merges, public.provider_pricing_rules
server/ck.admin.js|279|0|0|0|get /plans, patch /plan/:id, post /plans/reprice, post /plans/sync, post /tx/inspect, post /tx/requery|CK, SET, clubkonnect_data_plans, transactions, users
server/ck.autorequery.js|65|0|0|1||transactions, users
server/data-plans.admin.js|98|0|0|0|get /, post /, patch /:id, delete /:id|failed, public.data_plans, router.patch
server/email.admin.js|233|0|0|0|get /users, get /users/all, post /send, get /campaigns, delete /campaigns/:id|email_campaigns, users
server/josseyfey-data.admin.js|275|0|0|0|get /types, patch /types/:network/:type, get /, post /, patch /:id, patch /:id/toggle, delete /:id|SET, error, failed, public.josseyfey_data, public.josseyfey_data_type_flags, type
server/jossyfey-refund.admin.js|122|0|0|0|post /refund/:request_id|public.transactions, public.users
server/manual-funding.admin.js|143|0|0|0|post /credit, get /recent|transactions, users
server/notify.admin.js|248|0|0|0|get /search-users, post /notifications, post /announcements, get /announcements, post /announcements/:id/deactivate, delete /announcements/:id|announcements, notifications, transactions, unnest, users
server/notify.cleanup.js|50|0|0|2||announcements, notifications
server/price-rules.admin.js|92|0|0|0|get /, post /, patch /:id, delete /:id|failed, public.api_price_rules, router.patch
server/pricing/adapters/vtu2.adapter.js|353|0|0|0||VTU2, response
server/pricing/adapters/vtu3.adapter.js|140|0|0|0||
server/pricing/config.js|277|0|0|0||
server/pricing/routes/pricing.routes.js|1059|0|0|0|use /api/admin/pricing, get /, get /warnings, get /summary, patch /:id, post /bulk-margin, post /auto-calculate, post /copy-prices, get /export|DB, api, const, let, new, one, prices, public.api247_data_plans, public.pricing_warnings, using
server/pricing/routes/provider-sync.routes.js|843|0|0|0|use /api/admin/provider-sync, get /providers, get /providers/:name/ping, get /networks, get /fetch/:provider, get /fetch/:provider/:networkId, post /sync-now, post /sync-now/:provider, get /compare, get /compare/:networkId, post /import, post /import-bulk, get /notifications, get /notifications/count, post /notifications/read, post /notifications/dismiss, get /sync-log, get /health, get /snapshots, post /snapshots/:id/restore, delete /snapshots/:id, get /scheduler/status|DB, list, one, provider, public.api247_data_plans, public.bulk_snapshots, public.provider_configs, public.sync_log, snapshot, your
server/pricing/services/plan-sync.service.js|363|0|0|0||public.api247_data_plans, public.bulk_snapshots, public.provider_pricing_rules, public.sync_notifications
server/pricing/services/sync-scheduler.js|225|0|0|2||
server/push-admin.js|428|0|0|0|get /dashboard, get /users, post /send, get /templates, get /logs, post /automation, get /automation, put /automation/:id/toggle, delete /automation/:id|push_automation_rules, push_logs, push_queue, push_subscriptions, push_templates, users
server/push-automation-engine.js|269|0|0|2||push_automation_rules, push_logs, push_queue, push_subscriptions, transactions
server/referrals.admin.js|62|0|0|0|get /, get /transactions|public.referral_transactions, public.referrals, public.users
server/sessions.admin.js|38|0|0|0|get /, delete /:sid|public.session
server/smm.admin.js|403|0|0|1|post /sync, get /fx-rate, get /sync-log, get /services, patch /services/:id, get /categories|Exo, SET, error, failed, provider, provider., smm_services, smm_sync_log, your
server/spin-chance.admin.js|112|0|0|0|get /search, get /user/:uid, post /update|error, users
server/system.admin.js|27|0|0|0|get /health|public.transactions, public.users
server/terms.admin.js|28|0|0|0|get /|public.terms_acceptance, public.users
server/token.service.js|113|0|0|0||SET, public.provider_tokens
server/tokens.admin.js|46|0|0|0|get /vtu, post /vtu/refresh|public.provider_tokens
server/transactions.admin.js|1355|0|0|0|get /summary, get /, get /pending, get /id/:id, get /by-request/:request_id, post /id/:id/manual, post /by-request/:request_id/manual, post /:request_id/auto-verify, post /bulk-auto-verify, post /:request_id/requery|OF, error, information_schema.columns, public.api_transactions, public.epin_vouchers, public.transactions, public.users, transaction, transactions, users
server/user.js|286|0|0|0|get /, get /:uid, patch /:uid, post /:uid/adjust-balance, post /:uid/reset-password, get /:uid/api-keys, get /:uid/webhooks, get /:uid/virtual-accounts, get /:uid/transactions|allowed, public.referrals, public.transactions, public.user_api_keys, public.user_webhooks, public.users, public.virtual_accounts, user
server/users.search.admin.js|76|0|0|0|get /|LATERAL, transactions, users
server/virtual-accounts.admin.js|29|0|0|0|get /|public.users, public.virtual_accounts
server/webhooks.admin.js|47|0|0|0|get /, patch /:id|failed, public.user_webhooks, public.users
t.js|51|0|0|0||transactions
whatsapp-bot/botState.js|6|0|0|0||
whatsapp-bot/config/bot.config.js|34|0|0|0||
whatsapp-bot/config/responses.js|395|0|0|0||the, your
whatsapp-bot/controllers/adminController.js|641|0|0|0||IA, anywhere
whatsapp-bot/controllers/authController.js|311|0|0|0||server, session, the
whatsapp-bot/controllers/balanceController.js|248|0|0|0||list, server, the
whatsapp-bot/controllers/complaintController.js|248|0|0|0||list, server, the
whatsapp-bot/controllers/faqController.js|266|0|0|0||
whatsapp-bot/core/connection.js|101|0|0|0||
whatsapp-bot/core/messageHandler.js|671|0|0|0||transaction
whatsapp-bot/core/sessionStore.js|200|0|0|1||
whatsapp-bot/index.js|134|0|0|0||
whatsapp-bot/middleware/rateLimiter.js|98|0|0|1||
whatsapp-bot/services/apiService.js|378|0|0|0||website
whatsapp-bot/support/brain.js|323|0|0|0||Intent, Message, best, message
whatsapp-bot/support/knowledgeBase.js|94|0|0|0||
whatsapp-bot/utils/logger.js|28|0|0|0||
whatsapp-bot/utils/validator.js|72|0|0|0||

Environment names (no values): A247_API_KEY, A247_BASE, A247_MIN_RETRY_GAP_MS, A247_TIMEOUT_MS, A2C_CHARGE_PERCENT_API, A2C_CHARGE_PERCENT_USER, A2C_FLAT_FEE, A2C_FLAT_FEE_THRESHOLD, A2C_MAX_AMOUNT, A2C_MIN_AMOUNT, A2C_SESSION_HOURS, ADMIN_EMAIL, ADMIN_PASS, AIRCASH_9MOBILE_ACTIVE, AIRCASH_9MOBILE_DISCOUNT, AIRCASH_9MOBILE_RECIPIENT, AIRCASH_AIRTEL_ACTIVE, AIRCASH_AIRTEL_DISCOUNT, AIRCASH_AIRTEL_RECIPIENT, AIRCASH_GLO_ACTIVE, AIRCASH_GLO_DISCOUNT, AIRCASH_GLO_RECIPIENT, AIRCASH_MATCH_WINDOW_MIN, AIRCASH_MTN_ACTIVE, AIRCASH_MTN_DISCOUNT, AIRCASH_MTN_RECIPIENT, AIRTIME_DEFAULT_PROVIDER, AIRTIME_DISCOUNT_API, AIRTIME_DISCOUNT_USER, AMAKSUB_AIRTIME_TYPE, AMAKSUB_API_KEY, AMAKSUB_BASE, AMAKSUB_CONTRACT_ID, AMAKSUB_TIMEOUT_MS, ANNOUNCEMENT_RETENTION_DAYS, API247_KEY, API247_TOKEN, API_247_API_KEY, API_247_KEY, APP_BASE_URL, APP_NAME, ASPFIY_API_KEY, ASPFIY_DEBUG, ASPFIY_FEE_BUMP, ASPFIY_SECRET_KEY, ASPFIY_WEBHOOK_URL, AUTOSYNC_DEBUG, AUTOSYNC_PIN, AUTOSYNC_TOKEN, AUTOSYNC_WEBHOOK_SECRET, BETTING_FEE_API, BETTING_FEE_USER, BOT_ADMIN_KEY, BOT_ADMIN_NUMBER, BOT_SECRET, BUSINESS_NAME, CLUBKONNECT_API_KEY, CLUBKONNECT_CALLBACK_BASE, CLUBKONNECT_USER_ID, DATABASE_URL, DATAVTU, DATAVTU_KEY, DEBUG_API, DEVAPI_DEBUG, DEVAPI_RPM, ELECTRICITY_FEE_API, ELECTRICITY_FEE_USER, EMAIL_BATCH_SIZE, EMAIL_FROM, EPINS_DISCOUNT_PCT, EPINS_KEY, EXAMPIN_TOKEN, EXO_API_KEY, EXO_API_URL, FIREBASE_CREDENTIALS, FULFILL_UPSTREAM, JF_MIN_RETRY_GAP_MS, JF_TIMEOUT_MS, LOW_BALANCE_THRESHOLD, MAIL_FROM, MAIL_PASS, MAIL_USER, MIGRATE_SECRET, NODE_ENV, NOTIFY_RETENTION_DAYS, PLUZZPAY, PLUZZPAY_ALLOWED_IPS, PLUZZPAY_DEBUG, PLUZZPAY_FEE_BUMP, PLUZZPAY_FRESH_WINDOW_SEC, PLUZZPAY_IP_BLOCK_MODE, PLUZZPAY_TRUST_IP_ONLY, PLUZZPAY_UA_REGEX, PLUZZPAY_WEBHOOK_TOKEN, PORT, PUSH_API_KEY, RBS_API_KEY, RBS_BASE, RBS_TIMEOUT_MS, RESEND_API_KEY, SERVER_URL, SESSION_SECRET, SMM_API_KEY, SMM_API_URL, SMM_AUTO_SYNC, SMM_SYNC_BATCH_LIMIT, SMM_SYNC_CHUNK_SIZE, SMM_SYNC_FIRST_DELAY, SMM_SYNC_INTERVAL_MS, SMTP_HOST, SMTP_PASS, SMTP_PORT, SMTP_USER, SYNC_AUTO_START, SYNC_INTERVAL_HOURS, SYNC_MAX_RETRIES, SYNC_MIN_PRICE_CHANGE, SYNC_RETRY_DELAY_MS, SYNC_RUN_ON_STARTUP, SYNC_STALE_HOURS, TOKEN_PEPPER, TRANSFER_FEE_PERCENT, TRANSFER_MAX, TRANSFER_MIN, TWOFAST_API_KEY, TWOFAST_BASE, TWOFAST_TIMEOUT_MS, TZ, UPSTREAM_BASE, UPSTREAM_CACHE_MS, UPSTREAM_VARIATIONS_CABLE, UPSTREAM_VARIATIONS_DATA, VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY, VAPID_SUBJECT, VTU3_API_KEY, VTU_API_BASE, VTU_AUTH_URL, VTU_EMAIL, VTU_PASSWORD, VTU_PIN, VTU_TOKEN, VTU_USERNAME, VTU_USER_PIN, VTU_WEBHOOK_PIN, WEALTH_TRADING_API_KEY, WEALTH_TRADING_URL, WEBHOOK_BASE_BACKOFF_SEC, WEBHOOK_MAX_ATTEMPTS, WEBHOOK_MAX_BACKOFF_SEC, WEBHOOK_TIMEOUT_MS