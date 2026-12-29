
'use strict';
const {
  STATES, getSession, setState,
  updateSession, linkUser, extractPhone,
} = require('./sessionStore');

const rateLimiter = require('../middleware/rateLimiter');
const brain       = require('../support/brain');
const validator   = require('../utils/validator');
const responses   = require('../config/responses');
const config      = require('../config/bot.config');
const kb          = require('../support/knowledgeBase');

const logger = (() => {
  try { return require('../utils/logger'); }
  catch {
    return {
      info:  (...a) => console.log('[MSG:INFO]',  ...a),
      warn:  (...a) => console.warn('[MSG:WARN]',  ...a),
      error: (...a) => console.error('[MSG:ERR]',  ...a),
      auth:  (...a) => console.log('[MSG:AUTH]',  ...a),
      bot:   (...a) => console.log('[MSG:BOT]',   ...a),
      msg:   (...a) => console.log('[MSG:MSG]',   ...a),
      api:   (...a) => console.log('[MSG:API]',   ...a),
      admin: (...a) => console.log('[MSG:ADM]',   ...a),
    };
  }
})();

const getAdminCtrl     = () => require('../controllers/adminController');
const getAuthCtrl      = () => require('../controllers/authController');
const getComplaintCtrl = () => require('../controllers/complaintController');
const getBalanceCtrl   = () => require('../controllers/balanceController');
const getFaqCtrl       = () => require('../controllers/faqController');
const getApiService    = () => require('../services/apiService');

/* ═══════════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════════ */

const extractText = (msg) => {
  try {
    const m = msg?.message;
    if (!m) return null;
    return (
      m.conversation                                    ||
      m.extendedTextMessage?.text                       ||
      m.imageMessage?.caption                           ||
      m.videoMessage?.caption                           ||
      m.documentMessage?.caption                        ||
      m.buttonsResponseMessage?.selectedDisplayText     ||
      m.listResponseMessage?.title                      ||
      m.templateButtonReplyMessage?.selectedDisplayText ||
      m.interactiveResponseMessage?.body?.text          ||
      null
    );
  } catch { return null; }
};

const getMessageType = (msg) => {
  try { return Object.keys(msg?.message || {})[0] || 'unknown'; }
  catch { return 'unknown'; }
};

const sendTyping = async (sock, jid) => {
  try {
    await sock.sendPresenceUpdate('composing', jid);
    await new Promise(r => setTimeout(r, 1000));
    await sock.sendPresenceUpdate('paused', jid);
  } catch { /* ignore */ }
};

const send = async (sock, jid, text) => {
  try {
    await sock.sendMessage(jid, { text: String(text).trim() });
  } catch {
    try {
      await new Promise(r => setTimeout(r, 2000));
      await sock.sendMessage(jid, { text: String(text).trim() });
    } catch (e) {
      logger.error('Send failed', e.message);
    }
  }
};

/* ═══════════════════════════════════════════════════════
   MAIN ENTRY
   ═══════════════════════════════════════════════════════ */

