/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — Auth Controller
   Handles WhatsApp linking to IA-Café account
   ═══════════════════════════════════════════════════════ */

const { STATES, setState, linkUser, unlinkUser, updateSession } = require('../core/sessionStore');
const api = require('../services/apiService');
const responses = require('../config/responses');
const validator = require('../utils/validator');
const logger = require('../utils/logger');
const { OTP_EXPIRY, OTP_LENGTH } = require('../config/bot.config');

// ── Generate OTP ──────────────────────────────────────
const generateOtp = () => {
  return Math.floor(100000 + Math.random() * 900000).toString();
};

// ── Start Linking Process ─────────────────────────────
const startLinking = async (sock, from, session) => {
  setState(from, STATES.LINKING_METHOD);
  await sock.sendMessage(from, { text: responses.NOT_LINKED() });
};

// ── Handle Linking Method Selection ──────────────────
const handleMethodSelection = async (sock, from, session, text) => {
  const option = parseInt(text);

  if (option === 1) {
    // Phone + OTP method
    setState(from, STATES.LINKING_PHONE);
    await sock.sendMessage(from, {
      text: `📞 *Link via Phone Number*\n\nPlease send the phone number you used to register on IA-Café.\n\nFormat: *08012345678*\n\n_Type *CANCEL* to go back_`
    });

  } else if (option === 2) {
    // Email + OTP method
    setState(from, STATES.LINKING_EMAIL);
    await sock.sendMessage(from, {
      text: `📧 *Link via Email*\n\nPlease send the email address you used to register on IA-Café.\n\n_Type *CANCEL* to go back_`
    });

  } else if (option === 3) {
    // Website code method
    setState(from, STATES.LINKING_CODE);
    await sock.sendMessage(from, {
      text: `🔗 *Link via Website Code*\n\nTo get your code:\n1. Login to *iacafe.com.ng*\n2. Go to *Profile*\n3. Click *"Link WhatsApp"*\n4. Copy the 6-digit code\n5. Send it here\n\n_Code expires in 5 minutes_\n_Type *CANCEL* to go back_`
    });

  } else {
    await sock.sendMessage(from, {
      text: `❌ Invalid option. Please reply with *1*, *2*, or *3*`
    });
  }
};

// ── Handle Phone Number Input ─────────────────────────
const handlePhoneInput = async (sock, from, session, text) => {
  if (!validator.isValidPhone(text)) {
    await sock.sendMessage(from, {
      text: `❌ *Invalid phone number*\n\nPlease enter a valid Nigerian phone number.\n\nExample: *08012345678*`
    });
    return;
  }

  const normalizedPhone = validator.normalizePhone(text);

  // Show searching
  await sock.sendMessage(from, { text: `🔍 _Looking up your account..._` });

  // Find user by phone
  const result = await api.findUserByPhone(normalizedPhone);

  if (!result.success || !result.user) {
    await sock.sendMessage(from, {
      text: `❌ *Account Not Found*\n\nNo IA-Café account found with phone number *${validator.maskPhone(text)}*\n\nPlease check the number and try again.\n_Or go to iacafe.com.ng to register_`
    });
    return;
  }

  const user = result.user;

  // Generate OTP
  const otp = generateOtp();
  const expiry = Date.now() + OTP_EXPIRY;

  // Save OTP to session
  updateSession(from, {
    pendingOtp: otp,
    otpExpiry: expiry,
    otpAttempts: 0,
    otpMethod: 'phone',
    pendingUserId: user.uid,
    pendingUserData: user,
    state: STATES.AWAITING_OTP,
  });

  // Send OTP via your server (email or SMS)
  const otpResult = await api.sendOtp(user.uid, 'email');

  if (!otpResult.success) {
    await sock.sendMessage(from, {
      text: `⚠️ Could not send OTP. Please try again or use a different linking method.`
    });
    setState(from, STATES.LINKING_METHOD);
    return;
  }

  await sock.sendMessage(from, {
    text: responses.OTP_SENT('email', validator.maskEmail(user.email))
  });

  logger.auth(`OTP sent for linking: ${from} → UID: ${user.uid}`);
};

// ── Handle Email Input ────────────────────────────────
const handleEmailInput = async (sock, from, session, text) => {
  if (!validator.isValidEmail(text)) {
    await sock.sendMessage(from, {
      text: `❌ *Invalid email address*\n\nPlease enter a valid email.\n\nExample: *john@gmail.com*`
    });
    return;
  }

  await sock.sendMessage(from, { text: `🔍 _Looking up your account..._` });

  const result = await api.findUserByEmail(text.trim().toLowerCase());

  if (!result.success || !result.user) {
    await sock.sendMessage(from, {
      text: `❌ *Account Not Found*\n\nNo IA-Café account found with email *${validator.maskEmail(text)}*\n\nPlease check and try again.`
    });
    return;
  }

  const user = result.user;

  // Generate and save OTP
  const otp = generateOtp();
  const expiry = Date.now() + OTP_EXPIRY;

  updateSession(from, {
    pendingOtp: otp,
    otpExpiry: expiry,
    otpAttempts: 0,
    otpMethod: 'email',
    pendingUserId: user.uid,
    pendingUserData: user,
    state: STATES.AWAITING_OTP,
  });

  // Send OTP
  const otpResult = await api.sendOtp(user.uid, 'email');

  if (!otpResult.success) {
    await sock.sendMessage(from, {
      text: `⚠️ Could not send OTP. Please try again.`
    });
    setState(from, STATES.LINKING_METHOD);
    return;
  }

  await sock.sendMessage(from, {
    text: responses.OTP_SENT('email', validator.maskEmail(text))
  });
};

