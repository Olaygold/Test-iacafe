
/*  ═══════════════════════════════════════════════════════════════════
    server.js  –  IA-Café (Render-ready)
    Version: 5.0.0
    Changes from v4:
      + Full Referral System (10 transactions + ₦1000 spend = ₦120 bonus)
      + Campaign System (leaderboard + dummy users + prizes)
      + Referral registered inside /register handler directly
      + record-transaction called inside all purchase routes hook
      + Campaign qualify called inside deposit/funding flow
      + Daily cron jobs for referral credit + disqualification
      + New referral + campaign routes registered
      + New admin campaign page registered
    ═══════════════════════════════════════════════════════════════════ */

'use strict';
require('dotenv').config();

// Keep the existing node server.js entrypoint. Decide worker ownership before any
// route module gets a chance to schedule its own timers.
require('./server/settlement/settings').boot(require('./db').pool).then(startApplication).catch(err => {
  console.error('[IA Café] Startup blocked. Check database, settlement migration and service logs.', err?.code || err?.name);
  process.exit(1);
});
function startApplication() {
// Forward references for the routes which load this module during startup.
module.exports.recordReferralTransaction = (...args) => recordReferralTransaction(...args);
module.exports.qualifyCampaignReferral = (...args) => qualifyCampaignReferral(...args);

/* ═══════════════════════════════════════════════════════════════════
   SECTION 1: IMPORTS & DEPENDENCIES
   ═══════════════════════════════════════════════════════════════════ */

const express      = require('express');
const path         = require('path');
const fs           = require('fs/promises');
const fsSync       = require('fs');
const crypto       = require('crypto');
const bodyParser   = require('body-parser');
const session      = require('express-session');
const pgSession    = require('connect-pg-simple')(session);
const helmet       = require('helmet');
const rateLimit    = require('express-rate-limit');
const compression  = require('compression');
const bcrypt       = require('bcrypt');
const cron         = require('node-cron');
const axios        = require('axios');
const multer       = require('multer');
const { pool }     = require('./db');
const { Resend }   = require('resend');
const { sendEmail } = require('./email/email');

const resend = new Resend(process.env.RESEND_API_KEY);
const upload = multer();

/* ═══════════════════════════════════════════════════════════════════
   SECTION 2: ROUTE IMPORTS
   ═══════════════════════════════════════════════════════════════════ */

const routes = {
  fund:           require('./routes/fund'),
  deposit:        require('./routes/deposit'),
  airtime:        require('./routes/airtime'),
  transactions:   require('./routes/transactions'),
  referral:       require('./routes/referral'),   // ← NEW v5.0 (replaces old referrals)
  betting:        require('./routes/betting'),
  spin:           require('./routes/spin'),
  electricity:    require('./routes/electricity'),
  tv:             require('./routes/tv'),
  epins:          require('./routes/epins'),
  requery:        require('./routes/requery'),
  vtuWebhook:     require('./routes/webhooks.vtu'),
  autosyncWebhook: require('./routes/autosync_webhook'),
  profile:        require('./routes/profile'),
  dev:            require('./routes/dev'),
  withdrawal:     require('./routes/withdrawal'),
  smm:            require('./routes/smm_pannel'),
  clubkonnect:    require('./routes/data.clubkonnect'),
  exampins:       require('./routes/exampins'),
  data2:          require('./routes/data2'),
  airtimeCash:    require('./routes/airtime-cash'),
  airtimeWebhook: require('./routes/webhooks.airtime'),
  api247:         require('./routes/data.247api'),
  notifications:  require('./routes/notifications'),
  announcements:  require('./routes/announcements'),
  tickets:        require('./routes/tickets'),
  pricing:        require('./routes/pricing'),
  a2c:            require('./routes/airtime-to-cash'),
  transfer:       require('./routes/transfer'),
  aspfiyWebhook:  require('./routes/aspfiy-webhook'),
};

const adminRoutes = {
  analysis:        require('./server/analysis'),
  users:           require('./server/user'),
  email:           require('./server/email.admin'),
  apiKeys:         require('./server/api-keys.admin'),
  webhooks:        require('./server/webhooks.admin'),
  virtualAccounts: require('./server/virtual-accounts.admin'),
  referrals:       require('./server/referrals.admin'),
  terms:           require('./server/terms.admin'),
  sessions:        require('./server/sessions.admin'),
  system:          require('./server/system.admin'),
  transactions:    require('./server/transactions.admin'),
  josseyfeyRefund: require('./server/jossyfey-refund.admin'),
  smm:             require('./server/smm.admin'),
  ck:              require('./server/ck.admin'),
  notify:          require('./server/notify.admin'),
  usersSearch:     require('./server/users.search.admin'),
  manualFunding:   require('./server/manual-funding.admin'),
  spinChance:      require('./server/spin-chance.admin'),
  tokens:          require('./server/tokens.admin'),

  planCentre: require('./server/plan-centre'),
};

// ── Supporting modules ────────────────────────────────
const { refreshVtuToken }        = require('./server/token.service');
const webhooks                   = require('./API/utils/webhooks');
const { createUniversalHandler } = require('./API/middleware/universalParser');
const devExternalApi             = require('./API');
const maintenanceRoutes          = require('./routes/maintenance');
const maintenanceMiddleware      = require('./middleware/maintenance');
const supportRoutes              = require('./routes/support');
const pushNotifications          = require('./routes/push-notifications');
const pushAdmin                  = require('./server/push-admin');
const automationEngine           = require('./server/push-automation-engine');
const botRoutes                  = require('./routes/bot');

/* ═══════════════════════════════════════════════════════════════════
   SECTION 3: APP INITIALIZATION
   ═══════════════════════════════════════════════════════════════════ */

const app               = express();
const BUILD_HASH        = crypto.randomBytes(8).toString('hex');
const SERVER_START_TIME = Date.now();
const webhookPath       = `/api/deposit/${process.env.PLUZZPAY_WEBHOOK_TOKEN}`;
const publicDir         = path.join(__dirname, 'public');
const adminDir          = path.join(__dirname, 'admin');
const docsDir           = path.join(__dirname, 'public', 'docs');

/* ═══════════════════════════════════════════════════════════════════
   SECTION 4: TRUST PROXY & COMPRESSION
   ═══════════════════════════════════════════════════════════════════ */

app.set('trust proxy', 1);

app.use(compression({
  level:     6,
  threshold: 1024,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  },
}));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 5: SECURITY MIDDLEWARE
   ═══════════════════════════════════════════════════════════════════ */

app.use(helmet({
  contentSecurityPolicy:     false,
  crossOriginEmbedderPolicy: false,
}));

// ── Block suspicious user agents ──────────────────────
app.use((req, res, next) => {
  const ua      = (req.headers['user-agent'] || '').toLowerCase();
  const blocked = ['sqlmap', 'nikto', 'nmap', 'masscan', 'zgrab', 'nuclei'];
  if (blocked.some(b => ua.includes(b))) {
    return res.status(403).json({ success: false, msg: 'Forbidden' });
  }
  next();
});

// ── Global rate limiter ───────────────────────────────
app.use(rateLimit({
  windowMs:        60_000,
  max:             200,
  standardHeaders: true,
  legacyHeaders:   false,
  message:         { success: false, msg: 'Too many requests, please slow down' },
  skip: (req)   => req.path === '/healthz',
}));

// ── Strict limiter for auth routes ────────────────────
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      20,
  message:  { success: false, msg: 'Too many attempts, try again later' },
});

