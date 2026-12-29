
'use strict';
const validator = {
  isValidPhone: (phone) => {
    if (!phone) return false;
    const cleaned = phone.toString().replace(/[\s\-\+]/g, '');
    return /^0[7-9][0-1]\d{8}$/.test(cleaned) ||
           /^234[7-9][0-1]\d{8}$/.test(cleaned);
  },
  normalizePhone: (phone) => {
    if (!phone) return null;
    let cleaned = phone.toString().replace(/[\s\-\+]/g, '');
    if (cleaned.startsWith('0')) cleaned = '234' + cleaned.slice(1);
    return cleaned;
  },
  maskPhone: (phone) => {
    if (!phone) return '***';
    const str   = phone.toString();
    const local = str.startsWith('234') ? '0' + str.slice(3) : str;
    return local.slice(0, 4) + '*****' + local.slice(-3);
  },
  isValidEmail: (email) => {
    if (!email) return false;
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  },
  maskEmail: (email) => {
    if (!email) return '***';
    const [user, domain] = email.split('@');
    return user.slice(0, 2) + '***@' + domain;
  },
  isValidOtp: (otp) => {
    if (!otp) return false;
    return /^\d{6}$/.test(otp.toString().trim());
  },
  isValidLinkCode: (code) => {
    if (!code) return false;
    return /^\d{6}$/.test(code.toString().trim());
  },
  isValidTxRef: (ref) => {
    if (!ref) return false;
    return ref.toString().trim().length >= 5;
  },
  isValidAmount: (amount) => {
    const num = parseFloat(amount);
    return !isNaN(num) && num > 0;
  },
  isMenuOption: (text, max) => {
    const num = parseInt(text);
    return !isNaN(num) && num >= 1 && num <= max;
  },
  cleanText: (text) => {
    if (!text) return '';
    return text.toString().trim().toLowerCase();
  },
  isCancel: (text) => {
    const t = text?.toString().trim().toLowerCase();
    return ['cancel', 'back', 'exit', 'quit', 'stop'].includes(t);
  },
  isMenuCommand: (text) => {
    const t = text?.toString().trim().toLowerCase();
    return ['menu', 'start', 'hi', 'hello', 'hey', 'help', '0'].includes(t);
  },
  isYes: (text) => {
    const t = text?.toString().trim().toLowerCase();
    return ['yes', 'y', 'yeah', 'yep', 'confirm', 'ok', 'okay', 'sure'].includes(t);
  },
  isNo: (text) => {
    const t = text?.toString().trim().toLowerCase();
    return ['no', 'n', 'nope', 'nah', 'cancel'].includes(t);
  },
};
module.exports = validator;
