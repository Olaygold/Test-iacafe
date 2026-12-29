const crypto = require('node:crypto');
const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');
async function send(pool, uid, email) {
  const { sendEmail } = require('../email/email');
  const origin = new URL(process.env.PUBLIC_ORIGIN || 'https://iacafe.com.ng');
  if (origin.protocol !== 'https:') throw Error('Set a valid HTTPS public origin');
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query('UPDATE users SET reset_token=$1,reset_expiry=$2 WHERE uid=$3', [
    digest(token),
    Date.now() + 900000,
    uid,
  ]);
  const result = await sendEmail({
    from: process.env.EMAIL_FROM || 'IA Café <support@iacafe.com.ng>',
    to: email,
    subject: 'Reset your IA CAFÉ password',
    html: `<p>Use the link below within 15 minutes to reset your password.</p><p><a href="${origin.origin}/reset/${token}">Choose a new password</a></p><p>If you did not request this, ignore this message.</p>`,
    tags: ['password-reset'],
  });
  if (result?.error || result === false) throw Error('Email delivery failed');
}
module.exports = { send, digest };
