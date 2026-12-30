/* IA Café • presentation only. No network, storage of form data or purchase requests. */
(() => {
  'use strict';
  const root = document.documentElement,
    space = root.dataset.space,
    key = root.dataset.ia || '',
    page = key.replace(/^(admin|public)-/, ''),
    $ = (s, c = document) => c.querySelector(s),
    all = (s, c = document) => Array.from(c.querySelectorAll(s));
  const make = (tag, cls = '', text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const icon = (name) => {
    const i = make('i', 'bi bi-' + name);
    i.ariaHidden = 'true';
    return i;
  };
  const link = (href, label, glyph) => {
    const a = make('a', 'ia-link');
    a.href = href;
    if (glyph) a.append(icon(glyph));
    a.append(make('span', '', label));
    return a;
  };
  const btn = (label, glyph, fn) => {
    const b = make('button', 'ia-icon');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.append(icon(glyph));
    b.addEventListener('click', fn);
    return b;
  };
  let host,
    asked = false;
  const tones = {
    info: ['info-circle', 'Notice'],
    warning: ['exclamation-triangle', 'Check details'],
    error: ['exclamation-circle', 'Attention'],
    success: ['check-circle', 'Confirmed'],
  };
  function notify(message, tone = 'info', heading) {
    if (!document.body) {
      addEventListener('DOMContentLoaded', () => notify(message, tone, heading), { once: true });
      return;
    }
    if (!host) {
      host = make('div', 'ia-notices');
      host.setAttribute('aria-live', 'polite');
      document.body.append(host);
    }
    tone =
      { ok: 'success', danger: 'error', failed: 'error', warn: 'warning', refunded: 'info' }[tone] || tone;
    if (!Object.hasOwn(tones, tone)) tone = 'info';
    const [g, title] = tones[tone] || tones.info,
      n = make('section', 'ia-alert ia-' + tone),
      copy = make('div');
    copy.append(make('strong', '', heading || title), make('div', '', String(message)));
    n.append(
      icon(g),
      copy,
      btn('Dismiss', 'x-lg', () => n.remove()),
    );
    host.append(n);
    if (host.children.length > 4) host.firstChild.remove();
    setTimeout(() => n.remove(), tone === 'error' ? 11000 : 7000);
  }
  function ask(text, initial, field = false) {
    if (asked) return Promise.resolve(field ? null : false);
    asked = true;
    return new Promise((resolve) => {
      const card = make('dialog', 'ia-dialog'),
        form = make('form'),
        h = make('h2', '', field ? 'Enter details' : 'Confirm action'),
        p = make('p', '', text),
        actions = make('div', 'ia-actions'),
        yes = make('button', 'ia-solid', field ? 'Continue' : 'Confirm'),
        no = make('button', 'ia-subtle', 'Cancel');
      h.id = 'ia-question';
      p.id = 'ia-instructions';
      card.setAttribute('aria-labelledby', h.id);
      card.setAttribute('aria-describedby', p.id);
      form.append(icon(field ? 'pencil-square' : 'question-circle'), h, p);
      let value;
      if (field) {
        value = make('input');
        value.setAttribute('aria-label', String(text));
        value.value = initial ?? '';
        value.autocomplete = 'off';
        if (/\bpin\b|otp|password/i.test(text)) {
          value.type = 'password';
          value.inputMode = 'numeric';
        }
        form.append(value);
      }
      const end = (v) => {
        if (!card.isConnected) return;
        card.close();
        card.remove();
        asked = false;
        resolve(v);
      };
      no.type = 'button';
      yes.type = 'submit';
      no.onclick = () => end(field ? null : false);
      card.oncancel = (ev) => {
        ev.preventDefault();
        no.click();
      };
      form.onsubmit = (ev) => {
        ev.preventDefault();
        end(field ? value.value : true);
      };
      actions.append(no, yes);
      form.append(actions);
      card.append(form);
      document.body.append(card);
      card.showModal();
      (value || no).focus();
    });
  }
  // Only present server status. No retries or changes to the order.
  function report(status, ref) {
    const complete = ['success', 'completed'].includes(status),
      failed = ['failed', 'refunded', 'rejected'].includes(status);
    const title = complete
      ? 'Purchase successful'
      : status === 'refunded'
        ? 'Refund reported'
        : failed
          ? 'Purchase unsuccessful'
          : 'Awaiting confirmation';
    const copy = complete
      ? 'View your transaction history for details.'
      : failed
        ? 'Check the order and wallet in your transaction history.'
        : 'No final status yet. Check your transaction history before paying again.';
    const msg = copy + (ref ? ' Reference: ' + ref : '');
    notify(msg, complete ? 'success' : failed ? 'error' : 'warning', title);
    const flow = $('.ia-flow');
    if (!flow) return;
    const summary = make('section', 'ia-outcome');
    summary.tabIndex = -1;
    summary.setAttribute('role', 'status');
    summary.append(
      make('strong', '', title),
      make('div', '', msg),
      link('/transactions', 'View history', 'clock-history'),
      btn('Dismiss result', 'x-lg', () => summary.remove()),
    );
    $('.ia-outcome')?.remove();
    flow.after(summary);
    summary.scrollIntoView({ block: 'center' });
  }
  window.CafeUI = {
    report,
    notify,
    confirm: (msg) => ask(msg),
    prompt: (msg, val) => ask(msg, val, true),
    alert: (msg) => notify(msg, /error|failed|invalid|cannot|could not|unable/i.test(msg) ? 'error' : 'info'),
  };
  const customer = [
    [
      'Wallet',
      [
        ['dashboard', 'Home', 'grid'],
        ['fund', 'Fund wallet', 'plus-circle'],
        ['transfer', 'Send money', 'arrow-up-right'],
        ['withdraw', 'Withdraw', 'bank'],
        ['transactions', 'Transactions', 'clock-history'],
      ],
    ],
    [
      'Services',
      [
        ['airtime', 'Airtime', 'phone'],
        ['data3', 'Budget data', 'wifi'],
        ['electricity', 'Electricity', 'lightning-charge'],
        ['tv', 'Cable TV', 'tv'],
        ['epins', 'Recharge PINs', 'sim'],
        ['exam', 'Exam PINs', 'mortarboard'],
        ['airtime-to-cash', 'Airtime to cash', 'arrow-left-right'],
        ['more', 'All services', 'grid-3x3-gap'],
        ['tickets', 'Tickets', 'ticket'],
        ['task', 'Tasks', 'check2-square'],
      ],
    ],
    [
      'Account',
      [
        ['profile', 'Profile', 'person'],
        ['refer', 'Referrals', 'people'],
        ['developer', 'API docs', 'code-slash'],
        ['support', 'Support', 'headset'],
        ['logout', 'Sign out', 'box-arrow-right'],
      ],
    ],
  ];
  const admin = [
    [
      'Workspace',
      [
        ['dashboard', 'Overview', 'grid'],
        ['analysis', 'Analytics', 'bar-chart'],
        ['user', 'Customers', 'people'],
        ['transactions', 'Transactions', 'arrow-left-right'],
        ['transactions/pending', 'Pending orders', 'clock-history'],
      ],
    ],
    [
      'Money',
      [
        ['manual-funding', 'Wallet funding', 'wallet2'],
        ['josseyfey-refund', 'Josseyfey refunds', 'arrow-counterclockwise'],
        ['airtime-cash', 'Airtime to cash', 'phone'],
        ['ck-transactions', 'CK transactions', 'receipt'],
      ],
    ],
    [
      'Catalogue',
      [
        ['247api-plans', '247API plans', 'layers'],
        ['provider-sync', 'Provider sync', 'arrow-repeat'],
        ['data-plans', 'Data plans', 'wifi'],
        ['ck-plans', 'ClubKonnect', 'collection'],
        ['josseyfey-data', 'Josseyfey plans', 'sim'],
        ['pricing', 'Pricing rules', 'tags'],
        ['smm-pricing', 'Social pricing', 'chat-dots'],
      ],
    ],
    [
      'Engagement',
      [
        ['referrals', 'Referrals', 'people'],
        ['spin-chance', 'Spin chances', 'gift'],
        ['notifications', 'Announcements', 'megaphone'],
        ['push-notifications', 'Push notifications', 'bell'],
        ['emails', 'Email', 'envelope'],
        ['bot-manager', 'WhatsApp bot', 'whatsapp'],
      ],
    ],
    [
      'System',
      [
        ['api-keys', 'API keys', 'key'],
        ['sessions', 'Sessions', 'display'],
        ['maintenance', 'Maintenance', 'tools'],
        ['logout', 'Sign out', 'box-arrow-right'],
      ],
    ],
  ];
  const purchase = {
    airtime: 'Buy airtime',
    data: 'Buy data',
    data2: 'Data bundles',
    data3: 'Budget data',
    data4: 'Data plans',
    datack: 'Data bundles',
    tv: 'Cable TV',
    electricity: 'Electricity',
    exam: 'Exam PINs',
    epins: 'Recharge PINs',
    'airtime-to-cash': 'Airtime to cash',
    'airtime-cash': 'Airtime to cash',
    betting: 'Betting wallet',
    'social-boost': 'Social boost',
    withdraw: 'Withdraw',
    transfer: 'Send money',
    fund: 'Fund wallet',
    spin: 'Spin & win',
    'tickets-event': 'Event tickets',
  };
  function shell(panel) {
    const groups = panel ? admin : customer,
      sidebar = make('aside', 'ia-rail'),
      nav = make('nav'),
      prefix = panel ? '/admin/' : '/',
      brand = link(prefix + 'dashboard', 'IA Café'),
      bar = make('div', 'ia-bar'),
      veil = make('button', 'ia-veil');
    const mark = make('img');
    mark.src = '/studio/mark.svg';
    mark.alt = '';
    brand.prepend(mark);
    brand.className = 'ia-brand';
    if (panel) brand.append(make('small', '', 'Admin'));
    sidebar.id = 'ia-navigation';
    nav.setAttribute('aria-label', panel ? 'Administration' : 'Account');
    veil.type = 'button';
    veil.setAttribute('aria-label', 'Close navigation');
    let section = 'Account',
      title = purchase[page] || page.replace(/-/g, ' ');
    for (const [name, list] of groups) {
      nav.append(make('div', 'ia-group', name));
      for (const [route, label, g] of list) {
        const a = link(prefix + route, label, g);
        if (
          route === page ||
          (route.replace('/pending', '') === 'transactions' &&
            route.endsWith('pending') &&
            page === 'pending-transactions')
        ) {
          a.setAttribute('aria-current', 'page');
          section = name;
          title = label;
        }
        nav.append(a);
      }
    }
    const toggle = (open) => {
      root.classList.toggle('ia-open', open);
      menu.setAttribute('aria-expanded', String(open));
      if (open) close.focus();
      else menu.focus();
    };
    const close = btn('Close menu', 'x-lg', () => toggle(false)),
      menu = btn('Open navigation', 'list', () => toggle(true));
    menu.setAttribute('aria-controls', sidebar.id);
    menu.setAttribute('aria-expanded', 'false');
    veil.onclick = () => toggle(false);
    sidebar.append(brand, close, nav);
    document.body.prepend(sidebar, veil);
    document.addEventListener('keydown', (e) => {
      if (root.classList.contains('ia-open')) {
        if (e.key === 'Escape') toggle(false);
        if (e.key === 'Tab') {
          if (e.shiftKey && document.activeElement === brand) {
            e.preventDefault();
            nav.lastChild.focus();
          } else if (!e.shiftKey && document.activeElement === nav.lastChild) {
            e.preventDefault();
            brand.focus();
          }
        }
      }
    });
    const current = $('[aria-current]', nav);
    if (current && current.offsetTop > innerHeight - 140) nav.scrollTop = current.offsetTop - 160;
    if (panel) {
      const crumb = make('div', 'ia-breadcrumb');
      crumb.append(make('span', '', section), icon('chevron-right'), make('strong', '', title));
      bar.append(menu, crumb);
      const tools = make('div', 'ia-tools');
      const sync = () => {
        const theme = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
        root.dataset.mode = theme;
      };
      sync();
      new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
      const themeBtn = btn('Change appearance', 'circle-half', () => {
        let mode = root.dataset.mode === 'light' ? 'dark' : 'light';
        root.setAttribute('data-theme', mode);
        try {
          localStorage.setItem('ia-appearance', mode);
        } catch {}
      });
      const restore = () => {
        try {
          const t = localStorage.getItem('ia-appearance');
          if (['light', 'dark'].includes(t)) root.setAttribute('data-theme', t);
        } catch {}
      };
      restore();
      addEventListener('load', restore);
      tools.append(themeBtn, link('/admin/logout', 'Sign out', 'box-arrow-right'));
      bar.append(tools);
      sidebar.after(bar);
      const main = $('main,.container-fluid,.container');
      if (main) {
        main.classList.add('ia-work');
        const head = make('div', 'ia-page');
        head.append(make('h1', '', title));
        if (
          ['247api-plans', 'pricing', 'data-plans', 'provider-sync', 'ck-plans', 'josseyfey-data'].includes(
            page,
          )
        ) {
          const switcher = make('div', 'ia-cross');
          for (const [dest, label, ic] of [
            ['247api-plans', 'Plans', 'layers'],
            ['provider-sync', 'Provider sync', 'arrow-repeat'],
            ['pricing', 'Pricing', 'tags'],
          ])
            if (page !== dest) switcher.append(link(prefix + dest, label, ic));
          head.append(switcher);
        }
        main.prepend(head);
        if (page === '247api-plans') {
          for (const [id, title] of Object.entries({
            networkFilter: 'Network',
            providerFilter: 'Provider',
            typeFilter: 'Data type',
            activeFilter: 'Availability',
            overrideFilter: 'Price source',
            protectedFilter: 'Sync protection',
            fallbackFilter: 'Fallback',
            pageSize: 'Rows per page',
          }))
            document.getElementById(id)?.setAttribute('aria-label', title);
          const table = $('#plansTable');
          if (table) {
            const wrap = table.parentElement;
            wrap.classList.add('ia-plans');
            wrap.setAttribute('aria-label', 'Plan prices and availability');
            const rail = make('div', 'ia-pan');
            const pan = (dir) => wrap.scrollBy({ left: dir * wrap.clientWidth * 0.75, behavior: 'smooth' });
            rail.append(
              make('span', '', 'Scroll for prices and actions'),
              btn('Earlier columns', 'arrow-left', () => pan(-1)),
              btn('Later columns', 'arrow-right', () => pan(1)),
            );
            wrap.before(rail);
          }
        }
      }
    } else {
      const head = $('body > .header-bar');
      if (head) {
        const old = $('[data-bs-target="#userDrawer"]', head);
        if (old) {
          const profile = btn('Account details', 'person-circle', () => {
            if ($('#userDrawer')) old.click();
            else location.href = '/profile';
          });
          head.append(profile);
        }
        head.classList.add('ia-userbar');
        head.prepend(menu);
        if (!$('.header-center', head)) {
          head.insertBefore(
            make('strong', 'ia-bar-title', page === 'dashboard' ? 'Overview' : title),
            menu.nextSibling,
          );
        }
      } else {
        bar.append(menu, link('/dashboard', 'IA Café', 'grid'), link('/profile', 'Account', 'person'));
        sidebar.after(bar);
      }
      const mobile = make('nav', 'ia-dock');
      mobile.setAttribute('aria-label', 'Shortcuts');
      for (const [route, label, glyph] of [
        ['dashboard', 'Home', 'grid'],
        ['more', 'Services', 'grid-3x3-gap'],
        ['transactions', 'History', 'clock-history'],
        ['profile', 'Profile', 'person'],
      ]) {
        const a = link('/' + route, label, glyph);
        if (page === route) a.setAttribute('aria-current', 'page');
        mobile.append(a);
      }
      document.body.append(mobile);
    }
  }
  function service(main) {
    const label = purchase[page];
    main.classList.add('ia-checkout');
    const flow = make('div', 'ia-flow');
    flow.setAttribute('aria-label', 'Purchase progress');
    const stages = ['Details', 'Review', 'Result'].map((s, i) => {
      const el = make('span', '', s);
      el.prepend(make('b', '', i + 1));
      flow.append(el);
      return el;
    });
    let hero = $(':scope > :is(.page-hero,.cable-hero,.epin-hero,.tf-hero,.fund-hero,.casino-banner)', main);
    if (!hero) {
      hero = make('div', 'ia-hero');
      hero.append(make('h1', '', label));
      main.prepend(hero);
    }
    hero.classList.add('ia-hero');
    hero.after(flow);
    const visible = (e) =>
      e.getClientRects().length &&
      getComputedStyle(e).visibility !== 'hidden' &&
      (e.classList.contains('open') ||
        e.classList.contains('show') ||
        e.hasAttribute('open') ||
        e.getAttribute('aria-hidden') === 'false');
    let raf = 0;
    const update = () => {
      raf = 0;
      const modals = all(
        '.modal-overlay,.modalMask,.ia-overlay,.modal.show,dialog[open],.pin-overlay,.modal-backdrop-custom',
      ).filter(visible);
      let step = $('.ia-outcome') ? 2 : 0;
      for (const m of modals) {
        const id = m.id.toLowerCase();
        if (/success|result|receipt|fail/.test(id)) step = 2;
        else if (/confirm|pin|details|process|pay|question/.test(id)) step = 1;
      }
      stages.forEach((s, i) => {
        if (i === step) s.setAttribute('aria-current', 'step');
        else s.removeAttribute('aria-current');
      });
    };
    new MutationObserver(() => {
      if (!raf) raf = requestAnimationFrame(update);
    }).observe(document.body, {
      attributeFilter: ['aria-hidden', 'style', 'class', 'open'],
      subtree: true,
      childList: true,
    });
    update();
  }
  function decorate() {
    const main = $('main');
    if (space === 'panel' || (space === 'customer' && main && $('body > .header-bar'))) {
      root.classList.add('ia-shell');
      shell(space === 'panel');
    }
    if (main && space === 'customer' && purchase[page]) service(main);
    if (space === 'customer' && page === 'dashboard') {
      const wh = $('#walletHero');
      if (wh) {
        const art = make('img', 'ia-card-art');
        art.src = '/studio/wallet.svg';
        art.alt = '';
        wh.append(art);
      }
    }
    if (space === 'docs') {
      const side = $('#sidebarContainer');
      if (side) {
        const home = link('/dashboard', 'Dashboard', 'arrow-left');
        home.className = 'ia-doc-home';
        document.body.append(home);
      }
    }
    function decorateNode(n) {
      if (
        n.matches(
          '.modal-card,.modal-content,.modalMask>.modal,.modalMask>.box,.modalMask>.modalCard,.ia-overlay>.sheet,.ia-overlay>.proc-card',
        )
      ) {
        n.classList.add('ia-sheet');
        if (!n.closest('[role=dialog],dialog')) n.setAttribute('role', 'dialog');
        const h = $('h1,h2,h3,h4,h5,.modal-title,.title', n);
        if (h && h.textContent.trim()) n.setAttribute('aria-label', h.textContent.trim().slice(0, 90));
      }
      if (n.matches('.toast-notification,.toast-floating,.toast,.tf-toast,.rf-toast')) {
        n.classList.add('ia-notice');
        n.setAttribute('role', 'status');
      }
      if (n.matches('#processingModal,.modal-processing,.processing-modal')) {
        n.setAttribute('aria-live', 'polite');
        n.setAttribute('aria-busy', 'true');
      }
      if (
        n.matches('input,textarea,select') &&
        !n.labels?.length &&
        !n.hasAttribute('aria-label') &&
        !n.hasAttribute('aria-labelledby')
      ) {
        const name = n.title || n.placeholder || n.name || n.id;
        if (name)
          n.setAttribute('aria-label', name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '));
      }
      if (n.matches('.modal-overlay') && page === 'airtime') {
        const sync = () => {
          n.setAttribute(
            'aria-hidden',
            String(
              !(
                n.classList.contains('open') ||
                n.classList.contains('show') ||
                n.style.display === 'flex' ||
                n.style.display === 'block'
              ),
            ),
          );
        };
        sync();
        new MutationObserver(sync).observe(n, { attributeFilter: ['class', 'style'] });
      }
      if (
        n.matches('.js-edit-full,.js-delete,.js-toggle-active,.js-user-input,.js-api-input,.js-vtu-input')
      ) {
        const action = {
          'js-edit-full': 'Edit plan',
          'js-delete': 'Delete plan',
          'js-toggle-active': 'Active',
          'js-user-input': 'Customer price',
          'js-api-input': 'API price',
          'js-vtu-input': 'VTU price',
        };
        for (const [cls, txt] of Object.entries(action))
          if (n.classList.contains(cls)) {
            n.setAttribute('aria-label', txt + ' · plan ' + n.dataset.id);
            n.title = txt;
          }
      }
      if (n.matches('table') && n.parentElement && !n.closest('.ia-scroll')) {
        n.parentElement.classList.add('ia-scroll');
        n.parentElement.setAttribute('tabindex', '0');
      }
    }
    const sel =
      '.js-edit-full,.js-delete,.modal-overlay,table,input,textarea,select,.modal-card,.modal-content,.modalMask>.modal,.modalMask>.box,.modalMask>.modalCard,.ia-overlay>.sheet,.ia-overlay>.proc-card,.toast-notification,.toast-floating,.toast,.tf-toast,.rf-toast,#processingModal,.modal-processing,.processing-modal';
    all(sel).forEach(decorateNode);
    new MutationObserver((list) => {
      for (const mutation of list)
        for (const n of mutation.addedNodes)
          if (n.nodeType === 1) {
            if (n.matches(sel)) decorateNode(n);
            all(sel, n).forEach(decorateNode);
          }
    }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener(
      'invalid',
      (e) => {
        if (e.target.matches('input,select,textarea')) {
          e.target.setAttribute('aria-invalid', 'true');
          e.target.addEventListener('input', () => e.target.removeAttribute('aria-invalid'), { once: true });
        }
      },
      true,
    );
  }
  document.addEventListener('DOMContentLoaded', decorate, { once: true });
})();
