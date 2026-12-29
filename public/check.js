// check.js
require("dotenv").config();
const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL, // from .env
});

async function main() {
  try {
    console.log("🔗 Connecting to database...");
    const client = await pool.connect();

    // Query schema
    const query = `
      SELECT
        table_name,
        column_name,
        data_type,
        is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position;
    `;

    const res = await client.query(query);

    // Build JSON structure
    const schema = {};
    res.rows.forEach((row) => {
      if (!schema[row.table_name]) {
        schema[row.table_name] = [];
      }
      schema[row.table_name].push({
        column: row.column_name,
        type: row.data_type,
        nullable: row.is_nullable === "YES",
      });
    });

    console.log("\n📦 Database Schema (JSON):\n");
    console.log(JSON.stringify(schema, null, 2));

    client.release();
    process.exit(0);
  } catch (err) {
    console.error("❌ Error fetching schema:", err);
    process.exit(1);
  }
}

main();
