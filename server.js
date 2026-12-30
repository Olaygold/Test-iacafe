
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
const mailService = require('./email/email');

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
  spin:           require('./routes/spin'),
  electricity:    require('./routes/electricity'),
  epins:          require('./routes/epins'),
  autosyncWebhook: require('./routes/autosync_webhook'),
  profile:        require('./routes/profile'),
  dev:            require('./routes/dev'),
  withdrawal:     require('./routes/withdrawal'),
  smm:            require('./routes/smm_pannel'),
  clubkonnect:    require('./routes/data.clubkonnect'),
  exampins:       require('./routes/exampins'),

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

  priceRules:      require('./server/price-rules.admin'),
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
  api247Plans:     require('./server/api247-plans.admin'),
  notify:          require('./server/notify.admin'),
  usersSearch:     require('./server/users.search.admin'),
  manualFunding:   require('./server/manual-funding.admin'),
  spinChance:      require('./server/spin-chance.admin'),

  // ── v4.0: Pricing + Provider Sync ────────────────────
  pricingManager:  require('./server/pricing/routes/pricing.routes'),
  providerSync:    require('./server/pricing/routes/provider-sync.routes'),
};

// ── Supporting modules ────────────────────────────────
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

// Separate fixed public asset paths from application requests. API and auth limits are unchanged.
const assetRequests=rateLimit({windowMs:60000,max:1200,standardHeaders:true,legacyHeaders:false});
const applicationRequests=rateLimit({
  windowMs:        60_000,
  max:             200,
  standardHeaders: true,
  legacyHeaders:   false,
  message:         { success: false, msg: 'Too many requests, please slow down' },
  skip: (req) => req.path === '/healthz',
});
app.use((req,res,next)=>{
  const asset = ['GET','HEAD'].includes(req.method) && (req.path==='/style.css' || /^\/(?:js|images|fonts|vendor|admin\/assets)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:js|css|svg|png|webp|jpg|woff2?)$/.test(req.path));
  return (asset ? assetRequests : applicationRequests)(req,res,next);
});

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

app.get('/readyz', async (_,res)=>{try{const ready=await pool.query(`SELECT 1 FROM cafe_ops.rates WHERE key='spin.web.chance' AND (SELECT count(*) FROM cafe_ops.switches)>=10 AND to_regclass('cafe_ops.air_watch') IS NOT NULL AND to_regclass('cafe_ops.conversion_claims') IS NOT NULL AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.transactions'::regclass AND tgname='cafe_delivery_status' AND tgenabled IN ('O','A')) AND to_regclass('cafe_ops.hub_commands') IS NOT NULL AND to_regclass('cafe_ops.dp_plans') IS NOT NULL AND to_regclass('cafe_ops.mail_control') IS NOT NULL AND to_regclass('cafe_ops.reconciliation') IS NOT NULL AND to_regclass('cafe_ops.voucher_receipts') IS NOT NULL AND to_regclass('cafe_ops.social_orders') IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='webhook_outbox' AND column_name='delivery_lease') AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='auth_revision') AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='transactions' AND column_name='last_ck_check_at')`);if(!ready.rowCount)throw Error();res.json({ready:true});}catch{res.status(503).json({ready:false});}});
app.get('/healthz', (_, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send('OK');
});

if (process.env.PLUZZPAY_WEBHOOK_TOKEN) app.use(webhookPath,
  express.raw({ type: '*/*' }),
  routes.deposit);

app.post('/api/webhooks/resend', express.raw({type:'application/json',limit:'256kb'}), require('./email/events').handler(pool));
app.use('/api/webhooks/aspfiy',
  express.json({limit:'64kb',verify(req,res,buf){req.rawBody=buf;}}),
  routes.aspfiyWebhook);


app.use('/webhooks/autosync', routes.autosyncWebhook);

// Bank-transfer events are handled on the signed PluzzPay endpoint above.
app.use('/airtime-callback',express.json({limit:'64kb',verify(req,res,b){req.rawBody=b;}}),
 (req,res,next)=>require('./lib/relay')(req,process.env.SMS_RELAY_SECRET)?next():res.sendStatus(401),routes.airtimeWebhook);

