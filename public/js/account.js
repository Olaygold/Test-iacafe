'use strict';
const form = document.querySelector('#accountForm'),
  params = new URLSearchParams(location.search),
  feedback = document.querySelector('#feedback');
if (params.get('error')) feedback.textContent = params.get('error');
else if (params.get('success')) feedback.textContent = params.get('success');
if (!feedback.textContent) feedback.hidden = true;
const target = params.get('returnUrl');
if (target && /^\/(?![\\/])/.test(target) && form.elements.returnUrl) {
  form.elements.returnUrl.value = target;
  const alt = document.querySelector('#alternate');
  if (alt) alt.href += '?returnUrl=' + encodeURIComponent(target);
}
if (params.get('ref') && form.elements.ref) {
  form.elements.ref.value = params.get('ref');
  document.querySelector('#referral').textContent = 'Referral: ' + params.get('ref');
}
if (form.id === 'accountForm' && form.dataset.reset) {
  form.action = location.pathname;
}
const password = form.elements.password;
document.querySelector('#reveal')?.addEventListener('click', (e) => {
  const show = password.type === 'password';
  password.type = show ? 'text' : 'password';
  e.currentTarget.textContent = show ? 'Hide' : 'Show';
});
const submit = form.querySelector('[type=submit]'),
  label = submit.textContent;
form.onsubmit = (e) => {
  if (password?.minLength === 10 && new TextEncoder().encode(password.value).length > 72) {
    e.preventDefault();
    feedback.hidden = false;
    feedback.textContent = 'Password must fit within 72 bytes.';
    return;
  }
  if (form.elements.confirmation && password.value !== form.elements.confirmation.value) {
    e.preventDefault();
    feedback.hidden = false;
    feedback.textContent = 'Passwords do not match.';
    return;
  }
  submit.disabled = true;
  submit.textContent = 'Please wait…';
};
window.addEventListener('pageshow', () => {
  submit.disabled = false;
  submit.textContent = label;
});
