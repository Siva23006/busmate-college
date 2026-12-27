const express = require('express');
const rateLimit = require('express-rate-limit');
const h = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requireAuth, requireRole } = require('../middleware/auth');
const v = require('../validators');
const auth = require('../controllers/authController');
const feat = require('../controllers/featuresController');
const m = require('../controllers/managementController');
const ops = require('../controllers/operationsController');
const trackCtl = require('../controllers/trackController');
const opsCtl = require('../controllers/opsController');
const crew = require('../controllers/crewController');
const pax = require('../controllers/passengerController');
const depot = require('../controllers/depotController');
const db = require('../config/db');

const router = express.Router();
// Roles: ADMIN (depot admin), TRANSPORT (depot staff: monitor only), DRIVER (crew: drivers and
// conductors), PASSENGER (public, self sign-up).
const ADMIN = requireRole('ADMIN');
const DRIVER = requireRole('DRIVER');
const PASSENGER = requireRole('PASSENGER');
const ANY = requireRole('ADMIN', 'TRANSPORT', 'DRIVER', 'PASSENGER');
// Admin + depot staff: tracking, alerts, logs, reports (no editing of buses, routes, people).
const STAFF = requireRole('ADMIN', 'TRANSPORT');
const byId = validate({ params: v.idParam });

// ---------- Health ----------
router.get('/health', h(async (_req, res) => {
  let database = 'ok';
  try { await db.checkConnection(); } catch { database = 'unavailable'; }
  res.status(database === 'ok' ? 200 : 503).json({ status: database === 'ok' ? 'ok' : 'degraded', database, time: new Date().toISOString() });
}));

