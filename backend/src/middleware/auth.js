const jwt = require('jsonwebtoken');
const env = require('../config/env');
const db = require('../config/db');
const AppError = require('../utils/AppError');

function signToken(user) {
  return jwt.sign({ sub: String(user.id), role: user.role, name: user.name, v: Number(user.token_version) || 0 },
    env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN });
}

/** Returns { id, role, name, v } or throws AppError 401. Checks the signature and expiry only. */
function verifyToken(token) {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    return { id: Number(payload.sub), role: payload.role, name: payload.name, v: Number(payload.v) || 0 };
  } catch (err) {
    if (err.name === 'TokenExpiredError') throw new AppError(401, 'Your session has expired. Please log in again.', 'TOKEN_EXPIRED');
    throw AppError.unauthorized();
  }
}

// ---- Is the account still allowed? (disabled / role changed / password reset by the depot) ----
// Cached for 30 s so a busy server does not query the users table on every request.
const CACHE_MS = 30 * 1000;
const cache = new Map(); // userId -> { at, row }

async function accountState(userId) {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.row;
  const { rows } = await db.query('SELECT is_active, role, token_version FROM users WHERE id = $1', [userId]);
  const row = rows[0] || null;
  cache.set(userId, { at: Date.now(), row });
  if (cache.size > 50000) cache.clear();
  return row;
}

/** Forget the cached state, e.g. right after the depot disables an account. */
function forgetAccount(userId) { cache.delete(Number(userId)); }

/** Full check: valid token AND the account is still active with the same role and token version. */
async function authenticate(token) {
  const user = verifyToken(token);
  const row = await accountState(user.id);
  if (!row || !row.is_active || row.role !== user.role || Number(row.token_version) !== user.v) {
    throw new AppError(401, 'You have been logged out. Please log in again.', 'SESSION_ENDED');
  }
  return user;
}

/** Requires "Authorization: Bearer <token>". Sets req.user. */
function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(AppError.unauthorized('Login required.'));
  authenticate(token).then((user) => { req.user = user; next(); }, next);
}

/** Usage: requireRole('ADMIN') or requireRole('ADMIN', 'DRIVER'). */
const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(AppError.unauthorized());
  if (!roles.includes(req.user.role)) return next(AppError.forbidden());
  next();
};

module.exports = { signToken, verifyToken, authenticate, forgetAccount, requireAuth, requireRole };
