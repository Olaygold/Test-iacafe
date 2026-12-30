(() => {
  'use strict';
  const list = document.getElementById('gift-history');
  const reload = document.getElementById('gift-refresh');
  const fmt = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeZone: 'Africa/Lagos' });
  async function readHistory() {
    reload.disabled = true;
    list.textContent = 'Loading your giveaways…';
    try {
      const response = await fetch('/api/giveaways/mine', {
        headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin'
      });
      if (response.status === 401) {
        const login = document.createElement('a');
        login.href = '/login?returnUrl=%2Fgiveaways';
        login.textContent = 'Sign in to see your giveaways';
        list.replaceChildren(login);
        return;
      }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!result.success || !Array.isArray(result.data)) throw new Error();
      list.replaceChildren();
      if (!result.data.length) list.textContent = 'No hosted giveaways yet. Drafts do not appear here.';
      for (const gift of result.data) {
        const row = document.createElement('div');
        row.className = 'a-row';
        const main = document.createElement('div');
        const code = document.createElement('strong');
        for (const piece of String(gift.code).match(/.{1,10}/gu) || []) code.append(piece, document.createElement('wbr'));
        const meta = document.createElement('small');
        meta.className = 'a-muted';
        const created = new Date(gift.created_at);
        meta.textContent = `${gift.slots} prize ${gift.slots === 1 ? 'slot' : 'slots'}` +
          (gift.created_at && Number.isFinite(created.getTime()) ? ` · ${fmt.format(created)}` : '');
        main.append(code, document.createElement('br'), meta);
        const status = document.createElement('span');
        status.className = 'a-pill';
        status.textContent = gift.status;
        row.append(main, status);
        list.append(row);
      }
    } catch {
      list.textContent = 'Could not load your giveaways. Select Refresh to try again.';
    } finally { reload.disabled = false; }
  }
  reload.addEventListener('click', readHistory);
  readHistory();
})();
