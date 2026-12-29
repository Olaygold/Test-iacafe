'use strict';
const escape = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
function message(title, text, color = '#076552', layout = 'default') {
  const bar =
    layout === 'minimal'
      ? ''
      : `<div style="background:${color};color:#fff;font-weight:bold;padding:20px">IA CAFÉ</div>`;
  return `<div style="max-width:600px;margin:auto;border:1px solid #dfebe7;border-radius:12px;font:16px/1.6 Arial,sans-serif;color:#143b32">${bar}<div style="padding:24px"><h2>${escape(title)}</h2><p>${escape(text).replaceAll('\n', '<br>')}</p><hr style="border:0;border-top:1px solid #dfebe7"><small>IA CAFÉ · We will never ask you to send your wallet PIN or password by email.</small></div></div>`;
}
exports.message = message;
exports.escape = escape;
exports.contact = ({ name, email, uid, subject, message: body }) =>
  message(
    'Customer support request',
    `From: ${name} (${email})\nAccount: ${uid}\nSubject: ${subject}\n\n${body}`,
  );
exports.welcome = (name) =>
  message(
    'Welcome to IA CAFÉ',
    `Hello ${name},\nYour account is ready. Sign in to set your wallet PIN. If this wasn’t you, contact support.`,
  );
exports.test = () =>
  message(
    'Email setup check',
    'This test was requested in the IA CAFÉ owner console. Receiving it confirms this mailbox can receive messages from the configured sender.',
  );
