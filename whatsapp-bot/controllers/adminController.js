
'use strict';
const api = require('../services/apiService');
const {
  getAllSessions, setState,
  STATES, getSession, extractPhone,
} = require('../core/sessionStore');
const { banNumber, unbanNumber } = require('../middleware/rateLimiter');
const config   = require('../config/bot.config');
const botState = (() => {
  try { return require('../botState'); }
  catch { return { isEnabled: () => true, setEnabled: () => {} }; }
})();

const logger = (() => {
  try { return require('../utils/logger'); }
  catch {
    return {
      info:  (...a) => console.log('[ADM:INFO]', ...a),
      warn:  (...a) => console.warn('[ADM:WARN]', ...a),
      error: (...a) => console.error('[ADM:ERR]',  ...a),
      admin: (...a) => console.log('[ADM:ADM]',  ...a),
    };
  }
})();

/* ═══════════════════════════════════════════════════════
   HUMAN CHAT SESSIONS
   phone → { customerJid, name, uid, startedAt, count }
   ═══════════════════════════════════════════════════════ */
const humanSessions = new Map();

/* ═══════════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════════ */

const isAdmin = (jid) => {
  const num = jid.replace('@s.whatsapp.net', '').replace('@lid', '').trim();
  return (
    num === String(config.ADMIN_NUMBER) ||
    num === String(config.OWNER_NUMBER || config.ADMIN_NUMBER)
  );
};

const isBotEnabled = () => botState.isEnabled();

const normalizePhone = (raw) => {
  if (!raw) return null;
  let p = raw.replace('@s.whatsapp.net', '').replace('@lid', '').replace(/\D/g, '').trim();
  if (p.startsWith('0')) p = '234' + p.slice(1);
  return p || null;
};

const toWaJid = (phone) => `${normalizePhone(phone)}@s.whatsapp.net`;

const isInHumanChat = (jid) => {
  const phone = extractPhone(jid);
  return !!(phone && humanSessions.has(phone));
};

const getHumanChatData = (jid) => {
  const phone = extractPhone(jid);
  return (phone && humanSessions.get(phone)) || null;
};

/* ═══════════════════════════════════════════════════════
   START HUMAN CHAT — Bot pauses for this customer
   ═══════════════════════════════════════════════════════ */
const startHumanChat = async (sock, customerJid, session, firstMessage = null) => {
  try {
    const phone   = extractPhone(customerJid);
    const name    = session?.user?.full_name || 'Guest';
    const uid     = session?.user?.uid       || 'N/A';
    const balance = session?.user?.balance   || 0;

    if (!phone) {
      logger.error('startHumanChat: cannot extract phone', customerJid);
      return;
    }

    humanSessions.set(phone, {
      customerJid,
      name,
      uid,
      balance,
      startedAt: Date.now(),
      count:     0,
    });

    setState(customerJid, STATES.HUMAN_CHAT);

    // Tell customer
    await sock.sendMessage(customerJid, {
      text:
        `👨‍💼 *Support Agent Joining...*\n\n` +
        `Hello *${name}*! ✋\n\n` +
        `A live support agent will respond to you shortly.\n\n` +
        `Please describe your issue while you wait 😊\n\n` +
        `_Type *MENU* anytime to go back to the bot_`,
    });

    // Notify admin — same number so appears in their own chat
    const adminJid = `${config.ADMIN_NUMBER}@s.whatsapp.net`;
    await sock.sendMessage(adminJid, {
      text:
        `🔴 *LIVE SUPPORT NEEDED*\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `👤 *${name}*\n` +
        `📞 +${phone}\n` +
        `🆔 UID: ${uid}\n` +
        `💰 Balance: ₦${Number(balance).toLocaleString()}\n` +
        `⏰ ${new Date().toLocaleString('en-NG')}\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        (firstMessage ? `💬 _"${firstMessage}"_\n\n` : '') +
        `✅ Bot PAUSED for this customer.\n` +
        `👆 Find their chat and reply directly.\n\n` +
        `When done type *END* in their chat\n` +
        `or type anywhere: *END ${phone}*`,
    });

    logger.admin(`Bot PAUSED for ${name} (${phone})`);
  } catch (err) {
    logger.error('startHumanChat failed', err.message);
  }
};

/* ═══════════════════════════════════════════════════════
   END HUMAN CHAT — Resume bot
   ═══════════════════════════════════════════════════════ */
