'use strict';
require('dotenv').config();
const { config, schema } = require('../lib/preflight');
let stage = 'configuration';
async function main() {
  if (process.argv.includes('--startup') && process.env.NODE_ENV !== 'production') return;
  const issues = config(process.env);
  if (issues.length) {
    console.error('Set or correct:', issues.join(', '));
    process.exitCode = 1;
    return;
  }
  stage = 'database setup';
  const { pool } = require('../db');
  try {
    stage = 'database connection';
    const missing = await schema({
      async connect() {
        const client = await pool.connect();
        stage = 'read-only schema checks';
        return client;
      },
    });
    if (missing.length) {
      console.error('Missing runtime requirements:', missing.join(', '));
      process.exitCode = 1;
      return;
    }
    console.log(
      'Minimum schema and configuration passed. Provider, RLS and deployment approval are separate.',
    );
  } finally {
    await pool.end();
  }
}
// Avoid logging database URLs, credentials, raw messages or query text.
main().catch((err) => {
  const codes = [err, err?.cause, ...(Array.isArray(err?.errors) ? err.errors : [])]
    .map((e) => e?.code)
    .filter((code) => typeof code === 'string' && /^[A-Z0-9_]{2,64}$/.test(code));
  const code = [...new Set(codes)].join(', ') || 'NO_CODE';
  console.error(`Preflight failed at ${stage} [${code}].`);
  process.exitCode = 1;
});
