'use strict';
const States = require('./states');
const decimal = require('./amount-sql');
const { pool, one, conf, wrap, need, P, Q, S, I, L, N } = require('./core');
// Operational records, not a sum of accounting movements. Suppress mirrored ledger rows.
const book = `WITH raw(origin,sid,source,uid,ref,kind,provider,raw_state,amount,created,phone,issue,series,channel) AS (
 SELECT 'web',t.id::text,coalesce(e.channel,'web'),t.uid::text,coalesce(t.request_id,t.transaction_ref,t.id::text),t.type::text,t.provider::text,lower(t.status::text),coalesce(nullif(${decimal('t.amount_charged')},0),t.amount),t.created_at,t.phone::text,
 CASE WHEN lower(t.status) IN ('failed','declined','error','rejected') AND t.balance_before>t.balance_after AND t.type IN ('airtime','data','tv','electricity','epin','betting') THEN CASE WHEN (SELECT count(*)=1 AND bool_and(coalesce(lower(z.status) IN ('success','completed','refunded','completed-api','refunded-api') AND z.amount=t.balance_before::numeric-t.balance_after::numeric AND z.balance_after::numeric-z.balance_before::numeric=z.amount,false)) FROM public.transactions z WHERE z.uid=t.uid AND z.id<>t.id AND (z.request_id=t.request_id OR z.transaction_ref=t.request_id) AND (z.type ~ '(_credit$|refund|return)' OR z.balance_after::numeric>z.balance_before::numeric)) THEN 'linked_credit' ELSE 'check_debit' END WHEN t.type='electricity' AND lower(t.status)='success' AND lower(coalesce(t.variation_id::text,'')) NOT IN ('postpaid','post-paid','post_paid') AND lower(trim(coalesce(t.token::text,''))) IN ('','null','undefined','success','successful') THEN 'missing_power_token'
 WHEN t.type='exampin' AND e.state='review' AND e.reason='Storing cards' AND e.recovery IS NOT NULL THEN 'encrypted_delivery_ready' WHEN t.type IN ('epin','exampin') AND lower(t.status) IN ('pending','processing') THEN 'verify_private_delivery' END,null,coalesce(e.channel,'web')
 FROM public.transactions t LEFT JOIN cafe_ops.exam_orders_v1 e ON t.type='exampin' AND t.request_id=e.ref AND t.uid::text=e.uid::text
 WHERE t.created_at>=$1 AND coalesce(t.type,'') NOT IN ('bulk_airtime','bulk_data','bulk_return','engine_return','giveaway_reserve','giveaway_return','smm_order') AND coalesce(t.type,'') !~ '_api_(debit|credit)$' AND NOT (coalesce(t.type,'') IN ('airtime_api','data_api','smm_api','epins_api') AND EXISTS(SELECT 1 FROM public.api_transactions ma WHERE ma.uid=t.uid AND ma.request_id=t.request_id AND t.type=ma.category||'_api'))
 UNION ALL SELECT 'api',a.id::text,'api',a.uid::text,a.request_id,a.category,a.meta_data->>'provider',regexp_replace(lower(a.status),'-api$',''),coalesce(nullif(a.amount_charged,0),${decimal('a.amount')}),a.created_at,a.customer_id::text,
 CASE WHEN lower(a.status) IN ('failed','failed-api','declined','error','rejected') AND a.amount_charged>0 AND NOT coalesce(a.meta_data ? 'refunded_amount',false) THEN 'check_debit' WHEN a.meta_data->>'review_reason'='verification_exhausted' AND a.status='processing-api' THEN 'verification_exhausted' WHEN a.category='epins' AND a.status='processing-api' THEN 'verify_private_delivery' WHEN a.category='electricity' AND a.status='completed-api' AND lower(coalesce(a.variation_id::text,''))='prepaid' AND coalesce(a.meta_data->>'token',a.meta_data#>>'{provider_response,data,token}','')='' THEN 'missing_power_token' END,null,'api' FROM public.api_transactions a WHERE a.created_at>=$1
 UNION ALL SELECT 'gift',g.entry_id::text,'gift',r.host_uid::text,g.request_id,CASE WHEN h.entry_id IS NULL THEN 'data' ELSE 'airtime' END,g.provider,g.stage,g.kobo/100.0,g.created_at,e.phone,NULL,NULL,'gift' FROM cafe_ops.gift_claims_v4 g JOIN cafe_ops.gift_reserves_v4 r USING(code) JOIN cafe_ops.entries e ON e.id=g.entry_id LEFT JOIN cafe_ops.gift_air_queue_v5 h USING(entry_id) WHERE g.created_at>=$1
 UNION ALL SELECT 'batch',i.ref,s.feature,s.uid,i.ref,s.spec->>'kind',coalesce(t.provider,s.price->>'provider'),i.state,(s.price->>'unit')::numeric/100,coalesce(i.started,i.updated),i.phone,NULL,s.id,s.channel FROM ${I} i JOIN ${S} s ON s.id=i.series LEFT JOIN public.transactions t ON t.id=i.ledger_id WHERE i.state NOT IN ('scheduled','cancelled','skipped') AND coalesce(i.started,i.updated)>=$1
 UNION ALL SELECT 'smm',m.id::text,'web',m.uid::text,coalesce(m.provider_order_id::text,'SMM-'||m.id),'smm','SMM',lower(m.status),m.amount_ngn,m.created_at,NULL,NULL,NULL,'web' FROM public.smm_orders m WHERE m.created_at>=$1 AND (m.request_id IS NULL OR NOT EXISTS(SELECT FROM public.api_transactions a WHERE a.uid::text=m.uid::text AND a.request_id::text=m.request_id::text))
), mapped AS (SELECT r.*,q.id::text check_id,q.misses,q.missing_since,q.transport,q.watch_due,q.late_success,q.refund_value,q.blocked,coalesce(q.ref,case when r.origin='api' THEN (SELECT nullif(a.meta_data->>'provider_request_id','') FROM public.api_transactions a WHERE a.id=CASE WHEN r.origin='api' AND r.sid ~ '^[0-9]{1,18}$' THEN r.sid::bigint END AND a.uid=r.uid) END) upstream,q.state verification,q.reason,q.tries,q.checked,q.due,q.route_history,q.seen_success,q.provider gateway,
CASE WHEN q.reason='provider_processing' AND q.state IN ('waiting','checking','pending') AND ${States.isOpen('raw_state')} THEN 'pending' ELSE ${States.classify('raw_state')} END AS state
 FROM raw r LEFT JOIN ${Q} q ON q.origin=r.origin AND q.source_id=r.sid
 WHERE ($2='' OR source=$2 OR ($2='simple08' AND r.origin IN ('web','api','gift') AND r.kind IN ('data','airtime','betting','tv','cable','epin','epins','exampin','electricity','smm')))  AND ($3='' OR strpos(lower(concat_ws(' ',r.ref,r.uid,r.kind,r.phone,r.provider,r.series,q.ref)),lower($3))>0)),
 tagged AS (SELECT *,reason IN ('provider_failed_verify_refund','provider_failed_server_error_verify_refund','purchase_log_conflict','confirm_terminal_failure','archive_failure_reconcile','legacy_order_needs_reconciliation','debit_amount_not_verified') AND state NOT IN ('success','refunded') AS failed_receipt,reason IN ('not_found_review','reference_not_found','archive_not_found') AND state NOT IN ('success','refunded') AS absent_receipt,reason IN ('provider_uncertain','mixed_failure') AND state NOT IN ('success','refunded') AS mixed_receipt,coalesce(late_success IS NOT NULL OR blocked OR (issue IS NOT NULL AND issue<>'linked_credit') OR state='review' OR (state='failed' AND issue='check_debit') OR (state IN ('pending','processing') AND verification IS NULL AND created<now()-interval '4 minutes' AND origin IN ('web','api') AND kind IN ('airtime','data','tv','cable','betting')) OR verification IN ('matched','review') OR (state IN ('pending','processing') AND NOT coalesce(reason='provider_processing' AND verification IN ('pending','waiting','checking') AND checked>now()-interval '2 hours',false) AND created<now()-interval '30 minutes'),false) AS attention,coalesce(verification='delivered' AND reason='verified_receipt' AND state='success',false) recovered FROM mapped),
 filtered AS (SELECT * FROM tagged WHERE $4='' OR ($4='open08' AND state IN ('pending','processing')) OR ($4='done08' AND (verification IN ('delivered','refunded') OR late_success IS NOT NULL)) OR state=$4 OR ($4='receiptfailed' AND failed_receipt) OR ($4='unavailable' AND absent_receipt) OR ($4='mixed' AND mixed_receipt) OR ($4='work' AND (state NOT IN ('success','refunded','failed') OR attention)) OR ($4='outstanding' AND state IN ('pending','processing')) OR ($4='queue' AND verification IN ('waiting','pending','checking','sending')) OR ($4='missing' AND misses>0) OR ($4='late' AND late_success IS NOT NULL) OR ($4='timeouts' AND transport IS NOT NULL) OR ($4='automatic' AND verification='refunded' AND reason IN ('provider_reversal','verified_terminal_failure','customer_missing_refund')) OR ($4='attention' AND attention) OR ($4='recovered' AND recovered) OR ($4='private' AND issue IS NOT NULL))
 SELECT (SELECT json_agg(gr ORDER BY gr.n DESC,gr.note) FROM (SELECT coalesce(gateway,provider,'Other') AS via,kind,CASE WHEN late_success IS NOT NULL THEN 'delivery_after_credit' WHEN verification IN ('waiting','pending','checking') THEN coalesce(reason,'queued') WHEN verification IN ('matched','review') THEN coalesce(reason,'manual_review') ELSE coalesce(issue,reason,CASE WHEN kind IN ('electricity','smm','exampin') THEN 'specialist_verification' ELSE 'no_eligible_history_check' END) END AS note,count(*)::int n FROM tagged WHERE attention GROUP BY 1,2,3) gr) AS breakdown,
 (SELECT json_build_object('receiptfailed',count(*) FILTER(WHERE failed_receipt),'unavailable',count(*) FILTER(WHERE absent_receipt),'mixed',count(*) FILTER(WHERE mixed_receipt),'work',count(*) FILTER(WHERE state NOT IN ('success','refunded','failed') OR attention),'late',count(*) FILTER(WHERE late_success IS NOT NULL),'missing',count(*) FILTER(WHERE misses>0),'timeouts',count(*) FILTER(WHERE transport IS NOT NULL),'queue',count(*) FILTER(WHERE verification IN ('waiting','pending','checking','sending')),'automatic',count(*) FILTER(WHERE verification='refunded' AND reason IN ('provider_reversal','verified_terminal_failure','customer_missing_refund')),'credits',coalesce(sum(refund_value) FILTER(WHERE verification='refunded' AND reason IN ('provider_reversal','verified_terminal_failure','customer_missing_refund')),0),'total',count(*),'success',count(*) FILTER(WHERE state='success'),'failed',count(*) FILTER(WHERE state='failed'),'pending',count(*) FILTER(WHERE state='pending'),'processing',count(*) FILTER(WHERE state='processing'),'refunded',count(*) FILTER(WHERE state='refunded'),'attention',count(*) FILTER(WHERE attention),'recovered',count(*) FILTER(WHERE recovered),'money',coalesce(sum(amount) FILTER(WHERE recovered),0),'returned',coalesce(sum(amount) FILTER(WHERE state='refunded'),0)) FROM tagged) metrics,
 (SELECT json_agg(to_jsonb(x)||jsonb_build_object('debit',v.debit,'credit_count',v.credit_count) ORDER BY x.created DESC,x.origin,x.sid) FROM (SELECT origin,sid,source,uid,ref,kind,provider,raw_state,amount,created,right(phone,4) suffix,issue,series,channel,misses,missing_since,transport,watch_due,late_success,refund_value,blocked,check_id,upstream,verification,reason,tries,checked,due,route_history,seen_success,gateway,state,attention,recovered,
 (SELECT e.reason FROM cafe_ops.engine_events_v3 e WHERE e.check_id=filtered.check_id::bigint AND e.event IN ('receipt_note','refund_guard') AND e.created=filtered.checked ORDER BY e.id DESC LIMIT 1) guard,
 (SELECT e.http FROM cafe_ops.engine_events_v3 e WHERE e.check_id=filtered.check_id::bigint AND e.http IS NOT NULL AND e.created=filtered.checked ORDER BY e.id DESC LIMIT 1) http
 FROM filtered ORDER BY created DESC,origin,sid LIMIT 41 OFFSET $5) x LEFT JOIN LATERAL (
 SELECT CASE WHEN count(*) FILTER(WHERE pay)=1 THEN max(delta) FILTER(WHERE pay AND delta>0) END debit,count(*) FILTER(WHERE NOT pay AND (delta<0 OR typ ~* '(refund|credit|return)'))::int credit_count
 FROM (SELECT t.type typ,t.balance_before::numeric-t.balance_after::numeric delta,CASE WHEN x.origin='web' THEN t.id::text=x.sid ELSE t.request_id=x.ref AND t.type=x.kind||'_api_debit' END pay FROM public.transactions t WHERE t.uid=x.uid AND (t.request_id=x.ref OR t.transaction_ref=x.ref OR t.request_id='ia3_return_'||x.check_id)) z
 ) v ON x.origin IN ('api','web') AND x.kind IN ('airtime','data')) items`;
