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
      const needed = [
        ['016_conversion_claims','conversion_claims'],
        ['015_giveaway_notices','entries[.](?:participant_uid|air_due|air_checks)'],['010_community', 'gifts|entries|qr_images'],
        ['011_mail', 'mail_'],
        ['012_plan_centre', 'dp_'],
        ['013_hub', 'hub_'],['014_delivery_watch','air_watch'],
      ]
        .filter(([, prefix]) => missing.some((m) => new RegExp('cafe_ops[.](?:' + prefix + ')').test(m)))
        .map(([name]) => name + '.sql');
      if (needed.length)
        console.error(
          'Check the Render database target and backend role. Missing or inaccessible objects for:',
          needed.join(', '),
          'See START-HERE.md.',
        );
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
