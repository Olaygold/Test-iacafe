// routes/migrate.js
const express = require('express');

module.exports = (pool) => {
  const router = express.Router();

  function authorized(req) {
    const isAdmin = req.session && req.session.admin && req.session.admin.role === 'admin';
    const hasSecret = req.query.secret && process.env.MIGRATE_SECRET && req.query.secret === process.env.MIGRATE_SECRET;
    return isAdmin || hasSecret;
  }

  router.get('/profile-dev', async (req, res) => {
    if (!authorized(req)) {
      return res.status(403).json({ success: false, msg: 'Forbidden: admin session or ?secret= required' });
    }

    const steps = [];
    try {
      // 1) Detect users.uid type
      const uidTypeRes = await pool.query(`
        SELECT format_type(a.atttypid, a.atttypmod) AS uid_type
        FROM pg_attribute a
        WHERE a.attrelid = 'public.users'::regclass
          AND a.attname = 'uid'
          AND NOT a.attisdropped
      `);
      if (uidTypeRes.rowCount === 0 || !uidTypeRes.rows[0].uid_type) {
        return res.status(400).json({ success: false, msg: 'users.uid not found in schema public' });
      }
      const uidType = uidTypeRes.rows[0].uid_type; // e.g., uuid, integer, bigint
      steps.push(`Detected users.uid type: ${uidType}`);

      // Is users.uid unique or primary?
      const uniqRes = await pool.query(`
        SELECT 1
        FROM pg_constraint c
        JOIN pg_attribute a
          ON a.attrelid = c.conrelid
         AND a.attnum = ANY (c.conkey)
        WHERE c.conrelid = 'public.users'::regclass
          AND a.attname = 'uid'
          AND c.contype IN ('p','u')
        LIMIT 1
      `);
      const hasUidUnique = uniqRes.rowCount > 0;
      steps.push(`users.uid uniqueness: ${hasUidUnique ? 'unique/primary' : 'not unique'}`);

      // 2) Ensure profile columns on users
      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT false`);
      steps.push('users.email_verified ensured.');

      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verification_token TEXT`);
      steps.push('users.email_verification_token ensured.');

      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verification_expires BIGINT`);
      steps.push('users.email_verification_expires ensured.');

      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_update_count INT DEFAULT 0`);
      steps.push('users.phone_update_count ensured.');

      // 3) api_keys (no FK in CREATE to avoid uniqueness errors)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS api_keys (
          id BIGSERIAL PRIMARY KEY,
          uid ${uidType} NOT NULL,
          label TEXT NOT NULL,
          prefix TEXT NOT NULL,
          key_last4 CHAR(4) NOT NULL,
          key_hash TEXT NOT NULL,
          scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          status TEXT NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          last_used_at TIMESTAMPTZ
        )
      `);
      steps.push('api_keys table ensured.');

      await pool.query(`CREATE INDEX IF NOT EXISTS idx_api_keys_uid ON api_keys(uid)`);
      steps.push('api_keys uid index ensured.');

      // 4) webhooks (no FK in CREATE)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS webhooks (
          id BIGSERIAL PRIMARY KEY,
          uid ${uidType} NOT NULL,
          url TEXT NOT NULL,
          events TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          secret TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
      steps.push('webhooks table ensured.');

      await pool.query(`CREATE INDEX IF NOT EXISTS idx_webhooks_uid ON webhooks(uid)`);
      steps.push('webhooks uid index ensured.');

      // 5) Email token index
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_email_verification_token ON users (email_verification_token)`);
      steps.push('users.email_verification_token index ensured.');

      // 6) Optionally add FKs if users.uid is unique/PK
      if (hasUidUnique) {
        const fkApi = await pool.query(`
          SELECT 1 FROM pg_constraint 
          WHERE conrelid = 'public.api_keys'::regclass 
            AND conname = 'fk_api_keys_users_uid'
        `);
        if (fkApi.rowCount === 0) {
          try {
            await pool.query(`
              ALTER TABLE api_keys
              ADD CONSTRAINT fk_api_keys_users_uid
              FOREIGN KEY (uid) REFERENCES users(uid) ON DELETE CASCADE
            `);
            steps.push('api_keys -> users(uid) FK added.');
          } catch (e) {
            steps.push('api_keys FK add failed (non-fatal): ' + e.message);
          }
        } else {
          steps.push('api_keys FK already exists.');
        }

        const fkWh = await pool.query(`
          SELECT 1 FROM pg_constraint 
          WHERE conrelid = 'public.webhooks'::regclass 
            AND conname = 'fk_webhooks_users_uid'
        `);
        if (fkWh.rowCount === 0) {
          try {
            await pool.query(`
              ALTER TABLE webhooks
              ADD CONSTRAINT fk_webhooks_users_uid
              FOREIGN KEY (uid) REFERENCES users(uid) ON DELETE CASCADE
            `);
            steps.push('webhooks -> users(uid) FK added.');
          } catch (e) {
            steps.push('webhooks FK add failed (non-fatal): ' + e.message);
          }
        } else {
          steps.push('webhooks FK already exists.');
        }
      } else {
        steps.push('Skipped FKs (users.uid is not unique). Add UNIQUE constraint if you want FK enforcement.');
      }

      return res.json({ success: true, steps });
    } catch (err) {
      console.error('Migration error:', err);
      return res.status(500).json({ success: false, msg: err.message, steps });
    }
  });

  return router;
};
