/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — API Service
   All calls to your IA-Café server go through here
   ═══════════════════════════════════════════════════════ */

const axios = require('axios');
const { SERVER_URL, BOT_SECRET } = require('../config/bot.config');
const logger = require('../utils/logger');

// ── Axios Instance ────────────────────────────────────
const api = axios.create({
  baseURL: SERVER_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
    'x-bot-secret': BOT_SECRET,
    'x-bot-source': 'whatsapp',
  }
});

// ── Request Interceptor ───────────────────────────────
api.interceptors.request.use((config) => {
  logger.api(`→ ${config.method?.toUpperCase()} ${config.url}`);
  return config;
});

// ── Response Interceptor ──────────────────────────────
api.interceptors.response.use(
  (response) => {
    logger.api(`← ${response.status} ${response.config.url}`);
    return response;
  },
  (error) => {
    logger.error(`API Error: ${error.config?.url}`, {
      status: error.response?.status,
      message: error.response?.data?.msg || error.message,
    });
    return Promise.reject(error);
  }
);

// ═══════════════════════════════════════════════════════
// AUTH METHODS
// ═══════════════════════════════════════════════════════

// Find user by phone number
const findUserByPhone = async (phone) => {
  try {
    const { data } = await api.get(`/api/bot/user/by-phone/${phone}`);
    return data;
  } catch (err) {
    return { success: false, msg: err.response?.data?.msg || 'User not found' };
  }
};

// Find user by email
const findUserByEmail = async (email) => {
  try {
    const { data } = await api.get(`/api/bot/user/by-email/${email}`);
    return data;
  } catch (err) {
    return { success: false, msg: err.response?.data?.msg || 'User not found' };
  }
};

// Verify linking code (from website)
const verifyLinkCode = async (code, whatsappNumber) => {
  try {
    const { data } = await api.post('/api/bot/verify-link-code', {
      code,
      whatsappNumber
    });
    return data;
  } catch (err) {
    return { success: false, msg: err.response?.data?.msg || 'Invalid code' };
  }
};

// Link WhatsApp number to user account
const linkWhatsApp = async (uid, whatsappNumber) => {
  try {
    const { data } = await api.post('/api/bot/link-whatsapp', {
      uid,
      whatsappNumber
    });
    return data;
  } catch (err) {
    return { success: false, msg: err.response?.data?.msg || 'Link failed' };
  }
};

// Unlink WhatsApp
const unlinkWhatsApp = async (uid) => {
  try {
    const { data } = await api.post('/api/bot/unlink-whatsapp', { uid });
    return data;
  } catch (err) {
    return { success: false, msg: err.response?.data?.msg || 'Unlink failed' };
  }
};

// Get user by WhatsApp number (for auto-recognition)
const getUserByWhatsApp = async (whatsappNumber) => {
  try {
    const { data } = await api.get(`/api/bot/user/by-whatsapp/${whatsappNumber}`);
    return data;
  } catch (err) {
    return { success: false };
  }
};

// Send OTP to user
const sendOtp = async (uid, method) => {
  try {
    const { data } = await api.post('/api/bot/send-otp', { uid, method });
    return data;
  } catch (err) {
    return { success: false, msg: err.response?.data?.msg || 'Failed to send OTP' };
  }
};

// Verify OTP
const verifyOtp = async (uid, otp) => {
  try {
    const { data } = await api.post('/api/bot/verify-otp', { uid, otp });
    return data;
  } catch (err) {
    return { success: false, msg: err.response?.data?.msg || 'Invalid OTP' };
  }
};

// ═══════════════════════════════════════════════════════
// ACCOUNT METHODS
// ═══════════════════════════════════════════════════════