const endHumanChat = async (sock, callerJid, phoneRaw) => {
  try {
    const phone = normalizePhone(phoneRaw) || extractPhone(callerJid);

    if (!phone || !humanSessions.has(phone)) {
      await sock.sendMessage(callerJid, {
        text: `❌ No active chat for *${phoneRaw || phone}*\n\nType *CHATS* to see active chats.`,
      });
      return;
    }

    const data             = humanSessions.get(phone);
    const { customerJid, name, startedAt, count } = data;
    const mins             = Math.floor((Date.now() - startedAt) / 60000);

    const session          = getSession(customerJid);
    setState(customerJid, session.isLinked ? STATES.MAIN_MENU : STATES.IDLE);
    humanSessions.delete(phone);

    // Tell customer
    await sock.sendMessage(customerJid, {
      text:
        `✅ *Support Session Ended*\n\n` +
        `Thank you for contacting IA-Café Support!\n` +
        `We hope your issue has been resolved 😊\n\n` +
        `The bot is back and ready to help.\n` +
        `Type *MENU* to see all options.`,
    });

    // Confirm to admin
    const adminJid = `${config.ADMIN_NUMBER}@s.whatsapp.net`;
    await sock.sendMessage(adminJid, {
      text:
        `✅ *Chat Ended — Bot Resumed*\n\n` +
        `👤 ${name}\n` +
        `📞 +${phone}\n` +
        `⏱️ Duration: ${mins} min\n` +
        `💬 Messages: ${count || 0}`,
    });

    logger.admin(`Bot RESUMED for ${name} (${phone})`);
  } catch (err) {
    logger.error('endHumanChat failed', err.message);
  }
};

/* ═══════════════════════════════════════════════════════
   FORWARD — just track count
   Same number = admin already sees the message naturally
   ═══════════════════════════════════════════════════════ */
const forwardToAdmin = async (sock, customerJid, session, text) => {
  try {
    const phone = extractPhone(customerJid);
    if (phone && humanSessions.has(phone)) {
      const data = humanSessions.get(phone);
      data.count = (data.count || 0) + 1;
      humanSessions.set(phone, data);
    }
    // Same number — no need to forward
    // Admin already sees message in their WhatsApp
  } catch (err) {
    logger.error('forwardToAdmin failed', err.message);
  }
};

/* ═══════════════════════════════════════════════════════
   CHECK END COMMAND IN ANY CHAT
   ═══════════════════════════════════════════════════════ */
const checkEndCommand = async (sock, jid, text) => {
  const t = text.trim().toUpperCase();

  // END typed in a customer's chat
  if (t === 'END') {
    const phone = extractPhone(jid);
    if (phone && humanSessions.has(phone)) {
      await endHumanChat(sock, jid, phone);
      return true;
    }
  }

  // END <phone> typed anywhere
  if (t.startsWith('END ')) {
    const targetPhone = normalizePhone(text.trim().split(/\s+/)[1]);
    if (targetPhone && humanSessions.has(targetPhone)) {
      await endHumanChat(sock, jid, targetPhone);
      return true;
    }
  }

  return false;
};

/* ═══════════════════════════════════════════════════════
   MAIN ADMIN COMMAND HANDLER
   ═══════════════════════════════════════════════════════ */