const handleMessage = async (sock, msg) => {
  try {
    if (!msg?.key?.remoteJid) return;
    if (msg.key.fromMe)       return;
    if (!msg.message)         return;

    const jid = msg.key.remoteJid;
    if (jid === 'status@broadcast') return;
    if (jid.endsWith('@g.us'))      return;

    const text    = extractText(msg);
    const msgType = getMessageType(msg);

    // Mark as read
    try { await sock.readMessages([msg.key]); } catch { /* ignore */ }

    // Rate limit
    const rate = rateLimiter.checkRateLimit(jid);
    if (!rate.allowed) {
      if (rate.warn) await send(sock, jid, responses.RATE_LIMITED());
      return;
    }

    let session     = getSession(jid);
    const adminCtrl = getAdminCtrl();

    /* ── ADMIN HANDLING ─────────────────────────────── */
    if (adminCtrl.isAdmin(jid)) {
      if (text) {
        // Check END command in any chat
        const endHandled = await adminCtrl.checkEndCommand(sock, jid, text.trim());
        if (endHandled) return;

        // Handle admin commands
        const handled = await adminCtrl.handleAdminMessage(sock, jid, text.trim());
        if (handled) return;
      }
      // Not a command — let admin test bot normally
    }

    /* ── BOT GLOBALLY DISABLED ──────────────────────── */
    if (!adminCtrl.isBotEnabled()) {
      // Only admin can use bot when disabled
      if (!adminCtrl.isAdmin(jid)) return;
    }

    /* ── CUSTOMER IN HUMAN CHAT ─────────────────────── */
    // Bot is PAUSED — admin replies manually
    if (adminCtrl.isInHumanChat(jid)) {
      if (!text) return;
      const t = text.trim().toLowerCase();

      // Customer can exit by typing MENU
      if (['menu', 'exit', 'back', 'stop'].includes(t)) {
        const phone = extractPhone(jid);
        adminCtrl.humanSessions.delete(phone);
        setState(jid, session.isLinked ? STATES.MAIN_MENU : STATES.IDLE);

        if (session.isLinked) {
          await send(sock, jid, responses.MAIN_MENU(session.user.full_name));
        } else {
          await send(sock, jid, `👋 You are back!\nType *MENU* to see options.`);
        }
        return;
      }

      // Bot paused — just track count, do NOT reply
      await adminCtrl.forwardToAdmin(sock, jid, session, text.trim());
      return;
    }

    /* ── NON-TEXT MESSAGE ───────────────────────────── */
    if (!text || !text.trim()) {
      await handleNonText(sock, jid, msgType);
      return;
    }

    const clean = text.trim();
    logger.msg(`[${jid.split('@')[0]}] "${clean}"`);

    /* ── SESSION TIMEOUT ────────────────────────────── */
    if (session.timedOut) {
      session.timedOut = false;
      await send(sock, jid, responses.SESSION_TIMEOUT());
    }

    /* ── AUTO-RECOGNIZE ─────────────────────────────── */
    if (!session.isLinked && session.state === STATES.IDLE) {
      try {
        const phone  = jid.replace('@s.whatsapp.net', '').replace('@lid', '');
        const result = await getApiService().getUserByWhatsApp(phone);
        if (result.success && result.user) {
          linkUser(jid, result.user);
          session = getSession(jid);
          logger.auth(`Auto-recognized: ${result.user.full_name}`);
        }
      } catch { /* not found */ }
    }

    /* ── GLOBAL COMMANDS ────────────────────────────── */
    const globalDone = await handleGlobal(sock, jid, session, clean);
    if (globalDone) return;

    /* ── STATE ROUTER ───────────────────────────────── */
    await routeByState(sock, jid, session, clean);

  } catch (err) {
    logger.error('handleMessage crash', err.message);
    try {
      await sock.sendMessage(msg?.key?.remoteJid, { text: responses.ERROR() });
    } catch { /* ignore */ }
  }
};

/* ═══════════════════════════════════════════════════════
   GLOBAL COMMANDS
   ═══════════════════════════════════════════════════════ */

