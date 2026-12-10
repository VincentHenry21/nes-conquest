// NES:Conquest match store. The pool connects with DATABASE_URL only.
// DATABASE_URL lives in the Vercel project env vars, never in this file.
const { Pool } = require('pg');

// 6 characters, no I or O so a code read aloud is never confused.
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function genCode() {
  let out = '';
  for (let i = 0; i < 6; i++) out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return out;
}

let pool = null;
function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5
    });
  }
  return pool;
}

async function createMatch(game, state) {
  const db = getPool();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = genCode();
    try {
      const res = await db.query(
        'INSERT INTO matches (code, game, state, status) VALUES ($1, $2, $3, $4) RETURNING *',
        [code, game, JSON.stringify(state), 'waiting']
      );
      return res.rows[0];
    } catch (err) {
      if (err.code !== '23505') throw err; // not a code collision, rethrow
    }
  }
  throw new Error('could not create a match code');
}

async function getMatch(code) {
  const db = getPool();
  const res = await db.query('SELECT * FROM matches WHERE code = $1', [String(code).toUpperCase()]);
  return res.rows[0] || null;
}

async function saveState(code, state, status, result) {
  const db = getPool();
  const res = await db.query(
    'UPDATE matches SET state = $2, status = $3, result = $4, updated_at = now() WHERE code = $1 RETURNING *',
    [String(code).toUpperCase(), JSON.stringify(state), status, result || null]
  );
  return res.rows[0] || null;
}

module.exports = {
  genCode: genCode,
  getPool: getPool,
  createMatch: createMatch,
  getMatch: getMatch,
  saveState: saveState
};