const handleAdminMessage = async (sock, jid, text) => {
  const parts   = text.trim().split(/\s+/);
  const command = parts[0].toUpperCase();
  const args    = parts.slice(1);
  const rest    = parts.slice(1).join(' ').trim();

  switch (command) {

    case 'END':
      if (args[0]) {
        await endHumanChat(sock, jid, args[0]);
      } else {
        // END with no args — check if admin is IN a customer chat
        const phone = extractPhone(jid);
        if (phone && humanSessions.has(phone)) {
          await endHumanChat(sock, jid, phone);
        } else {
          await sock.sendMessage(jid, {
            text: `❌ Usage: *END <phone>*\nOr type *END* inside the customer's chat`,
          });
        }
      }
      return true;

    case 'CHAT':
      if (!args[0]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *CHAT <phone>*` });
        return true;
      }
      {
        const cJid    = toWaJid(args[0]);
        const session = getSession(cJid);
        await startHumanChat(sock, cJid, session);
      }
      return true;

    case 'CHATS':
      await showActiveChats(sock, jid);
      return true;

    case 'REPLY':
      if (!args[0] || !args[1]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *REPLY <phone> <message>*` });
        return true;
      }
      try {
        await sock.sendMessage(toWaJid(args[0]), { text: args.slice(1).join(' ') });
        await sock.sendMessage(jid, { text: `✅ Sent to +${normalizePhone(args[0])}` });
      } catch (err) {
        await sock.sendMessage(jid, { text: `❌ Send failed: ${err.message}` });
      }
      return true;

    case 'ENABLE':
      botState.setEnabled(true);
      await sock.sendMessage(jid, {
        text: `✅ *Bot Enabled*\n\nBot is now responding to all customers.`,
      });
      logger.admin('Bot ENABLED');
      return true;

    case 'DISABLE':
      botState.setEnabled(false);
      await sock.sendMessage(jid, {
        text: `🔴 *Bot Disabled*\n\nBot will not auto-respond.\nType *ENABLE* to turn back on.`,
      });
      logger.admin('Bot DISABLED');
      return true;

    case 'RESOLVE':
      if (!args[0]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *RESOLVE <id>*` });
        return true;
      }
      await resolveTicket(sock, jid, args[0]);
      return true;

    case 'REFUND':
      if (!args[0]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *REFUND <id>*` });
        return true;
      }
      await resolveTicket(sock, jid, args[0]);
      return true;

    case 'CHECK':
      if (!args[0]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *CHECK <phone>*` });
        return true;
      }
      await checkUser(sock, jid, args[0]);
      return true;

    case 'FUND':
      if (!args[0] || !args[1]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *FUND <phone> <amount>*` });
        return true;
      }
      await fundUser(sock, jid, args[0], args[1]);
      return true;

    case 'BAN':
      if (!args[0]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *BAN <phone>*` });
        return true;
      }
      banNumber(normalizePhone(args[0]));
      await sock.sendMessage(jid, {
        text: `✅ *Banned:* +${normalizePhone(args[0])}\nType *UNBAN ${args[0]}* to unban.`,
      });
      return true;

    case 'UNBAN':
      if (!args[0]) {
        await sock.sendMessage(jid, { text: `❌ Usage: *UNBAN <phone>*` });
        return true;
      }
      unbanNumber(normalizePhone(args[0]));
      await sock.sendMessage(jid, { text: `✅ *Unbanned:* +${normalizePhone(args[0])}` });
      return true;

    case 'BROADCAST':
      if (!rest) {
        await sock.sendMessage(jid, { text: `❌ Usage: *BROADCAST <message>*` });
        return true;
      }
      await broadcastMessage(sock, jid, rest);
      return true;

    case 'STATS':
      await getStats(sock, jid, args[0] || 'today');
      return true;

    case 'TICKETS':
      await getOpenTickets(sock, jid);
      return true;

    case 'STATUS':
      await getBotStatus(sock, jid);
      return true;

    case 'COMMANDS':
    case 'ADMIN':
    case 'HELP':
      await showAdminHelp(sock, jid);
      return true;

    default:
      return false;
  }
};

/* ═══════════════════════════════════════════════════════
   UTILITY FUNCTIONS
   ═══════════════════════════════════════════════════════ */

const showActiveChats = async (sock, jid) => {
  if (!humanSessions.size) {
    await sock.sendMessage(jid, {
      text: `💬 *No Active Human Chats*\n\nAll customers are on bot support.`,
    });
    return;
  }
  const list = [...humanSessions.entries()].map(([phone, d]) => {
    const mins = Math.floor((Date.now() - d.startedAt) / 60000);
    return (
      `👤 *${d.name}*\n` +
      `📞 +${phone}\n` +
      `⏱️ ${mins} min | 💬 ${d.count || 0} msgs\n` +
      `_END ${phone}_ to end`
    );
  }).join('\n\n');
  await sock.sendMessage(jid, {
    text:
      `💬 *Active Chats (${humanSessions.size})*\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n\n` +
      `${list}\n\n` +
      `━━━━━━━━━━━━━━━━━━━━━`,
  });
};

const resolveTicket = async (sock, callerJid, ticketId) => {
  try {
    const result = await api.adminResolveTicket(ticketId);
    if (result.success) {
      await sock.sendMessage(callerJid, { text: `✅ *Ticket #${ticketId} Resolved*` });
      if (result.customerWhatsapp) {
        try {
          await sock.sendMessage(`${result.customerWhatsapp}@s.whatsapp.net`, {
            text:
              `✅ *Issue Resolved!*\n\n` +
              `Your ticket *#${ticketId}* has been resolved.\n\n` +
              `Type *MENU* if you need further help 😊`,
          });
        } catch {}
      }
    } else {
      await sock.sendMessage(callerJid, {
        text: `❌ Could not resolve #${ticketId}: ${result.msg || ''}`,
      });
    }
  } catch (err) {
    await sock.sendMessage(callerJid, { text: `❌ Error: ${err.message}` });
  }
};

