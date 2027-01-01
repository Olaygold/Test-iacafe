(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    endpoint = '/api/admin/transaction-centre';
  let data,
    view = 'open08',
    page = 0,
    q = '',
    busy = false,
    seq = 0,
    action;
  const money = (v) =>
    v == null ? '—' : Number(v).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' });
  const time = (v) =>
    v
      ? new Date(v).toLocaleString('en-GB', {
          timeZone: 'Africa/Lagos',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—';
  function node(tag, text, cls) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  const names = { 'VTU 1': 'VTU.ng', 'VTU 2': '247API', 'VTU 3': '2FAST', '247 PIN': '247API PIN' };
  const label = (s) =>
    String(s || 'Order')
      .replace(/_/g, ' ')
      .replace(/^./, (c) => c.toUpperCase());
  const note = (s) => {
    $('notice').textContent = s;
  };
  async function call(path, body) {
    const r = await fetch(
      endpoint + path,
      body
        ? {
            method: 'POST',
            headers: { 'X-IA-Batch': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : { cache: 'no-store' },
    );
    const a = await r.json().catch(() => null);
    if (!r.ok || !a?.success)
      throw Error(a?.msg || 'Could not read the server reply. Refresh before retrying.');
    return a;
  }
  function describe(x) {
    const reason = x.reason || '',
      v = x.verification,
      due = x.due && ['waiting', 'pending'].includes(v);
    if (x.late_success)
      return [
        'Late delivery',
        'Delivery reported after refund. Reconcile with the supplier. No second debit.',
        'alert08',
      ];
    if (v === 'refunded' || x.state === 'refunded')
      return [
        'Refunded',
        `${money(x.refund_value ?? x.amount)} credited · ${reason === 'customer_missing_refund' ? 'Provider could not find the order' : reason === 'provider_reversal' ? 'Provider reversal' : 'Confirmed failure'}`,
        'ok',
      ];
    if (v === 'delivered' || x.state === 'success')
      return ['Delivered', 'Provider confirmed delivery. No wallet change.', 'ok'];
    if (v === 'checking') return ['Checking', 'Reading provider history…'];
    if (v === 'waiting') return ['Queued', 'Waiting for a provider check.'];
    if (!x.check_id)
      return [
        'Untracked',
        ['epin', 'epins', 'exampin', 'electricity', 'smm'].includes(x.kind)
          ? 'Check the original service delivery record.'
          : x.origin === 'api' && !x.upstream
            ? 'Provider ID missing. Check the original order.'
            : 'Awaiting an eligible provider and purchase record.',
      ];
    if (reason === 'provider_processing')
      return [
        'Processing',
        due ? `Next check ${time(x.due)} WAT. No action needed.` : 'The supplier has not finished.',
      ];
    if (['reference_not_found', 'not_found_review', 'archive_not_found'].includes(reason))
      return [
        'Not found',
        due
          ? 'No confirmed order-specific answer yet. Checking again.'
          : 'Check provider account and order ID. A generic 404 is not a missing-order receipt.',
        'alert08',
      ];
    if (reason === 'confirm_terminal_failure')
      return ['Confirming failure', 'Waiting for a second receipt under the previous policy.'];
    const text = {
      check_credentials: 'Provider rejected access. Check the account key.',
      credentials_unavailable: 'Provider key missing.',
      credit_needs_reconciliation: 'Check existing wallet credits before taking action.',
      credit_already_recorded: 'Wallet credit already recorded. Do not pay twice.',
      purchase_log_conflict: 'Check the purchase route. Another supplier may have processed it.',
      conflicting_history: 'The receipt conflicts with earlier evidence. Confirm delivery first.',
      debit_amount_not_verified: 'The recorded charge does not match the wallet deduction.',
      provider_uncertain: 'Failed status conflicts with a timeout, duplicate or processing message.',
      mixed_failure: 'The supplier gave conflicting answers.',
      receipt_not_terminal: 'Failure is not final or the receipt is incomplete.',
      failure_text_unconfirmed: 'The failure message does not confirm a final result.',
      cost_conflict: 'Receipt and saved supplier prices differ.',
      archive_failure_reconcile: 'Older order. Reconcile past wallet credits first.',
      verify_delivery_details: 'Delivery reported. Order details could not be verified.',
      verification_only: 'Receipt matched while settlement was paused.',
      reference_mismatch: 'Provider returned another ID.',
      beneficiary_mismatch: 'Recipient differs from the order.',
      network_mismatch: 'Network differs from the order.',
      volume_mismatch: 'Data size differs from the order.',
      order_binding_changed: 'Order closed or provider details changed. Refresh the original order.',
      verify_unique_order_link: 'Could not link this reference to a single purchase.',
      order_proof_incomplete: 'Check the order, recipient and previous refund records.',
      receipt_unverified: 'Provider did not confirm the exact order and final status.',
      cost_absent: 'The receipt is missing the supplier amount.',
      amount_mismatch: 'Price differs from the order.',
    };
    return [
      due ? 'Retry scheduled' : 'Needs review',
      (text[reason] ||
        text[x.guard] ||
        (reason.startsWith('provider_failed')
          ? 'Failure reported. Refund not verified.'
          : 'No verified final result. Check the original provider record.')) +
        (due ? ' Next: ' + time(x.due) + ' WAT.' : ''),
      due ? '' : 'alert08',
    ];
  }
  function card(x) {
    const d = node('details'),
      s = node('summary'),
      b = node('div', null, 'info'),
      [state, why, tone] = describe(x);
    d.dataset.id = x.origin + ':' + x.sid;
    s.append(
      node('strong', label(x.kind) + ' · ' + (names[x.gateway || x.provider] || x.provider || 'Unknown')),
      node('strong', money(x.refund_value ?? x.debit ?? x.amount)),
      node('small', { web: 'Website', api: 'API', gift: 'Giveaway' }[x.origin] || 'Service'),
      node('span', state, 'tag ' + (tone || '')),
      node('p', why, 'desc'),
    );
    s.children[2].textContent += ` · ${time(x.created)} · ${x.uid}`;
    const field = (k, t) => {
      const line = node('div', null, 'between');
      line.append(node('small', k), node('b', t));
      b.append(line);
    };
    field('Order ID', x.ref);
    if (x.upstream && x.upstream !== x.ref) field('Provider ID', x.upstream);
    if (x.suffix) field('Recipient', '•••• ' + x.suffix);
    if (x.debit != null) field('Deducted', money(x.debit));
    if (x.credit_count != null) field('Linked credits', String(x.credit_count));
    if (x.checked) field('Last checked', time(x.checked) + ' WAT');
    if (x.http) field('History reply', 'HTTP ' + x.http);
    if (
      view === 'open08' &&
      x.check_id &&
      ['waiting', 'pending', 'matched', 'review'].includes(x.verification) &&
      data.config.verify
    ) {
      const check = node('button', data.instant ? 'Check & settle now' : 'Check now', 'primary');
      check.onclick = () =>
        ask(
          { action: 'verify', id: x.check_id },
          'Check this order?',
          data.config.settle
            ? 'Look up this order once. Your live rules can complete it or credit the wallet. No purchase will be sent.'
            : 'Look up this order without changing the wallet.',
          'Check now',
        );
      b.append(check);
    }
    d.append(s, b);
    return d;
  }
  async function load() {
    const n = ++seq;
    try {
      const a = await call(
        '?' + new URLSearchParams({ page, q, feature: 'hub', days: 730, source: 'simple08', state: view }),
      );
      if (n !== seq) return;
      if (a.release !== '08') throw Error('Deploy Settlement 08 on every server and refresh.');
      data = a;
      const c = a.config;
      const live = c.heartbeat && Date.now() - Date.parse(c.heartbeat) < 100000,
        scanning = c.engine_scan_ok && Date.now() - Date.parse(c.engine_scan_ok) < 120000;
      $('mode').textContent = !live
        ? 'Worker offline'
        : !c.verify
          ? 'Checks off'
          : !scanning
            ? 'Waiting for scan'
            : a.instant
              ? 'Automatic settlement on'
              : c.settle
                ? 'Previous rules active'
                : 'Monitor only';
      $('mode').className = live && scanning && a.instant ? 'on' : '';
      $('detail').textContent = !live
        ? 'Check your server. Do not resend purchases.'
        : a.instant
          ? 'Success completes the order. Verified failures and missing orders return the deduction.'
          : 'Activate immediate refunds for eligible failed or missing orders.';
      $('toggle').textContent = a.instant ? 'Pause settlement' : 'Start check & settle';
      $('toggle').disabled = false;
      $('open').setAttribute('aria-pressed', String(view === 'open08'));
      $('done').setAttribute('aria-pressed', String(view === 'done08'));
      const expanded = new Set(
        Array.from(document.querySelectorAll('#rows details[open]'), (e) => e.dataset.id),
      );
      const cards = a.rows.map(card);
      cards.forEach((d) => {
        d.open = expanded.has(d.dataset.id);
      });
      $('rows').replaceChildren(
        ...(cards.length
          ? cards
          : [
              node(
                'div',
                q
                  ? 'No matching orders.'
                  : view === 'open08'
                    ? 'No unsettled orders in this period.'
                    : 'No automated results in this period.',
                'empty',
              ),
            ]),
      );
      $('page').textContent = 'Page ' + (page + 1);
      $('prev').disabled = !page;
      $('next').disabled = !a.more;
      $('stamp').textContent = 'Settlement 08 · Last scan ' + time(c.engine_scan_ok) + ' WAT · Last 2 years';
    } catch (e) {
      if (n === seq) {
        $('toggle').disabled = true;
        $('mode').textContent = 'Could not refresh';
        $('mode').className = '';
        note(e.message);
      }
    }
  }
  function ask(payload, title, terms, yes) {
    action = payload;
    $('title').textContent = title;
    $('terms').textContent = terms;
    $('yes').textContent = yes;
    $('confirm').showModal();
  }
  $('toggle').onclick = () =>
    data.instant
      ? ask(
          { action: 'observe', revision: data.config.revision },
          'Pause automatic settlement?',
          'History checks continue. The shared worker stops completing orders and issuing refunds, including scheduled orders. Checkout and specialist jobs are separate.',
          'Pause',
        )
      : ask(
          { action: 'instant', revision: data.config.revision, confirm: 'CREDIT_MISSING' },
          'Enable automatic refunds?',
          'For eligible website and API airtime and data orders from the last 30 days, including existing orders, refund the verified deduction on the first clear failure or explicit transaction-not-found reply. A missing order may still deliver later at your expense. Reconcile any manual refunds first. This also enables shared settlement for configured services.',
          'Enable & start',
        );
  $('cancel').onclick = () => $('confirm').close();
  $('yes').onclick = async () => {
    if (busy) return;
    busy = true;
    seq++;
    $('yes').disabled = true;
    try {
      const res = await call(action.action === 'verify' ? '/verify' : '', action);
      note(
        res.current
          ? res.ran
            ? describe({ check_id: action.id, ...res.current, verification: res.current.state })[1]
            : 'Not run. Check the provider cooldown, schedule or service settings.'
          : action.action === 'observe'
            ? 'Settlement paused.'
            : `Active. ${res.queued} existing checks queued. New orders are checked automatically.`,
      );
    } catch (e) {
      note(e.message);
    } finally {
      $('confirm').close();
      $('yes').disabled = false;
      busy = false;
      await load();
    }
  };
  function change(v) {
    view = v;
    page = 0;
    note('');
    load();
  }
  $('open').onclick = () => change('open08');
  $('done').onclick = () => change('done08');
  $('query').onkeydown = (e) => {
    if (e.key === 'Enter') $('submitSearch').click();
  };
  $('submitSearch').onclick = () => {
    q = $('query').value.trim();
    change(view);
  };
  $('query').onsearch = () => {
    if (!$('query').value) {
      q = '';
      change(view);
    }
  };
  $('prev').onclick = () => {
    if (page) page--;
    load();
  };
  $('next').onclick = () => {
    page++;
    load();
  };
  $('refresh').onclick = () => {
    note('');
    load();
  };
  load();
  setInterval(() => {
    if (!document.hidden && !busy && !$('confirm').open && !document.querySelector('#rows details[open]'))
      load();
  }, 20000);
})();