module.exports = (admin, overview) => {
  admin.get(
    '/timeline/:id',
    wrap(async (req) => {
      need(/^\d{1,18}$/.test(req.params.id), 'Invalid verification ID');
      const x = await one(pool, `SELECT origin,ref,created,route_history FROM ${Q} WHERE id=$1`, [
        req.params.id,
      ]);
      need(x, 'Not found.', 404);
      const events = (
        await pool.query(
          `SELECT created,event,reason,http,attempt FROM cafe_ops.engine_events_v3 WHERE check_id=$1 ORDER BY id DESC LIMIT 60`,
          [req.params.id],
        )
      ).rows;
      const attempts = (
        await pool.query(
          `SELECT started,provider,outcome,finished FROM cafe_ops.engine_attempts_v3 WHERE origin=$1 AND ref=$2 ORDER BY id LIMIT 20`,
          [x.origin, x.ref],
        )
      ).rows;
      const count = await one(
        pool,
        `SELECT count(*)::int n FROM cafe_ops.engine_events_v3 WHERE check_id=$1 AND attempt>0 AND event NOT IN ('failure_observation','refund_guard','routing','lookup','receipt_note')`,
        [req.params.id],
      );
      return { events, attempts, created: x.created, lifetime: count.n };
    }),
  );
  admin.post(
    '/restore',
    wrap(async (req) => {
      const ref = req.body.ref;
      need(typeof ref === 'string' && /^exam_[0-9a-f-]{36}$/.test(ref), 'Invalid exam reference.');
      const e = await one(
        pool,
        `SELECT uid,client_ref,channel FROM cafe_ops.exam_orders_v1 WHERE ref=$1 AND state='review' AND reason='Storing cards' AND recovery IS NOT NULL`,
        [ref],
      );
      need(e, 'No verified delivery awaiting storage.', 409);
      const { log, tx } = require('./core');
      const actor = req.session.admin.email || 'admin';
      await log(pool, ref, 'restore_requested', 'Encrypted storage only', actor);
      await require('../../routes/exampins').retryStorage(ref);
      await tx(async (c) => {
        await log(c, ref, 'storage_restored', 'Existing vouchers restored', actor);
        await c.query(
          `INSERT INTO ${N}(uid,channel,ref,state,body,payload) VALUES($1,$2,$3,'delivered','Your exam PIN delivery is available. View your secure order history.',$4) ON CONFLICT DO NOTHING`,
          [
            e.uid,
            e.channel,
            ref,
            {
              request_id: e.channel === 'api' ? e.client_ref : ref,
              status: 'completed-api',
              category: 'exampin',
            },
          ],
        );
      });
      return { saved: true };
    }),
  );
  admin.get(
    '/',
    wrap(async (req) => {
      const cfg = await conf(),
        f = req.query,
        page = Math.max(0, Math.min(100000, parseInt(f.page) || 0)),
        q = String(f.q || '')
          .trim()
          .slice(0, 100),
        feature = f.feature;
      if (['bulk', 'schedule'].includes(feature)) {
        const rows = (
          await pool.query(
            overview
              .replace('SELECT s.id', 'SELECT s.uid,s.id')
              .replace(
                ' FROM ' + S,
                `,count(*) FILTER(WHERE i.state='cancelled')::int cancelled_items,count(*) FILTER(WHERE i.state='review')::int review FROM ` +
                  S,
              ) +
              ` WHERE s.feature=$1 AND ($2='' OR strpos(lower(concat_ws(' ',s.id,s.request_id,s.uid,s.price->>'name')),lower($2))>0 OR EXISTS(SELECT 1 FROM ${I} x WHERE x.series=s.id AND (x.phone=$2 OR x.ref=$2))) GROUP BY s.id ORDER BY s.created DESC LIMIT 41 OFFSET $3`,
            [feature, q, page * 40],
          )
        ).rows;
        const totals = await one(
          pool,
          `SELECT count(distinct s.id)::int orders,count(*) FILTER(WHERE i.state='delivered')::int delivered,count(*) FILTER(WHERE i.state='scheduled')::int waiting,count(*) FILTER(WHERE i.state IN ('review','pending','sending'))::int checking,count(*) FILTER(WHERE i.state='skipped')::int skipped,count(*) FILTER(WHERE i.state='refunded')::int refunded,min(i.due) FILTER(WHERE i.state='scheduled') next FROM ${I} i JOIN ${S} s ON s.id=i.series WHERE s.feature=$1`,
          [feature],
        );
        return { config: cfg, totals, rows: rows.slice(0, 40), more: rows.length > 40 };
      }
      const days = [1, 7, 30, 90, 730].includes(+f.days) ? +f.days : 1;
      const data = await one(pool, book, [
        new Date(Date.now() - days * 86400000),
        String(f.source || ''),
        q,
        String(f.state || ''),
        page * 40,
      ]);
      if (f.source === 'simple08')
        return {
          release: '08',
          instant: require('./instant').active(cfg),
          config: {
            verify: cfg.verify,
            settle: cfg.settle,
            revision: cfg.revision,
            heartbeat: cfg.heartbeat,
            engine_scan_ok: cfg.engine_scan_ok,
          },
          rows: (data.items || []).slice(0, 40),
          more: data.items?.length > 40,
        };
      const health = (
        await pool.query(
          `SELECT provider,count(*) FILTER(WHERE state IN ('review','matched'))::int review,count(*) FILTER(WHERE state IN ('waiting','checking','pending','sending'))::int open,count(*) FILTER(WHERE misses>0)::int missing,count(*) FILTER(WHERE late_success IS NOT NULL)::int late,max(checked) checked,(array_agg(reason ORDER BY checked DESC NULLS LAST,id DESC) FILTER (WHERE checked IS NOT NULL))[1] AS last_reason FROM ${Q} GROUP BY provider ORDER BY provider`,
        )
      ).rows;
      const logbook = (
        await pool.query(`SELECT ref,event,actor,created,detail FROM ${L} ORDER BY id DESC LIMIT 60`)
      ).rows;
      const notices = await one(pool, `SELECT count(*)::int n FROM ${N} WHERE due IS NOT NULL AND tries>=8`);
      return {
        release: '08',
        instant: require('./instant').active(cfg),
        config: {
          ...cfg,
          direct: cfg.engine_services.includes('policy:direct'),
          terminalFast: cfg.engine_services.includes('policy:fast-terminal'),
          terminal247: cfg.engine_services.includes('policy:247-terminal'),
        },
        metrics: data.metrics,
        breakdown: data.breakdown || [],
        health,
        serviceLabels: require('./services').labels,
        credentials: require('./gateways').summary(),
        logbook,
        failedNotices: notices.n,
        rows: (data.items || []).slice(0, 40),
        more: data.items?.length > 40,
        ready: ['VTU 2', 'VTU 3', '247 PIN'].filter(P.ready).concat(process.env.VTU_TOKEN ? ['VTU 1'] : []),
      };
    }),
  );
  admin.get(
    '/items/:id',
    wrap(async (req) => {
      const rows = (
        await pool.query(
          `SELECT i.ref,i.run,i.due,i.state,i.reason,right(i.phone,4) suffix,q.provider,q.ref upstream,q.route_history,(s.price->>'unit')::numeric/100 unit,CASE WHEN i.ledger_id IS NULL THEN 0 ELSE (s.price->>'unit')::numeric/100 END charged FROM ${I} i JOIN ${S} s ON s.id=i.series LEFT JOIN ${Q} q ON q.origin='batch' AND q.source_id=i.ref WHERE i.series=$1 ORDER BY i.run,i.phone`,
          [req.params.id],
        )
      ).rows;
      need(rows.length, 'Not found.', 404);
      return { rows };
    }),
  );
};

// Aged or incomplete specialist records are flagged, not resubmitted. The source order stays authoritative.
module.exports.flag = async function flag() {
  const sql =
    book.slice(0, book.indexOf(',\n filtered AS')) +
    `
 INSERT INTO cafe_ops.dispatch_log(ref,event,actor,detail)
 SELECT concat(t.origin,':',t.sid),'review_flag','worker',concat(t.source,' · ',t.kind,' · ',coalesce(t.issue,t.reason,'Check order status'),' · ',left(t.ref,80)) FROM tagged t
 WHERE t.attention AND t.source=ANY($4::text[]) AND NOT EXISTS (SELECT FROM cafe_ops.dispatch_log l WHERE l.ref=concat(t.origin,':',t.sid) AND l.event='review_flag')
 ORDER BY t.created LIMIT 100 ON CONFLICT DO NOTHING`;
  const c = await conf();
  if (!c.verify) return;
  await pool.query(sql, [new Date(Date.now() - 30 * 86400000), '', '', c.sources]);
};