const checkUser = async (sock, callerJid, phone) => {
  try {
    const result = await api.adminGetUser(phone);
    if (!result.success || !result.user) {
      await sock.sendMessage(callerJid, { text: `❌ User not found: *${phone}*` });
      return;
    }
    const u = result.user;
    await sock.sendMessage(callerJid, {
      text:
        `👤 *User Info*\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `📛 *${u.full_name}*\n` +
        `📧 ${u.email}\n` +
        `📞 ${u.phone}\n` +
        `🆔 ${u.uid}\n` +
        `💰 ₦${Number(u.balance || 0).toLocaleString('en-NG', { minimumFractionDigits: 2 })}\n` +
        `📅 ${new Date(u.created_at).toLocaleDateString('en-NG')}\n` +
        `🔗 WA: ${u.whatsapp_number ? '✅ Linked' : '❌ Not linked'}\n` +
        `📊 Transactions: ${u.total_transactions || 0}\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `*FUND ${u.phone} <amt>* — Fund wallet\n` +
        `*CHAT ${u.phone}* — Start support`,
    });
  } catch (err) {
    await sock.sendMessage(callerJid, { text: `❌ Error: ${err.message}` });
  }
};

const fundUser = async (sock, callerJid, phone, amount) => {
  try {
    const amt = parseFloat(amount);
    if (isNaN(amt) || amt <= 0) {
      await sock.sendMessage(callerJid, { text: `❌ Invalid amount: ${amount}` });
      return;
    }
    await sock.sendMessage(callerJid, { text: `⏳ Funding ${phone}...` });
    const userResult = await api.adminGetUser(phone);
    if (!userResult.success) {
      await sock.sendMessage(callerJid, { text: `❌ User not found: ${phone}` });
      return;
    }
    const result = await api.adminFundWallet(
      userResult.user.uid, amt, process.env.BOT_ADMIN_KEY
    );
    if (result.success) {
      await sock.sendMessage(callerJid, {
        text:
          `✅ *Funded Successfully*\n` +
          `👤 ${userResult.user.full_name}\n` +
          `💰 +₦${amt.toLocaleString()}\n` +
          `💵 Balance: ₦${Number(result.newBalance || 0).toLocaleString()}`,
      });
      if (userResult.user.whatsapp_number) {
        try {
          await sock.sendMessage(`${userResult.user.whatsapp_number}@s.whatsapp.net`, {
            text:
              `💰 *Wallet Credited!*\n\n` +
              `₦${amt.toLocaleString()} added to your wallet.\n\n` +
              `Type *BALANCE* to verify.`,
          });
        } catch {}
      }
    } else {
      await sock.sendMessage(callerJid, {
        text: `❌ Failed: ${result.msg || 'Unknown error'}`,
      });
    }
  } catch (err) {
    await sock.sendMessage(callerJid, { text: `❌ Error: ${err.message}` });
  }
};

const broadcastMessage = async (sock, callerJid, message) => {
  try {
    await sock.sendMessage(callerJid, { text: `⏳ Sending broadcast...` });
    const sessions = getAllSessions();
    const linked   = sessions.filter(s => s.isLinked);
    const text     = `📢 *IA-Café Announcement*\n\n${message}\n\n_Automated message from IA-Café_`;
    let sent = 0, failed = 0;
    for (const s of linked) {
      try {
        await sock.sendMessage(s.jid, { text });
        sent++;
        await new Promise(r => setTimeout(r, 400));
      } catch { failed++; }
    }
    await sock.sendMessage(callerJid, {
      text:
        `✅ *Broadcast Complete*\n` +
        `📨 Sent: ${sent} | ❌ Failed: ${failed}\n` +
        `👥 Total: ${linked.length}`,
    });
  } catch (err) {
    await sock.sendMessage(callerJid, { text: `❌ Broadcast error: ${err.message}` });
  }
};

