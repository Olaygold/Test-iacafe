/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — Balance & Account Controller
   ═══════════════════════════════════════════════════════ */

const { STATES, setState, updateSession } = require('../core/sessionStore');
const api = require('../services/apiService');
const responses = require('../config/responses');
const validator = require('../utils/validator');
const logger = require('../utils/logger');

// ── Typing Indicator ──────────────────────────────────
const sendTyping = async (sock, from) => {
  await sock.sendPresenceUpdate('composing', from);
  await new Promise(r => setTimeout(r, 1500));
  await sock.sendPresenceUpdate('paused', from);
};

// ── Check Balance ─────────────────────────────────────
const checkBalance = async (sock, from, session) => {
  const uid = session.user.uid;

  await sendTyping(sock, from);

  // Get balance from server
  const result = await api.getUserBalance(uid);

  if (!result.success) {
    await sock.sendMessage(from, {
      text: `⚠️ Could not fetch your balance right now.\nPlease try again in a moment.\n\nType *MENU* to go back`
    });
    return;
  }

  // Get referral balance too
  const refResult = await api.getReferralInfo(uid);
  const referralBalance = refResult.success ? refResult.referralBalance || 0 : 0;

  await sock.sendMessage(from, {
    text: responses.BALANCE(
      session.user.full_name,
      result.balance,
      referralBalance
    )
  });

  logger.info(`Balance checked: ${from} → ₦${result.balance}`);
};

// ── View Transactions ─────────────────────────────────
const viewTransactions = async (sock, from, session, limit = 5) => {
  const uid = session.user.uid;

  await sendTyping(sock, from);
  await sock.sendMessage(from, { text: `📋 _Fetching your transactions..._` });

  const result = await api.getTransactions(uid, limit);

  if (!result.success) {
    await sock.sendMessage(from, {
      text: `⚠️ Could not fetch transactions. Please try again.\n\nType *MENU* to go back`
    });
    return;
  }

  await sendTyping(sock, from);
  await sock.sendMessage(from, {
    text: responses.TRANSACTION_LIST(result.transactions)
  });

  // Save to session context for detail lookup
  if (result.transactions?.length > 0) {
    updateSession(from, {
      state: STATES.TRANSACTION_LIST,
      context: {
        ...session.context,
        loadedTransactions: result.transactions,
      }
    });
  }

  logger.info(`Transactions viewed: ${from}`);
};

// ── View Transaction Detail ───────────────────────────
const viewTransactionDetail = async (sock, from, session, input) => {
  const { loadedTransactions } = session.context;

  let transaction = null;

  // Check if they selected a number from list
  const num = parseInt(input);
  if (!isNaN(num) && loadedTransactions) {
    transaction = loadedTransactions[num - 1];
  }

  // Check if they typed a reference
  if (!transaction) {
    const ref = input.trim().toUpperCase();
    const result = await api.getTransaction(session.user.uid, ref);
    if (result.success) transaction = result.transaction;
  }

  if (!transaction) {
    await sock.sendMessage(from, {
      text: `❌ Transaction not found.\n\nType a number from the list or enter a transaction reference.\nType *MENU* to go back.`
    });
    return;
  }

  await sock.sendMessage(from, {
    text: responses.TRANSACTION_DETAIL(transaction)
  });

  // Save for potential fix
  updateSession(from, {
    context: {
      ...session.context,
      selectedTransaction: transaction,
    }
  });
};

// ── Load More Transactions ─────────────────────────────
const loadMoreTransactions = async (sock, from, session) => {
  await viewTransactions(sock, from, session, 10);
};

// ── Account Details ───────────────────────────────────
const showAccountDetails = async (sock, from, session) => {
  const uid = session.user.uid;

  await sendTyping(sock, from);
  const result = await api.getUserDetails(uid);

  if (!result.success) {
    await sock.sendMessage(from, {
      text: `⚠️ Could not fetch account details. Please try again.\n\nType *MENU* to go back`
    });
    return;
  }

  await sock.sendMessage(from, {
    text: responses.ACCOUNT_DETAILS(result.user)
  });
};

// ── Show Account Menu ──────────────────────────────────
const showAccountMenu = async (sock, from, session) => {
  setState(from, STATES.ACCOUNT_MENU);
  await sock.sendMessage(from, { text: responses.ACCOUNT_MENU() });
};

// ── Handle Account Menu Selection ─────────────────────
const handleAccountMenu = async (sock, from, session, text) => {
  const option = parseInt(text);

  switch (option) {
    case 1:
      await showAccountDetails(sock, from, session);
      break;

    case 2:
      await sendPasswordReset(sock, from, session);
      break;

    case 3:
      // Unlink — handled by auth controller
      await sock.sendMessage(from, {
        text: responses.UNLINK_CONFIRM()
      });
      setState(from, STATES.UNLINK_CONFIRM);
      break;

    case 4:
      await showReferralInfo(sock, from, session);
      break;

    default:
      await sock.sendMessage(from, {
        text: `❌ Invalid option. Please reply with *1*, *2*, *3*, or *4*`
      });
  }
};

// ── Send Password Reset ───────────────────────────────
const sendPasswordReset = async (sock, from, session) => {
  await sendTyping(sock, from);

  const result = await api.requestPasswordReset(session.user.email);

  const resetLink = `${process.env.SERVER_URL || 'https://iacafe.com.ng'}/forgot`;

  await sock.sendMessage(from, {
    text: responses.PASSWORD_RESET(resetLink)
  });

  logger.info(`Password reset sent: ${from}`);
};

// ── Show Referral Info ─────────────────────────────────
const showReferralInfo = async (sock, from, session) => {
  const uid = session.user.uid;

  await sendTyping(sock, from);
  const result = await api.getReferralInfo(uid);

  if (!result.success) {
    await sock.sendMessage(from, {
      text: `⚠️ Could not fetch referral info. Please try again.\n\nType *MENU* to go back`
    });
    return;
  }

  const referralLink = `https://iacafe.com.ng/register?ref=${uid}`;

  await sock.sendMessage(from, {
    text: `
🎯 *Your Referral Info*

💰 Referral Balance: *₦${Number(result.referralBalance || 0).toLocaleString('en-NG', { minimumFractionDigits: 2 })}*
👥 Total Referrals: *${result.totalReferrals || 0}*
✅ Claimed: *${result.claimed || 0}*
⏳ Pending: *${result.pending || 0}*

🔗 *Your Referral Link:*
${referralLink}

Share this link with friends and earn 
bonus when they register and transact! 💪

Type *MENU* to go back
`.trim()
  });

  logger.info(`Referral info viewed: ${from}`);
};

module.exports = {
  checkBalance,
  viewTransactions,
  viewTransactionDetail,
  loadMoreTransactions,
  showAccountDetails,
  showAccountMenu,
  handleAccountMenu,
  sendPasswordReset,
  showReferralInfo,
};