const handleGlobal = async (sock, jid, session, text) => {
  const t = text.toLowerCase().trim();

  if (validator.isMenuCommand(t)) {
    await showMenu(sock, jid, session);
    return true;
  }

  if (validator.isCancel(t) && session.state !== STATES.IDLE) {
    setState(jid, session.isLinked ? STATES.MAIN_MENU : STATES.IDLE);
    await send(sock, jid, responses.CANCELLED());
    return true;
  }

  if (t === 'balance' || t === 'bal') {
    if (!session.isLinked) { await promptLink(sock, jid); return true; }
    await getBalanceCtrl().checkBalance(sock, jid, session);
    return true;
  }

  if (['transactions', 'trx', 'history'].includes(t)) {
    if (!session.isLinked) { await promptLink(sock, jid); return true; }
    await getBalanceCtrl().viewTransactions(sock, jid, session);
    return true;
  }

  if (t === 'more') {
    if (!session.isLinked) { await promptLink(sock, jid); return true; }
    await getBalanceCtrl().loadMoreTransactions(sock, jid, session);
    return true;
  }

  if (['agent', 'human', '6'].includes(t)) {
    await handleHumanHandoff(sock, jid, session);
    return true;
  }

  if (['link', 'connect'].includes(t)) {
    if (session.isLinked) {
      await send(sock, jid, `✅ Already linked to *${session.user.full_name}*\n\nType *MENU* to continue.`);
      return true;
    }
    await getAuthCtrl().startLinking(sock, jid, session);
    return true;
  }

  if (t === 'unlink') {
    if (!session.isLinked) {
      await send(sock, jid, `❌ No account linked.\nType *LINK* to connect.`);
      return true;
    }
    await getAuthCtrl().handleUnlink(sock, jid, session, text);
    return true;
  }

  if (['referral', 'refer'].includes(t)) {
    if (!session.isLinked) { await promptLink(sock, jid); return true; }
    await getBalanceCtrl().showReferralInfo(sock, jid, session);
    return true;
  }

  if (['fix', 'requery'].includes(t)) {
    if (!session.isLinked) { await promptLink(sock, jid); return true; }
    if (session.context?.selectedTransaction) {
      await handleQuickFix(sock, jid, session);
      return true;
    }
    await getComplaintCtrl().showComplaintMenu(sock, jid, session);
    return true;
  }

  if (t === 'resend' && session.state === STATES.AWAITING_OTP) {
    await getAuthCtrl().handleOtpInput(sock, jid, session, 'resend');
    return true;
  }

  if (t.startsWith('ticket')) {
    const id = brain.extractTicketId(text);
    if (id && session.isLinked) {
      await handleTicketCheck(sock, jid, session, id);
      return true;
    }
  }

  if (['price', 'pricing', 'prices', 'data price'].includes(t)) {
    await handlePricingQuery(sock, jid, text);
    return true;
  }

  return false;
};

/* ═══════════════════════════════════════════════════════
   STATE ROUTER
   ═══════════════════════════════════════════════════════ */

const routeByState = async (sock, jid, session, text) => {
  switch (session.state) {

    case STATES.IDLE:
      await handleIdle(sock, jid, session, text);
      break;

    case STATES.LINKING_METHOD:
      await getAuthCtrl().handleMethodSelection(sock, jid, session, text);
      break;
    case STATES.LINKING_PHONE:
      await getAuthCtrl().handlePhoneInput(sock, jid, session, text);
      break;
    case STATES.LINKING_EMAIL:
      await getAuthCtrl().handleEmailInput(sock, jid, session, text);
      break;
    case STATES.LINKING_CODE:
      await getAuthCtrl().handleCodeInput(sock, jid, session, text);
      break;
    case STATES.AWAITING_OTP:
      await getAuthCtrl().handleOtpInput(sock, jid, session, text);
      break;
    case STATES.UNLINK_CONFIRM:
      await getAuthCtrl().handleUnlink(sock, jid, session, text);
      break;

    case STATES.MAIN_MENU:
      await handleMainMenu(sock, jid, session, text);
      break;

    case STATES.COMPLAINT_MENU:
      await getComplaintCtrl().handleComplaintSelection(sock, jid, session, text);
      break;
    case STATES.COMPLAINT_DETAIL:
      await handleComplaintDetail(sock, jid, session, text);
      break;
    case STATES.AWAITING_REF:
      await getComplaintCtrl().handleRefInput(sock, jid, session, text);
      break;

    case STATES.FAQ_MENU:
      await getFaqCtrl().handleFaqSelection(sock, jid, session, text);
      break;
    case STATES.FAQ_QUESTION:
      await getFaqCtrl().handleFreeQuestion(sock, jid, session, text);
      break;

    case STATES.ACCOUNT_MENU:
      await getBalanceCtrl().handleAccountMenu(sock, jid, session, text);
      break;

    case STATES.TRANSACTION_LIST:
      await getBalanceCtrl().viewTransactionDetail(sock, jid, session, text);
      break;

    case STATES.HUMAN_CHAT:
      // Should not reach here — handled above
      // But if it does — ignore silently
      break;

    default:
      await handleSmart(sock, jid, session, text);
      break;
  }
};

