/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — AI Brain
   Understands what customer is saying naturally
   Even pidgin, broken english, short forms
   ═══════════════════════════════════════════════════════ */

// ── Intent Definitions ────────────────────────────────
// Each intent has keywords and patterns that trigger it

const INTENTS = {

  // ── Greetings ────────────────────────────────────────
  GREETING: {
    keywords: ['hi', 'hello', 'hey', 'good morning', 'good afternoon',
               'good evening', 'good night', 'howdy', 'sup', 'wassup',
               'hy', 'helo', 'hii', 'yo', 'start', 'begin'],
    patterns: [/^hi+$/i, /^hey+$/i, /^hello+$/i],
    confidence: 0.9,
  },

  // ── Menu ─────────────────────────────────────────────
  MENU: {
    keywords: ['menu', 'home', 'main', 'back', 'return', 'options',
               'what can you do', 'help me', 'services'],
    patterns: [/^menu$/i, /^0$/],
    confidence: 0.9,
  },

  // ── Balance Check ─────────────────────────────────────
  BALANCE: {
    keywords: ['balance', 'bal', 'wallet', 'how much', 'my money',
               'account balance', 'check balance', 'wallet balance',
               'how much i get', 'how much do i have', 'wetin remain',
               'money', 'funds', 'available'],
    patterns: [/bal(ance)?/i, /how much.*have/i, /check.*wallet/i],
    confidence: 0.85,
  },

  // ── Transaction History ───────────────────────────────
  TRANSACTION: {
    keywords: ['transaction', 'history', 'trx', 'txn', 'purchases',
               'my orders', 'what i buy', 'what i bought', 'receipt',
               'records', 'log', 'activities', 'recent'],
    patterns: [/trans(action)?/i, /my.*order/i, /purchase.*history/i],
    confidence: 0.85,
  },

  // ── Data Not Delivered ────────────────────────────────
  DATA_ISSUE: {
    keywords: ['data not', 'data didnt', 'data did not', 'no data',
               'data no come', 'data never come', 'i buy data',
               'data not delivered', 'data not working', 'data issue',
               'data problem', 'mb not', 'gb not', 'data still',
               'data no show', 'data nack', 'where my data'],
    patterns: [/data.*(not|no|never|didnt|did not).*(come|deliver|show|work)/i,
               /where.*my.*data/i, /i.*buy.*data/i],
    confidence: 0.9,
  },

  // ── Airtime Not Delivered ─────────────────────────────
  AIRTIME_ISSUE: {
    keywords: ['airtime not', 'airtime didnt', 'airtime never',
               'no airtime', 'credit not', 'recharge not',
               'airtime no come', 'where my airtime', 'airtime issue',
               'airtime problem', 'credit never', 'recharge problem'],
    patterns: [/airtime.*(not|no|never|didnt).*(come|deliver|show)/i,
               /where.*my.*airtime/i, /credit.*(not|no|never)/i],
    confidence: 0.9,
  },

  // ── Electricity Issue ─────────────────────────────────
  ELECTRICITY_ISSUE: {
    keywords: ['token not', 'electricity not', 'prepaid token',
               'nepa token', 'light token', 'token never come',
               'electricity token', 'no token', 'token issue',
               'token problem', 'where my token', 'token no show',
               'light bill', 'nepa', 'phcn'],
    patterns: [/token.*(not|no|never).*(come|show|deliver)/i,
               /where.*my.*token/i, /electricity.*(issue|problem|not)/i],
    confidence: 0.9,
  },

  // ── Cable TV Issue ────────────────────────────────────
  CABLE_ISSUE: {
    keywords: ['dstv not', 'gotv not', 'startimes not', 'cable not',
               'subscription not', 'tv not', 'dstv problem',
               'gotv problem', 'cable issue', 'not activated',
               'subscription issue', 'dstv no work', 'gotv no work'],
    patterns: [/(dstv|gotv|startimes|cable).*(not|no|problem|issue)/i,
               /subscription.*(not|no|failed)/i],
    confidence: 0.9,
  },

  // ── Money Deducted ────────────────────────────────────
  DEDUCTION_ISSUE: {
    keywords: ['money deducted', 'money removed', 'balance reduced',
               'dem collect', 'money cut', 'they cut', 'deducted',
               'removed from', 'balance drop', 'money gone',
               'my money', 'took my money', 'charge me', 'charged',
               'double charge', 'charge twice', 'deduct twice'],
    patterns: [/(money|balance|fund).*(deduct|remov|cut|gone|miss)/i,
               /dem.*(collect|cut|take)/i, /charge.*twice/i],
    confidence: 0.88,
  },

  // ── Funding Issue ─────────────────────────────────────
  FUNDING_ISSUE: {
    keywords: ['fund not', 'deposit not', 'payment not', 'transfer not',
               'i transfer', 'i deposit', 'i paid', 'funding not reflecting',
               'money not add', 'balance not update', 'wallet not',
               'topup not', 'top up', 'add money not'],
    patterns: [/(fund|deposit|payment|transfer).*(not|no|never).*(reflect|show|add|credit)/i,
               /i.*(paid|deposited|transferred).*but/i],
    confidence: 0.88,
  },

  // ── Account Issue ─────────────────────────────────────
  ACCOUNT_ISSUE: {
    keywords: ['cant login', 'cannot login', 'login problem', 'cant access',
               'forgot password', 'reset password', 'password reset',
               'account locked', 'blocked', 'suspended', 'account issue',
               'i no fit login', 'login no work'],
    patterns: [/(cant|cannot|can't).*(login|access|enter)/i,
               /(forgot|reset).*(password|pass)/i],
    confidence: 0.88,
  },

  // ── General Complaint ─────────────────────────────────
  COMPLAINT: {
    keywords: ['complain', 'complaint', 'problem', 'issue', 'bad service',
               'not working', 'failed', 'error', 'wrong', 'incorrect',
               'una service', 'your service', 'terrible', 'bad'],
    patterns: [/(service|platform|site).*(bad|terrible|not work)/i,
               /i have.*(problem|issue|complaint)/i],
    confidence: 0.75,
  },

  // ── FAQ / Question ────────────────────────────────────
  QUESTION: {
    keywords: ['how much', 'what is', 'how do', 'how can', 'when will',
               'what are', 'tell me', 'explain', 'what time', 'how long',
               'price', 'cost', 'fee', 'charge', 'how to'],
    patterns: [/^(how|what|when|where|why|which|who)/i,
               /(price|cost|fee).*(data|airtime|cable|electricity)/i],
    confidence: 0.8,
  },

  // ── Referral ──────────────────────────────────────────
  REFERRAL: {
    keywords: ['referral', 'refer', 'bonus', 'invite', 'referral balance',
               'referral bonus', 'my referral', 'referral link',
               'referral money', 'refer friend'],
    patterns: [/referr(al|ed)/i, /referral.*(balance|bonus|money)/i],
    confidence: 0.9,
  },

  // ── Requery ───────────────────────────────────────────
  REQUERY: {
    keywords: ['requery', 'check again', 'retry', 'try again', 'resend',
               'fix it', 'fix this', 'resolve', 'solve', 'help fix'],
    patterns: [/re.?quer/i, /check.*(again|status)/i, /fix.*(this|it|my)/i],
    confidence: 0.85,
  },

  // ── Ticket ────────────────────────────────────────────
  TICKET: {
    keywords: ['ticket', 'complaint id', 'my ticket', 'ticket status',
               'ticket number', 'case number', 'tkt', 'support ticket'],
    patterns: [/ticket.*(status|number|id)/i, /my.*ticket/i, /tkt-?\d+/i],
    confidence: 0.9,
  },

  // ── Human Agent ───────────────────────────────────────
  HUMAN: {
    keywords: ['human', 'agent', 'person', 'real person', 'customer care',
               'speak to', 'talk to', 'representative', 'support team',
               'admin', 'manager', 'supervisor'],
    patterns: [/(speak|talk).*(human|agent|person)/i,
               /(human|real).*(agent|person|support)/i],
    confidence: 0.9,
  },

  // ── Cancel ────────────────────────────────────────────
  CANCEL: {
    keywords: ['cancel', 'stop', 'exit', 'quit', 'never mind', 'nevermind',
               'nvm', 'forget it', 'no thanks', 'leave'],
    patterns: [/^cancel$/i, /^stop$/i, /^exit$/i],
    confidence: 0.95,
  },
};

// ── Detect Intent ─────────────────────────────────────
const detectIntent = (message) => {
  if (!message) return { intent: 'UNKNOWN', confidence: 0 };

  const text = message.toString().toLowerCase().trim();

  let bestMatch = { intent: 'UNKNOWN', confidence: 0 };

  for (const [intentName, intentData] of Object.entries(INTENTS)) {

    let score = 0;

    // Check keywords
    for (const keyword of intentData.keywords) {
      if (text.includes(keyword)) {
        // Exact match scores higher
        score = text === keyword ? intentData.confidence : intentData.confidence * 0.8;
        break;
      }
    }

    // Check patterns
    if (score === 0 && intentData.patterns) {
      for (const pattern of intentData.patterns) {
        if (pattern.test(text)) {
          score = intentData.confidence * 0.9;
          break;
        }
      }
    }

    // Update best match
    if (score > bestMatch.confidence) {
      bestMatch = { intent: intentName, confidence: score };
    }
  }

  return bestMatch;
};

// ── Detect Multiple Intents ───────────────────────────
// Sometimes customer message has multiple issues
const detectAllIntents = (message) => {
  if (!message) return [];

  const text = message.toString().toLowerCase().trim();
  const matched = [];

  for (const [intentName, intentData] of Object.entries(INTENTS)) {
    for (const keyword of intentData.keywords) {
      if (text.includes(keyword)) {
        matched.push({
          intent: intentName,
          confidence: intentData.confidence * 0.8,
        });
        break;
      }
    }
  }

  // Sort by confidence
  return matched.sort((a, b) => b.confidence - a.confidence);
};

// ── Extract Transaction Reference ─────────────────────
// Pulls out transaction ref from message if customer pastes it
const extractTxRef = (message) => {
  if (!message) return null;
  const patterns = [
    /TXN[-_]?[A-Z0-9]{8,}/i,
    /REF[-_]?[A-Z0-9]{8,}/i,
    /[A-Z]{2,4}[-_]?\d{8,}/i,
  ];

  for (const pattern of patterns) {
    const match = message.match(pattern);
    if (match) return match[0].toUpperCase();
  }

  return null;
};

// ── Extract Ticket ID ─────────────────────────────────
const extractTicketId = (message) => {
  if (!message) return null;
  const match = message.match(/(?:ticket|tkt|#)?[\s-]?(\d{3,8})/i);
  return match ? match[1] : null;
};

// ── Extract Number From Message ───────────────────────
const extractMenuNumber = (message) => {
  if (!message) return null;
  const cleaned = message.toString().trim();
  const num = parseInt(cleaned);
  return isNaN(num) ? null : num;
};

// ── Categorize Complaint ──────────────────────────────
// Maps intent to complaint category for ticket
const getComplaintCategory = (intent) => {
  const map = {
    DATA_ISSUE: 'Data not delivered',
    AIRTIME_ISSUE: 'Airtime not received',
    ELECTRICITY_ISSUE: 'Electricity token not received',
    CABLE_ISSUE: 'Cable TV not activated',
    DEDUCTION_ISSUE: 'Incorrect deduction',
    FUNDING_ISSUE: 'Wallet funding issue',
  };
  return map[intent] || 'General complaint';
};

// ── Get Service Type From Intent ──────────────────────
const getServiceType = (intent) => {
  const map = {
    DATA_ISSUE: 'data',
    AIRTIME_ISSUE: 'airtime',
    ELECTRICITY_ISSUE: 'electricity',
    CABLE_ISSUE: 'cable',
  };
  return map[intent] || null;
};

module.exports = {
  INTENTS,
  detectIntent,
  detectAllIntents,
  extractTxRef,
  extractTicketId,
  extractMenuNumber,
  getComplaintCategory,
  getServiceType,
};
