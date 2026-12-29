const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  isJidBroadcast,
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const qrcodeTerminal = require('qrcode-terminal');
const path = require('path');
const logger = require('../utils/logger');
const { handleMessage } = require('./messageHandler');

let sock = null;
let isConnected = false;
let reconnectAttempts = 0;
const MAX_RECONNECT = 10;
const AUTH_FOLDER = path.join(__dirname, '..', 'auth', 'baileys_auth');

// Safe require for route state sharing
let botRoute = null;
try { botRoute = require('../../routes/bot'); } catch {}

const connect = async () => {
  try {
    logger.bot('Starting WhatsApp connection...');
    const { version } = await fetchLatestBaileysVersion();
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);

    sock = makeWASocket({
      version,
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['IA-Café Bot', 'Chrome', '1.0.0'],
      getMessage: async () => ({ conversation: '' }),
      shouldIgnoreJid: jid => isJidBroadcast(jid),
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        logger.bot('QR Generated — Scan via Admin Panel or Terminal');
        qrcodeTerminal.generate(qr, { small: true });
        if (botRoute?.setBotQR) botRoute.setBotQR(qr);
        if (botRoute?.setBotStatus) botRoute.setBotStatus({ connected: false });
      }

      if (connection === 'open') {
        isConnected = true;
        reconnectAttempts = 0;
        const phone = sock.user?.id?.split(':')[0] || 'Unknown';
        logger.bot(`✅ Connected as ${phone}`);
        if (botRoute?.clearBotQR) botRoute.clearBotQR();
        if (botRoute?.setBotStatus) botRoute.setBotStatus({ connected: true, connectedAt: new Date().toISOString(), phoneNumber: phone, reconnectAttempts: 0 });
      }

      if (connection === 'close') {
        isConnected = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        logger.warn(`Disconnected: ${code}. Reconnect: ${shouldReconnect}`);
        if (botRoute?.setBotStatus) botRoute.setBotStatus({ connected: false, phoneNumber: null });
        if (code === DisconnectReason.loggedOut) {
          const fs = require('fs/promises');
          try { for (const f of await fs.readdir(AUTH_FOLDER)) await fs.unlink(path.join(AUTH_FOLDER, f)); } catch {}
        }
        if (shouldReconnect) scheduleReconnect();
      }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (msg.key.fromMe || !msg.message) continue;
        try { await handleMessage(sock, msg); } catch (e) { logger.error('Msg handler error', e.message); }
      }
    });

    return sock;
  } catch (err) {
    logger.error('Connection failed', err.message);
    scheduleReconnect();
  }
};

const scheduleReconnect = async () => {
  if (reconnectAttempts >= MAX_RECONNECT) return logger.error('Max reconnects reached');
  reconnectAttempts++;
  if (botRoute?.setBotStatus) botRoute.setBotStatus({ reconnectAttempts });
  setTimeout(connect, 5000 * reconnectAttempts);
};

const getSocket = () => sock;
const getConnectionStatus = () => isConnected;

module.exports = { connect, getSocket, getConnectionStatus };