/* ═══════════════════════════════════════════════════════
   STATE HANDLERS
   ═══════════════════════════════════════════════════════ */

const handleIdle = async (sock, jid, session, text) => {
  await sendTyping(sock, jid);
  await send(sock, jid,
    `👋 *Welcome to IA-Café Support!*\n\n` +
    `I'm your 24/7 virtual assistant 🤖\n\n` +
    `To get started, I need to link your WhatsApp ` +
    `to your IA-Café account.\n\n` +
    `_It only takes 1 minute_ ✅`
  );
  await new Promise(r => setTimeout(r, 500));
  await send(sock, jid, responses.NOT_LINKED());
  setState(jid, STATES.LINKING_METHOD);
};

const showMenu = async (sock, jid, session) => {
  await sendTyping(sock, jid);
  if (!session.isLinked) {
    await send(sock, jid, responses.WELCOME());
    await new Promise(r => setTimeout(r, 400));
    await send(sock, jid, responses.NOT_LINKED());
    setState(jid, STATES.LINKING_METHOD);
  } else {
    await send(sock, jid, responses.MAIN_MENU(session.user.full_name));
    setState(jid, STATES.MAIN_MENU);
  }
};

const handleMainMenu = async (sock, jid, session, text) => {
  const num = parseInt(text.trim());
  if (!isNaN(num)) {
    switch (num) {
      case 1: await getComplaintCtrl().showComplaintMenu(sock, jid, session); return;
      case 2: await getBalanceCtrl().checkBalance(sock, jid, session);        return;
      case 3: await getBalanceCtrl().viewTransactions(sock, jid, session);    return;
      case 4: await getFaqCtrl().showFaqMenu(sock, jid, session);             return;
      case 5: await getBalanceCtrl().showAccountMenu(sock, jid, session);     return;
      case 6: await handleHumanHandoff(sock, jid, session);                   return;
      default:
        await send(sock, jid, `❌ Please reply with *1 to 6*\n\nType *MENU* to see options`);
        return;
    }
  }
  await handleSmart(sock, jid, session, text);
};

const handleComplaintDetail = async (sock, jid, session, text) => {
  const ctx = session.context || {};

  if (ctx.awaitingConfirm) {
    await getComplaintCtrl().handleComplaintConfirm(sock, jid, session, text);
    return;
  }

  if (ctx.awaitingTxSelection) {
    const num = parseInt(text.trim());
    if (!isNaN(num) && ctx.recentTransactions?.[num - 1]) {
      const tx = ctx.recentTransactions[num - 1];
      updateSession(jid, {
        context: {
          ...ctx,
          pendingTransaction:  tx,
          awaitingConfirm:     true,
          awaitingTxSelection: false,
        },
      });
      await send(sock, jid,
        `You selected:\n` +
        `📦 *${tx.type?.toUpperCase()}* — ₦${Number(tx.amount).toLocaleString()}\n` +
        `📅 ${new Date(tx.created_at).toLocaleString('en-NG')}\n\n` +
        `Is this the transaction with the issue?\n\n` +
        `Type *YES* to fix or *NO* to enter reference`
      );
      return;
    }
    await getComplaintCtrl().handleRefInput(sock, jid, session, text);
    return;
  }

  if (ctx.awaitingDescription || ctx.awaitingFundingDetails) {
    await getComplaintCtrl().handleDescriptionInput(sock, jid, session, text);
    return;
  }

  await handleSmart(sock, jid, session, text);
};

