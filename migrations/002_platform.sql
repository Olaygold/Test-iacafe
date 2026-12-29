-- Additive legacy schema provisions moved out of HTTP server startup.
BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_locked boolean DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS spin_chances integer DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_daily_spin_at date;

    CREATE TABLE IF NOT EXISTS user_api_keys (
      id           SERIAL PRIMARY KEY,
      uid          TEXT NOT NULL,
      name         TEXT NOT NULL,
      key_hash     TEXT NOT NULL UNIQUE,
      last4        TEXT NOT NULL,
      prefix       TEXT DEFAULT 'ak_live',
      scopes       TEXT[] DEFAULT ARRAY[]::TEXT[],
      active       BOOLEAN DEFAULT TRUE,
      created_at   TIMESTAMPTZ DEFAULT NOW(),
      last_used_at TIMESTAMPTZ
    );


    CREATE TABLE IF NOT EXISTS user_ip_allowlist (
      uid        TEXT PRIMARY KEY,
      cidrs      TEXT[] DEFAULT ARRAY[]::TEXT[],
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );


    CREATE TABLE IF NOT EXISTS user_webhooks (
      id               SERIAL PRIMARY KEY,
      uid              TEXT NOT NULL,
      url              TEXT NOT NULL,
      events           TEXT[] DEFAULT ARRAY[]::TEXT[],
      secret_hash      TEXT NOT NULL,
      secret_enc       TEXT NOT NULL,
      version          TEXT DEFAULT 'v1',
      active           BOOLEAN DEFAULT TRUE,
      created_at       TIMESTAMPTZ DEFAULT NOW(),
      last_delivery_at TIMESTAMPTZ
    );


    CREATE TABLE IF NOT EXISTS notifications (
      id BIGSERIAL PRIMARY KEY,
      uid TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT DEFAULT '',
      type TEXT DEFAULT 'info',
      priority INT DEFAULT 0,
      expires_at TIMESTAMPTZ NULL,
      created_by TEXT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_uid ON notifications(uid);
    CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications(created_at);


    CREATE TABLE IF NOT EXISTS announcements (
      id BIGSERIAL PRIMARY KEY,
      message TEXT NOT NULL,
      audience TEXT DEFAULT 'all',    -- 'all' | 'uids'
      target_uids TEXT[] NULL,        -- only if audience='uids'
      priority INT DEFAULT 0,
      starts_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ NULL,
      active BOOLEAN DEFAULT TRUE,
      created_by TEXT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active);
    CREATE INDEX IF NOT EXISTS idx_announcements_created_at ON announcements(created_at);

ALTER TABLE user_api_keys ADD COLUMN IF NOT EXISTS last_ip text;
ALTER TABLE user_api_keys ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
CREATE TABLE IF NOT EXISTS cafe_ops.api_usage(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, uid text NOT NULL, key_id bigint NOT NULL,
 route text NOT NULL, status integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE cafe_ops.api_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cafe_ops.api_usage FROM PUBLIC;
CREATE INDEX IF NOT EXISTS usage_customer_time ON cafe_ops.api_usage(uid,created_at DESC);
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_at timestamptz;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS data jsonb;
COMMIT;
