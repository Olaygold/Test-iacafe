(() => {
  const raw = new URLSearchParams(location.search).get('page') || '/',
    target = /^\/[a-zA-Z0-9/-]*$/.test(raw) && !raw.startsWith('//') ? raw : '/';
  const button = document.getElementById('recheck'),
    info = document.getElementById('currentInfo');
  button.onclick = async () => {
    button.disabled = true;
    info.textContent = 'Checking availability…';
    try {
      const r = await fetch('/api/maintenance/status?page=' + encodeURIComponent(target), {
          cache: 'no-store',
        }),
        d = await r.json();
      if (!r.ok || !d.success) throw Error();
      const m = d.maintenance;
      if (m) {
        if (m.message) document.getElementById('statusDesc').textContent = m.message;
        info.textContent = [
          m.info_message,
          m.end_time
            ? 'Estimated end: ' + new Date(m.end_time).toLocaleString('en-NG')
            : 'No end time announced.',
        ].join(' ');
      } else if (m === null) {
        info.replaceChildren(Atlas.link('No current notice. Try the page again →', target));
      } else throw Error();
    } catch {
      info.textContent = 'We couldn’t check the service. Try again later.';
    } finally {
      button.disabled = false;
    }
  };
  button.click();
})();
