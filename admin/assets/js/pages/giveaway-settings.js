(() => {
  const $ = (id) => document.getElementById(id),
    { dialog, make, group, btn, money, summary } = Atlas;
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
    if (!r.ok) throw Error(data.message || 'Please sign in as admin.');
    return data;
  }
  function resolve(j, action) {
    const refund = action === 'returned';
    const input = make('input');
    input.required = true;
    input.minLength = 8;
    input.maxLength = 180;
    input.placeholder = 'Provider confirmation reference';
    dialog({
      title: refund
        ? 'Return confirmed failed prize?'
        : 'Confirm delivered prize?',
      danger: refund,
      description:
        (refund
          ? 'Credits the host now. Verify no delivery or future settlement is possible. '
          : 'Provider delivery must already be confirmed. ') + j.request_id,
      content: group(
        'a-field',
        make('label', '', 'Provider evidence (no private credentials)'),
        input,
      ),
      action: refund ? 'Return to host' : 'Confirm delivered',
      submit: async (d) => {
        try {
          await request({ action, ref: j.request_id, proof: input.value });
          d.el.close();
          await load('Recorded.');
        } catch (e) {
          d.error(e.message);
        }
      },
    });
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
      if (!s.list.length)
        $('jobs').textContent = 'No unresolved automatic purchases.';
      for (const j of s.list) {
        const ref = make('input');
        ref.value = j.request_id;
        ref.readOnly = true;
        ref.onclick = () => ref.select();
        const row = group(
          'a-card a-stack',
          group('a-field', make('label', '', 'Request ID'), ref),
          summary([
            ['Provider', j.provider],
            ['Reserved cost', money(j.kobo / 100)],
            ...(j.face_value
              ? [
                  ['Airtime requested', money(j.face_value)],
                  ['HTTP', j.http || 'Not recorded'],
                  ['Reply status', j.signals?.join(' / ') || 'Not recorded'],
                  [
                    'Reply amount',
                    j.amount_kobo
                      ?.map((k) =>
                        k == null ? 'Unrecognised' : money(k / 100),
                      )
                      .join(' / ') || 'Not recorded',
                  ],
                  [
                    'Reply face value',
                    j.face_kobo
                      ?.map((k) =>
                        k == null ? 'Unrecognised' : money(k / 100),
                      )
                      .join(' / ') || 'Not recorded',
                  ],
                ]
              : []),
            ['State', j.stage],
            ['Route', j.channel],
            ['Attempts', j.attempts],
            ['Last result', j.reason],
            ['Submitted', new Date(j.created_at).toLocaleString('en-NG')],
          ]),
        );
        if (j.ready)
          row.append(
            group(
              'a-actions',
              btn('Confirm delivery', () => resolve(j, 'delivered')),
              btn(
                'Return failed prize',
                () => resolve(j, 'returned'),
                'danger',
              ),
            ),
          );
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
    if (
      !(await Atlas.confirm(
        settings.allowAuto
          ? 'Allow hosts to fund and send prizes automatically, including to unverified guest numbers?'
          : 'Block new automatic claims? Unused funds still return on stop or expiry.',
        'Save settings',
      ))
    )
      return;
    try {
      await request(settings);
      await load('Settings saved.');
    } catch (e) {
      $('result').textContent = e.message;
    }
  };
  $('reload').onclick = () => load();
  load();
})();
