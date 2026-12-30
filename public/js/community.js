(() => {
  const $ = (id) => document.getElementById(id),
    money = (k) => (k / 100).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' }),
    params = new URLSearchParams(location.search);
  const note = (text) => {
    $('notice').textContent = text;
    if (text) $('notice').scrollIntoView({ block: 'nearest' });
  };
  const run = async (fn) => {
    note('');
    try {
      await fn();
    } catch (e) {
      note(e.message);
    }
  };
  const show = (id, on) => {
    $(id).hidden = !on;
  };
  if ($('qrForm')) {
    let mode,
      revision = 0;
    const reset = () => {
      revision++;
      show('canvas', false);
      show('placeholder', true);
      show('save', false);
      $('save').removeAttribute('href');
      note('');
    };
    const select = (m) => {
      mode = m;
      reset();
      for (const b of document.querySelectorAll('[data-format]'))
        b.setAttribute('aria-pressed', b.dataset.format === mode);
      $('qrTitle').textContent = { link: 'Website link', text: 'Plain text', picture: 'Share a picture' }[m];
      for (const [id, k] of [
        ['url', 'link'],
        ['words', 'text'],
        ['picture', 'picture'],
        ['consent', 'picture'],
      ]) {
        $(id).disabled = m !== k;
        $(id).required = m === k;
      }
      show('urlLabel', m === 'link');
      show('wordsLabel', m === 'text');
      show('picLabel', m === 'picture');
      $('privacy').textContent =
        m === 'picture'
          ? 'Requires sign-in. Don’t upload private documents.'
          : 'Generated on your device. The contents are not uploaded.';
      $('generate').textContent = m === 'picture' ? 'Upload & generate QR' : 'Generate QR';
    };
    for (const b of document.querySelectorAll('[data-format]')) b.onclick = () => select(b.dataset.format);
    select('link');
    $('qrForm').oninput = reset;
    $('qrForm').onsubmit = (e) => {
      e.preventDefault();
      reset();
      const current = revision;
      run(async () => {
        $('generate').disabled = true;
        try {
          let value = $('words').value;
          if (mode === 'link') {
            const url = new URL($('url').value.trim());
            if (!['http:', 'https:'].includes(url.protocol))
              throw Error('Use a link starting with https:// or http://');
            value = url.href;
          }
          if (!value.trim() || new TextEncoder().encode(value).length > 1800)
            throw Error('Enter content up to 1,800 bytes.');
          if (current !== revision) return;
          await CafeQR.toCanvas($('canvas'), value, {
            width: 1024,
            margin: 4,
            errorCorrectionLevel: 'M',
            color: { dark: '#072E29', light: '#FFFFFF' },
          });
          if (current !== revision) return;
          $('save').href = $('canvas').toDataURL('image/png');
          show('placeholder', false);
          show('canvas', true);
          show('save', true);
        } finally {
          $('generate').disabled = false;
        }
      });
    };
    if (location.hash)
      try {
        $('url').value = decodeURIComponent(location.hash.slice(1));
        $('qrForm').requestSubmit();
      } catch {}
    return;
  }
})();
