

// db.js
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error("❌ Missing DATABASE_URL environment variable");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    require: true,
    rejectUnauthorized: false, // Ignore self-signed certs safely here only
  },
  max: 4, // per Node process; leave headroom for rolling deployments
  idleTimeoutMillis: 15000,
  connectionTimeoutMillis: 20000,
  statement_timeout: 30000,
  application_name: 'iacafe-backend',
});

pool.on("error", (err) => {
  console.error("⚠️ Unexpected PostgreSQL client error:", err.message);
});

setInterval(async () => {
  try {
    await pool.query("SELECT 1");
  } catch (err) {
    console.error("🚨 DB health check failed:", err.message);
  }
}, 60000);

process.on("SIGINT", async () => {
  console.log("🛑 Closing PostgreSQL pool...");
  await pool.end();
  console.log("✅ Pool closed cleanly");
  process.exit(0);
});

(async () => {
  try {
    await pool.query("SELECT NOW()");
    console.log("✅ PostgreSQL pool initialized successfully");
  } catch (err) {
    console.error("❌ PostgreSQL connection failed:", err.message);
  }
})();



module.exports = { pool };
