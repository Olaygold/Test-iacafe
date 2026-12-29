/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — Knowledge Base
   Answers to common questions about IA-Café
   ═══════════════════════════════════════════════════════ */

const knowledgeBase = {

  // ── Delivery Times ────────────────────────────────────
  delivery: {
    data: `📦 *Data Delivery Time*\n\nData is delivered *instantly* after purchase.\nIf not received within *5 minutes*, please report it and we will fix it immediately.`,

    airtime: `📱 *Airtime Delivery Time*\n\nAirtime is credited *instantly* after purchase.\nIf not received within *3 minutes*, please report it.`,

    electricity: `⚡ *Electricity Token Time*\n\nElectricity tokens are generated *instantly*.\nThe token will be sent to you immediately after payment.\nIf not received within *2 minutes*, please report it.`,

    cable: `📺 *Cable TV Activation Time*\n\nCable TV subscriptions are activated *within 5-10 minutes* after payment.\nIf not activated after *15 minutes*, please report it.`,

    funding: `💰 *Wallet Funding Time*\n\nWallet funding via bank transfer reflects *instantly*.\nIf your balance has not updated after *10 minutes*, please report it.`,
  },

  // ── How To ────────────────────────────────────────────
  howTo: {
    fundWallet: `💰 *How To Fund Your Wallet*\n\n1. Login to *iacafe.com.ng*\n2. Click *Fund Wallet*\n3. You will see your dedicated virtual account\n4. Transfer any amount to that account\n5. Your wallet updates *instantly*\n\n_You can also use the bank transfer option on the website_ ✅`,

    buyData: `📦 *How To Buy Data*\n\n1. Login to *iacafe.com.ng*\n2. Click *Buy Data*\n3. Select your network\n4. Choose your preferred plan\n5. Enter phone number\n6. Confirm and pay\n\n_Data will be delivered instantly_ ✅`,

    buyAirtime: `📱 *How To Buy Airtime*\n\n1. Login to *iacafe.com.ng*\n2. Click *Buy Airtime*\n3. Select your network\n4. Enter amount and phone number\n5. Confirm and pay\n\n_Airtime will be credited instantly_ ✅`,

    resetPassword: `🔑 *How To Reset Password*\n\n1. Go to *iacafe.com.ng/forgot*\n2. Enter your email address\n3. Check your email for reset link\n4. Click the link and set new password\n\n_Or type *RESET* here and I will send you the link_ ✅`,

    setPin: `🔐 *How To Set Transaction PIN*\n\n1. Login to *iacafe.com.ng*\n2. Go to *Profile*\n3. Click *Set PIN*\n4. Enter your 4-digit PIN\n5. Confirm PIN\n\n_PIN is required for all transactions_ ✅`,

    referral: `🎯 *How The Referral Program Works*\n\n1. Login to *iacafe.com.ng*\n2. Go to *Refer & Earn*\n3. Copy your referral link\n4. Share with friends\n5. Earn bonus when they register & transact\n\n_Check your referral earnings anytime by typing *REFERRAL*_ ✅`,
  },

  // ── FAQ Answers ───────────────────────────────────────
  faq: {
    refundPolicy: `💵 *Refund Policy*\n\nIf a transaction fails and your wallet was debited:\n• Your money will be *automatically refunded* within 24 hours\n• Most refunds happen *instantly*\n• If not refunded after 24 hours, contact support\n\n_We ensure every customer is treated fairly_ 🙏`,

    supportHours: `🕐 *Support Hours*\n\nOur WhatsApp bot is available *24/7*\n\nHuman agents are available:\n⏰ *8:00 AM – 10:00 PM* daily\n\n_Outside these hours, the bot handles your issues_ 🤖`,

    networks: `📡 *Supported Networks*\n\n✅ MTN\n✅ Airtel\n✅ Glo\n✅ 9mobile\n\n_All four major Nigerian networks are supported_`,

    cableProviders: `📺 *Supported Cable Providers*\n\n✅ DSTV\n✅ GOtv\n✅ Startimes\n\n_Subscription & renewal available for all providers_`,

    electricityDiscos: `⚡ *Supported Electricity DISCOs*\n\n✅ IKEDC (Ikeja Electric)\n✅ EKEDC (Eko Electric)\n✅ AEDC (Abuja Electric)\n✅ PHEDC (Port Harcourt Electric)\n✅ EEDC (Enugu Electric)\n✅ KEDCO (Kano Electric)\n✅ BEDC (Benin Electric)\n✅ JED (Jos Electric)\n✅ KEDCO\n✅ And more...`,

    security: `🔒 *Is IA-Café Secure?*\n\nYes! IA-Café uses:\n• 256-bit SSL encryption\n• Secure payment processing\n• Transaction PIN protection\n• Session security\n\n_Your money and data are always safe with us_ ✅`,

    minimumFunding: `💰 *Minimum Funding Amount*\n\nMinimum wallet top-up: *₦50*\nNo maximum limit\n\n_Fund as much as you need_ ✅`,
  },
};

// ── Search Knowledge Base ─────────────────────────────
const search = (query) => {
  if (!query) return null;

  const text = query.toLowerCase();

  // Delivery time questions
  if (text.includes('how long') || text.includes('when will') || text.includes('delivery time')) {
    if (text.includes('data')) return knowledgeBase.delivery.data;
    if (text.includes('airtime') || text.includes('credit')) return knowledgeBase.delivery.airtime;
    if (text.includes('token') || text.includes('electricity') || text.includes('light')) return knowledgeBase.delivery.electricity;
    if (text.includes('dstv') || text.includes('gotv') || text.includes('cable')) return knowledgeBase.delivery.cable;
    if (text.includes('fund') || text.includes('deposit') || text.includes('transfer')) return knowledgeBase.delivery.funding;
  }

  // How to questions
  if (text.includes('how') || text.includes('how do') || text.includes('how to')) {
    if (text.includes('fund') || text.includes('deposit') || text.includes('top up')) return knowledgeBase.howTo.fundWallet;
    if (text.includes('buy data') || text.includes('get data')) return knowledgeBase.howTo.buyData;
    if (text.includes('airtime')) return knowledgeBase.howTo.buyAirtime;
    if (text.includes('password') || text.includes('reset')) return knowledgeBase.howTo.resetPassword;
    if (text.includes('pin')) return knowledgeBase.howTo.setPin;
    if (text.includes('refer') || text.includes('referral')) return knowledgeBase.howTo.referral;
  }

  // FAQ questions
  if (text.includes('refund')) return knowledgeBase.faq.refundPolicy;
  if (text.includes('support hour') || text.includes('working hour') || text.includes('available')) return knowledgeBase.faq.supportHours;
  if (text.includes('network') || text.includes('which network')) return knowledgeBase.faq.networks;
  if (text.includes('cable') || text.includes('dstv') || text.includes('gotv')) return knowledgeBase.faq.cableProviders;
  if (text.includes('disco') || text.includes('electricity provider') || text.includes('which electricity')) return knowledgeBase.faq.electricityDiscos;
  if (text.includes('secure') || text.includes('safe') || text.includes('security')) return knowledgeBase.faq.security;
  if (text.includes('minimum') || text.includes('min fund') || text.includes('least amount')) return knowledgeBase.faq.minimumFunding;

  return null;
};

module.exports = {
  knowledgeBase,
  search,
};
