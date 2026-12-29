/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — Rate Limiter
   Prevents spam and abuse
   ═══════════════════════════════════════════════════════ */

const { MAX_MESSAGES_PER_MINUTE, BLACKLIST_THRESHOLD } = require('../config/bot.config');
const logger = require('../utils/logger');

// Track message counts per number
const messageLog = new Map();

// Permanently banned numbers
const blacklist = new Set();

// Temporarily warned numbers
const warned = new Map();

// ── Check Rate Limit ──────────────────────────────────
const checkRateLimit = (phone) => {

  // Check blacklist first
  if (blacklist.has(phone)) {
    return { allowed: false, reason: 'blacklisted' };
  }

  const now = Date.now();
  const windowMs = 60 * 1000; // 1 minute window

  if (!messageLog.has(phone)) {
    messageLog.set(phone, []);
  }

  const timestamps = messageLog.get(phone);

  // Remove timestamps older than 1 minute
  const recent = timestamps.filter(t => now - t < windowMs);
  recent.push(now);
  messageLog.set(phone, recent);

  // Check if over limit
  if (recent.length > MAX_MESSAGES_PER_MINUTE) {

    // Check if should be blacklisted
    if (recent.length > BLACKLIST_THRESHOLD) {
      blacklist.add(phone);
      logger.warn(`Number blacklisted: ${phone}`);
      return { allowed: false, reason: 'blacklisted' };
    }

    // Warn user
    const lastWarn = warned.get(phone) || 0;
    const shouldWarn = now - lastWarn > 30000; // warn every 30 seconds

    if (shouldWarn) {
      warned.set(phone, now);
      return { allowed: false, reason: 'rate_limited', warn: true };
    }

    return { allowed: false, reason: 'rate_limited', warn: false };
  }

  return { allowed: true };
};

// ── Admin: Ban Number ─────────────────────────────────
const banNumber = (phone) => {
  blacklist.add(phone);
  logger.admin(`Manually banned: ${phone}`);
};

// ── Admin: Unban Number ───────────────────────────────
const unbanNumber = (phone) => {
  blacklist.delete(phone);
  logger.admin(`Unbanned: ${phone}`);
};

// ── Check If Banned ───────────────────────────────────
const isBanned = (phone) => blacklist.has(phone);

// ── Cleanup Old Logs ──────────────────────────────────
setInterval(() => {
  const now = Date.now();
  for (const [phone, timestamps] of messageLog.entries()) {
    const recent = timestamps.filter(t => now - t < 60000);
    if (recent.length === 0) {
      messageLog.delete(phone);
    } else {
      messageLog.set(phone, recent);
    }
  }
}, 5 * 60 * 1000);

module.exports = {
  checkRateLimit,
  banNumber,
  unbanNumber,
  isBanned,
};