/*' }),
  routes.withdrawal);

/* ═══════════════════════════════════════════════════════════════════
   SECTION 8: BODY PARSERS
   ═══════════════════════════════════════════════════════════════════ */

app.post('/api/webhooks/2fast-data',express.raw({type:'application/json',limit:'32kb',inflate:false}),require('./server/plans/webhook')(pool));
app.use('/api/v2/airtime/webhook',express.json({limit:'32kb',verify(req,res,buf){req.rawBody=buf;}}));
app.use(['/api/admin','/api/hub','/devapi','/admin/login'],express.json({limit:'256kb'}));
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
    if (['.woff', '.woff2', '.ttf', '.eot'].includes(ext)||filePath.includes('/vendor/bootstrap/')) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    } else {
      res.setHeader('Cache-Control',
        'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma',  'no-cache');
      res.setHeader('Expires', '0');
    }
  },
};

app.use((req,res,next)=>{
 if(req.path==='/app.apk')res.set({'Content-Type':'application/vnd.android.package-archive','Content-Disposition':'attachment; filename="IA-Cafe.apk"'});
 next();
});
// Send application documents through the same route and access checks as extensionless URLs.
app.use((req,res,next)=>{
 if(!['GET','HEAD'].includes(req.method)||!req.path.endsWith('.html')||req.path.startsWith('/admin/assets/')||req.path.includes('/components/')||['/offline.html','/404.html','/maintenance.html'].includes(req.path))return next();
 const path=req.path.slice(0,-5);if(!/^\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/i.test(path))return res.sendStatus(404);
 return res.redirect(302,(path==='/landing'?'/':path==='/tickets/index'?'/tickets':path)+req.originalUrl.slice(req.path.length));
});
app.use(express.static(publicDir, {...staticOpts,index:false,redirect:false}));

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

