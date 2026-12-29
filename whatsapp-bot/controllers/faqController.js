/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — FAQ Controller
   Handles all questions and knowledge base searches
   ═══════════════════════════════════════════════════════ */

const { STATES, setState } = require('../core/sessionStore');
const api = require('../services/apiService');
const responses = require('../config/responses');
const { knowledgeBase, search } = require('../support/knowledgeBase');
const logger = require('../utils/logger');

// ── Typing Indicator ──────────────────────────────────
const sendTyping = async (sock, from) => {
  await sock.sendPresenceUpdate('composing', from);
  await new Promise(r => setTimeout(r, 1500));
  await sock.sendPresenceUpdate('paused', from);
};

// ── Show FAQ Menu ─────────────────────────────────────
const showFaqMenu = async (sock, from, session) => {
  setState(from, STATES.FAQ_MENU);
  await sock.sendMessage(from, { text: responses.FAQ_MENU() });
};

// ── Handle FAQ Menu Selection ─────────────────────────
const handleFaqSelection = async (sock, from, session, text) => {
  const option = parseInt(text);

  switch (option) {
    case 1:
      await showPricing(sock, from, session);
      break;

    case 2:
      await sendTyping(sock, from);
      await sock.sendMessage(from, {
        text: knowledgeBase.howTo.fundWallet
          + '\n\nType *MENU* to go back'
      });
      break;

    case 3:
      await showDeliveryTimes(sock, from);
      break;

    case 4:
      await sendTyping(sock, from);
      await sock.sendMessage(from, {
        text: knowledgeBase.howTo.referral
          + '\n\nType *MENU* to go back'
      });
      break;

    case 5:
      await sendTyping(sock, from);
      await sock.sendMessage(from, {
        text: knowledgeBase.howTo.resetPassword
          + '\n\nType *MENU* to go back'
      });
      break;

    case 6:
      await showSecurityInfo(sock, from);
      break;

    case 7:
      // Let them ask freely
      setState(from, STATES.FAQ_QUESTION);
      await sock.sendMessage(from, {
        text: `
💬 *Ask Me Anything*

Go ahead — type your question and 
I will do my best to answer it!

_Type *MENU* to go back_
`.trim()
      });
      break;

    default:
      await sock.sendMessage(from, {
        text: `❌ Invalid option. Please reply with *1 to 7*`
      });
  }
};

// ── Handle Free Question ──────────────────────────────
const handleFreeQuestion = async (sock, from, session, text) => {
  await sendTyping(sock, from);

  // Search knowledge base first
  const answer = search(text);

  if (answer) {
    await sock.sendMessage(from, {
      text: answer + '\n\n_Type *MENU* to go back or ask another question_'
    });
    return;
  }

  // Try to get pricing if they ask about price
  if (text.toLowerCase().includes('price') ||
      text.toLowerCase().includes('how much') ||
      text.toLowerCase().includes('cost')) {
    await showPricing(sock, from, session, text);
    return;
  }

  // Could not answer
  await sock.sendMessage(from, {
    text: `
🤔 *I'm not sure about that one*

I could not find a specific answer 
to your question.

Here is what I can help with:

1️⃣ Data & Airtime pricing
2️⃣ How to fund wallet
3️⃣ Delivery times
4️⃣ Referral program
5️⃣ Password reset

Or type *AGENT* to speak with a 
human who can answer this directly 😊
`.trim()
  });
};

// ── Show Pricing ──────────────────────────────────────
const showPricing = async (sock, from, session, query = null) => {
  await sendTyping(sock, from);
  await sock.sendMessage(from, { text: `📊 _Fetching latest prices..._` });

  const result = await api.getPricing();

  if (!result.success) {
    await sock.sendMessage(from, {
      text: `
📊 *Pricing Information*

For the most up-to-date prices, 
please visit:

🌐 *iacafe.com.ng/pricing*

All prices are shown live on the website.

Type *MENU* to go back
`.trim()
    });
    return;
  }

  // Format pricing nicely
  await sendTyping(sock, from);

  const pricing = result.data || result.pricing;

  // Show general pricing summary
  await sock.sendMessage(from, {
    text: `
📊 *IA-Café Price Guide*

To see full pricing for all plans:
🌐 *iacafe.com.ng/pricing*

Quick summary:

📱 *Airtime*
• All networks available
• Best rates in Nigeria

📦 *Data Plans*
• MTN, Airtel, Glo, 9mobile
• SME & Corporate plans

⚡ *Electricity*
• All DISCOs supported
• Instant token delivery

📺 *Cable TV*
• DSTV, GOtv, Startimes
• All bouquets available

_Type the service name for specific pricing_
_Example: type *MTN DATA* or *DSTV PRICE*_

Type *MENU* to go back
`.trim()
  });
};

// ── Show Delivery Times ───────────────────────────────
const showDeliveryTimes = async (sock, from) => {
  await sendTyping(sock, from);

  await sock.sendMessage(from, {
    text: `
⏱️ *Delivery Times*

📦 *Data*
→ Delivered instantly (max 5 mins)

📱 *Airtime*
→ Credited instantly (max 3 mins)

⚡ *Electricity Token*
→ Generated instantly (max 2 mins)

📺 *Cable TV*
→ Activated within 5-10 mins

💰 *Wallet Funding*
→ Reflects instantly after bank transfer

_If delivery takes longer than stated,_
_please report it and we will fix it_ ✅

Type *MENU* to go back
`.trim()
  });
};

// ── Show Security Info ─────────────────────────────────
const showSecurityInfo = async (sock, from) => {
  await sendTyping(sock, from);

  await sock.sendMessage(from, {
    text: `
🔒 *Account Security Tips*

✅ *Do:*
• Use a strong unique password
• Set your transaction PIN
• Never share your login details
• Log out on shared devices
• Report suspicious activity

❌ *Don't:*
• Share your OTP with anyone
• Use the same password everywhere
• Click suspicious links
• Share your PIN with anyone

🔐 *Your Security Features:*
• Transaction PIN protection
• Session timeout
• Secure payment processing
• SSL encryption

_IA-Café will NEVER ask for your password_ ⚠️

Type *MENU* to go back
`.trim()
  });
};

module.exports = {
  showFaqMenu,
  handleFaqSelection,
  handleFreeQuestion,
  showPricing,
};
