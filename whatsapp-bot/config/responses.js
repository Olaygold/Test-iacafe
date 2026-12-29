/* ═══════════════════════════════════════════════════════
   IA-Café WhatsApp Bot — All Message Templates
   ═══════════════════════════════════════════════════════ */

const responses = {

  // ── Welcome ───────────────────────────────────────────
  WELCOME: (name = null) => `
👋 *Welcome to IA-Café Support!*

${name ? `Hello *${name}*! Good to see you 😊` : `I'm your 24/7 virtual assistant`}

How can I help you today?

1️⃣ I have a problem with a transaction
2️⃣ Check my wallet balance
3️⃣ View my transactions
4️⃣ General question / FAQ
5️⃣ Account settings
6️⃣ Talk to a human agent

_Just type a number or describe your issue_ 💬
`.trim(),

  // ── Not Linked ────────────────────────────────────────
  NOT_LINKED: () => `
🔗 *Account Not Linked*

To get personalized support, I need to 
link your WhatsApp to your IA-Café account.

How would you like to link?

1️⃣ Use my phone number + OTP
2️⃣ Use my email + OTP
3️⃣ Use a code from the website

_Which option do you prefer?_
`.trim(),

  // ── OTP Sent ──────────────────────────────────────────
  OTP_SENT: (method, destination) => `
✅ *OTP Sent!*

I've sent a 6-digit code to:
📧 *${destination}*

Please enter the code below.
_Code expires in 5 minutes._

_Type *CANCEL* to go back_
`.trim(),

  // ── Linked Successfully ───────────────────────────────
  LINKED_SUCCESS: (name) => `
🎉 *Account Linked Successfully!*

Welcome *${name}*! 

Your WhatsApp is now connected to 
your IA-Café account.

I'll recognize you automatically 
every time you message me 😊

Type *MENU* to see what I can help with!
`.trim(),

  // ── Main Menu (Linked User) ───────────────────────────
  MAIN_MENU: (name) => `
👋 *Hello ${name}!*

What can I help you with?

1️⃣ Transaction problem
2️⃣ Check wallet balance
3️⃣ View my transactions
4️⃣ General questions
5️⃣ Account settings
6️⃣ Talk to a human agent

_Type a number or describe your issue_ 💬
`.trim(),

  // ── Balance ───────────────────────────────────────────
  BALANCE: (name, balance, referralBalance) => `
💰 *Your Wallet Balance*

👤 Name: *${name}*
💵 Main Balance: *₦${Number(balance).toLocaleString('en-NG', {minimumFractionDigits: 2})}*
🎯 Referral Balance: *₦${Number(referralBalance || 0).toLocaleString('en-NG', {minimumFractionDigits: 2})}*

_Last updated: Just now_ ✅

Type *MENU* to go back
`.trim(),

  // ── Transactions List ─────────────────────────────────
  TRANSACTION_LIST: (transactions) => {
    if (!transactions || transactions.length === 0) {
      return `
📋 *Transaction History*

No transactions found on your account.

Type *MENU* to go back
`.trim();
    }

    const list = transactions.map((t, i) => {
      const status = t.status === 'success' ? '✅' : 
                     t.status === 'pending' ? '⏳' : '❌';
      const date = new Date(t.created_at).toLocaleDateString('en-NG');
      return `${i + 1}. ${status} *${t.type?.toUpperCase()}* — ₦${Number(t.amount).toLocaleString()}\n    📅 ${date} | Ref: ${t.transaction_ref?.slice(0, 10)}...`;
    }).join('\n\n');

    return `
📋 *Recent Transactions*

${list}

_Type a number to get details on that transaction_
_Type *MORE* for older transactions_
_Type *MENU* to go back_
`.trim();
  },

  // ── Transaction Detail ────────────────────────────────
  TRANSACTION_DETAIL: (t) => `
📄 *Transaction Details*

🔖 Reference: *${t.transaction_ref}*
📦 Type: *${t.type?.toUpperCase()}*
💰 Amount: *₦${Number(t.amount).toLocaleString()}*
📊 Status: *${t.status?.toUpperCase()}*
💵 Balance Before: *₦${Number(t.balance_before).toLocaleString()}*
💵 Balance After: *₦${Number(t.balance_after).toLocaleString()}*
📅 Date: *${new Date(t.created_at).toLocaleString('en-NG')}*

${t.status === 'failed' ? '⚠️ This transaction failed.\nType *FIX* to auto-fix it' : ''}
${t.status === 'pending' ? '⏳ Still processing.\nType *REQUERY* to check status' : ''}

Type *MENU* to go back
`.trim(),

  // ── Complaint Menu ────────────────────────────────────
  COMPLAINT_MENU: () => `
🆘 *What is the problem?*

1️⃣ Data not delivered
2️⃣ Airtime not received
3️⃣ Electricity token not received
4️⃣ Cable TV not activated
5️⃣ Money deducted but nothing happened
6️⃣ Wallet funding not reflecting
7️⃣ Double deduction
8️⃣ Other problem

_Type a number or describe the issue_
`.trim(),

  // ── Searching ─────────────────────────────────────────
  SEARCHING: () => `🔍 _Searching your account..._`,

  // ── Fixing ────────────────────────────────────────────
  FIXING: () => `🔄 _Trying to fix this automatically...\nPlease wait..._`,

  // ── Fix Success ───────────────────────────────────────
  FIX_SUCCESS: (type) => `
✅ *Fixed Successfully!*

Your ${type} has been delivered!
Please check your phone 📱

It may take 1-2 minutes to reflect.

Is there anything else I can help with?
Type *MENU* to go back
`.trim(),

  // ── Fix Failed ────────────────────────────────────────
  FIX_FAILED: (ticketId) => `
😔 *Could Not Auto-Fix*

I'm sorry, I was unable to fix this automatically.

I have:
✅ Created a support ticket for you
🎫 Ticket ID: *#${ticketId}*
📨 Notified our support team

⏰ We will resolve this within *30 minutes*

You can check ticket status anytime:
Type *TICKET ${ticketId}*

_We sincerely apologize for the inconvenience_ 🙏
`.trim(),

  // ── Ticket Created ────────────────────────────────────
  TICKET_CREATED: (ticketId, issue) => `
🎫 *Support Ticket Created*

Your complaint has been logged:

🆔 Ticket ID: *#${ticketId}*
📋 Issue: *${issue}*
📊 Status: *Open*
⏰ Expected Resolution: *30 minutes*

To check status: Type *TICKET ${ticketId}*

Our team has been notified 🔔

Type *MENU* to go back
`.trim(),

  // ── Ticket Status ─────────────────────────────────────
  TICKET_STATUS: (ticket) => `
🎫 *Ticket Status*

🆔 ID: *#${ticket.id}*
📋 Issue: *${ticket.subject}*
📊 Status: *${ticket.status?.toUpperCase()}*
📅 Created: *${new Date(ticket.created_at).toLocaleString('en-NG')}*
${ticket.resolved_at ? `✅ Resolved: *${new Date(ticket.resolved_at).toLocaleString('en-NG')}*` : '⏳ Still being worked on...'}

${ticket.status === 'open' ? 'Our team is working on this 💪' : '✅ This issue has been resolved!'}

Type *MENU* to go back
`.trim(),

  // ── FAQ Categories ────────────────────────────────────
  FAQ_MENU: () => `
❓ *Frequently Asked Questions*

What do you want to know about?

1️⃣ Data & Airtime pricing
2️⃣ How to fund my wallet
3️⃣ Delivery times
4️⃣ Referral program
5️⃣ How to reset password
6️⃣ Account & Security
7️⃣ Something else

_Type a number or ask your question directly_ 💬
`.trim(),

  // ── Account Menu ──────────────────────────────────────
  ACCOUNT_MENU: () => `
⚙️ *Account Settings*

1️⃣ View my account details
2️⃣ Reset my password
3️⃣ Unlink this WhatsApp
4️⃣ Check referral info

Type *MENU* to go back
`.trim(),

  // ── Account Details ───────────────────────────────────
  ACCOUNT_DETAILS: (user) => `
👤 *Your Account Details*

📛 Name: *${user.full_name}*
📧 Email: *${user.email}*
📞 Phone: *${user.phone}*
🆔 User ID: *${user.uid}*
🔐 PIN: *${user.hasPin ? 'Set ✅' : 'Not Set ❌'}*

Type *MENU* to go back
`.trim(),

  // ── Human Handoff ─────────────────────────────────────
  HUMAN_HANDOFF: () => `
👨‍💼 *Connecting to Human Agent*

I'm notifying our support team now...

Please describe your issue and 
an agent will respond shortly.

⏰ Available: *24/7*
📊 Typical response: *Under 15 minutes*

_Type your message and we'll get back to you_ 💬
`.trim(),

  // ── Not Understood ────────────────────────────────────
  NOT_UNDERSTOOD: () => `
🤔 I didn't quite understand that.

Could you try:
• Typing a *number* from the menu
• Describing your issue differently
• Typing *MENU* to start over
• Typing *HELP* for assistance

_I'm still learning, but I'm trying my best!_ 😊
`.trim(),

  // ── Error ─────────────────────────────────────────────
  ERROR: () => `
⚠️ *Something went wrong*

I encountered an issue processing your request.
Please try again in a moment.

Type *MENU* to start over
_If this keeps happening, type *AGENT* to speak with a human_ 🙏
`.trim(),

  // ── Rate Limited ──────────────────────────────────────
  RATE_LIMITED: () => `
⏳ *Slow down a bit!*

You're sending messages too fast.
Please wait a moment before sending again.
`.trim(),

  // ── Timeout ───────────────────────────────────────────
  SESSION_TIMEOUT: () => `
⏰ *Session Timed Out*

Your session expired due to inactivity.

Type *MENU* or *Hi* to start again 😊
`.trim(),

  // ── OTP Wrong ─────────────────────────────────────────
  OTP_WRONG: (attemptsLeft) => `
❌ *Wrong OTP*

That code is incorrect.
You have *${attemptsLeft}* attempt(s) left.

Please check and try again.
_Type *RESEND* to get a new code_
`.trim(),

  // ── OTP Expired ───────────────────────────────────────
  OTP_EXPIRED: () => `
⏰ *OTP Expired*

Your verification code has expired.
Type *RESEND* to get a new one.
`.trim(),

  // ── Cancel ────────────────────────────────────────────
  CANCELLED: () => `
✅ *Cancelled*

No problem! Type *MENU* to start over 😊
`.trim(),

  // ── Password Reset ────────────────────────────────────
  PASSWORD_RESET: (link) => `
🔑 *Password Reset*

Click the link below to reset your password:
🔗 ${link}

⚠️ This link expires in *15 minutes*
_Do not share this link with anyone_

Type *MENU* to go back
`.trim(),

  // ── Unlink Confirm ────────────────────────────────────
  UNLINK_CONFIRM: () => `
⚠️ *Unlink WhatsApp?*

Are you sure you want to unlink your 
WhatsApp from your IA-Café account?

You will need to link again next time.

Type *YES* to confirm
Type *NO* to cancel
`.trim(),

  // ── Unlinked ──────────────────────────────────────────
  UNLINKED: () => `
✅ *WhatsApp Unlinked*

Your WhatsApp has been unlinked from 
your IA-Café account.

Type *Hi* if you want to link again 😊
`.trim(),

};

module.exports = responses;
