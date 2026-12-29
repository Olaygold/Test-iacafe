'use strict';
const axios = require('axios');
// Never log bodies, reset links, addresses or provider errors containing request headers.
async function sendEmail({ to, subject, html, tag, tags, replyTo, cc, attachments = [] }) {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) throw Error('Email delivery is not configured');
  const recipients = Array.isArray(to) ? to : [to];
  const payload = {
    from: process.env.EMAIL_FROM || 'IA Café <support@iacafe.com.ng>',
    to: recipients,
    subject,
    html,
  };
  if (replyTo) payload.reply_to = replyTo;
  if (cc?.length) payload.cc = cc;
  const labels = tags || (tag ? [tag] : []);
  if (labels.length)
    payload.tags = labels.map((value, i) => ({
      name: 'category_' + i,
      value: String(value)
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 100),
    }));
  if (attachments.length)
    payload.attachments = attachments.map(({ filename, content }) => {
      if (!Buffer.isBuffer(content) && typeof content !== 'string')
        throw Error('Missing email attachment');
      return { filename, content: Buffer.isBuffer(content) ? content.toString('base64') : content };
    });
  try {
    const response = await axios.post('https://api.resend.com/emails', payload, {
      headers: { Authorization: `Bearer ${key}` },
      timeout: 20000,
      maxRedirects: 0,
    });
    if (!response.data?.id) throw Error();
    return { id: response.data.id };
  } catch {
    throw Error('Email delivery not confirmed');
  }
}
module.exports = { sendEmail };
