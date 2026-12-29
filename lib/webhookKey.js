// Preserve the existing derivation for deployed encrypted records. Production requires SESSION_SECRET.
const crypto = require('node:crypto');
module.exports = crypto
  .createHash('sha256')
  .update(process.env.SESSION_SECRET || crypto.randomBytes(32))
  .digest();
