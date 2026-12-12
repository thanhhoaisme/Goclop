const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  console.warn('[DB] DATABASE_URL is empty. Database routes will fail until .env is configured.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  // Supabase recommends SSL for database connections. For production, configure
  // certificate verification with Supabase's root certificate where feasible.
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : undefined
});

pool.on('error', (err) => console.error('[DB] Unexpected idle client error:', err.message));

async function query(text, params) {
  return pool.query(text, params);
}

// Runs fn(client) inside BEGIN/COMMIT on a single pooled connection.
// Used where a read-check-write must be atomic (e.g. study group capacity).
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