// ── Admin API rate limiter ────────────────────────────
const adminApiLimiter = rateLimit({
  windowMs:        60_000,
  max:             300,
  standardHeaders: true,
  legacyHeaders:   false,
  message:         { success: false, msg: 'Too many admin requests' },
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 6: NO-CACHE HEADERS
   ═══════════════════════════════════════════════════════════════════ */

app.use((req, res, next) => {
  res.locals.buildHash       = BUILD_HASH;
  res.locals.serverStartTime = SERVER_START_TIME;
  next();
});

app.use((req, res, next) => {
  const ext    = path.extname(req.path).toLowerCase();
  const isFont = ['.woff', '.woff2', '.ttf', '.eot'].includes(ext);

  if (isFont) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  } else {
    res.setHeader('Cache-Control',
      'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma',           'no-cache');
    res.setHeader('Expires',          '0');
    res.setHeader('Surrogate-Control','no-store');
    res.setHeader('X-Accel-Expires',  '0');
  }

  res.setHeader('X-Build-Hash',           BUILD_HASH);
  res.setHeader('X-Server-Time',          Date.now().toString());
  res.setHeader('X-Frame-Options',        'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 7: WEBHOOKS (MUST be BEFORE JSON parsers)
   ═══════════════════════════════════════════════════════════════════ */

app.use(webhookPath,
  express.raw({ type: '*/*' }),
  routes.deposit);

app.use('/api/webhooks/aspfiy',
  express.json(),
  routes.aspfiyWebhook);

app.use('/api/webhooks/vtu',
  express.raw({ type: 'application/json' }),
  routes.vtuWebhook);

app.use('/webhooks/autosync', routes.autosyncWebhook);

app.use('/api/withdrawal/webhook',
  express.raw({ type: '*/*' }),
  routes.withdrawal);

/* ═══════════════════════════════════════════════════════════════════
   SECTION 8: BODY PARSERS
   ═══════════════════════════════════════════════════════════════════ */

app.use(express.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 9: STATIC FILES
   ═══════════════════════════════════════════════════════════════════ */

const staticOpts = {
  etag:         false,
  lastModified: false,
  maxAge:       0,
  setHeaders: (res, filePath) => {
    const ext = path.extname(filePath).toLowerCase();
    if (['.woff', '.woff2', '.ttf', '.eot'].includes(ext)) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Cache-Control',
        'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma',  'no-cache');
      res.setHeader('Expires', '0');
    }
  },
};

// Retired web storefronts. Preserve the developer API, historical orders and callbacks.
const retired = ['/data-standard','/data2','/data4','/datack','/betting','/airtime-cash','/admin/data-plans','/admin/ck-plans','/admin/josseyfey-data'];
app.get(retired.flatMap(path=>[path,path+'.html']), (req,res)=>res.redirect(req.path.startsWith('/admin/')?'/admin/price-rules':'/more'));
app.use(express.static('public', staticOpts));

app.use('/admin/assets', express.static(
  path.join(__dirname, 'admin', 'assets'),
  {
    ...staticOpts,
    setHeaders: (res) => {
      res.setHeader('Cache-Control',
        'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma',  'no-cache');
      res.setHeader('Expires', '0');
    },
  }
));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 10: SESSION CONFIGURATION
   ═══════════════════════════════════════════════════════════════════ */

app.use(session({
  store: new pgSession({
    pool,
    tableName:            'session',
    pruneSessionInterval: 60 * 15,
  }),
  name:              'ia_cafe_sid',
  secret:            process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave:            false,
  saveUninitialized: false,
  rolling:           true,
  cookie: {
    maxAge:   24 * 60 * 60 * 1000,
    httpOnly: true,
    secure:   process.env.NODE_ENV === 'production',
    sameSite: 'lax',
  },
}));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 11: AUTH MIDDLEWARE
   ═══════════════════════════════════════════════════════════════════ */

const isSafeReturnUrl = (url) => {
  if (!url) return false;
  if (!url.startsWith('/') || url.startsWith('//')) return false;
  const blocked = ['/login', '/register', '/logout', '/forgot', '/admin'];
  return !blocked.some(b => url.startsWith(b));
};

const requireAuth = (req, res, next) => {
  if (!req.session?.user) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(401).json({ success: false, msg: 'Unauthorized' });
    }
    const returnUrl  = req.originalUrl;
    const safeReturn = isSafeReturnUrl(returnUrl) ? returnUrl : '/dashboard';
    return res.redirect(`/login?returnUrl=${encodeURIComponent(safeReturn)}`);
  }
  next();
};

const requireAdmin = (req, res, next) => {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(401).json({ success: false, msg: 'Admin access required' });
    }
    return res.redirect('/admin?error=' + encodeURIComponent('Please login first'));
  }
  next();
};

/* ═══════════════════════════════════════════════════════════════════
   SECTION 12: PAGE RENDERERS
   ═══════════════════════════════════════════════════════════════════ */

const NO_CACHE_HEADERS = {
  'Cache-Control':     'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma':            'no-cache',
  'Expires':           '0',
  'Surrogate-Control': 'no-store',
};

const LOADER_CSS = `
<style id="ia-loader-styles">
  #ia-page-loader{position:fixed;top:0;left:0;width:100%;height:100%;background:linear-gradient(135deg,#0b1220 0%,#062c27 100%);display:flex;flex-direction:column;justify-content:center;align-items:center;z-index:99999;transition:opacity .5s cubic-bezier(.22,1,.36,1),visibility .5s cubic-bezier(.22,1,.36,1);}
  #ia-page-loader.hidden{opacity:0;visibility:hidden;}
  .ia-loader-logo{width:120px;height:120px;margin-bottom:2rem;position:relative;animation:ia-logo-pulse 2s ease-in-out infinite;}
  .ia-loader-logo::before{content:'';position:absolute;inset:-10px;border-radius:50%;background:linear-gradient(135deg,#0ea5a0,#065f46);opacity:.3;filter:blur(20px);animation:ia-glow-pulse 2s ease-in-out infinite;}
  .ia-loader-logo-inner{width:100%;height:100%;background:linear-gradient(135deg,#0ea5a0,#065f46);border-radius:24px;display:flex;align-items:center;justify-content:center;font-size:3rem;font-weight:900;color:#fff;font-family:'Poppins',system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.4),0 0 0 4px rgba(255,255,255,.1);position:relative;overflow:hidden;}
  .ia-loader-logo-inner::after{content:'';position:absolute;top:-50%;left:-50%;width:200%;height:200%;background:linear-gradient(45deg,transparent 30%,rgba(255,255,255,.3) 50%,transparent 70%);animation:ia-shimmer 3s infinite;}
  .ia-loader-ring{position:absolute;width:140px;height:140px;top:50%;left:50%;transform:translate(-50%,-50%);}
  .ia-loader-ring circle{fill:none;stroke:#f59e0b;stroke-width:4;stroke-dasharray:440;stroke-dashoffset:440;stroke-linecap:round;transform-origin:50% 50%;transform:rotate(-90deg);animation:ia-ring-progress 2s ease-in-out infinite;}
  .ia-loader-text{color:#fff;font-family:'Poppins',system-ui,sans-serif;font-size:1.25rem;font-weight:600;margin-bottom:.5rem;letter-spacing:.5px;}
  .ia-loader-status{color:#0ea5a0;font-family:'Poppins',system-ui,sans-serif;font-size:.95rem;font-weight:500;opacity:.9;}
  .ia-loader-dots::after{content:'';animation:ia-dots 1.5s steps(4,end) infinite;}
  .ia-loader-progress-bar{width:240px;height:4px;background:rgba(255,255,255,.1);border-radius:999px;margin-top:1.5rem;overflow:hidden;}
  .ia-loader-progress-fill{height:100%;width:0%;background:linear-gradient(90deg,#0ea5a0,#f59e0b);border-radius:999px;box-shadow:0 0 12px rgba(14,165,160,.6);animation:ia-progress 2s ease-in-out infinite;}
  .ia-loader-particles{position:absolute;inset:0;pointer-events:none;overflow:hidden;}
  .ia-particle{position:absolute;width:4px;height:4px;background:#f59e0b;border-radius:50%;opacity:0;animation:ia-float 4s ease-in-out infinite;}
  .ia-particle:nth-child(1){left:20%;animation-delay:0s;}
  .ia-particle:nth-child(2){left:40%;animation-delay:.8s;}
  .ia-particle:nth-child(3){left:60%;animation-delay:1.6s;}
  .ia-particle:nth-child(4){left:80%;animation-delay:2.4s;}
  @keyframes ia-logo-pulse{0%,100%{transform:scale(1);}50%{transform:scale(1.05);}}
  @keyframes ia-glow-pulse{0%,100%{opacity:.3;}50%{opacity:.6;}}
  @keyframes ia-shimmer{0%{transform:translateX(-100%) translateY(-100%) rotate(45deg);}100%{transform:translateX(100%) translateY(100%) rotate(45deg);}}
  @keyframes ia-ring-progress{0%{stroke-dashoffset:440;}50%{stroke-dashoffset:110;}100%{stroke-dashoffset:440;}}
  @keyframes ia-dots{0%,20%{content:'.';}40%{content:'..';}60%,100%{content:'...'}}
  @keyframes ia-progress{0%{width:0%;}50%{width:70%;}100%{width:100%;}}
  @keyframes ia-float{0%{bottom:-10px;opacity:0;}10%{opacity:.6;}90%{opacity:.6;}100%{bottom:100%;opacity:0;}}
  @media(prefers-reduced-motion:reduce){#ia-page-loader *,#ia-page-loader::before,#ia-page-loader::after{animation:none!important;transition:none!important;}}
</style>
<div id="ia-page-loader">
  <div class="ia-loader-particles">
    <div class="ia-particle"></div><div class="ia-particle"></div>
    <div class="ia-particle"></div><div class="ia-particle"></div>
  </div>
  <div class="ia-loader-logo">
    <svg class="ia-loader-ring" viewBox="0 0 150 150"><circle cx="75" cy="75" r="70"/></svg>
    <div class="ia-loader-logo-inner">IA</div>
  </div>
  <div class="ia-loader-text">Loading IA-Café<span class="ia-loader-dots"></span></div>
  <div class="ia-loader-status">Getting your data ready</div>
  <div class="ia-loader-progress-bar"><div class="ia-loader-progress-fill"></div></div>
</div>
<script>
  window.addEventListener('load',function(){
    var l=document.getElementById('ia-page-loader');
    var s=document.querySelector('.ia-loader-status');
    if(l){if(s)s.textContent='Almost there...';
    setTimeout(function(){l.classList.add('hidden');setTimeout(function(){l.remove();var st=document.getElementById('ia-loader-styles');if(st)st.remove();},500);},200);}
  });
  setTimeout(function(){
    var l=document.getElementById('ia-page-loader');
    if(l&&!l.classList.contains('hidden')){
      l.classList.add('hidden');
      setTimeout(function(){l.remove();var st=document.getElementById('ia-loader-styles');if(st)st.remove();},500);
    }
  },8000);
</script>`;

