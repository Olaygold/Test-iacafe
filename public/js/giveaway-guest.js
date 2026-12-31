(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const code = (new URLSearchParams(location.search).get('code') || '')
    .trim()
    .toLowerCase();
  const valid = (s) => /^[a-f0-9]{32}$/.test(s);
  const path = '/api/giveaways/guest/' + code;
  const target = encodeURIComponent(
    '/giveaways' + (valid(code) ? '?code=' + code : ''),
  );
  $('signup').href = '/register?returnUrl=' + target;
  $('signin').href = '/login?returnUrl=' + target;
  let gift,
    busy = false;
  function error(message) {
    $('notice').textContent = message;
    if (message) $('notice').scrollIntoView({ block: 'nearest' });
  }
  $('lookup').onsubmit = (e) => {
    e.preventDefault();
    let value = $('invite').value.trim();
    try {
      value = new URL(value).searchParams.get('code') || '';
    } catch {}
    value = value.toLowerCase();
    if (!valid(value)) return error('Check the link or code with the host.');
    location.assign('/giveaways?code=' + value);
  };
  async function api(body) {
    const r = await fetch(path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-IA-Gift': 'guest-3',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.success)
      throw Error(j.message || 'Cannot confirm the request. Refresh to check.');
    return j.data;
  }
  function state(title, text) {
    const el = document.createElement('strong'),
      info = document.createElement('p');
    el.textContent = title;
    info.textContent = text;
    $('status').replaceChildren(el, info);
  }
  let timer,
    polls = 0;
  async function refresh() {
    clearTimeout(timer);
    $('again').disabled = true;
    $('entry').hidden = true;
    error('');
    try {
      gift = await api();
      $('again').hidden = false;
      if (gift.membersOnly) {
        $('subtitle').textContent = 'This host chose members-only entry.';
        state(
          'Members only',
          'Sign in or create a free account to view this giveaway.',
        );
        $('status').append(
          Atlas.link('Sign in to enter', $('signin').href, 'clubsave'),
        );
        return;
      }
      if (gift.device && !gift.automatic)
        $('entryHelp').textContent =
          'No account or payment needed. One request per browser using a cookie. The host approves requests.';
      if (gift.automatic) {
        $('entryTitle').textContent = 'Claim a prize';
        $('submitRequest').textContent = 'Claim my prize';
        $('entryHelp').textContent =
          'First come, first served. Choose carefully: an eligible claim goes straight to the provider. No account or payment required. One claim per browser using a cookie.';
      }
      $('headline').textContent = gift.title.replace(/(\S{13})/gu, '$1\u200b');
      $('subtitle').textContent =
        gift.status +
        ' · Ends ' +
        new Date(gift.ends).toLocaleString('en-NG', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'Africa/Lagos',
        }) +
        ' WAT';
      if (gift.request) {
        const r = gift.request;
        if (
          [
            'Slot locked',
            'Retry scheduled',
            'Sending airtime',
            'Checking delivery',
            'Processing',
          ].includes(r.status) &&
          ++polls <= 25
        )
          timer = setTimeout(refresh, polls < 6 ? 4000 : 12000);
        const messages = {
          'Delivery not verified':
            'This earlier claim has no confirmed result saved. If you received the airtime, do not claim again.',
          'Check airtime received':
            'The provider reported a different airtime value. Check your balance and contact the host. Do not submit again.',
          'Provider returned HTTP 404':
            'The provider returned a lookup error. Your slot is held. Do not claim again.',
          'Slot locked': 'Your slot is locked. Preparing your airtime.',
          'Sending airtime': 'Your slot is locked. Sending airtime now.',
          'Retry scheduled':
            'Your slot is locked. We will retry automatically. Do not submit again.',
          'Checking delivery':
            'Your prize is reserved. Checking provider confirmation.',
          'Provider pending':
            'The provider says this transaction is pending. Do not claim again.',
          'Provider timed out':
            'The provider did not reply in time. Your slot is held. Do not claim again.',
          'Connection interrupted':
            'The connection ended without a final receipt. Do not claim again.',
          'No final provider result':
            'The reply did not confirm success or failure. Do not claim again.',
          'Delivery paused':
            'Automatic delivery is paused. Your place is saved.',
          'Under review':
            'The provider has not confirmed delivery. Do not claim again.',
          'Returned to host':
            'This prize could not be delivered. Contact the host.',
          Requested: 'Request sent. The host has not approved it yet.',
          Processing:
            'The provider is processing your prize. Do not request it again.',
          Delivered: 'Delivered successfully',
          Declined: 'The host declined this request.',
          'Not selected': 'This giveaway ended without approval.',
          'Failed / review': 'Delivery is not confirmed. Contact your host.',
        };
        state(
          messages[r.status] || r.status,
          r.title +
            ' · ' +
            r.phone +
            (r.status === 'Delivered'
              ? ' · Enjoy your prize!'
              : '. Reopen this link in this browser while your session is active to check your status.'),
        );
        $('promoTitle').textContent =
          r.status === 'Delivered'
            ? 'Enjoy your gift. Want to share one too?'
            : 'While you’re here, compare data prices';
        return;
      }
      if (gift.status !== 'Open') {
        state(
          gift.status,
          gift.status === 'Paused'
            ? 'The host paused requests. Check back later.'
            : 'This giveaway is no longer taking requests.',
        );
        return;
      }
      const select = $('prizes');
      select.replaceChildren(new Option('Select your network and prize', ''));
      gift.groups.forEach((p, i) => {
        if (p.left > 0)
          select.add(new Option(`${p.title} · ${p.left} left`, String(i)));
      });
      if (select.options.length === 1) {
        state('All slots taken', 'Refresh later in case a slot opens.');
        return;
      }
      $('status').replaceChildren();
      $('entry').hidden = false;
    } catch (e) {
      $('again').hidden = false;
      state('Invitation unavailable', e.message);
    } finally {
      $('again').disabled = false;
    }
  }
  $('again').onclick = () => {
    if (!busy) refresh();
  };
  $('entry').onsubmit = async (e) => {
    e.preventDefault();
    if (busy) return;
    error('');
    const phone = $('number')
      .value.trim()
      .replace(/[\s()\-]/g, '')
      .replace(/^\+?234/, '0');
    const index = Number($('prizes').value),
      prize = gift.groups[index];
    if (!/^0[789][01]\d{8}$/.test(phone))
      return error(
        'Enter a Nigerian mobile number, for example 0801 234 5678.',
      );
    if (!prize || !prize.left || !$('consent').checked)
      return error('Select a prize and confirm your number.');
    busy = true;
    $('submitRequest').disabled = true;
    $('again').disabled = true;
    try {
      if (
        !(await Atlas.confirm(
          gift.automatic
            ? `Send ${prize.title} to ${phone} now? Check your network. This cannot be undone.`
            : `Send a request for ${prize.title} to ${phone}? Check your number and network. You pay nothing.`,
          'Confirm your number',
        ))
      )
        return;
      $('submitRequest').textContent = gift.automatic
        ? 'Waiting for provider…'
        : 'Sending request…';
      if (gift.automatic)
        state(
          'Sending your prize…',
          'Please keep this page open for the provider result.',
        );
      let receipt;
      try {
        receipt = await api({ phone, index, consent: true });
      } catch (e) {
        await refresh();
        if (gift?.request) return;
        throw e;
      }
      if (receipt?.status)
        state(receipt.status, 'Checking your saved receipt…');
      polls = 0;
      $('entry').reset();
      await refresh();
      if (receipt?.status && !gift?.request) {
        state(receipt.status, 'Refresh to check your saved receipt.');
        $('entry').hidden = true;
      }
      $('detail').scrollIntoView({ block: 'center' });
    } catch (err) {
      error(
        err.message || 'Check your connection and refresh before retrying.',
      );
    } finally {
      busy = false;
      $('submitRequest').disabled = false;
      $('submitRequest').textContent = gift.automatic
        ? 'Claim my prize'
        : 'Request my prize';
      $('again').disabled = false;
    }
  };
  if (valid(code)) refresh();
  else {
    $('lookup').hidden = false;
    $('status').replaceChildren();
    $('other').hidden = true;
    if (code) error('Paste a valid link or giveaway code.');
  }
  // Only show a configured discount; a guest request never depends on this call.
  fetch('/api/v2/airtime/config', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const pct = Number(j?.data?.discount_percent);
      if (
        j?.code === 'success' &&
        j.data.available !== false &&
        pct > 0 &&
        pct < 100
      )
        $('deal').textContent =
          `Current airtime discount: ${pct}%. Compare data bundles across networks and check the final price before paying.`;
    })
    .catch(() => {});
})();
