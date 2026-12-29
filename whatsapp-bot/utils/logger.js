
'use strict';
const ICONS = {
  INFO:  '✅', WARN:  '⚠️',
  ERROR: '❌', BOT:   '🤖',
  MSG:   '💬', AUTH:  '🔐',
  API:   '🌐', ADMIN: '👑',
};
const log = (level, message, data = null) => {
  const time   = new Date().toISOString();
  const icon   = ICONS[level] || 'ℹ️';
  const output = `[${time}] ${icon} [Bot:${level}] ${message}`;
  if (level === 'ERROR') {
    console.error(output, data || '');
  } else {
    console.log(output, data ? JSON.stringify(data) : '');
  }
};
module.exports = {
  info:  (m, d) => log('INFO',  m, d),
  warn:  (m, d) => log('WARN',  m, d),
  error: (m, d) => log('ERROR', m, d),
  bot:   (m, d) => log('BOT',   m, d),
  msg:   (m, d) => log('MSG',   m, d),
  auth:  (m, d) => log('AUTH',  m, d),
  api:   (m, d) => log('API',   m, d),
  admin: (m, d) => log('ADMIN', m, d),
};