// ── Send public HTML page with loader + cache busting ─
const sendPageWithLoader = async (res, filePath, data = null, showLoader = true) => {
  try {
    Object.entries(NO_CACHE_HEADERS).forEach(([k, v]) => res.setHeader(k, v));
    res.setHeader('X-Build-Hash',           BUILD_HASH);
    res.setHeader('X-Server-Time',          Date.now().toString());
    res.setHeader('X-Content-Type-Options', 'nosniff');

    let html  = await fs.readFile(filePath, 'utf8');
    const ver = `v=${BUILD_HASH}&t=${Date.now()}`;

    // Version local assets
    html = html
      .replace(/(<link[^>]+href=["'])([^"'?#]+\.css)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`)
      .replace(/(<script[^>]+src=["'])([^"'?#]+\.js)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`)
      .replace(/(<img[^>]+src=["'])([^"'?#]+\.(png|jpg|jpeg|gif|webp|svg))([^"']*["'])/gi,
        (m, a, u, e, b) => u.match(/^https?:|^\/\/|^data:/) ? m : `${a}${u}?${ver}${b}`);

    const cacheKiller = `<script id="ia-ck">(function(){
      var h='${BUILD_HASH}',s=localStorage.getItem('ia_bh');
      if(s&&s!==h){
        localStorage.setItem('ia_bh',h);
        sessionStorage.clear();
        location.reload(true);
        return;
      }
      localStorage.setItem('ia_bh',h);
    })();</script>`;

    // Complete a consented sign-in on custom return destinations as well.
    if (res.req?.session?.user?.uid && !html.includes('/js/push-notifications.js')) {
      html = html.replace('</head>', `<script defer src="/js/push-notifications.js?${ver}"></script></head>`);
    }
    const bootScript = data
      ? `<script id="__BOOT__" type="application/json">${
          JSON.stringify(data).replace(/</g, '\\u003c')
        }</script>`
      : '';

    const cacheMeta = `
      <meta http-equiv="Cache-Control" content="no-cache,no-store,must-revalidate,max-age=0">
      <meta http-equiv="Pragma" content="no-cache">
      <meta http-equiv="Expires" content="0">
      <meta name="build-hash" content="${BUILD_HASH}">
      <meta name="build-time" content="${Date.now()}">`;

    html = html
      .replace('</head>', `${cacheMeta}${bootScript}</head>`)
      .replace('<body', `${cacheKiller}${showLoader && !html.includes('/js/atlas.js') ? LOADER_CSS : ''}<body`);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err) {
    console.error('[Page] Error sending:', filePath, err.message);
    Object.entries(NO_CACHE_HEADERS).forEach(([k, v]) => res.setHeader(k, v));
    res.sendFile(filePath);
  }
};

// ── Send admin HTML page with cache busting ───────────
const sendAdminPage = async (res, filePath) => {
  try {
    Object.entries(NO_CACHE_HEADERS).forEach(([k, v]) => res.setHeader(k, v));
    res.setHeader('X-Build-Hash', BUILD_HASH);

    let html  = await fs.readFile(filePath, 'utf8');
    const ver = `v=${BUILD_HASH}&t=${Date.now()}`;

    html = html
      .replace(/(<link[^>]+href=["'])([^"'?#]+\.css)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`)
      .replace(/(<script[^>]+src=["'])([^"'?#]+\.js)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`);

    // Do not unregister the root Web Push worker on admin navigation.
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (err) {
    console.error('[AdminPage] Error:', filePath, err.message);
    res.sendFile(filePath);
  }
};

/* ═══════════════════════════════════════════════════════════════════
   SECTION 13: PUBLIC API ROUTES
   ═══════════════════════════════════════════════════════════════════ */

app.use('/api/fund',          routes.fund);
const goneWeb = (_,res)=>res.status(410).json({success:false,msg:'This website service is retired.'});
app.use(['/api/rbs','/api/jossyfey','/api/data/plans','/api/data/refresh-plans','/api/data/purchase','/api/data/ck/plans','/api/data/ck/fee-meta','/api/data/ck/buy','/betting/verify','/betting/fund','/api/airtime-cash/create','/api/pricing/vtu-data','/api/admin/ck/plans','/api/admin/ck/plan','/api/admin/data-plans','/api/admin/josseyfey-data'],goneWeb);
// Load the price book before the corresponding checkout starts, outside wallet locks.
app.use(['/api/tickets/purchase','/api/v2/airtime','/api/electricity/verify','/api/electricity/purchase','/api/tv','/api/epins/purchase','/api/withdrawal/request','/api/transfer/config','/api/transfer/send','/api/transfer/send-external','/api/a2c/config','/api/a2c/transfer','/api/pricing/meta','/devapi/v1/airtime','/devapi/v1/epins','/devapi/v1/cable','/devapi/v1/tv','/devapi/v1/electricity','/devapi/v1/data','/devapi/v1/betting','/devapi/v1/a2c/config','/devapi/v1/a2c/transfer'],require('./server/rate-book').load);
app.use('/api/v2/airtime',    routes.airtime);
app.use('/api/transactions',  routes.transactions);
app.use('/api/referral',      routes.referral);        // ← NEW v5.0
app.use('/betting',           routes.betting);
app.use('/spin',              routes.spin);
app.use('/api/electricity',   routes.electricity);
app.use('/api/tv',            routes.tv);
app.use('/api/epins',         routes.epins);
app.use('/api/requery',       routes.requery);
app.use('/api/profile',       routes.profile);
app.use('/api/dev',           routes.dev);
// Retired JO website module; no timer or website routes.
void routes.data2;
app.use('/api/withdrawal',    routes.withdrawal);
app.use('/api/smm',           routes.smm);
app.use('/api/data/ck',       routes.clubkonnect);
app.use('/api/airtime-cash',  routes.airtimeCash);
app.use('/airtime-callback',  routes.airtimeWebhook);
app.use('/api/247',           routes.api247);
app.use('/api/notifications', routes.notifications);
app.use('/api/announcements', routes.announcements);
app.use('/api/tickets',       routes.tickets.router);
app.use('/api/pricing',       routes.pricing);
app.use('/exampins',          routes.exampins);
app.use('/api/support',       supportRoutes);
app.use('/api/maintenance',   maintenanceRoutes);
app.use('/devapi/v1',         createUniversalHandler(), devExternalApi);
app.use('/api',               pushNotifications);
app.use('/api/a2c',           routes.a2c);
app.use('/api/transfer',      routes.transfer);
app.use('/api/bot',           botRoutes);

routes.tickets.initCleanup();

/* ═══════════════════════════════════════════════════════════════════
   SECTION 14: ADMIN API ROUTES
   ═══════════════════════════════════════════════════════════════════ */

// Apply admin rate limiter to all /api/admin routes
const team = require('./server/team')(pool);
app.use('/api/admin', adminApiLimiter);
app.use('/api/admin/team', team.router);
app.use('/api/admin', team.grant);
app.use('/api/admin/settlement',requireAdmin,require('./server/settlement/admin')(pool));
// Do not let legacy admin writes race the shared queue.
app.use(['/api/admin/transactions','/api/admin/jossyfey/refund','/api/admin/ck/tx'],(req,res,next)=>{
 if(req.method==='GET'||!require('./server/settlement/store').active())return next();
 return res.status(409).json({msg:'Use the Settlement centre. Direct order mutations are disabled.'});
});
app.use('/api/admin/plan-centre', requireAdmin, adminRoutes.planCentre(pool));
app.use(['/api/admin/247api-plans','/api/admin/pricing','/api/admin/provider-sync'],requireAdmin,(_req,res)=>res.status(410).json({message:'Use /admin/plan-centre. This editor was retired.'}));

app.use('/api/admin/price-rules', requireAdmin,require('./server/commerce-admin'));
app.use('/api/admin/api-keys',         adminRoutes.apiKeys);
app.use('/api/admin/webhooks',         adminRoutes.webhooks);
app.use('/api/admin/virtual-accounts', adminRoutes.virtualAccounts);
app.use('/api/admin/referrals',        adminRoutes.referrals);
app.use('/api/admin/terms',            adminRoutes.terms);
app.use('/api/admin/sessions-admin',   adminRoutes.sessions);
app.use('/api/admin/system',           adminRoutes.system);
app.use('/api/admin/analysis',         adminRoutes.analysis);
app.use('/api/admin/users',            adminRoutes.users);
app.use('/api/admin/transactions',     adminRoutes.transactions);
app.use('/api/admin/jossyfey',         adminRoutes.josseyfeyRefund);
app.use('/api/admin/email',            adminRoutes.email);
app.use('/api/admin/smm',              adminRoutes.smm);
app.use('/api/admin/ck',               adminRoutes.ck);
app.use('/api/admin/notify',           adminRoutes.notify);
app.use('/api/admin/users-search',     adminRoutes.usersSearch);
app.use('/api/admin/manual-funding',   adminRoutes.manualFunding);
app.use('/api/admin/spin',             adminRoutes.spinChance);
app.use('/api/admin/tokens',           adminRoutes.tokens);
app.use('/api/admin/maintenance',      maintenanceRoutes);
app.use('/api/admin/push',             pushAdmin);

// ── v4.0: Pricing + Provider Sync ────────────────────

/* ═══════════════════════════════════════════════════════════════════
   SECTION 14.5: MAINTENANCE MIDDLEWARE
   ═══════════════════════════════════════════════════════════════════ */

app.use(maintenanceMiddleware);

/* ═══════════════════════════════════════════════════════════════════
   SECTION 15: PUBLIC PAGES
   ═══════════════════════════════════════════════════════════════════ */

app.get('/', (req, res) => {
  if (req.session?.user) return res.redirect('/dashboard');
  sendPageWithLoader(res, path.join(publicDir, 'landing.html'), null, false);
});

app.get('/login', (req, res) => {
  if (req.session?.user) {
    const ru = req.query.returnUrl;
    return res.redirect(ru && isSafeReturnUrl(ru) ? ru : '/dashboard');
  }
  sendPageWithLoader(res, path.join(publicDir, 'login.html'));
});

app.get('/register', (req, res) => {
  if (req.session?.user) {
    const ru = req.query.returnUrl;
    return res.redirect(ru && isSafeReturnUrl(ru) ? ru : '/dashboard');
  }
  sendPageWithLoader(res, path.join(publicDir, 'register.html'));
});

app.get('/terms',       (_, res) => sendPageWithLoader(res, path.join(publicDir, 'terms.html')));
app.get('/forgot',      (_, res) => sendPageWithLoader(res, path.join(publicDir, 'forgot.html')));
app.get('/about',       (_, res) => sendPageWithLoader(res, path.join(publicDir, 'about.html')));
app.get('/landing',     (_, res) => sendPageWithLoader(res, path.join(publicDir, 'landing.html')));
app.get('/qr', (_, res) => sendPageWithLoader(res, path.join(publicDir, 'qr.html'), null, false));
app.get('/pricing',     (_, res) => sendPageWithLoader(res, path.join(publicDir, 'pricing.html')));
app.get('/maintenance', (_, res) => sendPageWithLoader(res, path.join(publicDir, 'maintenance.html'), null, false));
app.get('/reset/:token',(_, res) => sendPageWithLoader(res, path.join(publicDir, 'resettoken.html')));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 16: PROTECTED USER PAGES
   ═══════════════════════════════════════════════════════════════════ */

// Giveaway page and signed-in host history
require('./routes/giveaways')(app, {
  pool,
  requireAuth,
  publicDir,
  sendPageWithLoader,
  requireAdmin, sendAdminPage, adminDir,
});

app.get('/dashboard', requireAuth, async (req, res) => {
  try {
    const data = await getDashboardData(req.session.user.uid);
    sendPageWithLoader(res, path.join(publicDir, 'dashboard.html'), data);
  } catch {
    sendPageWithLoader(res, path.join(publicDir, 'dashboard.html'));
  }
});

// ── Protected pages list ──────────────────────────────
[
  'data', 'spin', 'fund', 'airtime', 'transactions',
  'electricity', 'tv', 'epins', 'profile', 'support',
  'withdraw', 'task', 'airtime-to-cash', 'social-boost',
  'data3', 'more', 'exam', 'transfer', 'refer',
].forEach(page => {
  app.get(`/${page}`, requireAuth, (req, res) => {
    sendPageWithLoader(res, path.join(publicDir, `${page}.html`));
  });
});

app.get('/tickets', requireAuth, (req, res) => {
  sendPageWithLoader(res, path.join(publicDir, 'tickets', 'index.html'));
});

['event', 'mine', 'scan', 'manage', 'staff-accept'].forEach(page => {
  app.get(`/tickets/${page}`, requireAuth, (req, res) => {
    sendPageWithLoader(res, path.join(publicDir, 'tickets', `${page}.html`));
  });
});

app.get('/app', (req, res) => {
  const apkPath = path.join(publicDir, 'app.apk');
  res.download(apkPath, 'IA-Cafe.apk', err => {
    if (err) res.status(404).send('File not found');
  });
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 16.5: DEVELOPER DOCS
   ═══════════════════════════════════════════════════════════════════ */

app.get('/developer', (_, res) =>
  sendPageWithLoader(res, path.join(publicDir, 'developer.html'), null, false));

[
  'getting-started', 'wallet', 'airtime', 'data', 'budget-data', 'electricity',
  'cable', 'betting', 'epins', 'exam-pins', 'smm', 'verify', 'a2c', 'orders', 'webhooks',
].forEach(page => {
  app.get(`/docs/${page}`, (_, res) =>
    sendPageWithLoader(res, path.join(docsDir, `${page}.html`), null, false));
});

app.use('/docs/components', express.static(path.join(docsDir, 'components')));
app.use('/docs/js',         express.static(path.join(docsDir, 'js')));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 17: ADMIN PAGES
   ═══════════════════════════════════════════════════════════════════ */

app.get('/admin/staff', requireAdmin, (_req,res)=>sendAdminPage(res,path.join(adminDir,'staff.html')));
app.get('/admin/work', team.work, (_req,res)=>sendAdminPage(res,path.join(adminDir,'work.html')));
app.get('/admin', (req, res) => {
  if (req.session?.staff) return res.redirect('/admin/work');
  if (req.session?.admin?.role === 'admin') return res.redirect('/admin/dashboard');
  sendAdminPage(res, path.join(adminDir, 'login.html'));
});

// ── Existing admin pages ──────────────────────────────
[
  'dashboard', 'analysis', 'user', 'transactions','settlement', 'airtime-cash',
  'smm-pannel', 'notifications', 'manual-funding', 'spin-chance',
  'price-rules', 'api-keys', 'webhooks', 'virtual-accounts',
  'referrals', 'terms', 'sessions', 'system-health',
  'josseyfey-refund', 'emails', 'smm-pricing', 'ck-transactions',
  'maintenance', 'plan-centre', 'provider-balances',
].forEach(page => {
  app.get(`/admin/${page}`, requireAdmin, (req, res) => {
    sendAdminPage(res, path.join(adminDir, `${page}.html`));
  });
});

app.get('/admin/pricing',requireAdmin,(_,res)=>res.redirect('/admin/price-rules'));
// Old admin bookmarks lead to the one supported catalogue editor.
app.get(['/admin/247api-plans','/admin/provider-sync'],requireAdmin,(_,res)=>res.redirect('/admin/plan-centre'));

// ── v5.0 NEW: Campaign admin page ─────────────────────
app.get('/admin/campaign', requireAdmin, (req, res) => {
  sendAdminPage(res, path.join(adminDir, 'campaign.html'));
});

// ── Admin partials + special pages ───────────────────
app.get('/admin/partials/nav.html', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(adminDir, 'partials', 'nav.html'));
});

app.get('/admin/transactions/pending', requireAdmin, (req, res) => {
  sendAdminPage(res, path.join(adminDir, 'pending-transactions.html'));
});

app.get('/admin/push-notifications', requireAdmin, (req, res) => {
  sendAdminPage(res, path.join(adminDir, 'push-notifications.html'));
});

app.get('/admin/bot-manager', requireAdmin, (req, res) => {
  sendAdminPage(res, path.join(adminDir, 'bot-manager.html'));
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 18: AUTH HANDLERS
   ═══════════════════════════════════════════════════════════════════ */

// ── REGISTER ──────────────────────────────────────────
// v5.0: After user created, referral is registered
// directly here in the same handler — no separate call needed
app.post('/register', authLimiter, async (req, res) => {
  const client = await pool.connect();
  try {
    const { fullName, email, phone, password, ref, returnUrl } = req.body;

    // ── Validate required fields ───────────────────────
    if (!fullName?.trim() || !email?.trim() || !phone?.trim() || !password) {
      const p = new URLSearchParams({ error: 'All fields required' });
      if (returnUrl) p.set('returnUrl', returnUrl);
      return res.redirect(`/register?${p}`);
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim().replace(/\s/g, '');
    const cleanName  = fullName.trim().substring(0, 100);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.redirect('/register?error=' + encodeURIComponent('Invalid email'));
    }
    if (!/^0[7-9][0-1]\d{8}$/.test(cleanPhone)) {
      return res.redirect('/register?error=' + encodeURIComponent('Invalid phone number'));
    }
    if (password.length < 6) {
      return res.redirect('/register?error=' +
        encodeURIComponent('Password must be at least 6 characters'));
    }

    // ── Check if email or phone already exists ─────────
    const existing = await client.query(
      'SELECT uid FROM users WHERE email=$1 OR phone=$2',
      [cleanEmail, cleanPhone]
    );
    if (existing.rows.length > 0) {
      const p = new URLSearchParams({ error: 'Email or phone already in use' });
      if (returnUrl) p.set('returnUrl', returnUrl);
      return res.redirect(`/register?${p}`);
    }

    await client.query('BEGIN');

    // ── Create new user ────────────────────────────────
    const hashed   = await bcrypt.hash(password, 12);
    const { rows } = await client.query(
      `INSERT INTO users 
         (full_name, email, phone, password, balance)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING uid, full_name, email, phone, balance`,
      [cleanName, cleanEmail, cleanPhone, hashed, 2.5]
    );

    const newUser = rows[0];

    // ── v5.0: Register referral if ref is provided ─────
    // This runs in the SAME transaction as user creation
    // so if anything fails, both roll back together
    if (ref && ref !== newUser.uid) {

      // Validate referrer exists and is not a dummy
      const { rows: referrer } = await client.query(
        'SELECT uid FROM users WHERE uid=$1 AND is_dummy=FALSE',
        [ref]
      );

      if (referrer[0]) {
        // Set 30-day expiry for qualification window
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 30);

        // Insert into referrals table
        await client.query(
          `INSERT INTO referrals
             (referrer_uid, referred_uid, status, expires_at)
           VALUES ($1,$2,'pending',$3)
           ON CONFLICT (referrer_uid, referred_uid) DO NOTHING`,
          [ref, newUser.uid, expiresAt]
        );

        // Save referred_by on the new user record
        await client.query(
          'UPDATE users SET referred_by=$1 WHERE uid=$2',
          [ref, newUser.uid]
        );

        // ── Also add to campaign referrals if referrer
        //    has joined an active campaign ────────────────
        const { rows: activeCamp } = await client.query(`
          SELECT id FROM campaigns
          WHERE status='active'
            AND start_date<=NOW()
            AND end_date>=NOW()
          LIMIT 1
        `);

        if (activeCamp[0]) {
          const campId = activeCamp[0].id;

          // Check referrer joined this campaign
          const { rows: campParticipant } = await client.query(
            `SELECT id FROM campaign_participants
             WHERE campaign_id=$1 AND uid=$2 AND is_dummy=FALSE`,
            [campId, ref]
          );

          if (campParticipant[0]) {
            // Record in campaign_referrals
            await client.query(
              `INSERT INTO campaign_referrals
                 (campaign_id, referrer_uid, referred_uid)
               VALUES ($1,$2,$3)
               ON CONFLICT (campaign_id, referred_uid) DO NOTHING`,
              [campId, ref, newUser.uid]
            );
          }
        }

        console.log(`[Referral] ${newUser.uid} referred by ${ref}`);
      }
    }

    await client.query('COMMIT');

    // ── Set session ────────────────────────────────────
    req.session.user = {
      uid:      newUser.uid,
      fullName: newUser.full_name,
      email:    newUser.email,
      phone:    newUser.phone,
      balance:  newUser.balance,
    };

    req.session.save(() => {
      const to = returnUrl && isSafeReturnUrl(returnUrl) ? returnUrl : '/dashboard';
      res.redirect(to);
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Register]', err.message);
    const msg = err.code === '23505'
      ? 'Email or phone already exists'
      : 'Registration failed';
    res.redirect('/register?error=' + encodeURIComponent(msg));
  } finally {
    client.release();
  }
});

// ── LOGIN ─────────────────────────────────────────────
// v5.0: Updates last_active_at on every login
app.post('/login', authLimiter, async (req, res) => {
  try {
    const { email, password, returnUrl } = req.body;

    if (!email?.trim() || !password) {
      const p = new URLSearchParams({ error: 'All fields required' });
      if (returnUrl) p.set('returnUrl', returnUrl);
      return res.redirect(`/login?${p}`);
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE email=$1',
      [email.trim().toLowerCase()]
    );

    if (!rows.length) {
      const p = new URLSearchParams({ error: 'Invalid credentials' });
      if (returnUrl) p.set('returnUrl', returnUrl);
      return res.redirect(`/login?${p}`);
    }

    const user  = rows[0];
    const valid = await bcrypt.compare(password, user.password);

    if (!valid) {
      const p = new URLSearchParams({ error: 'Invalid credentials' });
      if (returnUrl) p.set('returnUrl', returnUrl);
      return res.redirect(`/login?${p}`);
    }

    // ── v5.0: Update last active timestamp on login ────
    await pool.query(
      'UPDATE users SET last_active_at=NOW() WHERE uid=$1',
      [user.uid]
    );

    req.session.user = {
      uid:      user.uid,
      fullName: user.full_name,
      email:    user.email,
      phone:    user.phone,
      balance:  user.balance,
    };

    req.session.save(() => {
      const to = returnUrl && isSafeReturnUrl(returnUrl) ? returnUrl : '/dashboard';
      res.redirect(to);
    });

  } catch (err) {
    console.error('[Login]', err.message);
    res.redirect('/?error=' + encodeURIComponent('Login failed'));
  }
});

// ── FORGOT PASSWORD ───────────────────────────────────
app.post('/forgot', authLimiter, async (req, res) => {
  try {
    const { email } = req.body;
    if (!email?.trim()) {
      return res.redirect('/forgot?error=' + encodeURIComponent('Email required'));
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE email=$1',
      [email.trim().toLowerCase()]
    );

    // Always show success to prevent email enumeration
    if (!rows.length) {
      return res.redirect('/forgot?success=' +
        encodeURIComponent('If that email exists, a reset link was sent'));
    }

    const token  = crypto.randomBytes(32).toString('hex');
    const expiry = Date.now() + 15 * 60 * 1000;

    await pool.query(
      'UPDATE users SET reset_token=$1, reset_expiry=$2 WHERE email=$3',
      [token, expiry, rows[0].email]
    );

    const resetLink = `${req.protocol}://${req.get('host')}/reset/${token}`;

    await sendEmail({
      from:    process.env.EMAIL_FROM || 'IA Café <support@iacafe.com.ng>',
      to:      rows[0].email,
      subject: 'Password Reset – IA Café',
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;
                    padding:20px;background:#f9f9f9;border-radius:10px;">
          <h2 style="text-align:center;color:#0ea5a0;">🔑 Password Reset</h2>
          <p>Hello <strong>${rows[0].full_name}</strong>,</p>
          <p>Click below to reset your password. 
             This link expires in <strong>15 minutes</strong>.</p>
          <div style="text-align:center;margin:30px 0;">
            <a href="${resetLink}"
               style="background:#0ea5a0;color:#fff;padding:14px 28px;
                      text-decoration:none;border-radius:8px;
                      font-size:16px;font-weight:bold;">
              Reset My Password
            </a>
          </div>
          <p style="font-size:13px;color:#666;">
            If you did not request this, ignore this email.
          </p>
          <hr style="margin:20px 0;border:none;border-top:1px solid #ddd;">
          <p style="font-size:12px;text-align:center;color:#888;">
            &copy; ${new Date().getFullYear()} IA Café
          </p>
        </div>`,
      tags: ['password-reset'],
    });

    res.redirect('/forgot?success=' + encodeURIComponent('Password reset link sent!'));
  } catch (err) {
    console.error('[Forgot]', err.message);
    res.redirect('/forgot?error=' + encodeURIComponent('Error sending reset email'));
  }
});

// ── RESET PASSWORD ────────────────────────────────────
app.post('/reset/:token', authLimiter, async (req, res) => {
  try {
    const { password } = req.body;
    const { token }    = req.params;

    if (!password || password.length < 6) {
      return res.redirect(`/reset/${token}?error=` +
        encodeURIComponent('Password must be at least 6 characters'));
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE reset_token=$1 AND reset_expiry>$2',
      [token, Date.now()]
    );

    if (!rows.length) {
      return res.redirect('/forgot?error=' +
        encodeURIComponent('Invalid or expired reset link'));
    }

    const hashed = await bcrypt.hash(password, 12);
    await pool.query(
      'UPDATE users SET password=$1, reset_token=NULL, reset_expiry=NULL WHERE uid=$2',
      [hashed, rows[0].uid]
    );

    res.redirect('/?success=' + encodeURIComponent('Password reset successful! Please login.'));
  } catch (err) {
    console.error('[Reset]', err.message);
    res.redirect('/forgot?error=' + encodeURIComponent('Error resetting password'));
  }
});

// ── LOGOUT ────────────────────────────────────────────
app.get('/logout', (req, res) => {
  req.session.destroy(err => {
    if (err) console.error('[Logout]', err.message);
    res.clearCookie('ia_cafe_sid');
    res.redirect('/login');
  });
});

// ── ADMIN LOGIN ───────────────────────────────────────
app.post('/admin/login', authLimiter, team.login);
app.get('/admin/logout', team.logout);


/* ═══════════════════════════════════════════════════════════════════
   SECTION 19: CORE API ENDPOINTS
   ═══════════════════════════════════════════════════════════════════ */

// ── Dashboard data fetcher ────────────────────────────
async function getDashboardData(uid) {
  const [userRes, trxRes] = await Promise.all([
    pool.query(
      'SELECT uid,full_name,email,phone,balance,pin FROM users WHERE uid=$1',
      [uid]
    ),
    pool.query(
      `SELECT id,type,status,amount,fee,balance_before,balance_after,
              transaction_ref,created_at
         FROM transactions
        WHERE uid=$1
        ORDER BY created_at DESC
        LIMIT 5`,
      [uid]
    ),
  ]);

  if (!userRes.rows[0]) throw new Error('User not found');
  const u = userRes.rows[0];

  return {
    success: true,
    user: {
      uid:       u.uid,
      full_name: u.full_name,
      email:     u.email,
      phone:     u.phone,
      balance:   u.balance,
      hasPin:    !!u.pin,
    },
    transactions: trxRes.rows,
  };
}

app.get('/api/dashboard', requireAuth, async (req, res) => {
  try {
    const data = await getDashboardData(req.session.user.uid);
    res.json(data);
  } catch (err) {
    console.error('[Dashboard API]', err.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

app.get('/api/check-pin', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT pin FROM users WHERE uid=$1',
      [req.session.user.uid]
    );
    if (!rows[0]) return res.status(404).json({ success: false, msg: 'User not found' });
    res.json({ success: true, hasPin: !!rows[0].pin });
  } catch {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

app.post('/api/set-pin', requireAuth, async (req, res) => {
  try {
    const { pin } = req.body;
    if (!/^\d{4}$/.test(pin)) {
      return res.status(400).json({ success: false, msg: 'PIN must be exactly 4 digits' });
    }
    const hashedPin = await bcrypt.hash(pin, 12);
    await pool.query(
      'UPDATE users SET pin=$1 WHERE uid=$2',
      [hashedPin, req.session.user.uid]
    );
    res.json({ success: true, msg: 'PIN set successfully' });
  } catch {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

app.get('/api/user/balance', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT balance FROM users WHERE uid=$1',
      [req.session.user.uid]
    );
    if (!rows[0]) return res.json({ success: false, message: 'User not found' });
    res.json({ success: true, balance: rows[0].balance });
  } catch {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

app.get('/api/profile/wa-status', requireAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT whatsapp_number FROM users WHERE uid=$1',
      [req.session.user.uid]
    );
    res.json({
      success:        true,
      linked:         !!rows[0]?.whatsapp_number,
      whatsappNumber: rows[0]?.whatsapp_number || null,
    });
  } catch {
    res.status(500).json({ success: false });
  }
});

app.post('/api/profile/unlink-whatsapp', requireAuth, async (req, res) => {
  try {
    await pool.query(
      'UPDATE users SET whatsapp_number=NULL WHERE uid=$1',
      [req.session.user.uid]
    );
    res.json({ success: true, msg: 'WhatsApp unlinked' });
  } catch {
    res.status(500).json({ success: false });
  }
});

app.get('/api/build-info', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    success:         true,
    hash:            BUILD_HASH,
    timestamp:       Date.now(),
    serverStartTime: SERVER_START_TIME,
    uptime:          Math.floor((Date.now() - SERVER_START_TIME) / 1000) + 's',
    version:         '5.0.0',
    cacheMode:       'DISABLED',
  });
});

app.get('/api/force-refresh', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success: true, buildHash: BUILD_HASH });
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 19.5: REFERRAL TRANSACTION HOOK
   ─────────────────────────────────────────────────────────────────
   This internal helper is called by your purchase routes
   (data, airtime, electricity, tv etc) after every successful
   transaction to update the referred user's transaction count
   and check if they hit 10 transactions + ₦1000 spend
   ═══════════════════════════════════════════════════════════════════ */

const recordReferralTransaction = async (uid, amount) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Find pending referral for this user that has not expired yet
    const { rows: referral } = await client.query(`
      SELECT * FROM referrals
      WHERE referred_uid=$1
        AND status='pending'
        AND expires_at > NOW()
    `, [uid]);

    if (!referral[0]) {
      // No pending referral - nothing to do
      await client.query('ROLLBACK');
      return;
    }

    const ref        = referral[0];
    const newCount   = ref.transaction_count + 1;
    const newSpent   = parseFloat(ref.total_spent) + parseFloat(amount);

    // Update transaction count and total spent
    await client.query(`
      UPDATE referrals
      SET transaction_count=$1, total_spent=$2
      WHERE id=$3
    `, [newCount, newSpent, ref.id]);

    // ── Check if qualification conditions are now met ──
    // Must have 10 transactions AND ₦1000+ total spent
    if (newCount >= 10 && newSpent >= 1000) {
      await client.query(`
        UPDATE referrals
        SET status='qualified', qualified_at=NOW()
        WHERE id=$1
      `, [ref.id]);

      console.log(
        `[Referral] ✅ Qualified — referrer: ${ref.referrer_uid} | referred: ${uid}`
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Referral] recordReferralTransaction error:', err.message);
  } finally {
    client.release();
  }
};

// ── Campaign qualify helper ───────────────────────────
// Called after a referred user makes a deposit of ₦1000+
// Marks their campaign referral as qualified immediately
const qualifyCampaignReferral = async (uid, amount) => {
  if (parseFloat(amount) < 1000) return;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Find active campaign
    const { rows: camp } = await client.query(`
      SELECT id FROM campaigns
      WHERE status='active'
        AND start_date<=NOW()
        AND end_date>=NOW()
      LIMIT 1
    `);

    if (!camp[0]) {
      await client.query('ROLLBACK');
      return;
    }

    const campId = camp[0].id;

    // Find unqualified campaign referral for this user
    const { rows: campRef } = await client.query(`
      SELECT cr.id
      FROM campaign_referrals cr
      JOIN campaign_participants cp
        ON cp.uid=cr.referrer_uid
        AND cp.campaign_id=cr.campaign_id
        AND cp.is_dummy=FALSE
      WHERE cr.referred_uid=$1
        AND cr.campaign_id=$2
        AND cr.qualified=FALSE
    `, [uid, campId]);

    if (campRef[0]) {
      await client.query(`
        UPDATE campaign_referrals
        SET qualified=TRUE, qualified_at=NOW()
        WHERE id=$1
      `, [campRef[0].id]);

      console.log(
        `[Campaign] ✅ Referral qualified for uid: ${uid}`
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Campaign] qualifyCampaignReferral error:', err.message);
  } finally {
    client.release();
  }
};

// ── Export helpers so your other route files can use them ─
// In your data/airtime/electricity route files add:
//
//   const { recordReferralTransaction, qualifyCampaignReferral }
//     = require('../server');  ← or wherever you export from
//
// Then after a successful purchase call:
//   await recordReferralTransaction(uid, amount);
//
// After a successful deposit of ₦1000+ call:
//   await qualifyCampaignReferral(uid, amount);
//
// These are also exported below for use in other files
app.locals.recordReferralTransaction = recordReferralTransaction;
app.locals.qualifyCampaignReferral   = qualifyCampaignReferral;

/* ═══════════════════════════════════════════════════════════════════
   SECTION 20: HEALTH & KEEP-ALIVE
   ═══════════════════════════════════════════════════════════════════ */

app.get('/healthz', (_, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send('OK');
});

app.get('/keep-alive', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      success:   true,
      message:   'Server is awake',
      timestamp: new Date().toISOString(),
      db:        'connected',
      build:     BUILD_HASH,
      uptime:    Math.floor((Date.now() - SERVER_START_TIME) / 1000) + 's',
      version:   '5.0.0',
    });
  } catch (err) {
    res.json({ success: false, message: 'DB error', error: err.message });
  }
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 21: SCHEDULED TASKS
   ═══════════════════════════════════════════════════════════════════ */

// ── Webhook drain ─────────────────────────────────────
if(require('./server/settlement/store').active())require('./server/settlement/lifecycle').register('Webhook delivery',5000,()=>webhooks.drain(50));
else setInterval(()=>webhooks.drain(50).catch(()=>{}),5000);

// ── DB keep-alive ping ────────────────────────────────
setInterval(async () => {
  try { await pool.query('SELECT 1'); } catch {}
}, 5 * 60 * 1000);

// ── Self-ping in production ───────────────────────────
if (process.env.NODE_ENV === 'production') {
  setInterval(async () => {
    try {
      await axios.get('https://iacafe.com.ng/healthz', { timeout: 10_000 });
    } catch {}
  }, 60 * 1000);
}

// ── VTU token refresh ─────────────────────────────────
(async () => {
  try { await refreshVtuToken(); } catch {}
})();

cron.schedule('0 0 */2 * *', async () => {
  try { await refreshVtuToken(); } catch {}
});

// ── Existing automation ───────────────────────────────
if(!require('./server/settlement/store').active()) require('./server/ck.autorequery')();
require('./server/settlement/worker').start(pool);
require('./server/notify.cleanup')();
automationEngine.init();

// Read-only provider fetches. Only an explicit admin approval writes plans.
adminRoutes.planCentre.start(pool);

// ── v5.0 NEW: Referral cron jobs ─────────────────────
// Runs daily at midnight

// CRON 1: Credit ₦120 to referrers whose referral
//         has been qualified for 3+ days
cron.schedule('0 0 * * *', async () => {
  const client = await pool.connect();
  try {
    console.log('🔄 [Referral Cron] Checking qualified referrals to credit...');

    await client.query('BEGIN');

    // Find referrals qualified 3+ days ago not yet credited
    const { rows: qualified } = await client.query(`
      SELECT * FROM referrals
      WHERE status='qualified'
        AND qualified_at <= NOW() - INTERVAL '3 days'
    `);

    for (const ref of qualified) {
      // Mark as credited
      await client.query(
        `UPDATE referrals SET status='credited', credited_at=NOW() WHERE id=$1`,
        [ref.id]
      );

      // Add ₦120 to referrer ledger
      await client.query(
        `INSERT INTO referral_ledger (uid, amount, type, referral_id)
         VALUES ($1, 120, 'credit', $2)`,
        [ref.referrer_uid, ref.id]
      );

      console.log(
        `[Referral Cron] ✅ Credited ₦120 → ${ref.referrer_uid} | ref: ${ref.id}`
      );
    }

    await client.query('COMMIT');
    console.log(`[Referral Cron] Credited ${qualified.length} referrals`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Referral Cron] Credit error:', err.message);
  } finally {
    client.release();
  }
});

// CRON 2: Disqualify referrals where 30 days passed
//         and the referred user did not reach 10 transactions
cron.schedule('0 0 * * *', async () => {
  const client = await pool.connect();
  try {
    console.log('🔄 [Referral Cron] Checking expired referrals to disqualify...');

    await client.query('BEGIN');

    // Find pending referrals past their 30-day expiry
    const { rows: expired } = await client.query(`
      SELECT * FROM referrals
      WHERE status='pending'
        AND expires_at < NOW()
    `);

    for (const ref of expired) {
      await client.query(
        `UPDATE referrals
         SET status='disqualified', disqualified_at=NOW()
         WHERE id=$1`,
        [ref.id]
      );

      console.log(
        `[Referral Cron] ❌ Disqualified ref: ${ref.id} | ` +
        `transactions: ${ref.transaction_count}/10`
      );
    }

    await client.query('COMMIT');
    console.log(`[Referral Cron] Disqualified ${expired.length} referrals`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Referral Cron] Disqualify error:', err.message);
  } finally {
    client.release();
  }
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 22: ERROR HANDLING
   ═══════════════════════════════════════════════════════════════════ */

// ── 404 handler ───────────────────────────────────────
app.use((req, res) => {
  if (req.xhr || req.headers.accept?.includes('application/json')) {
    return res.status(404).json({ success: false, msg: 'Not found' });
  }
  sendPageWithLoader(res, path.join(publicDir, '404.html'));
});

// ── 500 handler ───────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[Error]', err.message || err);
  if (req.xhr || req.headers.accept?.includes('application/json')) {
    return res.status(500).json({ success: false, msg: err.message || 'Server error' });
  }
  res.status(500).send('Something went wrong');
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 23: START SERVER
   ═══════════════════════════════════════════════════════════════════ */

const PORT = process.env.PORT || 10000;

app.listen(PORT, () => {
  console.log(`
  ╔═══════════════════════════════════════════════════════════════╗
  ║   🚀 IA-Café Server v5.0.0                                   ║
  ║   📍 Port:    ${String(PORT).padEnd(49)}║
  ║   🌍 Mode:    ${(process.env.NODE_ENV || 'development').padEnd(49)}║
  ║   🔑 Build:   ${BUILD_HASH.padEnd(49)}║
  ║   🚫 Cache:   DISABLED                                       ║
  ║   🔒 Security: HARDENED                                      ║
  ║   🔄 Sync:    Plan previews every 5h                         ║
  ║   💰 Pricing: Manager enabled                                ║
  ║   👥 Referral: System active                                 ║
  ║   🏆 Campaign: Leaderboard active                            ║
  ╚═══════════════════════════════════════════════════════════════╝`);
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 24: WHATSAPP BOT
   ═══════════════════════════════════════════════════════════════════ */

(async () => {
  try {
    const {
      default: makeWASocket,
      useMultiFileAuthState,
      DisconnectReason,
      fetchLatestBaileysVersion,
    } = require('@whiskeysockets/baileys');

    const pino    = require('pino');
    const botPath = path.join(__dirname, 'whatsapp-bot', 'auth', 'baileys_auth');

    if (!fsSync.existsSync(botPath)) {
      fsSync.mkdirSync(botPath, { recursive: true });
    }

    let botSock         = null;
    let botReconnects   = 0;
    const BOT_MAX_RETRY = 10;

    const connectBot = async () => {
      try {
        const { version }          = await fetchLatestBaileysVersion();
        const { state, saveCreds } = await useMultiFileAuthState(botPath);

        botSock = makeWASocket({
          version,
          auth:                state,
          logger:              pino({ level: 'silent' }),
          printQRInTerminal:   false,
          browser:             ['IA-Café Bot', 'Chrome', '5.0.0'],
          getMessage:          async () => ({ conversation: '' }),
          connectTimeoutMs:    60_000,
          keepAliveIntervalMs: 10_000,
        });

        botSock.ev.on('connection.update', async (update) => {
          const { connection, lastDisconnect, qr } = update;

          if (qr) {
            botRoutes.setQR(qr);
            botRoutes.setStatus({ connected: false });
            console.log('🤖 [Bot] QR ready — visit /admin/bot-manager to scan');
          }

          if (connection === 'open') {
            botReconnects = 0;
            const phone   = botSock.user?.id?.split(':')[0] || 'Unknown';
            botRoutes.clearQR();
            botRoutes.setStatus({
              connected:         true,
              connectedAt:       new Date().toISOString(),
              phoneNumber:       phone,
              reconnectAttempts: 0,
            });
            console.log(`🤖 [Bot] ✅ Connected as: ${phone}`);

            try {
              await botSock.sendMessage(
                `${process.env.BOT_ADMIN_NUMBER}@s.whatsapp.net`,
                {
                  text: `✅ *IA-Café Bot Online*\n⏰ ${
                    new Date().toLocaleString('en-NG')
                  }\n\nType *COMMANDS* for admin help`,
                }
              );
            } catch {}
          }

          if (connection === 'close') {
            botRoutes.setStatus({ connected: false, phoneNumber: null });
            const code            = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = code !== DisconnectReason.loggedOut;

            if (shouldReconnect && botReconnects < BOT_MAX_RETRY) {
              botReconnects++;
              const delay = 5000 * botReconnects;
              console.log(
                `🤖 [Bot] Reconnecting in ${delay / 1000}s ` +
                `(${botReconnects}/${BOT_MAX_RETRY})`
              );
              setTimeout(connectBot, delay);
            } else if (code === DisconnectReason.loggedOut) {
              console.log(
                '🤖 [Bot] Logged out — delete auth folder and redeploy'
              );
            }
          }
        });

        botSock.ev.on('creds.update', saveCreds);

        botSock.ev.on('messages.upsert', async ({ messages, type }) => {
          if (type !== 'notify') return;
          for (const msg of messages) {
            if (msg.key.fromMe)                            continue;
            if (!msg.message)                              continue;
            if (msg.key.remoteJid === 'status@broadcast') continue;
            if (msg.key.remoteJid?.endsWith('@g.us'))     continue;
            try {
              const { handleMessage } = require('./whatsapp-bot/core/messageHandler');
              await handleMessage(botSock, msg);
            } catch (err) {
              console.error('🤖 [Bot] Message error:', err.message);
            }
          }
        });

      } catch (err) {
        console.error('🤖 [Bot] Error:', err.message);
        if (botReconnects < BOT_MAX_RETRY) {
          botReconnects++;
          setTimeout(connectBot, 10_000);
        }
      }
    };

    // Wait 5s for server to fully boot then start bot
    setTimeout(() => {
      console.log('🤖 [Bot] Initializing WhatsApp bot...');
      connectBot();
    }, 5_000);

  } catch (err) {
    console.error('🤖 [Bot] Could not initialize:', err.message);
  }
})();

/* ═══════════════════════════════════════════════════════════════════
   SECTION 25: MODULE EXPORTS
   ─────────────────────────────────────────────────────────────────
   Export helpers so your data/airtime/deposit route files
   can call them directly after successful purchases
   ═══════════════════════════════════════════════════════════════════ */

Object.assign(module.exports, { app, recordReferralTransaction, qualifyCampaignReferral });
}

/* ═══════════════════════════════════════════════════════════════════
   END OF FILE — IA-Café Server v5.0.0
   ═══════════════════════════════════════════════════════════════════ */