if (process.env.NODE_ENV === 'production' && (process.env.SESSION_SECRET || '').length < 32) throw new Error('Configure SESSION_SECRET before startup');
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
  if (typeof url!=='string'||/[\\\x00-\x1f]/.test(url)) return false;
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
  if (!(Date.now()-req.session?.admin?.loginTime<28800000) || !req.session?.admin || req.session.admin.role !== 'admin') {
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

// ── Send public HTML page with loader + cache busting ─
const sendPageWithLoader = async (res, filePath, data = null, showLoader = true) => {
  try {
    Object.entries(NO_CACHE_HEADERS).forEach(([k, v]) => res.setHeader(k, v));
    res.setHeader('X-Build-Hash',           BUILD_HASH);
    res.setHeader('X-Server-Time',          Date.now().toString());
    res.setHeader('X-Content-Type-Options', 'nosniff');

    let html  = await fs.readFile(filePath, 'utf8');
    const ver = `v=${BUILD_HASH}`;

    // Keep the public claim link guest-friendly. Signed-in customers use the standard service shell.
    if (filePath===path.join(publicDir,'giveaways.html') && res.req?.session?.user?.uid) {
      html=html.replace('atlas front studio-kit community','atlas bs ui-kit bay community')
        .replace('<body class="studio">','<body>')
        .replace(/<header class="frontbar">[\s\S]*?<\/header>/,'<ia-navigation data-page="giveaways"></ia-navigation><script src="/js/navigation.js"></script>')
        .replace('<main class="club">','<main class="baymain"><div class="bayheading"><a href="/dashboard" aria-label="Back to dashboard"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg></a><div><h1>Giveaways</h1><p>Share airtime and data or claim a giveaway.</p></div></div><div class="club">')
        .replace(/<section class="clubhero">[\s\S]*?<\/section>/,'')
        .replace(/<div class="clubfoot">[\s\S]*?<\/div>/,'</div>');
    }
    // Version local assets
    html = html
      .replace(/(<link[^>]+href=["'])([^"'?#]+\.css)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`)
      .replace(/(<script[^>]+src=["'])([^"'?#]+\.js)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`)
      .replace(/(<img[^>]+src=["'])([^"'?#]+\.(png|jpg|jpeg|gif|webp|svg))([^"']*["'])/gi,
        (m, a, u, e, b) => u.match(/^https?:|^\/\/|^data:/) ? m : `${a}${u}?${ver}${b}`);

    const cacheKiller='<script defer src="/js/install.js"></script>';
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
      .replace('<body', `${cacheKiller}<body`);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html.replace('</head>', '<script defer src="/js/hub-locales.js"></script><script defer src="/js/hub-global.js"></script></head>')); 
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
    const ver = `v=${BUILD_HASH}`;

    html = html
      .replace(/(<link[^>]+href=["'])([^"'?#]+\.css)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`)
      .replace(/(<script[^>]+src=["'])([^"'?#]+\.js)([^"']*["'])/gi,
        (m, a, u, b) => u.match(/^https?:|^\/\//) ? m : `${a}${u}?${ver}${b}`);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html.replace('</head>', '<script defer src="/js/hub-locales.js"></script><script defer src="/js/hub-global.js"></script></head>')); 
  } catch (err) {
    console.error('[AdminPage] Error:', filePath, err.message);
    res.sendFile(filePath);
  }
};

/* ═══════════════════════════════════════════════════════════════════
   SECTION 13: PUBLIC API ROUTES
   ═══════════════════════════════════════════════════════════════════ */

app.use(async(req,res,next)=>{
  if(!req.session.user || /^(?:\/logout|\/admin\/login)$/.test(req.path))return next();
  try{
    const result=await pool.query('SELECT is_locked,auth_revision FROM users WHERE uid=$1',[req.session.user.uid]);
    if(result.rows.length&&!result.rows[0].is_locked&&String(req.session.user.revision??0)===String(result.rows[0].auth_revision))return next();
    req.session.destroy(()=>res.status(403).json({success:false,msg:'Account unavailable. Contact support.'}));
  }catch{return res.status(503).json({success:false,msg:'Account check unavailable'});}
});
app.use(['/api','/admin','/spin','/login','/register','/forgot','/reset','/exampins'],(req,res,next)=>{
  if(req.get('sec-fetch-site')==='cross-site'&&!['GET','HEAD','OPTIONS'].includes(req.method))return res.sendStatus(403);
  next();
});
const pinLimiter=rateLimit({windowMs:900000,max:8,skipSuccessfulRequests:true,keyGenerator:req=>String(req.session?.user?.uid||req.ip),message:{success:false,msg:'Too many attempts. Wait 15 minutes.'}});
app.use(['/api/hub/bulk/:batch/confirm','/api/hub/schedules','/api/hub/auth/disconnect','/api/hub/auth/start','/api/community/host','/api/tickets/purchase','/api/transactions/:id/email','/api/electricity/purchase','/exampins/purchase','/api/epins','/api/profile/password','/api/transfer/send','/api/transfer/send-external','/api/tv/purchase','/spin/buy','/api/smm/order','/api/profile/pin','/api/set-pin','/api/v2/airtime','/api/247/purchase'],(req,res,next)=>req.method==='POST'&&req.session?.user?pinLimiter(req,res,next):next());
app.use('/api/admin',adminApiLimiter);
require('./lib/serviceGate')(app,pool);
app.use(['/api/jossyfey','/api/rbs','/api/admin/josseyfey-data','/api/admin/ck/plans','/api/admin/ck/plan'],(_,res)=>res.status(410).json({success:false,msg:'Only Budget Data is available.'}));
app.use('/api/airtime-cash/admin',requireAdmin);
require('./server/operations').mount(app,pool,requireAdmin,sendAdminPage);
require('./server/vouchers').mount(app,pool,requireAdmin,routes);
app.use('/api/fund', routes.fund);
app.use('/api/v2/airtime',    routes.airtime);
app.use('/api/transactions',  routes.transactions);
app.use('/api/referral/admin',requireAdmin);
app.use('/api/referral',      routes.referral);        // ← NEW v5.0
const unavailable = require('./lib/unavailable');
app.use('/api/tv',require('./routes/tv'));
app.use(['/api/requery','/api/data/plans','/api/data/purchase'],unavailable);
app.post('/betting*',unavailable);
app.use('/spin',              routes.spin);
app.use('/api/electricity',   routes.electricity);
app.use('/api/epins',         routes.epins);
app.use('/api/hub', require('./server/hub').router(pool));
app.use('/api/admin/hub',require('./server/hub/admin')(pool));
app.use('/api/profile',       routes.profile);
app.use('/api/dev',           routes.dev);

app.use('/api/withdrawal',    routes.withdrawal);
app.use('/api/smm',           routes.smm);
app.use('/api/data/ck',(req,res,next)=>/^\/(callback|requery)\/?$/i.test(req.path)?next():res.sendStatus(410),routes.clubkonnect);
app.use('/api/airtime-cash',  routes.airtimeCash);

app.use('/api/247',           routes.api247);
app.use('/api/notifications', routes.notifications);
app.use('/api/announcements', routes.announcements);
app.use('/api/tickets',       routes.tickets.router);
app.use('/api/community', require('./routes/community')(pool));
app.use('/api/pricing',       routes.pricing);

app.use('/exampins',          routes.exampins);
app.use('/api/support',       supportRoutes);
app.use('/api/maintenance',   maintenanceRoutes);
app.use('/devapi/v1',         devExternalApi);
app.use('/api',               pushNotifications);
app.use('/api/a2c',           routes.a2c);
app.use('/api/transfer',      routes.transfer);
app.use('/api/bot',           botRoutes);

routes.tickets.initCleanup();

/* ═══════════════════════════════════════════════════════════════════
   SECTION 14: ADMIN API ROUTES
   ═══════════════════════════════════════════════════════════════════ */

// Apply admin rate limiter to all /api/admin routes


app.use('/api/admin/data-plans',requireAdmin,(_,res)=>res.status(410).json({message:'Use Data Plan Management.'}));
app.use('/api/admin/price-rules',      adminRoutes.priceRules);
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
app.use('/api/admin/plan-centre',require('./server/plans/admin'));
app.use('/api/admin/email',            adminRoutes.email);
app.use('/api/admin/smm',              adminRoutes.smm);
app.use('/api/admin/ck',               adminRoutes.ck);
app.use(['/api/admin/247api-plans','/api/admin/provider-sync','/api/admin/pricing'],(req,res,next)=>require('./server/plans/orders').enabled()?res.status(410).json({msg:'Use Data Plan Management.'}):next());
app.use('/api/admin/247api-plans',     adminRoutes.api247Plans);
app.use('/api/admin/notify',           adminRoutes.notify);
app.use('/api/admin/users-search',     adminRoutes.usersSearch);
app.use('/api/admin/manual-funding',   adminRoutes.manualFunding);
app.use('/api/admin/spin',             adminRoutes.spinChance);
app.use('/api/admin/maintenance',      maintenanceRoutes);
app.use('/api/admin/push',             pushAdmin);

// ── v4.0: Pricing + Provider Sync ────────────────────
app.use('/api/admin/pricing',          adminRoutes.pricingManager);
app.use('/api/admin/provider-sync',    adminRoutes.providerSync);

/* ═══════════════════════════════════════════════════════════════════
   SECTION 14.5: MAINTENANCE MIDDLEWARE
   ═══════════════════════════════════════════════════════════════════ */

app.use(maintenanceMiddleware);

/* ═══════════════════════════════════════════════════════════════════
   SECTION 15: PUBLIC PAGES
   ═══════════════════════════════════════════════════════════════════ */

app.get('/', (req, res) => {
  if (req.session?.user) return res.redirect('/dashboard');
  sendPageWithLoader(res, path.join(publicDir, 'landing.html'),null,false);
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
  if(req.query.error && !req.query.ref && req.session.registrationRef){
    const params=new URLSearchParams({error:String(req.query.error),ref:req.session.registrationRef});if(req.query.returnUrl)params.set('returnUrl',String(req.query.returnUrl));return res.redirect('/register?'+params);
  }
  if(!req.query.error)delete req.session.registrationRef;
  sendPageWithLoader(res, path.join(publicDir, 'register.html'));
});

app.get('/receipt', requireAuth, (_,res)=>res.redirect('/transactions'));

app.get('/privacy',(_,res)=>res.redirect('/terms#privacy'));
app.get('/refunds',(_,res)=>res.redirect('/terms#refunds'));
app.get('/services',(_,res)=>res.redirect('/#services'));
app.get('/faq',(_,res)=>res.redirect('/#faq'));
app.get('/contact',(_,res)=>res.redirect('/about#contact'));
app.get('/terms',       (_, res) => sendPageWithLoader(res, path.join(publicDir, 'terms.html')));
app.get('/forgot',      (_, res) => sendPageWithLoader(res, path.join(publicDir, 'forgot.html')));
app.get('/about',       (_, res) => sendPageWithLoader(res, path.join(publicDir, 'about.html')));
app.get('/landing',     (_, res) => sendPageWithLoader(res, path.join(publicDir, 'landing.html')));
for(const page of ['giveaways','qr'])app.get('/'+page,(_,res)=>sendPageWithLoader(res,path.join(publicDir,page+'.html'),null,false));
app.get('/pricing',     (_, res) => sendPageWithLoader(res, path.join(publicDir, 'pricing.html')));
app.get('/maintenance', (_, res) => sendPageWithLoader(res, path.join(publicDir, 'maintenance.html'), null, false));
app.get('/reset/:token',(_, res) => sendPageWithLoader(res, path.join(publicDir, 'resettoken.html')));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 16: PROTECTED USER PAGES
   ═══════════════════════════════════════════════════════════════════ */

app.get(['/bulk','/schedules','/access','/inbox'],requireAuth,(_,res)=>sendPageWithLoader(res,path.join(publicDir,'hub.html'),null,false));
app.get('/community',(_,res)=>sendPageWithLoader(res,path.join(publicDir,'hub.html'),null,false));
app.get('/docs/automation',(_,res)=>sendPageWithLoader(res,path.join(docsDir,'automation.html'),null,false));
app.get('/dashboard', requireAuth, async (req, res) => {
  try {
    const data = await getDashboardData(req.session.user.uid);
    sendPageWithLoader(res, path.join(publicDir, 'dashboard.html'), data);
  } catch {
    sendPageWithLoader(res, path.join(publicDir, 'dashboard.html'));
  }
});

// One customer catalogue. Old 247 collection bookmarks resolve to the managed page.
app.get(['/data','/data2','/data3','/data4','/datack','/josseyfey-data','/budget-data'],requireAuth,(req,res)=>{
 if(req.path!=='/data')return res.redirect('/data');
 return sendPageWithLoader(res,path.join(publicDir,'data.html'));
});
// ── Protected pages list ──────────────────────────────
[
  'betting', 'spin', 'fund', 'airtime', 'transactions',
  'electricity', 'tv', 'epins', 'profile', 'support',
  'withdraw', 'task', 'airtime-cash', 'airtime-to-cash', 'social-boost',
  'more', 'exam', 'transfer', 'refer',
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
  sendPageWithLoader(res, path.join(publicDir, 'developer.html')));

[
  'getting-started', 'wallet','airtime', 'data', 'budget-data', 'electricity',
  'cable', 'betting', 'epins', 'smm', 'verify', 'a2c', 'orders', 'webhooks',
].forEach(page => {
  app.get(`/docs/${page}`, (_, res) =>
    sendPageWithLoader(res, path.join(docsDir, `${page}.html`)));
});

app.use('/docs/components', express.static(path.join(docsDir, 'components')));
app.use('/docs/js',         express.static(path.join(docsDir, 'js')));

/* ═══════════════════════════════════════════════════════════════════
   SECTION 17: ADMIN PAGES
   ═══════════════════════════════════════════════════════════════════ */

app.get('/admin', (req, res) => {
  if(req.session?.admin && Date.now()-req.session.admin.loginTime<28800000)return res.redirect('/admin/operations');
  sendAdminPage(res, path.join(adminDir, 'login.html'));
});

app.get(['/admin/transactions','/admin/transactions/pending','/admin/jossyfey-refund'],requireAdmin,(req,res)=>res.redirect('/admin/operations#'+(req.path.endsWith('transactions')?'orders':'review')+(req.query.request_id?'?q='+encodeURIComponent(String(req.query.request_id).slice(0,80)):'')));
app.get(['/admin/data-plans','/admin/ck-plans','/admin/josseyfey-data'],requireAdmin,(_,res)=>res.redirect('/admin/plan-centre'));
// Compatibility links from the original admin navigation. Keep payment and account writes in their dedicated tools.
const ownerLinks={ 'josseyfey-refund':'operations#review','price-rules':'operations#rates','smm-pannel':'smm-pricing','system-health':'operations#health','terms':'operations#business','virtual-accounts':'user','webhooks':'operations#deliveries'};
for(const [slug,target] of Object.entries(ownerLinks))app.get('/admin/'+slug,requireAdmin,(_,res)=>res.redirect('/admin/'+target));
// ── Existing admin pages ──────────────────────────────
[
  'vouchers', 'dashboard', 'analysis', 'user', 'transactions', 'airtime-cash',
  'notifications', 'manual-funding', 'spin-chance',
  'data-plans', 'api-keys',
  'referrals', 'sessions',
  'jossyfey-refund','hub', 'plan-centre', 'emails', 'smm-pricing', 'ck-transactions',
  'maintenance',
].forEach(page => {
  app.get(`/admin/${page}`, requireAdmin, (req, res) => {
    sendAdminPage(res, path.join(adminDir, `${page}.html`));
  });
});

// ── v4.0 admin pages ──────────────────────────────────
app.get(['/admin/247api-plans','/admin/pricing','/admin/provider-sync'],requireAdmin,(req,res)=>res.redirect('/admin/plan-centre'));

// ── v5.0 NEW: Campaign admin page ─────────────────────
app.get('/admin/campaign', requireAdmin, (req, res) => {
  res.redirect('/admin/referrals');
});

// ── Admin partials + special pages ───────────────────
app.get('/admin/partials/nav.html', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(adminDir, 'assets','partials', 'menu.html'));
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
  const client=await pool.connect().catch(()=>null);
  if(!client)return res.redirect('/register?error=Registration%20temporarily%20unavailable');
  try {
    const { fullName, email, phone, password, returnUrl } = req.body;
    const ref=typeof req.body.ref==='string'?req.body.ref.trim().slice(0,128):'';
    if(ref)req.session.registrationRef=ref;

    // ── Validate required fields ───────────────────────
    if(!['on',true].includes(req.body.terms))return res.redirect('/register?error=Please%20accept%20the%20terms');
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
    if (typeof password!=='string' || password.length<10 || Buffer.byteLength(password)>72) {
      return res.redirect('/register?error=' +
        encodeURIComponent('Use at least 10 characters and at most 72 bytes'));
    }

    // ── Check if email or phone already exists ─────────
    const existing = await client.query(
      'SELECT uid FROM users WHERE email=$1 OR phone=$2',
      [cleanEmail, cleanPhone]
    );
    if (existing.rows.length > 0) {
      const p = new URLSearchParams({ error: 'Unable to register. Check your details or sign in.' });
      if (returnUrl) p.set('returnUrl', returnUrl);
      return res.redirect(`/register?${p}`);
    }

    await client.query('BEGIN');

    for(const field of [cleanEmail,cleanPhone])await client.query('select pg_advisory_xact_lock(hashtextextended($1,2))',[field]);
    if((await client.query('select uid from users where lower(email)=$1 or phone=$2',[cleanEmail,cleanPhone])).rowCount)throw Object.assign(Error('Duplicate account'),{code:'23505'});
    // ── Create new user ────────────────────────────────
    const hashed   = await bcrypt.hash(password, 12);
    const { rows } = await client.query(
      `INSERT INTO users 
         (full_name, email, phone, password, balance)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING uid, full_name, email, phone, balance, auth_revision`,
      [cleanName, cleanEmail, cleanPhone, hashed, await require('./lib/rates').get(client,'incentives.web.registration')]
    );

    const newUser = rows[0];
    await require('./server/hub/identity').completeRegistration(client,req,newUser);

    await require('./lib/rewards').attribute(client,newUser.uid,ref);

    await client.query('COMMIT');

    mailService.welcome?.(newUser).catch(()=>console.warn('Welcome email unavailable'));
    // ── Set session ────────────────────────────────────
    await new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));
    req.session.user = {
      uid:      newUser.uid,revision:newUser.auth_revision,
      fullName: newUser.full_name,
      email:    newUser.email,
      phone:    newUser.phone,
      balance:  newUser.balance,
    };

    req.session.save(err => {
      if(err)return res.status(503).send('Session unavailable. Sign in again.');
      const to = returnUrl && isSafeReturnUrl(returnUrl) ? returnUrl : '/dashboard';
      res.redirect(to);
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Register]', err.code||err.name);
    const msg = err.code === '23505'
      ? 'Unable to register. Check your details or sign in.'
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

    if (!valid || user.is_locked) {
      const p = new URLSearchParams({ error: 'Invalid credentials' });
      if (returnUrl) p.set('returnUrl', returnUrl);
      return res.redirect(`/login?${p}`);
    }

    // ── v5.0: Update last active timestamp on login ────
    await pool.query(
      'UPDATE users SET last_active_at=NOW() WHERE uid=$1',
      [user.uid]
    );

    await new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));
    req.session.user = {
      uid:      user.uid,revision:user.auth_revision,
      fullName: user.full_name,
      email:    user.email,
      phone:    user.phone,
      balance:  user.balance,
    };

    req.session.save(err => {
      if(err)return res.status(503).send('Session unavailable. Sign in again.');
      const to = returnUrl && isSafeReturnUrl(returnUrl) ? returnUrl : '/dashboard';
      res.redirect(to);
    });

  } catch (err) {
    console.error('[Login]', err.message);
    res.redirect('/login?error=' + encodeURIComponent('Login failed'));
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
        encodeURIComponent('If the account exists, check your inbox and spam folder for a reset link.'));
    }

    await require('./lib/reset').send(pool,rows[0].uid,rows[0].email);

    res.redirect('/forgot?success=' + encodeURIComponent('If the account exists, check your inbox and spam folder for a reset link.'));
  } catch (err) {
    console.error('[Forgot]', err.message);
    res.redirect('/forgot?success=' + encodeURIComponent('If the account exists, check your inbox and spam folder for a reset link.'));
  }
});

// ── RESET PASSWORD ────────────────────────────────────
app.post('/reset/:token', authLimiter, async (req, res) => {
  try {
    const { password } = req.body;
    const { token }    = req.params;
    if(!/^[0-9a-f]{64}$/.test(token))return res.redirect('/forgot?error=Invalid%20link');

    if (!password || typeof password!=='string' || password.length<10 || Buffer.byteLength(password)>72) {
      return res.redirect(`/reset/${token}?error=` +
        encodeURIComponent('Use at least 10 characters and at most 72 bytes'));
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE reset_token=$1 AND reset_expiry>$2',
      [crypto.createHash('sha256').update(token).digest('hex'), Date.now()]
    );

    if (!rows.length) {
      return res.redirect('/forgot?error=' +
        encodeURIComponent('Invalid or expired reset link'));
    }

    const hashed = await bcrypt.hash(password, 12);
    const updated=await pool.query(
      'UPDATE users SET password=$1, auth_revision=auth_revision+1, reset_token=NULL, reset_expiry=NULL WHERE uid=$2 AND reset_token=$3 AND reset_expiry>$4',
      [hashed,rows[0].uid,crypto.createHash('sha256').update(token).digest('hex'),Date.now()]);
    if(!updated.rowCount)return res.redirect('/forgot?error=Expired');

    res.redirect('/login?success=' + encodeURIComponent('Password reset successful! Please login.'));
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
app.post('/admin/login', authLimiter, require('./server/operations').login(pool));

// ── ADMIN LOGOUT ──────────────────────────────────────
app.get('/admin/logout', (req, res) => {
  req.session.admin = null;
  req.session.save(() => res.redirect('/admin'));
});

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
    const changed=await pool.query('UPDATE users SET pin=$1 WHERE uid=$2 AND pin IS NULL',[hashedPin,req.session.user.uid]);
    if(!changed.rowCount)return res.status(409).json({success:false,msg:'PIN already set. Change it in Profile.'});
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

const recordReferralTransaction = async (uid,amount,requestId) => require('./lib/rewards').record(pool,uid,requestId);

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

if(require.main===module&&process.env.HUB_WORKER_ENABLED==='true'&&process.env.NODE_ENV!=='test')require('./server/hub').start(pool);
if(require.main===module&&process.env.AIRTIME_REQUERY_ENABLED==='true'&&process.env.NODE_ENV!=='test'){
 let busy=false;setInterval(async()=>{if(busy)return;busy=true;try{await require('./lib/airDelivery').tick(pool)}catch{console.error('Airtime monitor unavailable')}finally{busy=false}},30000);
}
// Email processing never starts wallet jobs. Run this on exactly one instance.
if(require.main===module && process.env.MAIL_WORKER_ENABLED==='true' && process.env.NODE_ENV!=='test')require('./email/worker').start(pool);
if(require.main===module && require('./lib/jobs')){
let communityBusy=false;
setInterval(async()=>{if(communityBusy)return;communityBusy=true;try{await require('./lib/gifts').tick(pool)}catch{console.error('Community processing deferred')}finally{communityBusy=false}},15000);
// ── Webhook drain ─────────────────────────────────────
setInterval(() => {
  webhooks.drain(50).catch(() => {});
}, 5000);

// ── Existing automation ───────────────────────────────
require('./server/ck.autorequery')();
require('./server/notify.cleanup')();
if(process.env.VAPID_PUBLIC_KEY&&process.env.VAPID_PRIVATE_KEY&&process.env.VAPID_SUBJECT)automationEngine.init();

// ── v4.0: Provider sync scheduler ────────────────────
try {
  require('./server/plans/orders').start(pool);
  console.log('🔄 [Sync] Provider sync scheduler started');
} catch (err) {
  console.warn('⚠️  [Sync] Scheduler not started:', err.message);
}

// ── v5.0 NEW: Referral cron jobs ─────────────────────
// Runs daily at midnight

cron.schedule('0 0 * * *',()=>require('./lib/rewards').credit(pool).catch(()=>console.error('Reward settlement deferred')));

cron.schedule('0 0 * * *',()=>require('./lib/rewards').expire(pool).catch(()=>console.error('Referral expiry deferred')));

}

/* ═══════════════════════════════════════════════════════════════════
   SECTION 22: ERROR HANDLING
   ═══════════════════════════════════════════════════════════════════ */

// ── 404 handler ───────────────────────────────────────
app.use((req, res) => {
  if (req.xhr || req.headers.accept?.includes('application/json')) {
    return res.status(404).json({ success: false, msg: 'Not found' });
  }
  sendPageWithLoader(res.status(404), path.join(publicDir, '404.html'));
});

// ── 500 handler ───────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[Error]', err.code || err.name);
  if (res.headersSent) return next(err);
  if ([400,413].includes(err.status))return res.status(err.status).json({success:false,msg:'Invalid request'});
  if (req.xhr || req.headers.accept?.includes('application/json')) {
    return res.status(500).json({ success: false, msg: 'Server error' });
  }
  res.status(500).send('Something went wrong');
});

/* ═══════════════════════════════════════════════════════════════════
   SECTION 23: START SERVER
   ═══════════════════════════════════════════════════════════════════ */

const PORT = process.env.PORT || 10000;

const listener = require.main===module ? app.listen(PORT,'0.0.0.0',()=>console.log('IA CAFÉ listening on',PORT)) : null;

/* ═══════════════════════════════════════════════════════════════════
   SECTION 24: WHATSAPP BOT
   ═══════════════════════════════════════════════════════════════════ */

if(listener && process.env.BOT_ENABLED==='true') (async () => {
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

module.exports = {
  app,
  recordReferralTransaction,
  qualifyCampaignReferral,
};

/* ═══════════════════════════════════════════════════════════════════
   END OF FILE — IA-Café Server v5.0.0
   ═══════════════════════════════════════════════════════════════════ */

if(listener)for(const sig of ['SIGTERM','SIGINT']) process.once(sig,()=>{
 const deadline=setTimeout(()=>process.exit(1),25000); deadline.unref();
 listener.close(async()=>{try{await pool.end();process.exit(0);}catch{process.exit(1);}});
});