// ── Handle Website Code Input ─────────────────────────
const handleCodeInput = async (sock, from, session, text) => {
  if (!validator.isValidLinkCode(text)) {
    await sock.sendMessage(from, {
      text: `❌ *Invalid code*\n\nThe code must be 6 digits.\n\nGet your code from *iacafe.com.ng → Profile → Link WhatsApp*`
    });
    return;
  }

  await sock.sendMessage(from, { text: `🔍 _Verifying your code..._` });

  // Verify code with server
  const whatsappNumber = from.replace('@s.whatsapp.net', '');
  const result = await api.verifyLinkCode(text.trim(), whatsappNumber);

  if (!result.success) {
    await sock.sendMessage(from, {
      text: `❌ *Invalid or Expired Code*\n\nPlease get a new code from the website.\n_Codes expire after 5 minutes_`
    });
    return;
  }

  // Link the account
  const user = result.user;
  linkUser(from, user);

  // Save to server
  await api.linkWhatsApp(user.uid, whatsappNumber);

  await sock.sendMessage(from, {
    text: responses.LINKED_SUCCESS(user.full_name)
  });

  logger.auth(`Account linked via code: ${from} → UID: ${user.uid}`);
};

// ── Handle OTP Verification ───────────────────────────
const handleOtpInput = async (sock, from, session, text) => {
  const otp = text.trim();

  // Check if OTP expired
  if (Date.now() > session.otpExpiry) {
    await sock.sendMessage(from, { text: responses.OTP_EXPIRED() });
    setState(from, STATES.LINKING_METHOD);
    return;
  }

  // Check attempts
  if (session.otpAttempts >= 3) {
    await sock.sendMessage(from, {
      text: `❌ *Too many wrong attempts*\n\nPlease start the linking process again.\n\nType *LINK* to try again.`
    });
    setState(from, STATES.IDLE);
    return;
  }

  // Handle resend request
  if (text.toLowerCase() === 'resend') {
    const otpResult = await api.sendOtp(session.pendingUserId, 'email');
    if (otpResult.success) {
      const newOtp = generateOtp();
      updateSession(from, {
        pendingOtp: newOtp,
        otpExpiry: Date.now() + OTP_EXPIRY,
        otpAttempts: 0,
      });
      await sock.sendMessage(from, { text: `✅ New OTP sent! Please check your email.` });
    }
    return;
  }

  // Verify OTP with server
  const result = await api.verifyOtp(session.pendingUserId, otp);

  if (!result.success) {
    const attemptsLeft = 3 - (session.otpAttempts + 1);
    updateSession(from, { otpAttempts: session.otpAttempts + 1 });
    await sock.sendMessage(from, { text: responses.OTP_WRONG(attemptsLeft) });
    return;
  }

  // OTP correct — link the account
  const user = session.pendingUserData;
  const whatsappNumber = from.replace('@s.whatsapp.net', '');

  // Save link to server
  await api.linkWhatsApp(user.uid, whatsappNumber);

  // Update session
  linkUser(from, user);

  await sock.sendMessage(from, {
    text: responses.LINKED_SUCCESS(user.full_name)
  });

  logger.auth(`Account linked via OTP: ${from} → UID: ${user.uid}`);
};

// ── Handle Unlink ─────────────────────────────────────
const handleUnlink = async (sock, from, session, text) => {
  if (session.state !== STATES.UNLINK_CONFIRM) {
    setState(from, STATES.UNLINK_CONFIRM);
    await sock.sendMessage(from, { text: responses.UNLINK_CONFIRM() });
    return;
  }

  if (validator.isYes(text)) {
    // Unlink from server
    await api.unlinkWhatsApp(session.user.uid);

    // Clear session
    unlinkUser(from);

    await sock.sendMessage(from, { text: responses.UNLINKED() });
    logger.auth(`Account unlinked: ${from}`);

  } else {
    setState(from, STATES.MAIN_MENU);
    await sock.sendMessage(from, {
      text: `✅ Cancelled. Your account remains linked.\n\nType *MENU* to continue.`
    });
  }
};

// ── Auto Recognize Returning User ────────────────────
const autoRecognize = async (phone) => {
  try {
    const whatsappNumber = phone.replace('@s.whatsapp.net', '');
    const result = await api.getUserByWhatsApp(whatsappNumber);
    return result.success ? result.user : null;
  } catch {
    return null;
  }
};

module.exports = {
  startLinking,
  handleMethodSelection,
  handlePhoneInput,
  handleEmailInput,
  handleCodeInput,
  handleOtpInput,
  handleUnlink,
  autoRecognize,
};
