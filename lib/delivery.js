// Keep HTTPS on the original certificate hostname. Only public, unicast destinations.
const https = require('node:https');
const dns = require('node:dns');
const ipaddr = require('ipaddr.js');
exports.valid = (value) => {
  try {
    const u = new URL(value);
    return (
      typeof value === 'string' &&
      value.length <= 2048 &&
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.hash &&
      !u.port &&
      u.hostname.includes('.') &&
      !ipaddr.isValid(u.hostname.replace(/[\[\]]/g, ''))
    );
  } catch {
    return false;
  }
};
function lookup(host, opts, done) {
  dns.lookup(host, { all: true }, (err, list) => {
    if (err) return done(err);
    if (!list.length || !list.every((item) => ipaddr.process(item.address).range() === 'unicast'))
      return done(Error('Invalid destination'));
    if (opts.all) return done(null, list);
    const first = list.find((x) => !opts.family || x.family === opts.family);
    return first ? done(null, first.address, first.family) : done(Error('Address unavailable'));
  });
}
exports.send = (url, headers, body) =>
  new Promise((resolve, reject) => {
    if (!exports.valid(url)) return reject(Error('HTTPS destination required'));
    const req = https.request(
      url,
      { agent: false, lookup, method: 'POST', headers, signal: AbortSignal.timeout(5000) },
      (res) => {
        const status = res.statusCode;
        res.destroy();
        resolve({ ok: status >= 200 && status < 300, status });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
