/* Shared DOM components. No HTML from request data. */
(() => {
  const make = (tag, cls = '', text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const btn = (label, click, kind = '') => {
    const b = make('button', 'a-btn ' + kind, label);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  };
  const link = (label, url, cls = 'a-link') => {
    const a = make('a', cls, label);
    a.href = url;
    return a;
  };
  const group = (cls, ...items) => {
    const e = make('div', cls);
    e.append(...items);
    return e;
  };
  const money = (n) =>
    n == null || n === '' || !Number.isFinite(Number(n))
      ? '—'
      : Number(n).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' });
  function summary(rows) {
    const list = make('div', 'a-summary');
    for (const [label, value, total] of rows) {
      if (value == null || value === '') continue;
      list.append(
        group('a-line' + (total ? ' a-total' : ''), make('span', '', label), make('strong', '', value)),
      );
    }
    return list;
  }
  function note(text, tone = 'info') {
    const el = make('div', 'a-alert', text);
    el.dataset.tone = tone;
    el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    return el;
  }
  let timer;
  function toast(text, tone = 'info') {
    clearTimeout(timer);
    document.querySelector('#atlasToast')?.remove();
    const t = note(text, tone);
    t.id = 'atlasToast';
    t.classList.add('a-toast');
    (Array.from(document.querySelectorAll('dialog[open]')).at(-1) || document.body).append(t);
    timer = setTimeout(() => t.remove(), 3500);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const target = document.activeElement;
      const a = make('textarea', 'a-input');
      a.value = text;
      a.readOnly = true;
      (target?.closest('dialog') || document.body).append(a);
      a.select();
      a.setSelectionRange(0, a.value.length);
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {}
      a.remove();
      target?.focus();
      if (!ok) {
        toast('Select the text and use Copy on your device.', 'warning');
        return false;
      }
    }
    toast('Copied to clipboard', 'success');
    return true;
  }
  let seq = 0;
  function dialog({
    title,
    description,
    content,
    action,
    cancel = 'Cancel',
    danger = false,
    submit,
    onClose,
  }) {
    const d = make('dialog', 'a-dialog'),
      heading = make('h2', '', title),
      body = make('div', 'a-stack'),
      foot = make('div', 'a-actions');
    heading.id = 'atlasTitle' + ++seq;
    d.setAttribute('aria-labelledby', heading.id);
    const close = () => {
      if (!busy && d.open) d.close();
    };
    let busy = false;
    const x = btn('×', close);
    x.className = 'a-icon';
    x.setAttribute('aria-label', 'Close dialog');
    const err = note('', 'error');
    if (description) body.append(make('p', 'a-muted', description));
    if (content) body.append(content);
    body.append(err);
    d.append(group('a-row', heading, x), body, foot);
    const cancelBtn = btn(cancel, close, 'line');
    foot.append(cancelBtn);
    const api = {
      el: d,
      body,
      foot,
      heading,
      close,
      error: (text) => {
        err.textContent = text;
        err.scrollIntoView({ block: 'nearest' });
      },
      async run(job, button) {
        if (busy) return;
        busy = true;
        err.textContent = '';
        d.setAttribute('aria-busy', 'true');
        const buttons = [...d.querySelectorAll('button:enabled')];
        buttons.forEach((b) => (b.disabled = true));
        button?.setAttribute('aria-busy', 'true');
        try {
          await job(api);
        } catch {
          api.error('Unable to confirm this request. Check history before trying again.');
        } finally {
          busy = false;
          d.removeAttribute('aria-busy');
          for (const b of buttons) b.disabled = false;
          button?.removeAttribute('aria-busy');
        }
      },
    };
    if (action) {
      const ok = btn(
        action,
        () => {
          for (const f of body.querySelectorAll('input,select,textarea')) if (!f.reportValidity()) return;
          api.run(submit, ok);
        },
        danger ? 'danger' : '',
      );
      foot.append(ok);
    }
    d.addEventListener('cancel', (e) => {
      if (busy) e.preventDefault();
    });
    d.onclose = () => {
      d.querySelectorAll('input').forEach((i) => (i.value = ''));
      d.replaceChildren();
      d.remove();
      onClose?.();
    };
    document.body.append(d);
    d.showModal();
    (body.querySelector('input:not(:disabled)') || cancelBtn).focus({ preventScroll: true });
    return api;
  }
  const confirm = (message, title = 'Review action') =>
    new Promise((resolve) =>
      dialog({
        title,
        description: message,
        action: 'Confirm',
        danger: /delete|revoke|cancel this|remove/i.test(message),
        submit: ({ el }) => {
          resolve(true);
          el.close();
        },
        onClose: () => resolve(false),
      }),
    );
  const result = (title, text, tone = 'info') =>
    dialog({
      title,
      content: group('a-stack', note(text, tone), link('View transaction history →', '/transactions')),
      cancel: 'Close',
    });
  function review(modal, network, name, phone, total) {
    modal.querySelector('.a-summary')?.remove();
    const h = modal.querySelector('#pinTitle');
    if (h) {
      h.textContent = 'Review & pay';
      h.after(
        summary([
          ['Bundle', network + ' · ' + name],
          ['Recipient', phone],
          ['Total debit', money(total), true],
        ]),
      );
    }
  }
  function payment(response, data) {
    const state = String(data?.status || '').toLowerCase();
    if (
      !response ||
      response.status === 202 ||
      response.status >= 500 ||
      ['processing', 'pending', 'duplicate'].includes(state)
    ) {
      result(
        'Check your payment',
        'Delivery has not been confirmed. Check history before trying again.',
        'warning',
      );
      return 'pending';
    }
    if (response.ok && data.success === true && state === 'success') {
      result('Purchase confirmed', 'Your data purchase was successful.', 'success');
      return 'success';
    }
    if (response.ok && state !== 'failed' && data.success !== false) {
      result('Check your payment', 'No final status yet. Check History before paying again.', 'warning');
      return 'pending';
    }
    result('Purchase not completed', data?.msg || 'Check the details and your payment history.', 'error');
    return 'failed';
  }
  function prompt(label, value = '') {
    return new Promise((resolve) => {
      const field = make('label', 'a-field', label),
        input = make('input');
      input.required = true;
      input.value = value || '';
      input.maxLength = 300;
      if (/reason|verification/i.test(label)) input.minLength = 6;
      field.append(input);
      dialog({
        title: 'Review change',
        content: field,
        action: 'Continue',
        submit: ({ el }) => {
          resolve(input.value.trim());
          el.close();
        },
        onClose: () => resolve(null),
      });
    });
  }
  window.Atlas = {
    prompt,
    review,
    payment,
    make,
    group,
    btn,
    link,
    summary,
    money,
    note,
    toast,
    copy,
    dialog,
    confirm,
    result,
  };
  // Adapt existing route-specific controls without changing their event contracts.
  document.addEventListener('DOMContentLoaded', () => {
    const main = document.querySelector('main,.desk,.baymain,[role=main]');
    if (main) {
      main.id ||= 'mainContent';
      main.tabIndex = -1;
      document.body.prepend(link('Skip to content', '#' + main.id, 'skip-content'));
    }
    const overlays =
      '.modal-overlay,.processing-overlay,.overlay[aria-hidden],.modal-mask,.modal-backdrop-custom,.modalMask,.bank-modal-overlay,.workspace #reasonModal,.workspace #modal';
    let previous = new WeakMap();
    const visible = new Set();
    function sync(el) {
      if (!el.matches(overlays)) return;
      const on = el.matches('.modalMask')
        ? el.classList.contains('show')
        : (el.getAttribute('aria-hidden') !== 'true' &&
            el.getClientRects().length &&
            getComputedStyle(el).visibility !== 'hidden' &&
            getComputedStyle(el).opacity !== '0') ||
          (el.matches('.show,.open,.active,[aria-hidden="false"]') && el.getClientRects().length);
      if (on && !visible.has(el)) {
        visible.add(el);
        previous.set(el, document.activeElement);
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute(
          'aria-label',
          el.querySelector('h2,h3,h4,h5,.modal-title,.modalHead b')?.textContent.trim() || 'Please wait',
        );
        el.tabIndex = -1;
        queueMicrotask(() => {
          if (!el.contains(document.activeElement))
            (el.querySelector('input:not([disabled],[type=hidden])') || el).focus({ preventScroll: true });
        });
      } else if (!on && visible.delete(el)) {
        el.removeAttribute('aria-modal');
        previous.get(el)?.focus({ preventScroll: true });
      }
    }
    document.addEventListener(
      'keydown',
      (e) => {
        const el = [...visible].at(-1);
        if (!el || document.querySelector('dialog[open],.modal.show')) return;
        if (e.key === 'Escape') {
          const b = el.querySelector(
            '[id^=cancel],.modal-close,[data-dismiss],.modal-btn.secondary,[data-close],#modalCancel',
          );
          if (b && !b.disabled) {
            e.stopImmediatePropagation();
            b.click();
          }
        }
        if (e.key !== 'Tab') return;
        const items = [
          ...el.querySelectorAll(
            'input:enabled,button:enabled,a[href],select:enabled,textarea:enabled,[tabindex="0"]',
          ),
        ].filter((x) => x.getClientRects().length);
        const first = items[0] || el,
          last = items.at(-1) || el;
        if (
          !items.includes(document.activeElement) ||
          (e.shiftKey && document.activeElement === first) ||
          (!e.shiftKey && document.activeElement === last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      },
      true,
    );
    const prepare = (root) => {
      for (const el of root.querySelectorAll('input:not([type=hidden]),select,textarea,button')) {
        if (
          el.getAttribute('aria-label') ||
          el.getAttribute('aria-labelledby') ||
          el.labels?.length ||
          (el.matches('button') && el.textContent.trim())
        )
          continue;
        const label =
          el.title ||
          el.placeholder ||
          el.name ||
          el.id ||
          el.querySelector('i')?.className ||
          el.querySelector('svg')?.getAttribute('class');
        if (label)
          el.setAttribute(
            'aria-label',
            label
              .replace(/([a-z])([A-Z])/g, '$1 $2')
              .replace(/\b(bi|lucide|btn)\b|[-_]/gi, ' ')
              .trim(),
          );
      }
      for (const el of root.querySelectorAll('.toast-notification,.toast,[id$=Status],.modal-error'))
        if (!el.hasAttribute('role'))
          el.setAttribute('role', el.matches('.modal-error') ? 'alert' : 'status');
      for (const el of root.querySelectorAll(
        '.tab-bar .tab,.notif-bell,.net-card,.disco-card,.meter-card,.denom-card,.network-card,.net-option,.type-chip',
      ))
        if (!el.matches('button,a,input,[tabindex]')) {
          el.tabIndex = 0;
          el.setAttribute('role', 'button');
          el.addEventListener('keydown', (e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              el.click();
            }
          });
        }
      for (const el of root.querySelectorAll('a[href]'))
        if (el.pathname === location.pathname && !el.hash && el.closest('nav,.sidebar,.frontbar'))
          el.setAttribute('aria-current', 'page');
    };
    prepare(document);
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') {
          sync(r.target);
          continue;
        }
        for (const el of r.addedNodes) if (el.nodeType === 1 && el.childElementCount) prepare(el);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'aria-hidden', 'style'],
    });
  });
})();
