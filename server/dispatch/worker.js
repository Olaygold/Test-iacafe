'use strict';
const AirHistory = require('./airtime-history');
const Confirmation = require('./confirmation');
const States = require('./states');
const R = require('./recovery');
const Instant = require('./instant');
const decimal = require('./amount-sql');
const { P, pool, tx, one, need, C, S, I, Q, L, N, conf, joined, take, notice, log } = require('./core'),
  crypto = require('node:crypto');

// Never run the purchase again. A missing response, including a crash before send, goes through history only.
async function settle(c, x, state, reason) {
  const j = await one(c, `${joined} WHERE i.ref=$1 FOR UPDATE OF i`, [x.source_id]);
  need(j && ['sending', 'pending', 'review'].includes(j.state) && x.uid === j.uid, 'Already resolved.', 409);
  const final = ['delivered', 'refunded'].includes(state);
  if (final) {
    const pay = await one(
      c,
      `SELECT amount_charged,status,balance_before,balance_after FROM transactions WHERE id=$1 AND uid=$2 AND request_id=$3 AND type=$4 FOR UPDATE`,
      [j.ledger_id, j.uid, j.ref, 'bulk_' + j.spec.kind],
    );
    need(
      pay?.status === 'processing' && Math.round(pay.amount_charged * 100) === j.price.unit,
      'Wallet record changed. Check the ledger.',
      409,
    );
    if (state === 'refunded') {
      need(
        Number.isSafeInteger(j.price.unit) &&
          j.price.unit > 0 &&
          pay.balance_before != null &&
          pay.balance_after != null &&
          Math.round((Number(pay.balance_before) - Number(pay.balance_after)) * 100) === j.price.unit,
        'Debit mismatch',
        409,
      );
      await c.query(`UPDATE ${Q} SET refund_value=$2,watch_due=now()+interval '15 minutes' WHERE id=$1`, [
        x.id,
        j.price.unit / 100,
      ]);
      const u = await one(c, 'UPDATE users SET balance=balance+$1 WHERE uid=$2 RETURNING balance', [
        j.price.unit / 100,
        j.uid,
      ]);
      need(u, 'Wallet missing.', 409);
      await c.query(
        `INSERT INTO transactions(uid,request_id,transaction_ref,type,status,amount,balance_before,balance_after,message,created_at,updated_at) VALUES($1,$2::text,$2::text,'bulk_return','success',$3,$4,$5,'Bulk delivery refund',now(),now())`,
        [
          j.uid,
          'rt' + j.ref,
          j.price.unit / 100,
          (Math.round(u.balance * 100) - j.price.unit) / 100,
          u.balance,
        ],
      );
    }
    await c.query(`UPDATE transactions SET status=$2, message=$3,updated_at=now() WHERE id=$1`, [
      j.ledger_id,
      state === 'delivered' ? 'success' : 'refunded',
      reason,
    ]);
  }
  await c.query(`UPDATE ${I} SET state=$2,reason=$3,updated=now() WHERE ref=$1`, [j.ref, state, reason]);
  if (state !== j.state) await notice(c, j, state, reason);
}
async function resolveLegacy(c, x, bound = false) {
  // Do not change past balances, issue vouchers, or convert a provider lookup into a replacement purchase.
  if (
    x.origin === 'api' &&
    ['airtime', 'data', 'betting', 'cable'].includes(x.kind) &&
    (bound || (x.amount > 0 && (x.network || ['cable', 'betting'].includes(x.kind))))
  ) {
    const a = await one(
      c,
      `SELECT request_id,uid,status,category,meta_data,customer_id,amount FROM api_transactions WHERE id=$1 AND uid=$2 FOR UPDATE`,
      [x.source_id, x.uid],
    );
    if (!a || !States.open(a.status)) return a && States.state(a.status) === 'success' ? 'closed' : 'matched';
    if (
      a.meta_data?.provider_request_id !== x.ref ||
      require('./gateways').canonical(a.meta_data?.provider) !== x.provider ||
      String(a.customer_id) !== String(x.phone) ||
      a.meta_data?.partial_refund ||
      a.meta_data?.refunded ||
      a.meta_data?.refund_reason ||
      (x.kind !== 'data' && Number(a.amount) !== Number(x.amount)) ||
      a.category !== x.kind ||
      a.meta_data?.fallback_chain_tried?.length > 1
    )
      return 'matched';
    const debits = (
      await c.query(`SELECT id,type,status FROM transactions WHERE uid=$1 AND request_id=$2 FOR UPDATE`, [
        x.uid,
        a.request_id,
      ])
    ).rows;
    if (debits.length !== 1 || debits[0].type !== x.kind + '_api_debit' || !States.open(debits[0].status))
      return 'matched';
    const ledger = await c.query(
      `UPDATE transactions SET status='completed-api' WHERE uid=$1 AND request_id=$2 AND type=$3 AND ${States.isOpen('status')}`,
      [x.uid, a.request_id, x.kind + '_api_debit'],
    );
    need(ledger.rowCount === 1, 'Ledger mismatch', 409);
    await c.query(
      'UPDATE api_transactions SET status=\'completed-api\',meta_data=meta_data||\'{"engine_provider_status":"successful"}\'::jsonb,updated_at=now() WHERE id=$1',
      [x.source_id],
    );
    await signal(c, x, 'api', a.request_id);
    return 'delivered';
  }
  if (x.origin === 'web' && x.kind === 'cable' && x.provider === 'VTU 1') {
    const result = await c.query(
      `UPDATE transactions SET status='success',message='Delivery verified',updated_at=now() WHERE id=$1 AND uid=$2 AND request_id=$3 AND type='tv' AND lower(provider)='vtu' AND ${States.isOpen('status')} AND amount=$4 AND customer_id=$5 AND variation_id::text=$6`,
      [x.source_id, x.uid, x.ref, x.amount, x.phone, x.product],
    );
    if (!result.rowCount) return 'matched';
    await signal(c, x, 'web', x.ref);
    return 'delivered';
  }
  if (x.origin === 'gift' && x.phone) {
    const j = await one(
      c,
      `SELECT entry_id FROM cafe_ops.gift_claims_v4 WHERE entry_id::text=$1 AND stage='sending' AND request_id=$2 AND provider=$3 FOR UPDATE`,
      [x.source_id, x.ref, x.provider],
    );
    if (!j) return 'closed';
    if (x.kind === 'airtime') {
      const a = await c.query(
        "UPDATE cafe_ops.gift_air_queue_v5 SET state='delivered',changed=now(),reason='provider_verified' WHERE entry_id=$1 AND state='held' AND (attempts=1 OR ($2::boolean AND attempts BETWEEN 2 AND 3))",
        [j.entry_id, bound],
      );
      if (!a.rowCount) return 'matched';
    }
    await c.query(
      "UPDATE cafe_ops.gift_claims_v4 SET stage='delivered',resolved_at=now(),evidence='provider_verified' WHERE entry_id=$1",
      [j.entry_id],
    );
    const e = await c.query(
      "UPDATE cafe_ops.entries SET state='delivered',updated_at=now() WHERE id=$1 AND state='checking'",
      [j.entry_id],
    );
    need(e.rowCount === 1, 'Claim changed', 409);
    return 'delivered';
  }
  if (
    x.origin === 'web' &&
    x.kind === 'airtime' &&
    (['VTU 1', 'VTU 2'].includes(x.provider) || (bound && x.provider === 'VTU 3')) &&
    x.phone &&
    x.amount > 0 &&
    x.network
  ) {
    const a = await c.query(
      `UPDATE transactions SET status='success',message='Delivery verified',updated_at=now() WHERE id=$1 AND uid=$2 AND request_id=$3 AND type='airtime' AND provider=$6 AND ${States.isOpen('status')} AND amount=$4 AND phone=$5`,
      [x.source_id, x.uid, x.ref, x.amount, x.phone, x.provider],
    );
    if (!a.rowCount) return 'matched';
    await signal(c, x, 'web', x.ref);
    return 'delivered';
  }
  if (x.origin === 'web' && x.kind === 'data' && x.phone) {
    const updated = await c.query(
      `UPDATE transactions SET status='SUCCESS',message='Delivery verified',updated_at=now() WHERE id=$1 AND uid=$2 AND request_id=$3 AND type='data' AND provider=$4 AND ${States.isOpen('status')} AND phone=$5`,
      [x.source_id, x.uid, x.ref, x.provider, x.phone],
    );
    if (!updated.rowCount) return 'matched';
    await signal(c, x, 'web', x.ref);
    return 'delivered';
  }
  return 'matched';
}
async function signal(c, x, channel, request_id) {
  await c.query(
    `INSERT INTO ${N}(uid,channel,ref,state,body,payload) VALUES($1,$2,$3,'delivered','Your order was confirmed by the provider. See transaction history.',$4) ON CONFLICT DO NOTHING`,
    [x.uid, channel, 'check' + x.id, { request_id, status: 'completed-api', category: x.kind }],
  );
}
async function record(job, r, history, decision) {
  let { state, reason } = decision || P.classify(job, r, history);
  if (state === 'pending' && ['Contract airtime', 'VTU 4'].includes(job.provider)) {
    state = 'review';
    reason = 'manual_provider_check';
  }
  await tx(async (c) => {
    const x = await one(c, `SELECT * FROM ${Q} WHERE id=$1 FOR UPDATE`, [job.id]);
    if (
      !x ||
      (history && !job.lease) ||
      x.lease !== job.lease ||
      x.state !== (history ? 'checking' : 'sending')
    )
      return;
    const cfg = await conf(c, 'FOR SHARE');
    if (history && reason === 'provider_failed_verify_refund') r = R.canonicalFailure(x, r);
    // Old checkout failures sometimes returned money inline. Record only the history result.
    if (
      history &&
      x.origin === 'web' &&
      (await one(c, `SELECT 1 FROM ${R.E} WHERE check_id=$1 AND event='failed_audit_06'`, [x.id]))
    ) {
      const note =
        state === 'delivered'
          ? 'failed_order_delivery_signal'
          : state === 'reversed' || reason?.startsWith('provider_failed_')
            ? 'failed_order_failure_signal'
            : 'failed_order_inconclusive';
      await R.event(c, x, 'history_only', reason, r);
      await c.query(
        `UPDATE ${Q} SET state='review',reason=$2,lease=NULL,due=NULL,checked=now(),seen_success=seen_success OR $3 WHERE id=$1`,
        [x.id, note, state === 'delivered'],
      );
      return;
    }
    // Revalidate a locked queue binding before acting on any response. Failed and
    // unfamiliar statuses never become evidence of an outstanding wallet debit.
    if (history && ['web', 'api'].includes(x.origin)) {
      const src = x.origin === 'api' ? 'public.api_transactions' : 'public.transactions';
      const row = await one(c, `SELECT status FROM ${src} WHERE id=$1 AND uid=$2`, [x.source_id, x.uid]);
      if (!row || !States.open(row.status)) {
        const label = States.state(row?.status),
          conflict =
            (label === 'refunded' && state === 'delivered') ||
            (label === 'success' && ['reversed', 'review'].includes(state));
        const final = !conflict && ['success', 'refunded'].includes(label);
        const why = conflict
          ? 'conflicting_history'
          : final
            ? 'resolved_externally'
            : 'verify_original_debit';
        await c.query(
          `UPDATE ${Q} SET state=$2,reason=$3,lease=NULL,due=NULL,checked=now(),blocked=blocked OR $4 WHERE id=$1`,
          [x.id, final ? 'closed' : 'review', why, conflict],
        );
        await R.event(c, x, final ? 'closed' : 'review', why, r);
        return;
      }
    }
    const source =
      x.origin === 'batch'
        ? (
            await one(c, `SELECT s.feature FROM ${S} s JOIN ${I} i ON i.series=s.id WHERE i.ref=$1`, [
              x.source_id,
            ])
          )?.feature
        : x.origin;
    const allowed =
      cfg.engine_services.includes(x.kind) &&
      cfg.verify &&
      cfg.sources.includes(source) &&
      cfg.gateways.includes(x.provider);
    // Stored archive provenance survives manual rechecks and restarts.
    const archived =
      history &&
      ['web', 'api'].includes(x.origin) &&
      !!(await one(c, `SELECT 1 FROM ${R.E} WHERE check_id=$1 AND event='archive_06'`, [x.id]));
    // A fresh positive response may resolve a legacy pricing/volume hold.
    // Do not clear blocked until the source and mirror actually commit.
    const checkAir = history && AirHistory.supports(x);
    const inspectSuccess =
      history &&
      allowed &&
      cfg.settle &&
      ['verified_receipt', 'amount_mismatch', 'amount_missing', 'unexpected_volume'].includes(reason);
    const airProof = checkAir && inspectSuccess ? await AirHistory.confirm(c, x, r) : null;
    const bound = inspectSuccess && (checkAir ? airProof?.ok === true : await Confirmation.bound(c, x, r));
    if (checkAir && inspectSuccess && !bound && (airProof || state === 'delivered')) {
      state = 'matched';
      reason = airProof?.reason || 'verify_airtime_receipt_fields';
    }
    if (history && r.orig404) await R.event(c, x, 'routing', 'contract_purchase_and_history_not_found', r);
    if (history && r.checkedRef && r.checkedRef !== x.ref)
      await R.event(c, x, 'lookup', 'stored_provider_reference', r);
    if (bound) {
      state = 'delivered';
      reason = 'verified_receipt';
    }
    if (archived && (state === 'reversed' || reason?.startsWith('provider_failed_'))) {
      state = 'review';
      reason = 'archive_failure_reconcile';
    }
    if (archived && state === 'delivered' && !bound && x.provider !== 'VTU 1') {
      state = 'matched';
      reason = 'verify_delivery_details';
    }
    if (
      history &&
      ['web', 'api'].includes(x.origin) &&
      (state === 'delivered' || state === 'reversed' || reason?.startsWith('provider_failed_')) &&
      (await require('./backlog').credit(c, x))
    ) {
      state = 'review';
      reason = 'credit_needs_reconciliation';
    }
    // A previously parked success check cannot become new refund authority.
    if (
      history &&
      (state === 'reversed' || reason?.startsWith('provider_failed_')) &&
      (await one(
        c,
        `SELECT 1 FROM ${R.E} WHERE check_id=$1 AND event='receipt_recheck_041' AND reason='success_only_recheck'`,
        [x.id],
      ))
    ) {
      state = 'review';
      reason = 'conflicting_history';
    }
    if (
      history &&
      allowed &&
      cfg.settle &&
      x.provider === 'VTU 3' &&
      x.kind === 'airtime' &&
      x.origin === 'api' &&
      !bound &&
      (state !== 'delivered' || x.origin === 'web' || x.blocked) &&
      Confirmation.candidate(x, r)
    ) {
      state = 'review';
      reason = x.bindingIssue || 'verify_airtime_order_link';
    }
    if (history && allowed && !archived) {
      const outcome = await Instant.decide(c, x, r, cfg, reason);
      if (outcome) ({ state, reason } = outcome);
    }
    let delay = null;
    // A history response can land just before the journal becomes eligible.
    // Delay rather than turning this small timing difference into permanent review.
    if (
      history &&
      allowed &&
      ['api', 'web'].includes(x.origin) &&
      (state === 'reversed' ||
        ['provider_failed_verify_refund', 'provider_failed_server_error_verify_refund'].includes(reason)) &&
      (await one(
        c,
        `SELECT 1 FROM cafe_ops.engine_attempts_v3 WHERE ref=$1 HAVING count(*)=1 AND max(finished)>now()-interval '120 seconds'`,
        [x.ref],
      ))
    ) {
      state = 'pending';
      reason = 'wait_for_checkout';
    }
    // Registered extensions can observe and escalate, never settle via a generic receipt.
    if (
      history &&
      !['airtime', 'data', 'betting', 'cable', 'epin', 'epins'].includes(x.kind) &&
      state !== 'pending'
    ) {
      state = 'review';
      reason = 'service_adapter_required';
    }
    if (
      history &&
      x.origin === 'api' &&
      ['data', 'airtime', 'cable', 'betting'].includes(x.kind) &&
      ['delivered', 'reversed', 'review'].includes(state)
    ) {
      const match = await require('./inspect').ledger(x, c);
      if (match?.credits) {
        const delivered = state === 'delivered';
        state = 'review';
        reason = delivered
          ? 'conflicting_history'
          : match.credits === 1 && match.debits === 1 && match.consistent
            ? 'credit_already_recorded'
            : 'credit_needs_reconciliation';
        if (delivered) await c.query(`UPDATE ${Q} SET blocked=true WHERE id=$1`, [x.id]);
      }
    }
    if (x.blocked && !bound && ['delivered', 'reversed'].includes(state)) {
      state = 'review';
      reason = 'conflicting_history';
    }
    if (
      x.seen_success &&
      state !== 'delivered' &&
      !(
        state === 'pending' &&
        history &&
        ['web', 'api'].includes(x.origin) &&
        [
          'timeout',
          'provider_processing',
          'connection_reset',
          'transport_error',
          'no_response',
          'http_502',
          'http_503',
          'http_504',
        ].includes(reason)
      )
    ) {
      state = 'matched';
      reason = 'conflicting_history';
    }
    if (
      state === 'reversed' &&
      x.provider === 'VTU 3' &&
      (!r.b?.data?.amount || !r.b?.data?.network || !r.b?.data?.beneficiary || !r.b?.data?.reference)
    ) {
      state = 'review';
      reason = 'incomplete_reversal';
    }
    if (
      history &&
      allowed &&
      state === 'review' &&
      ['provider_failed_verify_refund', 'provider_failed_server_error_verify_refund'].includes(reason)
    ) {
      const result = await R.historicalFailure(c, x, r, cfg);
      if (result) ({ state, reason } = result);
    }
    if (
      history &&
      (reason === 'provider_failed_verify_refund' ||
        (cfg.engine_services.includes('policy:direct') &&
          x.origin === 'api' &&
          reason === 'provider_failed_server_error_verify_refund')) &&
      state === 'review' &&
      allowed &&
      cfg.retail_refunds &&
      cfg.settle &&
      cfg.engine_services.includes(x.provider === 'VTU 3' ? 'policy:fast-terminal' : 'policy:247-terminal') &&
      R.terminalFailure(
        x,
        r,
        cfg.engine_services.includes('policy:direct') && x.provider === 'VTU 2' && x.origin === 'api',
      )
    ) {
      const direct = cfg.engine_services.includes('policy:direct') || x.provider === 'VTU 3';
      const last = direct
        ? null
        : await one(
            c,
            `SELECT reason,created<=now()-interval '5 minutes' AS mature FROM cafe_ops.engine_events_v3 WHERE check_id=$1 ORDER BY id DESC LIMIT 1`,
            [x.id],
          );
      if (!direct && (last?.reason !== 'confirm_terminal_failure' || !last.mature)) {
        state = 'pending';
        reason = 'confirm_terminal_failure';
      } else if (await R.refund(c, x, r, true, direct)) {
        state = 'refunded';
        reason = 'verified_terminal_failure';
      }
    }
    if (
      history &&
      x.origin === 'api' &&
      x.kind === 'data' &&
      x.provider === 'VTU 2' &&
      reason === 'provider_failed_verify_refund' &&
      cfg.settle &&
      cfg.retail_refunds &&
      allowed &&
      cfg.engine_services.includes('policy:247-terminal') &&
      cfg.engine_services.includes('policy:direct')
    ) {
      const why =
        x.guard ||
        (!R.terminalFailure(x, r, true, x.amount == null)
          ? 'receipt_not_terminal'
          : 'order_proof_incomplete');
      await R.event(c, x, 'refund_guard', why, r);
    }
    if (state === 'reversed') {
      if (
        !x.blocked &&
        x.origin === 'batch' &&
        cfg.refunds &&
        cfg.settle &&
        allowed &&
        x.route_history.length <= 1 &&
        (await one(c, `SELECT count(*)::int n FROM ${Q} WHERE ref=$1`, [x.ref])).n === 1
      )
        state = 'refunded';
      else if (
        history &&
        allowed &&
        cfg.settle &&
        cfg.retail_refunds &&
        !x.blocked &&
        (await R.refund(c, x, r))
      )
        state = 'refunded';
      else {
        state = 'review';
        reason = 'reversal_needs_review';
      }
    }
    if (
      history &&
      x.origin === 'api' &&
      ['airtime', 'data'].includes(x.kind) &&
      state === 'delivered' &&
      x.blocked &&
      !bound
    ) {
      state = 'review';
      reason = 'conflicting_history';
    }
    if (state === 'delivered' && history && (!cfg.settle || !allowed)) {
      state = 'matched';
      reason = 'verification_only';
    }
    if (bound && state === 'delivered') {
      state = await resolveLegacy(c, x, true);
      if (state === 'delivered')
        await c.query(`UPDATE ${Q} SET blocked=false,seen_success=true WHERE id=$1`, [x.id]);
      else if (state === 'matched') reason = 'verify_delivery_details';
    } else if (state === 'delivered' && x.origin !== 'batch') {
      const d = r.b?.data || {},
        recipient = d.beneficiary || d.phone || d.customer_id || r.b?.phone || r.b?.beneficiary;
      // Legacy records lack a uniformly server-issued reference. Require independent recipient evidence too.
      if (
        (await one(c, `SELECT count(*)::int n FROM ${Q} WHERE provider=$1 AND ref=$2`, [x.provider, x.ref]))
          .n !== 1 ||
        (['cable', 'betting'].includes(x.kind)
          ? !x.phone ||
            String(d.customer_id) !== x.phone ||
            x.provider !== 'VTU 1' ||
            (x.product && String(d.variation_id || '') !== x.product)
          : !P.phone(x.phone) || P.phone(recipient) !== P.phone(x.phone)) ||
        !['airtime', 'data', 'betting', 'cable'].includes(x.kind) ||
        (x.kind === 'data' &&
          x.provider === 'VTU 1' &&
          (!d.variation_id || String(d.variation_id) !== x.product)) ||
        (x.kind === 'data' &&
          x.provider !== 'VTU 1' &&
          (!(d.volume || r.b?.volume) ||
            !x.product ||
            !String(x.product)
              .toLowerCase()
              .replace(/\s/g, '')
              .match(/\d+(?:\.\d+)?[gm]b/)?.[0] ||
            String(x.product)
              .toLowerCase()
              .replace(/\s/g, '')
              .match(/\d+(?:\.\d+)?[gm]b/)?.[0] !==
              String(d.volume || r.b?.volume)
                .toLowerCase()
                .replace(/\s/g, '')))
      )
        state = 'matched';
      else state = await resolveLegacy(c, x);
      if (state === 'matched') reason = 'verify_delivery_details';
    }
    if (
      history &&
      x.origin !== 'batch' &&
      ['web', 'api'].includes(x.origin) &&
      ['pending', 'review'].includes(state)
    ) {
      const src = x.origin === 'web' ? 'public.transactions' : 'public.api_transactions';
      const current = await one(c, `SELECT lower(status) st FROM ${src} WHERE id=$1 AND uid=$2`, [
        x.source_id,
        x.uid,
      ]);
      if (
        reason !== 'conflicting_history' &&
        reason !== 'credit_needs_reconciliation' &&
        current &&
        ['success', 'refunded'].includes(States.state(current.st))
      ) {
        state = 'closed';
        reason = 'resolved_externally';
      }
    }
    // Keep the existing native pending codes; checkout and the API depend on them.
    if (
      history &&
      allowed &&
      state === 'pending' &&
      reason === 'provider_processing' &&
      cfg.settle &&
      ['airtime', 'data'].includes(x.kind)
    ) {
      if (x.origin === 'api')
        await c.query(
          `UPDATE public.api_transactions SET meta_data=meta_data||jsonb_build_object('engine_provider_status','pending','engine_checked_at',now()) WHERE id=$1 AND uid=$2 AND ${States.isOpen('status')} AND meta_data->>'provider_request_id'=$3 AND category=$4`,
          [x.source_id, x.uid, x.ref, x.kind],
        );
      else if (x.origin === 'web')
        await c.query(
          `UPDATE public.transactions SET message='Provider is processing this order. We will check again.' WHERE id=$1 AND uid=$2 AND ${States.isOpen('status')} AND request_id=$3 AND type=$4 AND provider=$5`,
          [x.source_id, x.uid, x.ref, x.kind, x.provider],
        );
    }
    if (archived && state === 'pending' && x.tries >= 3) {
      state = 'review';
      reason = reason === 'reference_not_found' ? 'archive_not_found' : 'archive_inconclusive';
    }
    if (
      history &&
      x.provider === 'VTU 2' &&
      x.origin === 'api' &&
      reason === 'provider_uncertain' &&
      x.tries >= 16
    ) {
      state = 'review';
      reason = 'mixed_failure';
    }
    if (state === 'pending') {
      delay =
        reason === 'wait_for_checkout'
          ? 125
          : reason === 'confirm_terminal_failure'
            ? 305
            : history
              ? await R.retry(c, x, cfg, reason)
              : cfg.delays[0];
      if (history && Instant.active(cfg) && !archived && reason === 'provider_processing')
        delay = [15, 30, 60, 120, 300, 600][Math.min(5, x.tries - 1)] || 600;
      if (!delay && reason === 'reference_not_found' && r.refCount > 1 && x.tries < r.refCount) delay = 30;
      if (!delay || x.provider === 'VTU 4') {
        state = 'review';
        reason =
          reason === 'reference_not_found'
            ? 'not_found_review'
            : x.provider === 'VTU 4'
              ? 'manual_provider_check'
              : 'checks_exhausted';
      }
    }
    if (x.origin === 'batch' && state === 'pending' && !allowed) {
      state = 'review';
      reason = 'history_checks_disabled';
    }
    if (
      (state === 'review' &&
        [
          'reference_mismatch',
          'beneficiary_mismatch',
          'network_mismatch',
          'amount_mismatch',
          'conflicting_history',
          'type_mismatch',
          'volume_mismatch',
          'unexpected_volume',
          'check_private_delivery',
        ].includes(reason)) ||
      (reason === 'conflicting_or_pending' &&
        [r.b?.Status, r.b?.data?.status].some((t) => /success|deliver|complet/i.test(t)))
    )
      await c.query(`UPDATE ${Q} SET blocked=true WHERE id=$1`, [x.id]);
    if (history && x.provider === 'VTU 2' && reason === 'provider_uncertain')
      await R.event(c, { ...x, tries: 0 }, 'receipt_note', require('./receipt').label(r, reason), r);
    await R.event(c, x, state, reason, r);
    if (state === 'refunded')
      await c.query(`UPDATE ${Q} SET watched=0,watch_due=now()+interval '15 minutes' WHERE id=$1`, [x.id]);
    if (x.origin === 'batch') await settle(c, x, state === 'matched' ? 'review' : state, reason);
    await c.query(
      `UPDATE ${Q} SET state=$2,reason=$3,transport=CASE WHEN $3 IN ('timeout','no_response','connection_reset','connection_refused','dns_error','transport_error','http_502','http_503','http_504') THEN $3 ELSE transport END,seen_success=seen_success OR $2='matched',due=now()+$4::int*interval '1 second',lease=NULL,checked=now() WHERE id=$1`,
      [x.id, state, reason, delay ?? null],
    );
    await log(c, x.ref, state, reason);
  });
}
async function check(targetId = null, actor = 'worker') {
  const x = await tx(async (c) => {
    const cfg = await conf(c, 'FOR UPDATE');
    if (!cfg?.verify) return;
    // An operator can target exactly one open check through the same worker.
    // Acquire the normal DB lease first; never hold database locks during I/O.
    if (targetId) {
      const chosen = await one(
        c,
        `UPDATE ${Q} q SET state='waiting',due=now() WHERE id=$1 AND lease IS NULL AND state IN ('waiting','pending','review','matched') AND refund_value IS NULL AND late_success IS NULL AND kind=ANY($2::text[]) AND provider=ANY($3::text[]) AND (CASE WHEN origin='batch' THEN (SELECT s.feature FROM cafe_ops.dispatch_items i JOIN cafe_ops.dispatch_series s ON s.id=i.series WHERE i.ref=source_id) ELSE origin END)=ANY($4::text[]) AND (checked IS NULL OR checked<now()-interval '15 seconds') AND (reason IS DISTINCT FROM 'confirm_terminal_failure' OR due<=now()) AND coalesce(($5::jsonb->>provider)::timestamptz,'-infinity')<=now() RETURNING ref`,
        [targetId, cfg.engine_services, cfg.gateways, cfg.sources, cfg.cooldown],
      );
      if (!chosen) return;
      await log(c, chosen.ref, 'requested_lookup', 'Targeted history check', actor);
    }
    // Previously escalated missing references get two more history-only opportunities.
    if (!targetId)
      await c.query(
        `WITH retry AS (SELECT id FROM ${Q} WHERE state='review' AND reason='not_found_review' AND watched<2 AND checked<now()-CASE WHEN watched=0 THEN interval '2 hours' ELSE interval '22 hours' END AND NOT blocked AND kind=ANY($1::text[]) AND provider=ANY($2::text[]) AND (CASE WHEN origin='batch' THEN (SELECT s.feature FROM cafe_ops.dispatch_items i JOIN cafe_ops.dispatch_series s ON s.id=i.series WHERE i.ref=source_id) ELSE origin END)=ANY($3::text[]) LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE ${Q} q SET watched=watched+1,state='waiting',due=now() FROM retry WHERE retry.id=q.id`,
        [cfg.engine_services, cfg.gateways, cfg.sources],
      );
    const job = await one(
      c,
      `WITH selected AS (SELECT id FROM ${Q} WHERE ($6::bigint IS NULL OR id=$6) AND (due<=now() OR (state='refunded' AND watch_due<=now())) AND kind=ANY($5::text[]) AND (provider=ANY($3::text[]) OR provider IN ('Contract airtime','VTU 4')) AND (CASE WHEN origin='batch' THEN (SELECT s.feature FROM cafe_ops.dispatch_items i JOIN cafe_ops.dispatch_series s ON s.id=i.series WHERE i.ref=source_id) ELSE origin END)=ANY($4::text[]) AND state IN ('sending','pending','waiting','checking','refunded') AND coalesce(($2::jsonb->>provider)::timestamptz,'-infinity')<=now() ORDER BY EXISTS(SELECT 1 FROM ${R.E} ev WHERE ev.check_id=${Q}.id AND ev.event IN ('archive_06','failed_audit_06')),coalesce(due,watch_due) LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE ${Q} q SET due=CASE WHEN q.state<>'refunded' THEN now()+interval '90 seconds' END,watch_due=CASE WHEN q.state='refunded' THEN now()+interval '90 seconds' END,lease=$1,tries=tries+1,state=CASE WHEN q.state='refunded' THEN 'refunded' ELSE 'checking' END FROM selected WHERE q.id=selected.id RETURNING q.*`,
      [crypto.randomUUID(), cfg.cooldown, cfg.gateways, cfg.sources, cfg.engine_services, targetId],
    );
    if (
      job &&
      Instant.active(cfg) &&
      job.state !== 'refunded' &&
      ['web', 'api'].includes(job.origin) &&
      ['airtime', 'data'].includes(job.kind) &&
      !(await Instant.stillOpen(c, job))
    ) {
      await c.query(
        `UPDATE ${Q} SET state='review',reason='order_binding_changed',lease=NULL,due=NULL WHERE id=$1`,
        [job.id],
      );
      return;
    }
    if (job)
      await c.query(
        `UPDATE ${C} SET cooldown=cooldown||jsonb_build_object($1::text,now()+pace*interval '1 second')`,
        [job.provider],
      );
    return job;
  });
  if (!x) return false;
  const receipt = await AirHistory.lookup(x),
    decision = AirHistory.classify(x, receipt);
  if (x.state === 'refunded') {
    await tx(async (c) => {
      const row = await one(
        c,
        `SELECT * FROM ${Q} WHERE id=$1 AND lease=$2 AND state='refunded' FOR UPDATE`,
        [x.id, x.lease],
      );
      if (!row) return;
      const late = decision.state === 'delivered';
      await c.query(
        `UPDATE ${Q} SET lease=NULL,checked=now(),watched=watched+1,late_success=CASE WHEN $2 THEN now() END,watch_due=CASE WHEN NOT $2 AND watched<2 THEN now()+CASE WHEN watched=0 THEN interval '2 hours' ELSE interval '22 hours' END END WHERE id=$1`,
        [x.id, late],
      );
      const label = late ? 'late_success' : 'post_refund_check';
      await R.event(c, x, label, decision.reason, receipt);
      await log(c, x.ref, label, decision.reason);
    });
  } else await record(x, receipt, true, decision);
  return true;
}
async function send() {
  const j = await take();
  if (!j) return false;
  if (j.skip) return true;
  if (j.kind === 'airtime') {
    const decision = await require('./air').send(j);
    await record(j, {}, false, decision);
    return true;
  }
  let r;
  try {
    r = await P.send(j);
  } catch {
    r = { http: 0 };
  }
  await record(j, r, false);
  return true;
}
// Bounded backfill. Never use the retail price as provider cost or guess a 2FAST account for contract airtime.
let archiveAfter = 0;
async function scan() {
  const cfg = await one(
    pool,
    `UPDATE ${C} SET scan_at=now() WHERE singleton AND verify AND (scan_at IS NULL OR scan_at<now()-CASE WHEN 'policy:instant'=ANY(engine_services) THEN interval '5 seconds' ELSE interval '15 seconds' END) RETURNING *`,
  );
  if (!cfg) return;
  // Close stale pending/review rows only when BOTH the API order and the linked
  // wallet movement already show a full refund. Do not touch delivered conflicts.
  await pool.query(`WITH done AS (
    SELECT q.id FROM ${Q} q JOIN public.api_transactions a ON a.id::text=q.source_id AND a.uid=q.uid AND a.category=q.kind AND a.meta_data->>'provider_request_id'=q.ref
    WHERE q.origin='api' AND q.kind IN ('airtime','data') AND a.status='refunded-api' AND q.state IN ('waiting','pending','review') AND q.lease IS NULL AND NOT q.seen_success AND NOT q.blocked AND q.late_success IS NULL AND a.amount_charged>0
    AND EXISTS (SELECT 1 FROM public.transactions t WHERE t.uid=a.uid AND t.type=a.category||'_api_debit' AND t.request_id=a.request_id AND t.amount=a.amount_charged AND t.balance_before::numeric-t.balance_after::numeric=a.amount_charged)
    AND (SELECT count(*)=1 AND bool_and(coalesce(t.status IN ('refunded-api','success','completed-api') AND t.amount=a.amount_charged AND t.balance_after::numeric-t.balance_before::numeric=t.amount,false)) FROM public.transactions t WHERE t.uid=a.uid AND t.type=a.category||'_api_credit' AND (t.request_id=a.request_id OR t.request_id='ia3_return_'||q.id::text))
    LIMIT 100 FOR UPDATE OF q SKIP LOCKED), closed AS (UPDATE ${Q} q SET state='closed',reason='already_refunded_in_ledger',due=NULL FROM done WHERE done.id=q.id RETURNING q.id)
    INSERT INTO cafe_ops.engine_events_v3(check_id,event,reason,attempt) SELECT id,'closed','already_refunded_in_ledger',0 FROM closed`);
  // First find open rows, but never replace an existing source binding or reuse a client ID.
  if (!Instant.active(cfg)) {
    await Confirmation.revisit(pool, cfg);
    await AirHistory.revisit(cfg);
  }
  const backlog = require('./backlog');
  if (!Instant.active(cfg)) await backlog.revisit(cfg);
  const archive = Date.now() >= archiveAfter;
  let healthy = true;
  const add = async (origin, query) => {
    const includeArchive = typeof query === 'function';
    const key = origin === 'web' ? 't.request_id' : "a.meta_data->>'provider_request_id'";
    const window = Instant.active(cfg)
      ? `BETWEEN now()-interval '30 days' AND now()-interval '5 seconds' AND (created_at<now()-interval '2 minutes' OR EXISTS(SELECT FROM ${R.A} atp WHERE atp.origin='${origin}' AND atp.ref=${key} AND atp.finished<=now()-interval '5 seconds'))`
      : "BETWEEN now()-interval '30 days' AND now()-interval '2 minutes'";
    const sql = includeArchive ? query(window) : query;
    try {
      await pool.query(
        `INSERT INTO ${Q}(origin,source_id,uid,ref,provider,kind,phone,network,amount,product,due) SELECT '${origin}',a.*,now() FROM (${sql}) a WHERE nullif(trim(a.ref),'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM ${Q} q WHERE q.origin='${origin}' AND q.source_id=a.sid) LIMIT 200 ON CONFLICT DO NOTHING`,
      );
      if (archive && includeArchive) await backlog.enrol(origin, query("<now()-interval '30 days'"), cfg);
    } catch (e) {
      healthy = false;
      console.warn('[Dispatch] scan', origin, require('../sql-diagnostic')(e));
    }
  };
  await add(
    'web',
    (period) =>
      `SELECT id::text sid,uid::text,request_id ref,CASE WHEN type='epin' THEN '247 PIN' ELSE provider END,type,phone,CASE WHEN type='airtime' THEN lower(service_id) ELSE (SELECT a.network FROM cafe_ops.engine_attempts_v3 a WHERE a.origin='web' AND a.ref=t.request_id ORDER BY a.id DESC LIMIT 1) END,CASE WHEN type='airtime' THEN amount ELSE (SELECT a.cost FROM cafe_ops.engine_attempts_v3 a WHERE a.origin='web' AND a.ref=t.request_id ORDER BY a.id DESC LIMIT 1) END,product FROM public.transactions t WHERE created_at ${period} AND ${States.isOpen('status')} AND ((type='data' AND provider IN ('VTU 2','VTU 3')) OR (type='airtime' AND provider IN ('VTU 1','VTU 2','VTU 3')) OR (type='epin' AND provider='vmVtu 2'))`,
  );
  await add(
    'web',
    `SELECT id::text sid,uid::text,request_id ref,'VTU 1'::text,'cable'::text,customer_id,lower(service_id),amount,variation_id::text FROM public.transactions WHERE created_at BETWEEN now()-interval '30 days' AND now()-interval '2 minutes' AND type='tv' AND lower(provider)='vtu' AND ${States.isOpen('status')}`,
  );
  await add(
    'api',
    (period) => `WITH candidates AS (
 SELECT a.*,CASE upper(regexp_replace(trim(meta_data->>'provider'),'[[:space:]_-]','','g')) WHEN 'VTU' THEN 'VTU 1' WHEN 'VTU1' THEN 'VTU 1' WHEN 'VTU2' THEN 'VTU 2' WHEN '247API' THEN 'VTU 2' WHEN 'VTU3' THEN 'VTU 3' WHEN 'AMAKSUB' THEN 'VTU 3' WHEN '2FAST' THEN 'VTU 3' END gateway
 FROM public.api_transactions a WHERE created_at ${period} AND ${States.isOpen('status')} AND coalesce(meta_data->>'note','') NOT ILIKE '%disabled%')
 SELECT id::text sid,uid::text,meta_data->>'provider_request_id' ref,gateway,category,customer_id,lower(coalesce(meta_data->>'network',meta_data->>'betting_platform',c.service_id)),CASE WHEN category='airtime' OR gateway='VTU 1' THEN ${decimal('amount')} ELSE ${decimal("meta_data->>'dispatch_cost'")} END,CASE WHEN gateway='VTU 1' THEN variation_id::text ELSE meta_data->>'plan_name' END FROM candidates c WHERE gateway IS NOT NULL AND (category IN ('airtime','data','epins','epin') OR (category IN ('betting','cable') AND gateway='VTU 1'))`,
  );
  await add(
    'gift',
    `SELECT j.entry_id::text sid,r.host_uid::text,j.request_id ref,j.provider,CASE WHEN q.entry_id IS NULL THEN 'data' ELSE 'airtime' END,e.phone,q.network,q.face_value,NULL::text FROM cafe_ops.gift_claims_v4 j JOIN cafe_ops.gift_reserves_v4 r ON r.code=j.code JOIN cafe_ops.entries e ON e.id=j.entry_id LEFT JOIN cafe_ops.gift_air_queue_v5 q ON q.entry_id=j.entry_id WHERE j.created_at BETWEEN now()-interval '30 days' AND now()-interval '3 minutes' AND j.stage='sending' AND j.provider IN ('VTU 2','VTU 3') AND (q.entry_id IS NULL OR (q.state='held' AND q.channel IN ('vtu2','fast','legacy')))`,
  );
  if (cfg.settle && cfg.engine_services.includes('exampin')) await require('./restore')();
  if (archive && !Instant.active(cfg)) await backlog.failed(cfg);
  if (archive && healthy) archiveAfter = Date.now() + 5 * 60000;
  if (healthy) await pool.query(`UPDATE ${C} SET engine_scan_ok=now()`);
}
async function deliver() {
  return tx(async (c) => {
    const n = await one(
      c,
      `SELECT * FROM ${N} WHERE due<=now() AND tries<8 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    if (!n) return false;
    await c.query('SAVEPOINT notice');
    try {
      if (n.channel === 'api') {
        const event = n.state === 'sending' ? 'transaction.created' : 'transaction.status_changed';
        const u = await one(
          c,
          `SELECT to_jsonb(u)->'webhook_events' webhook_events FROM users u WHERE uid=$1`,
          [n.uid],
        );
        if (!u?.webhook_events?.length || u.webhook_events.includes(event))
          await c.query(
            `INSERT INTO webhook_outbox(uid,event,payload,attempts,status,next_attempt_at,created_at,updated_at) VALUES($1,$2,$3,0,'queued',now(),now(),now())`,
            [
              n.uid,
              event,
              {
                id: 'evt_dispatch_' + n.id,
                type: event,
                created_at: new Date().toISOString(),
                data: n.payload,
              },
            ],
          );
      }
      if (n.state !== 'sending')
        await c.query(`INSERT INTO notifications(uid,title,body,created_at) VALUES($1,$2,$3,now())`, [
          n.uid,
          'IA Café · ' + n.state,
          n.body,
        ]);
      await c.query(`UPDATE ${N} SET due=NULL WHERE id=$1`, [n.id]);
    } catch (e) {
      await c.query('ROLLBACK TO SAVEPOINT notice');
      await c.query(`UPDATE ${N} SET tries=tries+1,due=now()+interval '60 seconds' WHERE id=$1`, [n.id]);
      console.warn('[Dispatch] notice', require('../sql-diagnostic')(e));
    }
    return true;
  });
}
let started = false;
function start() {
  if (started) return;
  started = true;
  console.log('[IA Cafe] Settlement 08 active');
  let startup = 3600;
  function run(fn, delay, more = delay) {
    const loop = async () => {
      let wait = delay;
      try {
        if (await fn()) wait = more;
      } catch (e) {
        console.warn('[Dispatch]', fn.name, require('../sql-diagnostic')(e));
        wait = 15000;
      }
      setTimeout(loop, wait).unref();
    };
    setTimeout(loop, startup).unref();
    startup += 850;
  }
  run(async function heartbeat() {
    await pool.query(`UPDATE ${C} SET heartbeat=now()`);
    await scan();
  }, 5000);
  run(async function reviewFlags() {
    const picked = await one(
      pool,
      `UPDATE ${C} SET flagged_at=now() WHERE singleton AND verify AND (flagged_at IS NULL OR flagged_at<now()-interval '5 minutes') RETURNING singleton`,
    );
    if (picked) await require('./centre').flag();
  }, 60000);
  run(deliver, 5000, 150);
  run(check, 2000, 550);
  for (let i = 0; i < 2; i++) run(send, 5000, 650);
}
module.exports = { start, send, check, record, settle, scan, deliver };
