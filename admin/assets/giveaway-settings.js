(() => {
  const { $, money, heading, form, field, esc, confirmAction, facts } = Studio;
  heading(
    'Giveaways',
    'Control participation rules, reserve limits and unresolved prizes.',
    '<a class="action" href="/admin/spin-chance">Spin chances</a>',
  );
  async function request(body) {
    const r = await fetch('/api/admin/giveaway-settings', {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-IA-Gift': '4',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json();
    if (!r.ok || data.success === false) throw Error(data.message || 'Please sign in as admin.');
    return data;
  }
  function resolve(j, action) {
    const refund = action === 'returned';
    form(
      refund ? 'Return confirmed failed prize?' : 'Confirm delivered prize?',
      `<p>${refund ? 'Credits the host now. Verify no delivery or later settlement is possible.' : 'Confirm the provider already delivered this exact prize.'}</p><b>${esc(j.request_id)}</b>` +
        field(
          'proof',
          'Provider confirmation reference',
          'text',
          '',
          'required minlength="8" maxlength="180"',
        ),
      refund ? 'Return to host' : 'Confirm delivered',
      async (v) => {
        await request({ action, ref: j.request_id, proof: v.proof });
        await load('Recorded.');
      },
    );
  }
  async function load(msg = '') {
    $('save').disabled = true;
    $('jobs').replaceChildren();
    try {
      const s = await request();
      $('airConfig').textContent =
        '₦50 routes: ' +
        (s.airtimeRoutes50?.join(' → ') || 'None') +
        ' · ₦100 routes: ' +
        (s.airtimeRoutes?.join(' → ') || 'None — verify server settings') +
        '. Configuration is not a live provider check.';
      $('forceDevice').value = String(+s.forceDevice);
      $('allowAuto').value = String(+s.allowAuto);
      $('cap').value = s.max / 100;
      $('result').textContent = msg;
      $('save').disabled = false;
      if (!s.list.length) $('jobs').textContent = 'No unresolved automatic purchases.';
      for (const j of s.list) {
        const row = document.createElement('div');
        row.className = 'stack';
        const amounts = (list) => list?.map((k) => (k == null ? 'Unknown' : money(k / 100))).join(' / ');
        row.innerHTML = facts({
          'Request ID': j.request_id,
          Provider: j.provider,
          'Reserved cost': money(j.kobo / 100),
          ...(j.face_value
            ? {
                'Face value': money(j.face_value),
                HTTP: j.http,
                Status: j.signals?.join(' / '),
                'Reply amount': amounts(j.amount_kobo),
                'Reply face': amounts(j.face_kobo),
              }
            : {}),
          State: j.stage,
          Route: j.channel,
          Attempts: j.attempts,
          'Last result': j.reason,
          Submitted: Studio.date(j.created_at),
        });
        if (j.ready) {
          for (const [action, label] of [
            ['delivered', 'Confirm delivery'],
            ['returned', 'Return failed prize'],
          ]) {
            const button = document.createElement('button');
            button.textContent = label;
            button.onclick = () => resolve(j, action);
            row.append(button);
          }
        }
        $('jobs').append(row);
      }
    } catch (e) {
      $('result').textContent = e.message;
    }
  }
  $('rules').onsubmit = async (e) => {
    e.preventDefault();
    const settings = {
      action: 'settings',
      allowAuto: $('allowAuto').value === '1',
      forceDevice: $('forceDevice').value === '1',
      max: Math.round($('cap').valueAsNumber * 100),
    };
    confirmAction(
      'Save giveaway settings?',
      settings.allowAuto
        ? 'Allow funded prizes for members and unverified guests?'
        : 'Block new automatic claims? Unused funds still return on stop or expiry.',
      async () => {
        await request(settings);
        await load('Settings saved.');
      },
    );
  };
  $('reload').onclick = () => load();
  load();
})();
