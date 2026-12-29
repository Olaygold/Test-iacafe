const { pool } = require('./db');

(async () => {
  try {
    console.log('🛑 Closing all PostgreSQL clients...');
    await pool.end();  // forcibly closes all clients, even active
    console.log('✅ All clients closed');

    // Optionally, recreate a fresh pool
    // const newPool = new Pool({ ...same config... });
  } catch (err) {
    console.error('Error closing pool:', err);
  }
})();
