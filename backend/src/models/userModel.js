const db = require('../config/db');

const PUBLIC_COLS = 'id, name, email, phone, role, is_active, notifications_enabled, created_at, updated_at';

/** Finds a login account by email, driver employee ID, or student ID (case-insensitive). */
async function findForLogin(identifier) {
  const { rows } = await db.query(
    `SELECT u.* FROM users u
       LEFT JOIN drivers d  ON d.user_id = u.id
      WHERE lower(u.email) = lower($1) OR lower(d.employee_id) = lower($1)
         -- Passengers may also log in with their 10-digit mobile number.
         OR (u.role = 'PASSENGER' AND length($2) = 10 AND right(regexp_replace(COALESCE(u.phone, ''), '\\D', '', 'g'), 10) = $2)
      ORDER BY (lower(u.email) = lower($1)) DESC NULLS LAST
      LIMIT 1`,
    [identifier, String(identifier).replace(/\D/g, '').slice(-10)],
  );
  return rows[0] || null;
}

async function findById(id) {
  const { rows } = await db.query(`SELECT ${PUBLIC_COLS} FROM users WHERE id = $1`, [id]);
  return rows[0] || null;
}

async function create({ name, email, phone, password_hash, role }, client = db) {
  const { rows } = await client.query(
    `INSERT INTO users (name, email, phone, password_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING ${PUBLIC_COLS}`,
    [name, email || null, phone || null, password_hash, role],
  );
  return rows[0];
}

async function update(id, data, client = db) {
  const cols = ['name', 'email', 'phone', 'password_hash', 'is_active', 'fcm_token', 'notifications_enabled', 'alert_minutes', 'alarm_capable', 'alarm_style']
    .filter((f) => data[f] !== undefined);
  const sets = cols.map((c, i) => `${c} = $${i + 2}`);
  if (data.token_version_bump) sets.push('token_version = token_version + 1');
  if (!sets.length) return;
  await client.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, [id, ...cols.map((c) => data[c])]);
  require('../middleware/auth').forgetAccount(id);
}

module.exports = { findForLogin, findById, create, update };
