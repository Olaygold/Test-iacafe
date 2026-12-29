
/*  ═══════════════════════════════════════════════════════════════════
    whatsapp-bot/index.js
    IA-Café WhatsApp Bot — Standalone Entry Point
    Only used when running: node whatsapp-bot/index.js
    When on Render, the bot runs inside server.js automatically
    ═══════════════════════════════════════════════════════════════════ */

'use strict';

// Only run standalone if called directly
if (require.main !== module) {
  module.exports = {};
  return;
}

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path  = require('path');
const fs    = require('fs');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');
const pino   = require('pino');
const qrcode = require('qrcode-terminal');

const AUTH_FOLDER = path.join(__dirname, 'auth', 'baileys_auth');
const logger      = require('./utils/logger');

// Create auth folder if missing
if (!fs.existsSync(AUTH_FOLDER)) {
  fs.mkdirSync(AUTH_FOLDER, { recursive: true });
}

console.log(`
╔═══════════════════════════════════════════════════════╗
║   🤖 IA-Café WhatsApp Bot                            ║
║   Mode: Standalone                                    ║
║   Scan the QR code below with WhatsApp               ║
╚═══════════════════════════════════════════════════════╝
`);

let reconnects = 0;
const MAX_RECONNECTS = 10;

async function connectBot() {
  try {
    const { version }          = await fetchLatestBaileysVersion();
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);

    const sock = makeWASocket({
      version,
      auth:                state,
      logger:              pino({ level: 'silent' }),
      printQRInTerminal:   false,
      browser:             ['IA-Café Bot', 'Chrome', '3.0.0'],
      getMessage:          async () => ({ conversation: '' }),
      connectTimeoutMs:    60000,
      keepAliveIntervalMs: 10000,
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        console.log('\n📱 Scan this QR code with WhatsApp:\n');
        qrcode.generate(qr, { small: true });
        console.log('\n');
      }

      if (connection === 'open') {
        reconnects = 0;
        const phone = sock.user?.id?.split(':')[0] || 'Unknown';
        logger.bot(`✅ Connected as: ${phone}`);

        try {
          await sock.sendMessage(`${process.env.BOT_ADMIN_NUMBER}@s.whatsapp.net`, {
            text: `✅ *IA-Café Bot Online*\n📱 Connected as: ${phone}\n⏰ ${new Date().toLocaleString('en-NG')}\n\nType *COMMANDS* for admin help`,
          });
        } catch {}
      }

      if (connection === 'close') {
        const code          = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;

        logger.warn(`Disconnected. Code: ${code}`);

        if (shouldReconnect && reconnects < MAX_RECONNECTS) {
          reconnects++;
          const delay = 5000 * reconnects;
          logger.info(`Reconnecting in ${delay / 1000}s (${reconnects}/${MAX_RECONNECTS})`);
          setTimeout(connectBot, delay);
        } else if (code === DisconnectReason.loggedOut) {
          logger.warn('Logged out — delete auth folder and restart to re-scan QR');
        }
      }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (msg.key.fromMe)                            continue;
        if (!msg.message)                              continue;
        if (msg.key.remoteJid === 'status@broadcast') continue;
        if (msg.key.remoteJid?.endsWith('@g.us'))     continue;
        try {
          const { handleMessage } = require('./core/messageHandler');
          await handleMessage(sock, msg);
        } catch (err) {
          logger.error('Message error', err.message);
        }
      }
    });

  } catch (err) {
    logger.error('Connection error', err.message);
    if (reconnects < MAX_RECONNECTS) {
      reconnects++;
      setTimeout(connectBot, 10000);
    }
  }
}

connectBot();

process.on('SIGINT',  () => { logger.bot('Bot stopped'); process.exit(0); });
process.on('SIGTERM', () => { logger.bot('Bot stopped'); process.exit(0); });
process.on('unhandledRejection', (r) => logger.error('Unhandled', r?.message || r));