// Get user balance
const getUserBalance = async (uid) => {
  try {
    const { data } = await api.get(`/api/bot/balance/${uid}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch balance' };
  }
};

// Get user account details
const getUserDetails = async (uid) => {
  try {
    const { data } = await api.get(`/api/bot/user/${uid}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch account details' };
  }
};

// Request password reset
const requestPasswordReset = async (email) => {
  try {
    const { data } = await api.post('/forgot', { email });
    return { success: true };
  } catch (err) {
    return { success: false, msg: 'Could not send reset email' };
  }
};

// Get referral info
const getReferralInfo = async (uid) => {
  try {
    const { data } = await api.get(`/api/bot/referrals/${uid}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch referral info' };
  }
};

// ═══════════════════════════════════════════════════════
// TRANSACTION METHODS
// ═══════════════════════════════════════════════════════

// Get recent transactions
const getTransactions = async (uid, limit = 5) => {
  try {
    const { data } = await api.get(`/api/bot/transactions/${uid}?limit=${limit}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch transactions' };
  }
};

// Get single transaction by reference
const getTransaction = async (uid, ref) => {
  try {
    const { data } = await api.get(`/api/bot/transaction/${uid}/${ref}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Transaction not found' };
  }
};

// Get latest failed/pending transaction
const getLatestProblemTransaction = async (uid, type = null) => {
  try {
    const url = type 
      ? `/api/bot/transaction/latest-problem/${uid}?type=${type}`
      : `/api/bot/transaction/latest-problem/${uid}`;
    const { data } = await api.get(url);
    return data;
  } catch (err) {
    return { success: false, msg: 'No problem transactions found' };
  }
};

// Requery a transaction
const requeryTransaction = async (transactionRef, uid) => {
  try {
    const { data } = await api.post('/api/requery', {
      transaction_ref: transactionRef,
      uid,
      source: 'bot'
    });
    return data;
  } catch (err) {
    return { success: false, msg: 'Requery failed' };
  }
};

// ═══════════════════════════════════════════════════════
// TICKET METHODS
// ═══════════════════════════════════════════════════════

// Create support ticket
const createTicket = async (uid, subject, description, transactionRef = null) => {
  try {
    const { data } = await api.post('/api/tickets', {
      uid,
      subject,
      description,
      transaction_ref: transactionRef,
      source: 'whatsapp_bot',
    });
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not create ticket' };
  }
};

// Get ticket by ID
const getTicket = async (ticketId, uid) => {
  try {
    const { data } = await api.get(`/api/bot/ticket/${ticketId}/${uid}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Ticket not found' };
  }
};

// Get user tickets
const getUserTickets = async (uid) => {
  try {
    const { data } = await api.get(`/api/bot/tickets/${uid}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch tickets' };
  }
};

// ═══════════════════════════════════════════════════════
// PRICING METHODS
// ═══════════════════════════════════════════════════════

// Get pricing info
const getPricing = async (category = null) => {
  try {
    const url = category ? `/api/pricing?category=${category}` : '/api/pricing';
    const { data } = await api.get(url);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch pricing' };
  }
};

// ═══════════════════════════════════════════════════════
// ADMIN METHODS
// ═══════════════════════════════════════════════════════

// Fund user wallet (admin only)
const adminFundWallet = async (uid, amount, adminKey) => {
  try {
    const { data } = await api.post('/api/admin/manual-funding', {
      uid,
      amount,
      adminKey,
      source: 'whatsapp_bot_admin',
    });
    return data;
  } catch (err) {
    return { success: false, msg: 'Funding failed' };
  }
};

// Get user by phone (admin lookup)
const adminGetUser = async (phone) => {
  try {
    const { data } = await api.get(`/api/bot/admin/user/${phone}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'User not found' };
  }
};

// Get open tickets (admin)
const adminGetOpenTickets = async () => {
  try {
    const { data } = await api.get('/api/bot/admin/tickets/open');
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch tickets' };
  }
};

// Resolve ticket (admin)
const adminResolveTicket = async (ticketId) => {
  try {
    const { data } = await api.post(`/api/bot/admin/ticket/resolve/${ticketId}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not resolve ticket' };
  }
};

// Get today stats (admin)
const adminGetStats = async (period = 'today') => {
  try {
    const { data } = await api.get(`/api/bot/admin/stats?period=${period}`);
    return data;
  } catch (err) {
    return { success: false, msg: 'Could not fetch stats' };
  }
};

module.exports = {
  // Auth
  findUserByPhone,
  findUserByEmail,
  verifyLinkCode,
  linkWhatsApp,
  unlinkWhatsApp,
  getUserByWhatsApp,
  sendOtp,
  verifyOtp,

  // Account
  getUserBalance,
  getUserDetails,
  requestPasswordReset,
  getReferralInfo,

  // Transactions
  getTransactions,
  getTransaction,
  getLatestProblemTransaction,
  requeryTransaction,

  // Tickets
  createTicket,
  getTicket,
  getUserTickets,

  // Pricing
  getPricing,

  // Admin
  adminFundWallet,
  adminGetUser,
  adminGetOpenTickets,
  adminResolveTicket,
  adminGetStats,
};
