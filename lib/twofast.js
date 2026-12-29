'use strict';
// No arbitrary destination or legacy contract ID can become the 2FAST bearer token.
exports.key = (env = process.env) =>
  [env.TWOFAST_API_KEY, env.VTU3_API_KEY, env.AMAKSUB_API_KEY].map((v) => v?.trim()).find(Boolean) || '';
exports.base = 'https://2fast.com.ng/api';
exports.legacy = () =>
  Boolean(
    process.env.AMAKSUB_CONTRACT_ID?.trim() &&
    /^https:\/\/(?!([\w-]+\.)*2fast\.com\.ng(?:[:/]|$))/i.test(process.env.AMAKSUB_BASE || ''),
  );
