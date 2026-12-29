
// migrate-once.js
/*  One-shot Supabase → Railway migration with truncation
    Run as:  node migrate-once.js
    Exits 0 on success, 1 on error (so Render shows deploy failed)
*/
const { spawn } = require('child_process');
const { Client } = require('pg');

/* ---------- connection strings ---------- */
const SRC = 'postgresql://postgres.dcqcvwkasjrcaxswyxzm:Olascopy07040786433@aws-1-eu-north-1.pooler.supabase.com:6543/postgres';
const DST = 'postgresql://ia_cafe_db_user:glE3jKQREJVVpmTeW1RZzFxCqsPmyXIZ@dpg-d2vn15f5r7bs73ajvda0-a.oregon-postgres.render.com/ia_cafe_db';

/* ---------- helpers ---------- */
function log(m) { console.log(`[migrate] ${m}`); }
function die(m) { console.error(`[migrate] ❌ ${m}`); process.exit(1); }

/* ---------- main ---------- */
(async () => {
  try {
    log('🚀 Starting Supabase → Railway migration...');
    log('📦 Source: Supabase');
    log('🎯 Destination: Railway (Render)');

    // Step 1: First, drop all tables in the destination database
    log('🗑️  Dropping all existing tables in destination database...');
    
    const destClient = new Client({
      connectionString: DST,
      ssl: { rejectUnauthorized: false }
    });

    await destClient.connect();
    
    // Get all table names
    const tablesRes = await destClient.query(`
      SELECT tablename 
      FROM pg_tables 
      WHERE schemaname = 'public'
    `);
    
    const tableNames = tablesRes.rows.map(row => row.tablename);
    
    if (tableNames.length > 0) {
      log(`🗑️  Dropping ${tableNames.length} tables: ${tableNames.join(', ')}`);
      
      // Drop all tables (with CASCADE to handle dependencies)
      for (const tableName of tableNames) {
        await destClient.query(`DROP TABLE IF EXISTS "${tableName}" CASCADE`);
      }
      
      log('✅ All tables dropped successfully');
    } else {
      log('ℹ️  No existing tables found in destination database');
    }
    
    await destClient.end();

    // Step 2: Extract passwords for migration
    log('🔐 Extracting database credentials...');
    
    const srcMatch = SRC.match(/:(.+?)@/);
    const dstMatch = DST.match(/:(.+?)@/);
    if (!srcMatch || !dstMatch) die('Could not extract passwords from URLs');
    const srcPwd = srcMatch[1];
    const dstPwd = dstMatch[1];

    // Step 3: Perform the migration using pg_dump and pg_restore
    log('📤 Dumping data from Supabase...');
    
    const dumpArgs = [
      '--no-owner', '--no-acl', '--clean', '--if-exists',
      '--dbname', SRC, '--format', 'custom', '-v'
    ];
    
    const restArgs = [
      '--no-owner', '--no-acl', '--clean', '--if-exists',
      '--dbname', DST, '-v'
    ];

    const dump = spawn('pg_dump', dumpArgs, {
      env: { ...process.env, PGPASSWORD: srcPwd },
      stdio: ['ignore', 'pipe', 'inherit']
    });

    const restore = spawn('pg_restore', restArgs, {
      env: { ...process.env, PGPASSWORD: dstPwd },
      stdio: ['pipe', 'inherit', 'inherit']
    });

    dump.stdout.pipe(restore.stdin);

    await Promise.all([
      new Promise((res, rej) => dump.on('close', c => c === 0 ? res() : rej(`pg_dump exited with code ${c}`))),
      new Promise((res, rej) => restore.on('close', c => c === 0 ? res() : rej(`pg_restore exited with code ${c}`)))
    ]);

    log('✅ Migration complete!');
    log('✅ All data transferred successfully from Supabase to Railway');
    log('✅ Destination database was truncated before migration');
    
    process.exit(0);
  } catch (e) {
    die(`Migration failed: ${e.message}`);
  }
})();
