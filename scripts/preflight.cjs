'use strict';
require('dotenv').config();
const { config, schema } = require('../lib/preflight');
async function main() {
  if (process.argv.includes('--startup') && process.env.NODE_ENV !== 'production') return;
  const issues = config(process.env);
  if (issues.length) {
    console.error('Set or correct:', issues.join(', '));
    process.exitCode = 1;
    return;
  }
  const { pool } = require('../db');
  try {
    const missing = await schema(pool);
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
main().catch(() => {
  console.error('Preflight failed. Verify database connectivity, TLS, grants and migration state.');
  process.exitCode = 1;
});
