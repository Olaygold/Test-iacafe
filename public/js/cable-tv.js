(() => {
  const $ = (id) => document.getElementById('tv' + id),
    fields = $('Details'),
    msg = $('Status'),
    plan = $('Plan'),
    method = $('Type'),
    account = $('Account');
  let a, plans, ref;
  const money = (n) => Number(n).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' });
  const opts = (data) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  function reset() {
    fields.hidden = fields.disabled = true;
    a = null;
    msg.textContent = '';
    $('Pin').value = '';
  }
  account.oninput = reset;
  function total() {
    const renew = method.value === 'renew';
    const p = plans[plan.selectedIndex];
    const amount = renew ? a.renewal_amount : p.price,
      due = +(amount - +(amount * (a.discount_rate / 100)).toFixed(2)).toFixed(2);
    $('Total').textContent = `Price ${money(amount)} · Discount ${money(amount - due)}`;
    $('Pay').textContent = 'Pay ' + money(due);
    return amount;
  }
  method.onchange = () => {
    if (method.value === 'renew' && a.current_variation) plan.value = a.current_variation;
    plan.disabled = method.value === 'renew' && !!a.current_variation;
    if (method.value === 'renew' && !a.current_variation)
      plan.value = plans.find((p) => p.price === a.renewal_amount).variation_id;
    total();
  };
  plan.onchange = total;
  $('Verify').onclick = async () => {
    if (!$('Id').reportValidity()) return;
    reset();
    const service_id = $('Service').value,
      customer_id = $('Id').value;
    account.disabled = true;
    msg.textContent = 'Checking account and packages…';
    try {
      const read = async (url, options) => {
        const r = await fetch('/api/tv/' + url, options);
        const j = await r.json();
        if (!r.ok || !j.success) throw Error(j.msg || 'Unable to verify.');
        return j;
      };
      const v = await read('verify', opts({ service_id, customer_id }));
      plans = (await read('variations?service_id=' + service_id)).variations;
      a = {...v.data, service_id, customer_id};
      ref = crypto.randomUUID();
      $('Name').textContent = a.customer_name + ' · ' + customer_id;
      plan.replaceChildren(...plans.map((p) => new Option(p.name + ' · ' + money(p.price), p.variation_id)));
      method.value = 'change';
      plan.disabled = false;
      method.options[1].disabled =
        !a.renewal_amount ||
        !plans.some((p) =>
          a.current_variation ? p.variation_id === a.current_variation : p.price === a.renewal_amount,
        );
      total();
      fields.hidden = fields.disabled = false;
      msg.textContent = 'Confirm the name and package before paying.';
    } catch (e) {
      msg.textContent = e.message;
    } finally {
      account.disabled = false;
    }
  };
  $('Form').onsubmit = async (e) => {
    e.preventDefault();
    if (!a || fields.disabled) return;
    const b = {
      quoted:{["web_"+a.service_id]:a.discount_rate},service_id:a.service_id, customer_id:a.customer_id, ...(method.value==='renew'?{amount:total()}:{}),
      subscription_type: method.value,
      variation_id: plan.value,
      pin: $('Pin').value,
    };
    $('Pin').value = '';
    fields.disabled = account.disabled = true;
    msg.textContent = 'Confirming payment…';
    try {
      const r = await Atlas.checkout('/api/tv/purchase', opts(b));
      const j = await r.json();
      Atlas.payment(r,j);
      if(j.trx?.status==='processing'||r.status===202)j.msg='Processing. Check history before paying again.';
      if(j.trx?.status==='failed')j.msg='Purchase failed. Check your transaction history.';
      account.disabled=false;fields.hidden=true;
      msg.textContent =
        (j.msg || 'Check your transaction history before paying again.') +
        (j.request_id ? ' Reference: ' + j.request_id : '');
      if (!j.request_id && [400, 402, 403, 409, 422, 429].includes(r.status)) {
        account.disabled = false;
        fields.hidden = true;
      }
    } catch {
      msg.textContent = 'Check history before paying again.';
    }
  };
})();