const handleSmart = async (sock, jid, session, text) => {
  const pricingWords = ['price', 'how much', 'cost', 'data price', 'gb', 'mb', 'pricing'];
  if (pricingWords.some(k => text.toLowerCase().includes(k))) {
    await handlePricingQuery(sock, jid, text);
    return;
  }

  const { intent, confidence } = brain.detectIntent(text);
  logger.msg(`Intent: ${intent} (${Math.round(confidence * 100)}%)`);

  if (confidence < 0.6) {
    await send(sock, jid, responses.NOT_UNDERSTOOD());
    return;
  }

  const publicIntents = ['GREETING', 'MENU', 'QUESTION', 'CANCEL'];
  if (!publicIntents.includes(intent) && !session.isLinked) {
    await promptLink(sock, jid);
    return;
  }

  switch (intent) {
    case 'GREETING':
    case 'MENU':
      await showMenu(sock, jid, session);
      break;
    case 'BALANCE':
      await getBalanceCtrl().checkBalance(sock, jid, session);
      break;
    case 'TRANSACTION':
      await getBalanceCtrl().viewTransactions(sock, jid, session);
      break;
    case 'DATA_ISSUE':
      await getComplaintCtrl().routeComplaint(sock, jid, session, 'data');
      break;
    case 'AIRTIME_ISSUE':
      await getComplaintCtrl().routeComplaint(sock, jid, session, 'airtime');
      break;
    case 'ELECTRICITY_ISSUE':
      await getComplaintCtrl().routeComplaint(sock, jid, session, 'electricity');
      break;
    case 'CABLE_ISSUE':
      await getComplaintCtrl().routeComplaint(sock, jid, session, 'cable');
      break;
    case 'DEDUCTION_ISSUE':
      await getComplaintCtrl().routeComplaint(sock, jid, session, 'deduction');
      break;
    case 'FUNDING_ISSUE':
      await getComplaintCtrl().routeComplaint(sock, jid, session, 'funding');
      break;
    case 'COMPLAINT':
      await getComplaintCtrl().showComplaintMenu(sock, jid, session);
      break;
    case 'QUESTION': {
      const answer = kb.search(text);
      if (answer) {
        await sendTyping(sock, jid);
        await send(sock, jid, answer + '\n\n_Type *MENU* to go back_');
      } else {
        await getFaqCtrl().handleFreeQuestion(sock, jid, session, text);
      }
      break;
    }
    case 'REFERRAL':
      await getBalanceCtrl().showReferralInfo(sock, jid, session);
      break;
    case 'REQUERY':
      await getComplaintCtrl().showComplaintMenu(sock, jid, session);
      break;
    case 'TICKET': {
      const id = brain.extractTicketId(text);
      if (id) {
        await handleTicketCheck(sock, jid, session, id);
      } else {
        await send(sock, jid, `Please provide your ticket number.\nExample: *TICKET 123*`);
      }
      break;
    }
    case 'ACCOUNT_ISSUE':
      await getBalanceCtrl().showAccountMenu(sock, jid, session);
      break;
    case 'HUMAN':
      await handleHumanHandoff(sock, jid, session);
      break;
    case 'CANCEL':
      setState(jid, session.isLinked ? STATES.MAIN_MENU : STATES.IDLE);
      await send(sock, jid, responses.CANCELLED());
      break;
    default:
      await send(sock, jid, responses.NOT_UNDERSTOOD());
      break;
  }
};

/* ═══════════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════════ */

const promptLink = async (sock, jid) => {
  await send(sock, jid,
    `🔗 *Account Not Linked*\n\n` +
    `I need to verify your identity first.\n\n` +
    `Type *LINK* to connect your WhatsApp ` +
    `to your IA-Café account.\n\n` +
    `_It only takes 1 minute_ ✅`
  );
  setState(jid, STATES.IDLE);
};

const handleHumanHandoff = async (sock, jid, session) => {
  await getAdminCtrl().startHumanChat(sock, jid, session);
};

