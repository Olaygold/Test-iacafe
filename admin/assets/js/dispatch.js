(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    dialog = $('box'),
    mode = document.querySelector('#dispatch [data-mode]').dataset.mode,
    hub = mode === 'hub',
    keys = ['verify', 'settle', 'refunds', 'retail_refunds', 'terminal247', 'terminalFast'],
    date = (v) =>
      v
        ? new Date(v).toLocaleString('en-GB', {
            timeZone: 'Africa/Lagos',
            dateStyle: 'medium',
            timeStyle: 'short',
          })
        : '—';
  let snapshot = [],
    pane = hub ? 'work' : 'orders',
    page = 0,
    config,
    action,
    seq = 0,
    busy = false;
  function el(tag, t, c) {
    const n = document.createElement(tag);
    if (t != null) n.textContent = t;
    if (c) n.className = c;
    return n;
  }
  function box(c, ...kids) {
    const b = el('div', null, c);
    b.append(...kids);
    return b;
  }
  const btn = (t, f, c) => {
    const b = el('button', t, c);
    b.onclick = f;
    return b;
  };
  function news(t, bad = false) {
    $('news').className = bad ? 'error' : '';
    $('news').textContent = t;
  }
  async function api(data) {
    const params = new URLSearchParams({
      page,
      q: $('search').value,
      feature: mode,
      state: $('status')?.value || '',
      days: $('days')?.value || 1,
      source: $('source')?.value || '',
    });
    const r = await fetch(
      '/api/admin/transaction-centre' +
        (data
          ? data.action === 'verify'
            ? '/verify'
            : data.action === 'restore'
              ? '/restore'
              : ''
          : '?' + params),
      {
        method: data ? 'POST' : 'GET',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-IA-Batch': '1', Accept: 'application/json' },
        body: JSON.stringify(data),
      },
    );
    const v = await r.json();
    if (!v.success) throw Error(v.msg || 'Sign in as administrator.');
    return v;
  }
  function ask(body, title, text, manual = false) {
    action = body;
    $('summary').replaceChildren(el('h2', title), el('div', text, 'd-note'));
    $('manual').hidden = !manual;
    $('alert').textContent = '';
    $('confirmRef').value = $('proof').value = '';
    dialog.showModal();
  }
  async function act(body) {
    if (busy) return;
    busy = true;
    $('approve').disabled = true;
    try {
      const r = await api(body);
      dialog.close();
      news(
        r.current
          ? r.ran
            ? `Verification: ${clean(r.current.state)} · ${meaning(r.current.reason)}${r.current.refund_value ? ' · ' + money(r.current.refund_value) : ''}`
            : `No new check. Current status: ${clean(r.current.state)}. Check the schedule, provider cooldown and enabled services.`
          : r.queued != null
            ? `${r.queued} queued. Only enabled sources and providers are eligible. Allow 15 seconds after a recent check.`
            : 'Saved.',
      );
      await load(true);
    } catch (e) {
      if (dialog.open) $('alert').textContent = e.message;
      else news(e.message, true);
    } finally {
      busy = false;
      $('approve').disabled = false;
    }
  }
  $('back').onclick = () => dialog.close();
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  $('confirmForm').onsubmit = (e) => {
    e.preventDefault();
    act({ ...action, confirm: $('confirmRef').value.trim(), proof: $('proof').value.trim() });
  };
  $('export').onclick = () => {
    if (!snapshot.length) return news('No rows to export.');
    const cols = Object.keys(snapshot[0]);
    const csv = [cols, ...snapshot.map((row) => cols.map((k) => row[k]))]
      .map((r) =>
        r
          .map(
            (v) =>
              '"' +
              String(v ?? '')
                .replace(/^[\s]*[=+@-]/, (x) => "'" + x)
                .replaceAll('"', '""') +
              '"',
          )
          .join(','),
      )
      .join('\r\n');
    const link = el('a');
    link.download = 'dispatch-page-' + (page + 1) + '.csv';
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  };
  const names = {
      web: 'Website',
      api: 'Developer API',
      gift: 'Giveaways',
      bulk: 'Bulk purchases',
      schedule: 'Scheduler',
    },
    gates = { 'VTU 1': 'VTU.ng', 'VTU 2': '247API', 'VTU 3': '2FAST', '247 PIN': '247API · Recharge PINs' },
    flags = {
      verify: 'Check pending provider orders',
      settle: 'Complete orders with verified delivery',
      refunds: 'Refund verified bulk or scheduler reversals',
      retail_refunds: 'Refund verified website and API reversals',
      terminal247: 'Refund verified 247API failures (two checks in Custom)',
      terminalFast: 'Refund verified 2FAST failures',
    },
    statuses = {
      work: 'Unsettled',
      receiptfailed: 'Provider reported failure',
      unavailable: 'Missing receipts',
      mixed: 'Conflicting replies',
      success: 'Successful',
      pending: 'Pending',
      outstanding: 'All pending',
      processing: 'Processing',
      failed: 'Failed locally',
      refunded: 'Refunded',
      recovered: 'Recovered',
      attention: 'Needs review',
      private: 'PIN or token checks',
      queue: 'Verification queue',
      missing: 'Not found history',
      late: 'Late success after refund',
      automatic: 'Engine refunds',
      timeouts: 'Connection incidents',
    };
  const clean = (s) => String(s || '—').replaceAll('_', ' '),
    money = (n) => Number(n ?? 0).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
    sm = (t) => el('small', t),
    strong = (t) => el('strong', t),
    pill = (t, warn) => el('span', t, 'd-pill ' + (warn ? 'd-warn' : ''));
  function checkboxes(id, map) {
    for (const [key, label] of Object.entries(map)) {
      const n = el('label', null, 'd-check'),
        c = el('input');
      c.type = 'checkbox';
      c.value = key;
      c.id = id + key.replaceAll(' ', '');
      n.append(c, el('span', label));
      $(id).append(n);
    }
  }
  function selected(id) {
    return Array.from($(id).querySelectorAll('input:checked'), (x) => x.value);
  }
  function show(area) {
    pane = area;
    for (const b of $('tabs').children) b.toggleAttribute('aria-current', b.dataset.pane === area);
    if (hub) $('control').textContent = area === 'settings' ? 'Back to transactions' : 'Automation';
    $('orders').hidden = ['settings', 'activity'].includes(area);
    $('settings').hidden = area !== 'settings';
    $('activity').hidden = area !== 'activity';
    $('status').value = area === 'exceptions' ? 'attention' : statuses[area] ? area : '';

    page = 0;
    news('');
    load(true);
  }
  function go(n = 0) {
    if (
      hub &&
      ((pane === 'exceptions' && $('status').value !== 'attention') ||
        (pane === 'work' && $('status').value !== 'work'))
    ) {
      pane = 'orders';
      for (const b of $('tabs').children) b.toggleAttribute('aria-current', b.dataset.pane === pane);
    }
    page = n;
    news('');
    load();
  }
  function metrics(items) {
    $('metrics').replaceChildren(
      ...items.map(([label, n, extra, filter]) => {
        const t = el('section');
        t.append(sm(label), strong(n));
        if (extra) t.append(sm(extra));
        if (filter) {
          const b = btn(label, () => {
            $('status').value = filter === 'all' ? '' : filter;
            go();
          });
          t.append(b);
        }
        return t;
      }),
    );
  }
  function explain(x) {
    if (x.reason === 'failed_order_delivery_signal')
      return 'Delivery reported on a failed order. Check the original checkout and any credit.';
    if (x.reason === 'failed_order_failure_signal')
      return 'Provider reports failure. Check whether checkout already returned the money.';
    if (x.reason === 'failed_order_inconclusive')
      return 'History inconclusive. Check the receipt timeline and original wallet movement.';
    if (x.issue === 'linked_credit')
      return 'A linked credit matches the wallet deduction. Do not refund again.';
    if (x.reason === 'archive_failure_reconcile')
      return 'Older failure — reconcile past credits before refunding.';
    if (x.reason === 'archive_inconclusive') return 'Older receipt still inconclusive after three checks.';
    if (x.reason === 'archive_not_found') return 'Older ID not found. Check the original provider account.';
    if (x.reason === 'not_found_review')
      return 'No receipt found after repeated checks. Confirm the provider account and request ID. No refund issued by this check.';
    if (x.reason === 'verify_supplier_price')
      return 'Receipt amount is missing or outside the allowed range. No wallet change.';
    if (x.reason === 'beneficiary_missing')
      return 'The website receipt has no recipient to compare with this order.';
    if (x.reason === 'verify_giveaway_claim')
      return 'Check the original giveaway reservation, recipient and number of attempts.';
    if (x.reason === 'verify_airtime_purchase_log')
      return 'The purchase log has a different provider, amount or attempt history.';
    if (
      x.kind === 'electricity' &&
      !x.check_id &&
      ['vtu 5', 'autosync'].includes(String(x.provider).toLowerCase())
    )
      return 'AutoSync electricity: check the signed callback and token in the service record. Airtime history does not verify this order.';
    if (x.issue === 'check_debit')
      return 'Failed checkout. Check for an inline refund as well as a separate credit.';
    if (x.reason === 'verify_delivery_details')
      return 'The provider reported delivery, but the order details or debit did not match.';
    if (x.reason === 'verify_original_debit') return 'The source order changed. Verify its original debit.';
    if (!x.check_id && ['pending', 'processing', 'review'].includes(x.state)) {
      if (['electricity', 'smm', 'exampin'].includes(x.kind) || x.origin === 'gift')
        return 'Specialist verification · check the service record.';
      if (x.state === 'review') return 'Unrecognised order status. No automatic wallet change.';
      if (Date.now() - Date.parse(x.created) < 120000) return 'New order · waiting for the first scan.';
      if (x.origin === 'api' && !x.upstream)
        return 'Missing provider reference. The customer reference will not be used instead.';
      return 'Not picked up. Check the provider, enabled services and last scan.';
    }
    if (x.hold) return x.hold;
    if (x.verification === 'waiting') return 'Queued for a provider check.';
    if (x.verification === 'checking') return 'Checking the original provider now.';
    if (x.late_success) return 'Delivery reported after refund. Check both records.';
    if (x.reason === 'wait_for_checkout') return 'Awaiting checkout confirmation. A follow-up is scheduled.';
    if (x.reason === 'provider_processing') return 'Pending — the provider is still processing this order.';
    if (x.reason === 'reference_not_found') return 'The provider has not found this reference yet.';
    if (x.reason === 'legacy_order_needs_reconciliation')
      return 'Older order: the original order, purchase history or wallet debit could not be verified. No credit issued.';
    if (x.reason === 'debit_amount_not_verified')
      return 'The recorded charge and wallet deduction disagree. No credit issued.';
    if (x.reason === 'provider_uncertain')
      return 'The provider response is inconclusive. Waiting for a clear final result.';
    if (x.reason === 'check_credentials')
      return 'The provider rejected the history lookup. Check the credentials for this account.';
    if (x.reason === 'confirm_terminal_failure')
      return 'Failure reported. A second check is scheduled at least five minutes after the first.';
    if (x.reason === 'verification_only')
      return 'Delivery confirmed. Monitor mode has not changed the order.';
    if (x.reason === 'provider_failed_server_error_verify_refund')
      return 'Provider server error. Check whether the customer was credited.';
    if (x.reason === 'provider_failed_verify_refund')
      return 'Provider reported failure. Wallet refund not confirmed.';
    if (x.reason === 'already_refunded_in_ledger' || x.reason === 'credit_already_recorded')
      return 'Refund already recorded.';
    if (x.verification === 'refunded')
      return 'Refunded to wallet' + (x.refund_value ? ' · ' + money(x.refund_value) : '');
    if (x.verification === 'delivered') return 'Delivery confirmed.';
    if (['waiting', 'checking', 'pending'].includes(x.verification))
      return 'Waiting for provider confirmation.';
    if (['review', 'matched'].includes(x.verification)) return 'Needs review · ' + clean(x.reason);
    return statuses[x.state] || 'Check order';
  }
  const plain = {
    provider_failed_verify_refund: 'Provider reported failure. Refund not confirmed.',
    provider_failed_server_error_verify_refund:
      'Provider reported a server error. Check the refund evidence.',
    reference_not_found: 'Reference not found. Waiting for another lookup.',
    not_found_review: 'No receipt after repeated checks. Confirm the provider account.',
    archive_not_found: 'Older order: no receipt found.',
    archive_inconclusive: 'Older order: no final answer.',
    archive_failure_reconcile: 'Older failure. Check past refunds before taking action.',
    provider_processing: 'The provider is processing this order.',
    provider_uncertain: 'Failed status with an unclear provider message.',
    mixed_failure: 'The failed status conflicts with the message. Confirm delivery with the supplier.',
    confirm_terminal_failure: 'Waiting for a second matching failure receipt.',
    verified_terminal_failure: 'Failure confirmed. Wallet credited.',
    provider_reversal: 'Supplier reversal confirmed.',
    verified_receipt: 'Delivery confirmed.',
    verification_only: 'Receipt matched in Monitor mode.',
    verify_delivery_details: 'Delivery reported. The local order still needs confirmation.',
    check_credentials: 'Check access to the provider account.',
    credit_needs_reconciliation: 'Check the linked wallet credit before taking action.',
    credit_already_recorded: 'A credit is already recorded.',
    check_debit: 'Check the original debit and any inline refund.',
    failed_order_failure_signal: 'Failed checkout. Check whether the wallet was already credited.',
    duplicate: 'The message mentions a duplicate order.',
    processing: 'The message mentions ongoing processing.',
    timeout: 'The message mentions a timeout or network issue.',
    uncertain: 'The message does not confirm a final result.',
    cost_conflict: 'The receipt price differs from the recorded supplier cost.',
    cost_absent: 'The provider did not return a valid price.',
    other_evidence: 'The receipt contains extra or conflicting evidence.',
    network_conflict: 'The network does not match.',
    phone_conflict: 'The phone number does not match.',
    product_conflict: 'The product does not match.',
    reference_conflict: 'The receipt contains another reference.',
    failure_text_unconfirmed: 'The accompanying message does not confirm a final failure.',
    order_details: 'The saved network or recipient is incomplete.',
    receipt_not_terminal: 'The receipt does not prove final failure.',
    order_proof_incomplete: 'The sale, original debit or route could not be verified.',
    purchase_log_conflict: 'Check the original purchase attempt and any fallback supplier.',
    fresh_history_requested: 'A new receipt check was queued.',
    historical_lookup: 'Checking an older purchase.',
    history_only: 'History check only.',
    order_binding_changed: 'The original order has changed.',
    verify_original_debit: 'Reconcile the original wallet deduction.',
    conflicting_history: 'Conflicting provider results. Check delivery before taking action.',
    debit_amount_not_verified: 'The original wallet deduction does not match.',
    checks_exhausted: 'No final answer after the scheduled checks.',
    queued: 'Waiting for the worker.',
    no_eligible_history_check: 'No supported history lookup for this order.',
    specialist_verification: 'Check the delivery record in the service dashboard.',
  };
  const meaning = (k) =>
    plain[k] || (/^legacy_proof_/.test(k) ? 'First failure receipt recorded.' : clean(k));
  function result(x) {
    const r = x.reason || '',
      due = x.due && ['waiting', 'pending', 'checking'].includes(x.verification);
    if (x.hold) return ['Paused', 'wait', x.hold];
    if (x.late_success)
      return ['Delivery after refund', 'danger', 'Reconcile the credit and delivery. Do not charge again.'];
    if (x.state === 'refunded' || x.verification === 'refunded')
      return [
        'Refunded',
        'ok',
        x.refund_value ? 'Wallet credited ' + money(x.refund_value) + '.' : 'Refund recorded.',
      ];
    if (x.state === 'success' && !x.attention) return ['Delivered', 'ok', 'Order complete.'];
    if (x.issue === 'linked_credit')
      return ['Credit found', 'ok', 'The wallet credit matches the deduction. Do not refund again.'];
    if (r === 'confirm_terminal_failure')
      return ['Confirming failure', 'wait', 'Refund held until a second matching check.'];
    if (['provider_uncertain', 'mixed_failure'].includes(r))
      return [
        'Conflicting reply',
        'wait',
        'The status says failed. ' +
          (plain[x.guard] || 'The message suggests a timeout, duplicate or processing.') +
          ' Refund held.',
      ];
    if (['reference_not_found', 'not_found_review', 'archive_not_found'].includes(r))
      return [
        'No receipt',
        'wait',
        due
          ? 'No proof of delivery or failure. The worker will check again.'
          : 'No proof of failure. Check the original provider account before refunding.',
      ];
    if (
      r.startsWith('provider_failed_') ||
      [
        'legacy_order_needs_reconciliation',
        'purchase_log_conflict',
        'debit_amount_not_verified',
        'archive_failure_reconcile',
      ].includes(r)
    )
      return [
        'Provider failed',
        'danger',
        'Refund held. ' +
          (plain[x.guard] ||
            (plain[r] && !r.startsWith('provider_failed_') && plain[r]) ||
            'Check the receipt and linked debit before issuing a credit.'),
      ];
    if (r === 'provider_processing' && due)
      return ['Processing', 'wait', 'The provider has not finished. No action needed.'];
    if (r === 'check_credentials' || r === 'credentials_unavailable')
      return ['Access issue', 'danger', meaning('check_credentials')];
    if (x.verification === 'matched') return ['Check delivery', 'wait', meaning(r)];
    return [
      x.state === 'failed'
        ? 'Failed locally'
        : x.attention || x.verification === 'review'
          ? 'Needs review'
          : due
            ? 'Checking'
            : 'Open',
      x.attention ? 'danger' : 'wait',
      explain(x),
    ];
  }
  function record(x) {
    const d = el('details'),
      s = el('summary'),
      body = box('d-item'),
      [label, tone, note] = result(x);
    d.className = 'order07 ' + tone;
    const name = gates[x.gateway || x.provider] || x.provider || 'Provider unknown';
    const head = box('head07', strong(clean(x.kind)), strong(x.amount == null ? '—' : money(x.amount)));
    s.append(
      head,
      box('head07', sm((names[x.source] || clean(x.source)) + ' · ' + name), el('span', label, 'badge07')),
      box('ref07', el('span', x.ref, 'd-id'), sm(date(x.created))),
    );
    if (tone !== 'ok' || x.issue || x.refund_value) s.append(el('div', note, 'note07'));
    if (!x.hold && x.due && ['waiting', 'pending'].includes(x.verification))
      s.append(sm('Next check: ' + date(x.due) + ' WAT'));
    const field = (key, value) => box('field07', sm(key), strong(value));
    body.append(
      field('Account', `${x.uid}${x.suffix ? ' · …' + x.suffix : ''}`),
      field('Local order', clean(x.raw_state || x.state)),
      field('Last check', x.checked ? date(x.checked) + ' WAT' : 'No check recorded'),
    );
    if (x.http) body.append(field('History response', 'HTTP ' + x.http));
    if (x.debit != null || x.credit_count != null) {
      body.append(
        field('Recorded debit', x.debit != null ? money(x.debit) : 'Not verified'),
        field(
          'Linked credits',
          x.credit_count ? String(x.credit_count) + ' found · check wallet history' : 'None found',
        ),
      );
    }
    if (x.upstream) body.append(field('Provider ID', x.upstream === x.ref ? 'Same as order ID' : x.upstream));
    if (x.route_history?.length)
      body.append(field('Purchase route', x.route_history.map((k) => gates[k] || k).join(' → ')));
    if (x.misses) body.append(field('Missing replies', String(x.misses)));
    if (x.watch_due) body.append(field('Refund follow-up', date(x.watch_due) + ' WAT'));
    if (x.check_id) {
      const timeline = box('d-stack');
      const loadEvents = btn('View timeline', async () => {
        loadEvents.disabled = true;
        try {
          const r = await fetch('/api/admin/transaction-centre/timeline/' + encodeURIComponent(x.check_id), {
            cache: 'no-store',
          });
          const v = await r.json();
          if (!v.success) throw Error();
          timeline.replaceChildren(
            ...v.attempts.map((t) => sm(`${date(t.started)} · ${t.provider} · ${clean(t.outcome)}`)),
            sm(
              date(v.created) +
                ' · Tracking started · ' +
                (v.lifetime ?? v.events.length) +
                ' recorded checks',
            ),
            ...v.events
              .reverse()
              .map((t) =>
                sm(
                  `${date(t.created)} · ${clean(t.event)} · ${meaning(t.reason)}${t.http ? ' · HTTP ' + t.http : ''}`,
                ),
              ),
          );
          loadEvents.hidden = true;
        } catch {
          timeline.textContent = 'Timeline unavailable. Try again.';
        } finally {
          loadEvents.disabled = false;
        }
      });
      body.append(loadEvents, timeline);
    }
    const cmds = box('d-line');
    if (x.check_id && ['VTU 2', 'VTU 3', '247 PIN'].includes(x.gateway)) {
      const note = box('d-stack');
      const preview = btn('Inspect receipt', async () => {
        preview.disabled = true;
        note.replaceChildren(sm('Looking up the original reference…'));
        try {
          const r = await fetch('/api/admin/transaction-centre/inspect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-IA-Batch': '1' },
            body: JSON.stringify({ id: x.check_id }),
          });
          const v = await r.json();
          if (!v.success) throw Error(v.msg || 'Unavailable');
          const t = v.receipt,
            l = v.ledger;
          note.replaceChildren(
            strong(
              t.http === 404
                ? 'No receipt found'
                : t.reference === 'mismatch'
                  ? 'Wrong reference'
                  : t.order === 'failed'
                    ? 'Provider status: failed'
                    : 'Provider status: ' + clean(t.order),
            ),
            sm('Preview only · no settlement'),
            sm(
              `HTTP ${t.http || '—'} · Reference ${t.reference} · Envelope ${t.envelope} · Order ${t.order}`,
            ),
            sm(t.caution ? 'Conflicting reply: ' + meaning(t.caution) : meaning(t.decision)),
            sm(t.lookup ? 'Lookup: ' + t.lookup : 'History only'),
          );
          if (l)
            note.append(
              sm(
                `Linked API ledger: ${l.debits} debits · ${l.credits} credits · ${l.credits === 1 && l.debits === 1 && l.consistent ? 'Credit matches charged amount' : 'Verify wallet history before taking action'}`,
              ),
            );
        } catch (e) {
          note.replaceChildren(sm(e.message));
        } finally {
          preview.disabled = false;
        }
      });
      cmds.append(preview);
      body.prepend(note);
    }
    if (
      !['failed', 'success', 'refunded'].includes(x.state) &&
      ['review', 'matched', 'pending', 'waiting'].includes(x.verification) &&
      gates[x.gateway]
    )
      cmds.append(
        btn(config?.settle ? 'Verify & apply' : 'Verify now', () =>
          ask(
            { action: 'verify', id: x.check_id },
            'Verify this order?',
            config?.settle
              ? 'Checks the original provider and applies your active settlement rules, including eligible refunds. No new purchase.'
              : 'Monitor only: records the result without changing wallets or completing the order.',
          ),
        ),
      );
    if (x.origin === 'batch' && ['review', 'matched', 'pending'].includes(x.verification)) {
      for (const [key, label] of [
        ['delivered', 'Confirm delivery'],
        ['refunded', 'Refund'],
      ]) {
        if (key === 'refunded' && (x.blocked || x.seen_success || x.verification === 'matched')) continue;
        cmds.append(
          btn(
            label,
            () =>
              ask(
                { action: key, id: x.check_id },
                label + '?',
                `${x.upstream} · …${x.suffix} · ${money(x.amount)}\nOnly after independent provider confirmation and at least 10 minutes. Enter the provider reference and evidence.`,
                true,
              ),
            key === 'refunded' ? 'd-danger' : '',
          ),
        );
      }
    }
    if (x.issue === 'encrypted_delivery_ready')
      cmds.append(
        btn('Restore saved PINs', () =>
          ask(
            { action: 'restore', ref: x.ref },
            'Restore existing vouchers?',
            x.ref +
              ' · Restore previously verified encrypted cards to secure storage. No new payment or provider purchase.',
          ),
        ),
      );
    if (x.attention) {
      const a = el('a', x.source === 'gift' ? 'Giveaway manager →' : 'Transaction records →');
      a.href = x.source === 'gift' ? '/admin/giveaways' : '/admin/transactions';
      cmds.append(a);
    }
    body.prepend(cmds);
    d.append(s, body);
    return d;
  }
  function job(x) {
    const d = el('details'),
      s = el('summary'),
      body = box('d-item');
    s.append(
      box(
        'd-line',
        strong(x.product + ' · ' + x.channel.toUpperCase()),
        pill(`${x.delivered}/${x.total} delivered`, x.delivered !== x.total),
      ),
      sm(`${x.request_id} · ${x.uid} · ${date(x.created)}`),
      sm(
        `${x.scheduled} ${mode === 'bulk' ? 'queued' : 'scheduled'} · ${x.pending} checking · ${x.skipped} skipped · ${x.refunded} refunded · ${x.cancelled_items} cancelled`,
      ),
    );
    if (mode === 'schedule') s.append(strong(`${x.repeat} · ${x.runs} run(s) · Next: ${date(x.next_run)}`));
    d.append(s, body);
    d.ontoggle = async () => {
      if (!d.open) return;
      body.textContent = 'Loading deliveries…';
      try {
        const r = await fetch('/api/admin/transaction-centre/items/' + encodeURIComponent(x.id), {
          cache: 'no-store',
        });
        const v = await r.json();
        if (!v.success) throw Error();
        body.replaceChildren(
          strong(x.id),
          sm('Charged before refunds: ' + money(v.rows.reduce((a, i) => a + Number(i.charged), 0))),
        );
        const list = box('d-list');
        for (const i of v.rows)
          list.append(
            box(
              'd-item',
              box(
                'd-line',
                strong('…' + i.suffix + ' · ' + money(i.unit)),
                pill(i.state, i.state !== 'delivered'),
              ),
              sm(
                `${mode === 'schedule' ? 'Run ' + i.run + ' · ' : ''}${date(i.due)} WAT · ${clean(i.reason || i.state)}`,
              ),
              sm(`${i.ref} · ${i.provider || 'Not sent'} · ${i.upstream || '—'}`),
            ),
          );
        body.append(list);
      } catch {
        body.textContent = 'Could not load this order. Close and reopen to retry.';
      }
    };
    return d;
  }
  async function load(reset = false) {
    const n = ++seq;
    try {
      const a = await api();
      if (n !== seq) return;
      const c = a.config;
      if (hub) {
        const good = a.release === '07';
        $('version').textContent = good
          ? 'Settlement 07 · Connected'
          : 'Version mismatch · Deploy the complete update before enabling settlement.';
        $('control').disabled = !good;
        if (!good) throw Error('This server is not running Settlement 07.');
        const tasks = {
          'power-web': 'Website electricity',
          'power-api': 'API electricity',
          'gift-air': 'Giveaway airtime',
          'gift-expiry': 'Giveaway expiry',
          smm: 'Social orders',
        };
        $('adapters').replaceChildren(
          ...Object.entries(tasks).map(([key, name]) => {
            const j = c.cooldown?.['task:' + key];
            return sm(
              name +
                ' · ' +
                (j?.lease
                  ? 'Running'
                  : j?.finished
                    ? (j.ok ? 'Last run ' : 'Check job ') + date(j.finished)
                    : 'No run reported'),
            );
          }),
        );
      }
      snapshot = a.rows;
      if (hub)
        for (const x of snapshot) {
          if (!['waiting', 'pending', 'checking'].includes(x.verification)) continue;
          if (!c.verify) x.hold = 'History checks are off.';
          else if (
            !c.sources.includes(x.source) ||
            !c.gateways.includes(x.gateway) ||
            !c.engine_services.includes(x.kind === 'tv' ? 'cable' : x.kind)
          )
            x.hold = 'Outside the selected automation scope.';
          else if (!c.heartbeat || Date.now() - Date.parse(c.heartbeat) > 100000)
            x.hold = 'Worker not reporting. Do not resend.';
        }
      const live = c.heartbeat && Date.now() - Date.parse(c.heartbeat) < 100000,
        on = mode === 'bulk' ? c.enabled : c.scheduler;
      $('pulse').textContent =
        (live ? 'Online' : 'No recent heartbeat') +
        ' · ' +
        (hub
          ? c.verify
            ? c.settle
              ? c.engine_services?.includes('betting') &&
                c.direct &&
                c.terminalFast &&
                c.terminal247 &&
                c.refunds &&
                c.retail_refunds
                ? 'Automatic'
                : 'Custom automation'
              : 'Monitor only'
            : 'Verification off'
          : on
            ? 'Live'
            : 'Paused');
      $('beat').textContent = 'Last heartbeat: ' + date(c.heartbeat) + ' WAT';
      if (hub) {
        const m = a.metrics;
        if ($('reviewDesk')) {
          $('reviewDesk').hidden = $('status').value !== 'attention';
          $('groups').replaceChildren(
            ...(a.breakdown || []).map((g) => {
              const row = box(
                'd-line',
                sm(`${gates[g.via] || g.via} · ${clean(g.kind)} · ${meaning(g.note)}`),
                strong(String(g.n)),
              );
              row.style.cssText = 'padding:9px 0;border-top:1px solid #dce9e6;overflow-wrap:anywhere';
              return row;
            }),
          );
          $('sweep').disabled = !c.verify;
        }

        if (!c.verify) $('version').textContent = 'Settlement 07 · Connected · History checks paused';
        if (
          !live ||
          (c.verify && (!c.engine_scan_ok || Date.now() - Date.parse(c.engine_scan_ok) > 120000))
        ) {
          $('version').textContent = !live
            ? 'Settlement 07 · Worker heartbeat missing'
            : 'Settlement 07 · No recent full scan';
        }
        if (c.verify) $('beat').textContent += ' · Last full scan: ' + date(c.engine_scan_ok) + ' WAT';
        metrics([
          ['Unsettled', m.work ?? 0, null, 'work'],
          ['Successful', m.success, null, 'success'],
          ['Open locally', Number(m.pending || 0) + Number(m.processing || 0), null, 'outstanding'],
          ['Failed locally', m.failed, null, 'failed'],
          ['Refunded', m.refunded, null, 'refunded'],
          ['Needs review', m.attention, null, 'attention'],
        ]);
        $('receiptFilters').replaceChildren(
          ...['receiptfailed', 'mixed', 'unavailable'].map((k, i) => {
            const active = $('status').value === k;
            const b = btn('', () => {
              $('status').value = active ? 'work' : k;
              go();
            });
            b.setAttribute('aria-pressed', String(active));
            b.append(strong(String(m[k] || 0)), el('span', ['Failed', 'Conflicting', 'Not found'][i]));
            return b;
          }),
        );
        $('outcomes').replaceChildren(
          btn(`${m.total} total orders`, () => {
            $('status').value = '';
            go();
          }),
          btn(`${m.recovered || 0} recovered`, () => {
            $('status').value = 'recovered';
            go();
          }),
          btn(`${m.automatic || 0} automatic refunds · ${money(m.credits)}`, () => {
            $('status').value = 'automatic';
            go();
          }),
        );
        $('caption').textContent = statuses[$('status').value] || 'Transactions';
        if (a.serviceLabels && !$('services').dataset.built) {
          $('services').replaceChildren();
          checkboxes('services', a.serviceLabels);
          $('services').dataset.built = 'yes';
        }
        $('providers').replaceChildren(
          ...[
            ['VTU.ng', 'VTU 1'],
            ['247API', 'VTU 2', '247 PIN'],
            ['2FAST', 'VTU 3'],
          ].map(([name, ...ids]) => {
            const group = box('d-item', strong(name));
            for (const id of ids) {
              const h = a.health.find((x) => x.provider === id),
                k = a.credentials?.find((x) => x.id === id);
              const configured = k ? k.configured : a.ready.includes(id);
              const label = k?.shared
                ? 'Shared 247API key'
                : k?.note || (configured ? 'Configured' : 'Not configured');
              group.append(
                box(
                  'd-line',
                  sm(id === '247 PIN' ? 'Recharge PINs' : id === 'VTU 2' ? 'Airtime & data' : id),
                  pill(label, !configured),
                ),
                sm(`${h?.open || 0} open · ${h?.review || 0} review · ${h?.missing || 0} not found`),
                sm(
                  `Last check ${date(h?.checked)} · ${meaning(h?.last_reason)}${k?.source ? ' · ' + k.source : ''}`,
                ),
              );
            }
            return group;
          }),
        );
        $('failures').textContent = `${a.failedNotices} exhausted dispatch notices.`;
        $('events').replaceChildren(
          ...a.logbook.map((x) =>
            box(
              'd-item',
              strong(plain[x.detail] || clean(x.event)),
              sm(`${x.ref} · ${date(x.created)} WAT · ${x.actor}`),
              sm(plain[x.detail] ? 'Worker result: ' + clean(x.event) : meaning(x.detail)),
            ),
          ),
        );
        if (!config || reset || pane !== 'settings') {
          config = c;
          for (const [id, allowed] of [
            ['flags', keys.filter((k) => c[k])],
            ['sources', c.sources],
            ['services', c.engine_services || []],
            ['gates', c.gateways],
          ])
            for (const f of $(id).querySelectorAll('input')) f.checked = allowed.includes(f.value);
          $('simpleMode').value =
            c.engine_services?.includes('betting') && c.direct && keys.every((k) => !!c[k])
              ? 'automatic'
              : c.verify && !c.settle
                ? 'monitor'
                : 'custom';
          describeMode();
          $('missingChecks').value = c.missing_checks ?? 5;
          $('missingMinutes').value = c.missing_minutes ?? 15;
          $('pace').value = c.pace;
          $('delays').value = c.delays.join(', ');
        }
      } else {
        config = c;
        const t = a.totals;
        metrics([
          ['Orders', t.orders],
          ['Delivered', t.delivered],
          [mode === 'bulk' ? 'Queued' : 'Upcoming', t.waiting],
          ['Checking', t.checking],
          ['Skipped', t.skipped],
          ['Refunded', t.refunded],
        ]);
        $('control').textContent = (on ? 'Pause ' : 'Enable ') + names[mode];
        $('caption').textContent =
          mode === 'schedule' ? 'Next delivery: ' + date(t.next) : 'Purchase history';
        $('control').onclick = () =>
          ask(
            { action: 'switch', feature: mode, on: !on, revision: c.revision },
            $('control').textContent + '?',
            on
              ? 'New orders and unsent items pause. Started payments continue. Deliveries more than 15 minutes late will be skipped on resume.'
              : 'This enables real wallet charges for this feature only. Airtime follows your regular checkout routes. Existing due items can run immediately.',
          );
      }
      $('rows').replaceChildren(...snapshot.map(hub ? record : job));
      if (!snapshot.length)
        $('rows').append(
          el(
            'p',
            hub && $('status').value === 'work'
              ? 'No unsettled orders match this period and search.'
              : 'No matching records.',
            'd-note',
          ),
        );
      $('pages').replaceChildren();
      if (page) $('pages').append(btn('Previous', () => go(page - 1)));
      $('pages').append(sm('Page ' + (page + 1)));
      if (a.more) $('pages').append(btn('Next', () => go(page + 1)));
    } catch (e) {
      if (n !== seq) return;
      $('pulse').textContent = 'Status unavailable';
      $('beat').textContent = 'Last refresh failed. Displayed rows may be stale.';
      news(
        'Cannot refresh transactions. Check your admin session and the server log. No purchase was submitted.',
        true,
      );
    }
  }
  function describeMode() {
    const mode = $('simpleMode').value;
    $('modeNote').textContent =
      mode === 'automatic'
        ? 'Confirm successful payments, refund eligible failed orders once and keep checking pending orders. Applies to selected services, sources and providers, including existing orders.'
        : mode === 'monitor'
          ? 'Check provider history without changing orders or crediting wallets. Existing checkout and specialist services continue.'
          : 'Choose rules in Advanced settings.';
  }
  if (hub) {
    $('simpleMode').onchange = () => {
      const m = $('simpleMode').value;
      if (m !== 'custom')
        for (const input of $('flags').querySelectorAll('input'))
          input.checked = m === 'automatic' || input.value === 'verify';
      if (m === 'automatic')
        for (const f of $('services').querySelectorAll('input'))
          if (['betting', 'cable', 'data', 'airtime'].includes(f.value)) f.checked = true;
      $('advanced').open = m === 'custom';
      describeMode();
    };
    $('flags').onchange = () => {
      $('simpleMode').value = 'custom';
      describeMode();
    };
    for (const [id, map] of [
      ['source', names],
      ['status', statuses],
    ])
      for (const [k, v] of Object.entries(map)) $(id).add(new Option(v, k));
    $('status').value = 'work';
    for (const id of ['source', 'status', 'days']) $(id).onchange = () => go();
    for (const b of $('tabs').children) b.onclick = () => show(b.dataset.pane);
    $('control').onclick = () => show(pane === 'settings' ? 'orders' : 'settings');
    checkboxes('flags', flags);
    checkboxes('services', {
      airtime: 'Airtime',
      data: 'Data',
      cable: 'API cable TV',
      epin: 'PIN checks',
      epins: 'API PIN checks',
      exampin: 'Restore verified exam PIN storage',
    });
    checkboxes('sources', names);
    checkboxes('gates', gates);
    $('rules').onsubmit = (e) => {
      e.preventDefault();
      if (!config) return;
      const b = {
        action: 'settings',
        revision: config.revision,
        sources: selected('sources'),
        services: selected('services'),
        missing_checks: Number($('missingChecks').value),
        missing_minutes: Number($('missingMinutes').value),
        gateways: selected('gates'),
        pace: Number($('pace').value),
        delays: $('delays').value.split(',').map(Number),
      };
      for (const k of keys) b[k] = selected('flags').includes(k);
      b.direct = $('simpleMode').value === 'automatic';
      if ($('simpleMode').value !== 'custom') {
        const auto = $('simpleMode').value === 'automatic';
        ask(
          b,
          auto ? 'Enable automatic settlement?' : 'Use monitor mode?',
          (auto
            ? 'This can credit real wallets for verified failures and reversals, including eligible queued orders.'
            : 'Central wallet credits and automatic completion will be disabled.') +
            '\n' +
            b.services.join(', ') +
            ' · ' +
            b.sources.map((k) => names[k]).join(', ') +
            '\n' +
            b.gateways.map((k) => gates[k]).join(', '),
        );
        return;
      }
      ask(
        b,
        'Apply verification settings?',
        keys.map((k) => flags[k] + ': ' + (b[k] ? 'ON' : 'OFF')).join('\n') +
          '\n' +
          'Services: ' +
          b.services.join(', ') +
          ' · Escalate after ' +
          b.missing_checks +
          ' checks and ' +
          b.missing_minutes +
          ' min\n' +
          b.sources.map((k) => names[k]).join(', ') +
          '\n' +
          b.gateways.map((k) => gates[k]).join(', ') +
          '\nSpacing: ' +
          b.pace +
          's · Retry intervals: ' +
          b.delays.join(', '),
      );
    };
    $('all').onclick = () =>
      ask(
        { action: 'all' },
        'Recheck provider history?',
        'Queue up to 500 unresolved checks across enabled sources and providers, regardless of filters. Current settlement rules apply. No purchase is repeated.',
      );
    if ($('sweep')) $('sweep').onclick = () => $('all').click();
    $('retry').onclick = () => act({ action: 'retry_notices' });
    $('hooks').onclick = () =>
      ask(
        { action: 'retry_hooks' },
        'Retry failed webhooks?',
        'Retry up to 100 exhausted dispatch events. Receivers should deduplicate by event ID.',
      );
  }
  $('refresh').onclick = () => load(true);
  $('find').onsubmit = (e) => {
    e.preventDefault();
    go();
  };
  load(true);
  setInterval(() => {
    if (
      !busy &&
      !document.hidden &&
      !dialog.open &&
      pane !== 'settings' &&
      !document.querySelector('#rows details[open]')
    )
      load();
  }, 30000);
})();
