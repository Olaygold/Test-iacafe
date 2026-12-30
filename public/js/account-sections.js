(() => {
  const tabs = document.getElementById('profileTabs'),
    items = [...document.querySelectorAll('details.setting')];
  const groups = {
    account: ['Account', 0, 1, 2],
    wallet: ['Wallet & rewards', 5, 6],
    developer: ['Connected apps', 3, 4],
  };
  function select(key) {
    if (!Object.hasOwn(groups, key)) key = 'account';
    items.forEach((d, i) => {
      d.hidden = !groups[key].includes(i);
      if (d.hidden) d.open = false;
    });
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.key === key));
    if (key === 'developer') items[4].open = true;
  }
  for (const [key, [name]] of Object.entries(groups)) {
    const b = Atlas.btn(name, () => {
      history.replaceState(null, '', '#' + key);
      select(key);
    });
    b.className = '';
    b.dataset.key = key;
    tabs.append(b);
  }
  select(location.hash.slice(1));
  addEventListener('hashchange', () => select(location.hash.slice(1)));
})();
