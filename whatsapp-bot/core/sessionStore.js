
'use strict';
const { SESSION_TIMEOUT } = require('../config/bot.config');

const STATES = {
  IDLE:             'IDLE',
  LINKING_METHOD:   'LINKING_METHOD',
  LINKING_PHONE:    'LINKING_PHONE',
  LINKING_EMAIL:    'LINKING_EMAIL',
  LINKING_CODE:     'LINKING_CODE',
  AWAITING_OTP:     'AWAITING_OTP',
  UNLINK_CONFIRM:   'UNLINK_CONFIRM',
  MAIN_MENU:        'MAIN_MENU',
  COMPLAINT_MENU:   'COMPLAINT_MENU',
  COMPLAINT_DETAIL: 'COMPLAINT_DETAIL',
  AWAITING_REF:     'AWAITING_REF',
  HUMAN_CHAT:       'HUMAN_CHAT',
  FAQ_MENU:         'FAQ_MENU',
  FAQ_QUESTION:     'FAQ_QUESTION',
  ACCOUNT_MENU:     'ACCOUNT_MENU',
  TRANSACTION_LIST: 'TRANSACTION_LIST',
};

const sessions = new Map();
const phoneMap  = new Map(); // phone → jid

const extractPhone = (jid) => {
  if (!jid) return null;
  const raw = jid
    .replace('@s.whatsapp.net', '')
    .replace('@lid', '')
    .replace(/\D/g, '');
  return raw || null;
};

const findByPhone = (phone) => {
  if (!phone) return null;
  const mappedJid = phoneMap.get(phone);
  if (mappedJid && sessions.has(mappedJid)) return mappedJid;
  for (const [jid, s] of sessions.entries()) {
    if (s.phone === phone) return jid;
  }
  return null;
};

const createSession = (jid) => {
  const phone = extractPhone(jid);
  const s = {
    jid,
    phone,
    state:           STATES.IDLE,
    user:            null,
    isLinked:        false,
    pendingOtp:      null,
    otpExpiry:       null,
    otpAttempts:     0,
    otpMethod:       null,
    pendingUserId:   null,
    pendingUserData: null,
    context:         {},
    createdAt:       Date.now(),
    lastActivity:    Date.now(),
    messageCount:    0,
    timedOut:        false,
  };
  sessions.set(jid, s);
  if (phone) phoneMap.set(phone, jid);
  return s;
};

const getSession = (jid) => {
  // Direct lookup
  if (sessions.has(jid)) {
    const s   = sessions.get(jid);
    const now = Date.now();
    if (now - s.lastActivity > SESSION_TIMEOUT && s.state !== STATES.IDLE) {
      s.previousState = s.state;
      s.state         = STATES.IDLE;
      s.context       = {};
      s.timedOut      = true;
    }
    return s;
  }

  // Try phone lookup
  const phone     = extractPhone(jid);
  const existJid  = phone ? findByPhone(phone) : null;
  if (existJid) {
    const s = sessions.get(existJid);
    // Register new jid alias
    sessions.set(jid, s);
    s.jid = jid;
    if (phone) phoneMap.set(phone, jid);
    return s;
  }

  return createSession(jid);
};

const updateSession = (jid, updates) => {
  const s = getSession(jid);
  Object.assign(s, updates, {
    lastActivity: Date.now(),
    messageCount: (s.messageCount || 0) + 1,
    timedOut:     false,
  });
  sessions.set(s.jid || jid, s);
  return s;
};

const setState = (jid, newState, context = {}) => {
  const s         = getSession(jid);
  s.previousState = s.state;
  s.state         = newState;
  s.lastActivity  = Date.now();
  s.timedOut      = false;
  if (Object.keys(context).length > 0) {
    s.context = { ...s.context, ...context };
  }
  sessions.set(s.jid || jid, s);
  return s;
};

const linkUser = (jid, userData) => {
  const s      = getSession(jid);
  s.user       = userData;
  s.isLinked   = true;
  s.state      = STATES.MAIN_MENU;
  s.lastActivity = Date.now();
  if (userData.phone) {
    const p = extractPhone(userData.phone);
    if (p) { s.phone = p; phoneMap.set(p, s.jid || jid); }
  }
  sessions.set(s.jid || jid, s);
  return s;
};

const unlinkUser = (jid) => {
  const s    = getSession(jid);
  s.user     = null;
  s.isLinked = false;
  s.state    = STATES.IDLE;
  s.context  = {};
  sessions.set(s.jid || jid, s);
  return s;
};

const clearSession = (jid) => {
  const s = sessions.get(jid);
  if (s?.phone) phoneMap.delete(s.phone);
  sessions.delete(jid);
};

const getAllSessions = () => {
  const seen   = new Set();
  const result = [];
  for (const [, s] of sessions.entries()) {
    const key = s.phone || s.jid;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      jid:          s.jid,
      phone:        s.phone,
      state:        s.state,
      isLinked:     s.isLinked,
      userName:     s.user?.full_name || 'Guest',
      lastActivity: s.lastActivity,
      messageCount: s.messageCount,
    });
  }
  return result;
};

// Cleanup every 30 minutes
setInterval(() => {
  const now = Date.now();
  let n     = 0;
  for (const [jid, s] of sessions.entries()) {
    if (now - s.lastActivity > 2 * 60 * 60 * 1000) {
      if (s.phone) phoneMap.delete(s.phone);
      sessions.delete(jid);
      n++;
    }
  }
  if (n > 0) console.log(`🤖 [Bot] Cleaned ${n} sessions`);
}, 30 * 60 * 1000);

module.exports = {
  STATES,
  getSession,
  updateSession,
  setState,
  linkUser,
  unlinkUser,
  clearSession,
  getAllSessions,
  createSession,
  extractPhone,
  phoneMap,
};