const handleTicketCheck = async (sock, jid, session, ticketId) => {
  if (!session.isLinked) { await promptLink(sock, jid); return; }
  await sendTyping(sock, jid);
  await send(sock, jid, `🔍 _Checking ticket #${ticketId}..._`);
  const result = await getApiService().getTicket(ticketId, session.user.uid);
  if (!result.success || !result.ticket) {
    await send(sock, jid, `❌ Ticket *#${ticketId}* not found.\n\nType *MENU* to go back`);
    return;
  }
  await send(sock, jid, responses.TICKET_STATUS(result.ticket));
};

const handleQuickFix = async (sock, jid, session) => {
  const tx = session.context?.selectedTransaction;
  if (!tx) { await getComplaintCtrl().showComplaintMenu(sock, jid, session); return; }
  await sendTyping(sock, jid);
  await send(sock, jid, responses.FIXING());
  const result = await getApiService().requeryTransaction(tx.transaction_ref, session.user.uid);
  if (result.success) {
    await send(sock, jid, responses.FIX_SUCCESS(tx.type));
    setState(jid, STATES.MAIN_MENU);
  } else {
    await getComplaintCtrl().escalateComplaint(sock, jid, session, {
      transaction:     tx,
      issue:           'Service not delivered',
      customerMessage: 'Customer requested fix from transaction history',
      autoFixResult:   'Requery failed',
    });
  }
};

const handlePricingQuery = async (sock, jid, text) => {
  await sendTyping(sock, jid);
  const t = text.toLowerCase();
  let network = null;
  if (t.includes('mtn'))     network = 'MTN';
  else if (t.includes('airtel'))   network = 'Airtel';
  else if (t.includes('glo'))      network = 'Glo';
  else if (t.includes('9mobile'))  network = '9mobile';
  const sizeMatch = t.match(/(\d+(?:\.\d+)?)\s*(gb|mb)/i);
  const size = sizeMatch ? `${sizeMatch[1]}${sizeMatch[2].toUpperCase()}` : null;
  let msg = `📊 *IA-Café Pricing*\n\n`;
  if (network) msg += `📡 Network: *${network}*\n`;
  if (size)    msg += `📦 Size: *${size}*\n`;
  msg +=
    `\nFor complete pricing:\n` +
    `🌐 *iacafe.com.ng/pricing*\n\n` +
    `📱 *Networks:* MTN | Airtel | Glo | 9mobile\n\n` +
    `📦 *Services:*\n` +
    `✅ Data Plans | ✅ Airtime\n` +
    `✅ Electricity | ✅ Cable TV\n` +
    `✅ Exam Pins\n\n` +
    `_Type *MENU* to go back_`;
  await send(sock, jid, msg);
};

const handleNonText = async (sock, jid, msgType) => {
  const silent = [
    'protocolMessage',
    'senderKeyDistributionMessage',
    'reactionMessage',
    'pollCreationMessage',
    'pollUpdateMessage',
  ];
  if (silent.includes(msgType)) return;

  switch (msgType) {
    case 'imageMessage':
    case 'documentMessage':
      await send(sock, jid,
        `📎 I received your file.\n\nPlease type your issue in text.\nType *MENU* to see options.`
      );
      break;
    case 'audioMessage':
      await send(sock, jid,
        `🎤 I received your voice note.\n\nPlease type your issue instead.\nType *MENU* to see options.`
      );
      break;
    case 'stickerMessage':
      await send(sock, jid, `😊 Nice sticker!\n\nType *MENU* to see how I can help.`);
      break;
    case 'contactMessage':
      await send(sock, jid,
        `📇 I received a contact.\n\nPlease type your issue in text.\nType *MENU* to see options.`
      );
      break;
    case 'locationMessage':
      await send(sock, jid,
        `📍 I received your location.\n\nPlease type your issue in text.\nType *MENU* to see options.`
      );
      break;
    default:
      await send(sock, jid, `Type *MENU* to see how I can help you 😊`);
      break;
  }
};

module.exports = { handleMessage };
