

// db.js
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error("❌ Missing DATABASE_URL environment variable");
}

const url=new URL(process.env.DATABASE_URL);
// pg connection-string SSL flags would override certificate validation below.
for(const key of ['ssl','sslmode','sslrootcert','sslcert','sslkey'])url.searchParams.delete(key);
const pool = new Pool({
  connectionString:url.toString(),
  ssl: {
    require: true,
    rejectUnauthorized:true,
    ...(process.env.PG_CA_PEM?{ca:process.env.PG_CA_PEM.replace(/\\n/g,'\n')}:{})
  },
  max: 8,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 20000,
  statement_timeout: 30000,
  application_name: 'iacafe-backend',
});

pool.on("error", (err) => {
  console.error("⚠️ Unexpected PostgreSQL client error:", err.message);
});

module.exports = { pool };