// ---------- Auth ----------
// Login: 10 tries per account per 15 min (stops password guessing) and 1000 per IP (shared mobile IPs).
// Behind Render's proxies many phones can appear as one IP, so this cap is high; the
// per-account limit below is what stops password guessing.
const loginIp = rateLimit({ windowMs: 15 * 60 * 1000, limit: 1000, standardHeaders: true, legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many logins from this network. Try again in 15 minutes.' } } });
const loginKey = (req) => `login:${String((req.body && req.body.identifier) || '').trim().toLowerCase()}:${rateLimit.ipKeyGenerator ? rateLimit.ipKeyGenerator(req.ip) : req.ip}`;
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => (req.user ? `pw:${req.user.id}` : loginKey(req)),
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many login attempts. Try again in 15 minutes.' } } });
// Any change to routes, stops, timetables or buses refreshes the passenger caches at once.
const cache = require('../utils/cache');
router.use((req, _res, next) => {
  if (req.method !== 'GET' && /^\/(routes|stops|schedules|buses|drivers)\b/.test(req.path)) cache.clear('net:');
  // A trip starting or ending changes which buses are running: refresh the bus list after it.
  if (req.method !== 'GET' && /^\/(crew\/duty|trips|buses|simulation)/.test(req.path)) _res.on('finish', () => cache.clear('buses'));
  next();
});

router.post('/auth/login', loginIp, loginLimiter, validate({ body: v.login }), h(auth.login));
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many reset requests. Try again in 15 minutes.' } } });
router.post('/auth/forgot-password', resetLimiter, validate({ body: v.forgotPassword }), h(auth.forgotPassword));
router.put('/me/password', requireAuth, loginLimiter, validate({ body: v.changePassword }), h(auth.changePassword));
router.post('/auth/register', requireAuth, ADMIN, validate({ body: v.register }), h(auth.register));
const signupLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many sign-ups from this network. Try again later.' } } });
router.post('/auth/signup', signupLimiter, validate({ body: v.signup }), h(auth.signup));

// ---------- Public (no login): the "share my trip" page for family members ----------
const shareLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute and try again.' } } });
router.get('/public/share/:token', shareLimiter, h(pax.publicShare));
router.get('/auth/me', requireAuth, h(auth.me));
router.put('/me/fcm-token', requireAuth, validate({ body: v.fcmToken }), h(auth.setFcmToken));
router.put('/me/notifications', requireAuth, validate({ body: v.notificationPrefs }), h(auth.setNotificationPrefs));

// Everything below requires login
router.use(requireAuth);

// ---------- Buses ----------
router.get('/buses', ANY, h(m.buses.list));
router.post('/buses', ADMIN, validate({ body: v.busCreate }), h(m.buses.create));
router.get('/buses/:id', ANY, byId, h(m.buses.get));
router.put('/buses/:id', ADMIN, validate({ params: v.idParam, body: v.busUpdate }), h(m.buses.update));
router.delete('/buses/:id', ADMIN, byId, h(m.buses.remove));
router.get('/buses/:id/location', ANY, byId, h(m.buses.location));
router.get('/buses/:id/eta', ANY, byId, h(m.buses.eta));
router.get('/buses/:id/track', STAFF, validate({ params: v.idParam, query: v.trackQuery }), h(trackCtl.track));

// ---------- Routes ----------
router.get('/routes', ANY, h(m.routes.list));
router.post('/routes', ADMIN, validate({ body: v.routeCreate }), h(m.routes.create));
router.get('/routes/:id', ANY, byId, h(m.routes.get));
router.put('/routes/:id', ADMIN, validate({ params: v.idParam, body: v.routeUpdate }), h(m.routes.update));
router.delete('/routes/:id', ADMIN, byId, h(m.routes.remove));
router.post('/routes/:id/generate-path', ADMIN, byId, h(m.routes.generatePath));
router.put('/routes/:id/stops/order', ADMIN, validate({ params: v.idParam, body: v.stopReorder }), h(m.routes.reorderStops));

// ---------- Stops ----------
router.get('/stops', ANY, validate({ query: v.stopsQuery }), h(m.stops.list));
router.post('/stops', ADMIN, validate({ body: v.stopCreate }), h(m.stops.create));
router.put('/stops/:id', ADMIN, validate({ params: v.idParam, body: v.stopUpdate }), h(m.stops.update));
router.delete('/stops/:id', ADMIN, byId, h(m.stops.remove));

// ---------- Drivers ----------
router.get('/drivers', STAFF, h(m.drivers.list));
router.post('/drivers', ADMIN, validate({ body: v.driverCreate }), h(m.drivers.create));
router.get('/drivers/:id', STAFF, byId, h(m.drivers.get));
router.put('/drivers/:id', ADMIN, validate({ params: v.idParam, body: v.driverUpdate }), h(m.drivers.update));

// ---------- Passengers (admin) ----------
router.get('/passengers', STAFF, validate({ query: v.passengersQuery }), h(depot.passengers));
router.put('/passengers/:id', ADMIN, validate({ params: v.idParam, body: v.passengerUpdate }), h(depot.passengerUpdate));

// ---------- Timetable ----------
router.get('/routes/:id/schedules', ANY, byId, h(depot.schedules));
router.post('/routes/:id/schedules', ADMIN, validate({ params: v.idParam, body: v.scheduleCreate }), h(depot.scheduleCreate));
router.put('/schedules/:id', ADMIN, validate({ params: v.idParam, body: v.scheduleUpdate }), h(depot.scheduleUpdate));
router.delete('/schedules/:id', ADMIN, byId, h(depot.scheduleRemove));

// ---------- Trips ----------
router.post('/trips/end', STAFF, validate({ body: v.tripEnd }), h(ops.trips.end));
router.get('/trips', STAFF, validate({ query: v.tripsQuery }), h(ops.trips.list));
router.get('/trips/active', ANY, h(ops.trips.active));
router.get('/trips/:id', STAFF, byId, h(ops.trips.get));
router.get('/trips/:id/photos', STAFF, byId, h(crew.tripPhotos));
router.get('/trips/:id/path', STAFF, byId, h(ops.trips.path));

// ---------- Tracking (REST fallback; the app normally uses Socket.IO) ----------
// Per signed-in user (crew phones on the same mobile network often share one IP).
const trackingLimiter = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => `t:${req.user.id}`,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute and try again.' } } });
router.post('/tracking/location', DRIVER, trackingLimiter, validate({ body: v.location }), h(ops.postLocation));
// Low network: points stored on the phone while offline, sent together.
router.post('/tracking/batch', DRIVER, trackingLimiter, validate({ body: v.locationBatch }), h(crew.locationBatch));

// ---------- Crew app (drivers and conductors) ----------
router.get('/crew/home', DRIVER, h(crew.home));
router.get('/crew/today', DRIVER, h(crew.today));
router.get('/crew/trips', DRIVER, h(crew.myTrips));
router.post('/crew/duty/start', DRIVER, validate({ body: v.dutyStart }), h(crew.startDuty));
router.post('/crew/duty/end', DRIVER, validate({ body: v.tripEnd }), h(crew.endDuty));
router.post('/crew/tickets', DRIVER, trackingLimiter, validate({ body: v.tickets }), h(crew.issueTickets));
router.get('/crew/trip/:id/tickets', DRIVER, byId, h(crew.tripTickets));
router.post('/crew/crowd', DRIVER, validate({ body: v.crowdAdjust }), h(crew.adjustCrowd));
router.post('/crew/crowd-level', DRIVER, validate({ body: v.crowdLevel }), h(crew.crowdLevel));
router.post('/crew/driving-events', DRIVER, trackingLimiter, validate({ body: v.drivingEvents }), h(crew.drivingEvents));
router.post('/crew/sos', DRIVER, validate({ body: v.sos }), h(feat.sos));
router.post('/crew/delay', DRIVER, validate({ body: v.driverDelay }), h(feat.delay));

// ---------- Passenger app ----------
router.get('/passenger/home', PASSENGER, h(pax.home));
router.get('/passenger/stops', ANY, validate({ query: v.passengerStopsQuery }), h(pax.stops));
router.get('/passenger/routes', ANY, h(pax.routesList));
router.get('/passenger/routes/:id/timetable', ANY, validate({ params: v.idParam, query: v.timetableQuery }), h(pax.timetable));
router.get('/passenger/nearby', ANY, validate({ query: v.nearbyQuery }), h(pax.nearby));
router.get('/passenger/search', ANY, validate({ query: v.searchQuery }), h(pax.search));
router.get('/passenger/bus-by-number', ANY, validate({ query: v.busNumberQuery }), h(pax.busByNumber));
router.get('/passenger/route-live', ANY, validate({ query: v.routeLiveQuery }), h(pax.routeLive));
router.get('/passenger/stop-alarms', PASSENGER, h(pax.listAlarms));
router.post('/passenger/stop-alarms', PASSENGER, validate({ body: v.stopAlarmCreate }), h(pax.createAlarm));
router.delete('/passenger/stop-alarms/:id', PASSENGER, byId, h(pax.removeAlarm));
router.get('/passenger/bus/:id', ANY, byId, h(pax.bus));
router.post('/passenger/watch', PASSENGER, validate({ body: v.watchCreate }), h(pax.createWatch));
router.put('/passenger/watch/:id', PASSENGER, validate({ params: v.idParam, body: v.watchUpdate }), h(pax.updateWatch));
router.delete('/passenger/watch/:id', PASSENGER, byId, h(pax.endWatch));
router.post('/passenger/watch/:id/share', PASSENGER, byId, h(pax.shareWatch));
router.post('/passenger/sos', PASSENGER, validate({ body: v.passengerSos }), h(pax.sos));
router.post('/passenger/location', PASSENGER, trackingLimiter, validate({ body: v.passengerLocation }), h(pax.location));
router.post('/lost-items', PASSENGER, validate({ body: v.lostCreate }), h(pax.reportLost));
router.get('/lost-items/mine', PASSENGER, h(pax.myLost));
router.get('/lost-items', STAFF, validate({ query: v.lostQuery }), h(pax.lostList));
router.put('/lost-items/:id', STAFF, validate({ params: v.idParam, body: v.lostUpdate }), h(pax.lostUpdate));

// ---------- Admin dashboard ----------
router.get('/dashboard/stats', STAFF, h(depot.stats));
router.get('/reports/behaviour', STAFF, validate({ query: v.reportQuery }), h(depot.behaviour));
router.get('/reports/crowd', STAFF, validate({ query: v.reportQuery }), h(depot.crowd));
router.get('/alerts', STAFF, h(ops.alerts.list));
router.patch('/alerts/:id/resolve', STAFF, byId, h(ops.alerts.resolve));
router.get('/buses/:id/messages', ANY, byId, h(feat.busMessages));
router.get('/reports/monthly', STAFF, validate({ query: v.reportQuery }), h(feat.monthlyReport));
router.get('/me', requireAuth, h(feat.getMe));
router.put('/me', requireAuth, validate({ body: v.updateMe }), h(feat.updateMe));
router.post('/alerts/resolve-all', STAFF, h(ops.alerts.resolveAll));
router.get('/settings/alerts', STAFF, h(ops.alerts.getSettings));
router.put('/settings/alerts', ADMIN, validate({ body: v.alertSettings }), h(ops.alerts.saveSettings));

// ---------- Transport operations ----------
router.post('/tracking/signal', DRIVER, trackingLimiter, validate({ body: v.trackingSignal }), h(opsCtl.signal));
router.post('/tracking/parking', DRIVER, trackingLimiter, validate({ body: v.parkingPoint }), h(opsCtl.parkingLocation));
router.post('/tracking/parking/stop', DRIVER, validate({ body: v.busOnly }), h(opsCtl.parkingStop));
router.get('/ops/today', STAFF, validate({ query: v.todayQuery }), h(opsCtl.today));
router.get('/ops/logs', STAFF, validate({ query: v.logsQuery }), h(opsCtl.logs));
router.get('/ops/logs/:id', STAFF, byId, h(opsCtl.logDetail));
router.get('/ops/settings', STAFF, h(opsCtl.getSettings));
router.put('/ops/settings', ADMIN, validate({ body: v.opsSettings }), h(opsCtl.saveSettings));
router.put('/buses/:id/parking', ADMIN, validate({ params: v.idParam, body: v.parkingSet }), h(opsCtl.setParking));
router.post('/routes/:id/stops/bulk', ADMIN, validate({ params: v.idParam, body: v.bulkStops }), h(opsCtl.bulkStops));
router.get('/team', ADMIN, h(opsCtl.teamList));
router.post('/team', ADMIN, validate({ body: v.teamCreate }), h(opsCtl.teamCreate));
router.put('/team/:id', ADMIN, validate({ params: v.idParam, body: v.teamUpdate }), h(opsCtl.teamUpdate));

// ---------- Notifications ----------
router.get('/notifications', ANY, h(ops.notifications.list));
router.patch('/notifications/read-all', ANY, h(ops.notifications.markAllRead));
router.patch('/notifications/:id/read', ANY, byId, h(ops.notifications.markRead));
router.delete('/notifications', ANY, h(ops.notifications.clear));
router.delete('/notifications/:id', ANY, byId, h(ops.notifications.remove));

module.exports = router;