const getStats = async (sock, callerJid, period) => {
  try {
    const result = await api.adminGetStats(period);
    if (!result.success) {
      await sock.sendMessage(callerJid, { text: `❌ Could not fetch stats` });
      return;
    }
    const s = result.stats;
    await sock.sendMessage(callerJid, {
      text:
        `📊 *Stats — ${period.toUpperCase()}*\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `💰 Revenue: *₦${Number(s.total_revenue || 0).toLocaleString()}*\n` +
        `📦 Total: *${s.total_transactions || 0}*\n` +
        `✅ Success: *${s.successful || 0}*\n` +
        `❌ Failed: *${s.failed || 0}*\n` +
        `⏳ Pending: *${s.pending || 0}*\n` +
        `👥 Users: *${s.active_users || 0}*\n` +
        `━━━━━━━━━━━━━━━━━━━━━`,
    });
  } catch (err) {
    await sock.sendMessage(callerJid, { text: `❌ Error: ${err.message}` });
  }
};

const getOpenTickets = async (sock, callerJid) => {
  try {
    const result = await api.adminGetOpenTickets();
    if (!result.success || !result.tickets?.length) {
      await sock.sendMessage(callerJid, { text: `✅ No open tickets! All resolved.` });
      return;
    }
    const list = result.tickets.slice(0, 10).map((t, i) =>
      `${i + 1}. *#${t.id}* — ${t.subject}\n` +
      `    👤 ${t.user_name || 'Unknown'} | ${new Date(t.created_at).toLocaleDateString('en-NG')}`
    ).join('\n\n');
    await sock.sendMessage(callerJid, {
      text:
        `🎫 *Open Tickets (${result.tickets.length})*\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n\n` +
        `${list}\n\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `*RESOLVE <id>* to resolve`,
    });
  } catch (err) {
    await sock.sendMessage(callerJid, { text: `❌ Error: ${err.message}` });
  }
};

const getBotStatus = async (sock, callerJid) => {
  try {
    const sessions = getAllSessions();
    const linked   = sessions.filter(s => s.isLinked).length;
    const active   = sessions.filter(s => Date.now() - s.lastActivity < 5 * 60 * 1000).length;
    await sock.sendMessage(callerJid, {
      text:
        `🤖 *Bot Status*\n` +
        `━━━━━━━━━━━━━━━━━━━━━\n` +
        `${botState.isEnabled() ? '✅ Bot: ENABLED' : '🔴 Bot: DISABLED'}\n` +
        `👥 Sessions: *${sessions.length}*\n` +
        `🔗 Linked: *${linked}*\n` +
        `⚡ Active: *${active}*\n` +
        `💬 Paused Chats: *${humanSessions.size}*\n` +
        `⏰ Uptime: *${Math.floor(process.uptime() / 60)}m*\n` +
        `💾 Memory: *${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB*\n` +
        `━━━━━━━━━━━━━━━━━━━━━`,
    });
  } catch (err) {
    await sock.sendMessage(callerJid, { text: `❌ Error: ${err.message}` });
  }
};

const showAdminHelp = async (sock, callerJid) => {
  await sock.sendMessage(callerJid, {
    text:
      `👑 *Admin Commands*\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n\n` +
      `💬 *CHAT <phone>* — Start live chat\n` +
      `🔴 *END* — End (type in customer chat)\n` +
      `🔴 *END <phone>* — End from anywhere\n` +
      `📋 *CHATS* — Active chats\n` +
      `💬 *REPLY <phone> <msg>* — Send message\n\n` +
      `🤖 *ENABLE* — Enable bot\n` +
      `🔴 *DISABLE* — Disable bot\n\n` +
      `🎫 *TICKETS* — Open tickets\n` +
      `✅ *RESOLVE <id>* — Resolve ticket\n\n` +
      `👤 *CHECK <phone>* — User info\n` +
      `💵 *FUND <phone> <amt>* — Fund wallet\n` +
      `🚫 *BAN <phone>* — Ban user\n` +
      `✅ *UNBAN <phone>* — Unban user\n\n` +
      `📊 *STATS today/week* — Revenue\n` +
      `📢 *BROADCAST <msg>* — Send to all\n` +
      `🤖 *STATUS* — Bot info\n` +
      `━━━━━━━━━━━━━━━━━━━━━\n` +
      `💡 *How human chat works:*\n` +
      `Customer requests agent → bot pauses\n` +
      `You reply in their chat directly\n` +
      `Type *END* in their chat when done`,
  });
};

module.exports = {
  isAdmin,
  isBotEnabled,
  handleAdminMessage,
  isInHumanChat,
  getHumanChatData,
  forwardToAdmin,
  startHumanChat,
  endHumanChat,
  checkEndCommand,
  humanSessions,
};
