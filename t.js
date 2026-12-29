
require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

(async () => {
  try {
    console.log("🔹 Dropping 'transactions' table if it exists...");
    await pool.query(`DROP TABLE IF EXISTS transactions CASCADE;`);
    console.log("✅ 'transactions' table dropped (if it existed).");

    console.log("🔹 Creating 'transactions' table...");
    await pool.query(`
      CREATE TABLE IF NOT EXISTS transactions (
        id SERIAL PRIMARY KEY,
        request_id VARCHAR(100) UNIQUE NOT NULL,
        uid VARCHAR(100) NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
        type VARCHAR(50),
        status VARCHAR(50) DEFAULT 'PENDING',
        amount NUMERIC(15,2),
        amount_charged NUMERIC(15,2),
        discount NUMERIC(15,2),
        balance_before NUMERIC(15,2),
        balance_after NUMERIC(15,2),
        phone VARCHAR(50),
        product VARCHAR(255),
        service_id VARCHAR(100),
        customer_id VARCHAR(255),
        reference VARCHAR(255),
        order_id VARCHAR(255),
        message TEXT,
        gross_amount NUMERIC(15,2),
        fee NUMERIC(15,2),
        net_amount NUMERIC(15,2),
        transaction_ref VARCHAR(255),
        extra JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);

    console.log("✅ 'transactions' table created successfully!");
  } catch (err) {
    console.error("❌ Error resetting 'transactions' table:", err);
  } finally {
    await pool.end();
  }
})();
