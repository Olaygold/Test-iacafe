// Only stop new checkout. Never prevent login, callback settlement, status lookup or refunds.
const paths = {
  airtime: ['/api/v2/airtime', '/devapi/v1/airtime'],
  data: [
    '/api/247/purchase',
    '/api/rbs/purchase',
    '/api/jossyfey/purchase',
    '/api/data/ck/buy',
    '/devapi/v1/budget-data',
  ],
  electricity: ['/api/electricity/purchase', '/devapi/v1/electricity'],
  epins: ['/api/epins/purchase', '/devapi/v1/epins'],
  exam: ['/exampins/purchase'],
  conversion: [
    '/api/a2c/start',
    '/api/a2c/transfer',
    '/api/airtime-cash/create',
    '/devapi/v1/a2c/request-otp',
    '/devapi/v1/a2c/transfer',
  ],
  transfer: ['/api/transfer/send', '/api/transfer/send-external'],
  withdrawal: ['/api/withdrawal/request'],
  spin: ['/spin/buy'],
  social: ['/api/smm/order', '/devapi/v1/smm/order'],
};
module.exports = (app, pool) => {
  const held = () => process.env.NODE_ENV === 'production' && process.env.CHECKOUT_ENABLED !== 'true';
  app.post(
    [
      '/api/community/host',
      '/api/tickets/purchase',
      '/api/referral/withdraw',
      '/spin/spin',
      '/api/fund/paga',
      '/api/fund/palmpay',
      '/api/fund/safehaven',
    ],
    (req, res, next) => (held() ? require('./unavailable')(req, res) : next()),
  );
  app.get('/api/fund/get-va', (req, res, next) =>
    held() ? require('./unavailable')(req, res) : next(),
  );
  // Legacy developer clients can send query parameters: all methods must pass the same hold.
  app.all('/devapi/v1/budget-data',async(req,res,next)=>{
    if(req.method==='POST')return next();
    try{if(!held()&&(await pool.query("select enabled from cafe_ops.switches where service='data'")).rows[0]?.enabled)return next()}catch{}
    return require('./unavailable')(req,res)
  });
  for (const [key, list] of Object.entries(paths))
    app.post(list, async (req, res, next) => {
      if (held()) return require('./unavailable')(req, res);
      try {
        const result = await pool.query('SELECT enabled FROM cafe_ops.switches WHERE service=$1', [key]);
        if (result.rows[0]?.enabled) return next();
      } catch {
        console.error('Checkout availability unavailable', key);
      }
      return require('./unavailable')(req, res);
    });
};

module.exports.services = Object.freeze(Object.keys(paths));
