const bcrypt = require('bcryptjs');
const AppError = require('../utils/AppError');
const { signToken } = require('../middleware/auth');
const userModel = require('../models/userModel');
const driverModel = require('../models/driverModel');
const db = require('../config/db');
const fbAuth = require('../services/firebaseAuthService');

// A fixed hash so a wrong username takes as long as a wrong password (no user enumeration).
const DUMMY_HASH = bcrypt.hashSync('busmate-timing-equaliser', 12);

async function profileFor(user) {
  const base = { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role, notificationsEnabled: user.notifications_enabled, alertMinutes: user.alert_minutes };
  if (user.role === 'DRIVER') {
    // Crew: drivers and conductors (staff ID = employee_id).
    const d = await driverModel.findByUserId(user.id);
    const crew = d && { id: d.id, staffId: d.employee_id, employeeId: d.employee_id, crewRole: d.crew_role || 'DRIVER', depot: d.depot, phone: d.phone };
    return { ...base, crew, driver: crew };
  }
  return base;
}

/**
 * Is this the user's password?
 * - Linked to Firebase: Firebase checks it (falls back to the bcrypt copy only if Firebase is unreachable).
 * - Not linked yet: bcrypt checks it, and on success the Firebase account is created with it.
 */
async function verifyPassword(user, password) {
  if (!user) {
    await bcrypt.compare(password, DUMMY_HASH); // same timing as a real check
    return false;
  }
  if (fbAuth.enabled() && fbAuth.hasEmail(user) && user.firebase_uid) {
    const r = await fbAuth.checkPassword(user.email, password);
    if (r.ok) {
      // Keep a bcrypt copy of the current password so login still works if Firebase is ever switched off.
      bcrypt.hash(password, 12)
        .then((h) => db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, h]))
        .catch(() => {});
      return true;
    }
    if (r.reason === 'TOO_MANY') throw new AppError(429, 'Too many attempts. Wait a few minutes, or use "Forgot password".', 'TOO_MANY_ATTEMPTS');
    if (r.reason !== 'NETWORK') return false;
  }
  const ok = await bcrypt.compare(password, user.password_hash);
  if (ok && fbAuth.enabled() && fbAuth.hasEmail(user) && !user.firebase_uid) {
    fbAuth.ensureAccount(user, password).catch((e) => console.warn('[auth] firebase link failed:', e.message));
  }
  return ok;
}

async function login(req, res) {
  const { identifier, password } = req.valid.body;
  const user = await userModel.findForLogin(identifier);
  const ok = await verifyPassword(user, password);
  if (!user || !ok) throw new AppError(401, 'Incorrect ID/email or password.', 'INVALID_LOGIN');
  if (!user.is_active) throw AppError.forbidden('This account is disabled. Contact the depot.');
  res.json({ token: signToken(user), user: await profileFor(user) });
}

/** Passengers create their own account (name, mobile number, email, password). */
async function signup(req, res) {
  const { name, phone, email, password } = req.valid.body;
  const digits = phone.replace(/\D/g, '').slice(-10);
  const { rows: dup } = await db.query(
    `SELECT 1 FROM users WHERE lower(email) = lower($1)
        OR (role = 'PASSENGER' AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = $2) LIMIT 1`,
    [email, digits]);
  if (dup.length) throw AppError.conflict('An account with this email or mobile number already exists. Log in instead.');
  const user = await userModel.create({ name, email, phone: digits, role: 'PASSENGER', password_hash: await bcrypt.hash(password, 12) });
  // Firebase account for password reset emails (never blocks sign-up).
  fbAuth.syncAfterAdminSave(user.id, password);
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [user.id]);
  res.status(201).json({ token: signToken(rows[0]), user: await profileFor(rows[0]) });
}

/**
 * "Forgot password": emails a Firebase reset link to the account's email.
 * Always answers the same way, so nobody can find out which IDs exist.
 */
async function forgotPassword(req, res) {
  if (!fbAuth.enabled()) {
    throw new AppError(503, 'Password reset by email is not set up yet. Ask the depot to reset your password.', 'RESET_UNAVAILABLE');
  }
  const user = await userModel.findForLogin(req.valid.body.identifier);
  if (user && user.is_active && fbAuth.hasEmail(user)) {
    try {
      await fbAuth.sendResetEmail(user);
    } catch (err) {
      console.warn('[auth] reset email failed:', err.message);
    }
  }
  res.json({
    ok: true,
    message: 'If this account has an email address, a password reset link has been sent to it. Check your inbox and spam folder. No email on your account? Ask the depot.',
  });
}

/** Logged-in user changes their own password (needs the current one). */
async function changePassword(req, res) {
  const { currentPassword, newPassword } = req.valid.body;
  const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  const user = rows[0];
  if (!user || !user.is_active) throw AppError.unauthorized();
  if (!(await verifyPassword(user, currentPassword))) throw new AppError(400, 'Your current password is not correct.', 'WRONG_PASSWORD');
  const hash = await bcrypt.hash(newPassword, 12);
  await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, hash]);
  if (fbAuth.enabled() && fbAuth.hasEmail(user)) await fbAuth.ensureAccount(user, newPassword);
  res.json({ ok: true, message: 'Password changed.' });
}

/** Admin-only: create another ADMIN account. Drivers/students are created via their own endpoints. */
async function register(req, res) {
  const data = req.valid.body;
  if (data.role !== 'ADMIN') throw AppError.badRequest('Use /api/drivers to create crew. Passengers sign up in the app.');
  const password_hash = await bcrypt.hash(data.password, 12);
  const user = await userModel.create({ ...data, password_hash });
  res.status(201).json({ user });
}

async function me(req, res) {
  const user = await userModel.findById(req.user.id);
  if (!user || !user.is_active) throw AppError.unauthorized();
  res.json({ user: await profileFor(user) });
}

async function setFcmToken(req, res) {
  // alarm: this app version can show the full-screen "bus arriving" alarm.
  await userModel.update(req.user.id, { fcm_token: req.valid.body.token, alarm_capable: req.valid.body.alarm === true });
  res.json({ ok: true });
}

async function setNotificationPrefs(req, res) {
  const { enabled, alertMinutes, alarmStyle } = req.valid.body;
  await userModel.update(req.user.id, { notifications_enabled: enabled, alert_minutes: alertMinutes, alarm_style: alarmStyle });
  res.json({ ok: true, enabled, alertMinutes, alarmStyle });
}

module.exports = { login, signup, forgotPassword, changePassword, register, me, setFcmToken, setNotificationPrefs, profileFor };
