// Trips (admin view), single-point tracking, alerts, notifications.
const db = require('../config/db');
const AppError = require('../utils/AppError');
const busModel = require('../models/busModel');
const routeModel = require('../models/routeModel');
const tripModel = require('../models/tripModel');
const tripService = require('../services/tripService');
const trackingService = require('../services/trackingService');
const alertService = require('../services/alertService');
const settingsService = require('../services/settingsService');

// ---------------- Trips ----------------
const trips = {
  async end(req, res) {
    const byAdmin = req.user.role === 'ADMIN' || req.user.role === 'TRANSPORT';
    const trip = await tripService.endTrip(req.user, req.valid.body.tripId, { byAdmin });
    // parking: { required, parked, name, latitude, longitude, radiusM, distanceM } or null
    res.json({ trip, parking: trip.parking || null });
  },
  async list(req, res) { res.json({ trips: await tripModel.list(req.valid.query) }); },
  async active(_req, res) { res.json({ trips: await tripModel.listActive() }); },
  async get(req, res) {
    const trip = await tripModel.findById(req.valid.params.id);
    if (!trip) throw AppError.notFound('Trip');
    res.json({ trip, stopEvents: await tripModel.stopEvents(trip.id, trip.direction) });
  },
  /** Ordered GPS points for route replay. */
  async path(req, res) {
    const trip = await tripModel.findById(req.valid.params.id);
    if (!trip) throw AppError.notFound('Trip');
    res.json({ tripId: trip.id, isSimulation: trip.is_simulation, direction: trip.direction, points: await tripModel.path(trip.id) });
  },
};

// ---------------- Tracking ----------------
async function postLocation(req, res) {
  res.json(await trackingService.processLocation(req.user, req.valid.body));
}

// ---------------- Dashboard ----------------
async function dashboardStats(_req, res) {
  const { rows } = await db.query(`
    SELECT
      (SELECT count(*) FROM buses)::int                                         AS total_buses,
      (SELECT count(*) FROM buses WHERE status = 'ACTIVE')::int                 AS active_buses,
      (SELECT count(*) FROM buses WHERE status = 'OFFLINE')::int                AS offline_buses,
      (SELECT count(*) FROM trips WHERE trip_date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int          AS todays_trips,
      (SELECT count(*) FROM trips WHERE status = 'ACTIVE')::int                 AS active_trips,
      (SELECT count(*) FROM students)::int                                      AS total_students,
      (SELECT count(*) FROM drivers WHERE status = 'ACTIVE')::int               AS active_drivers,
      (SELECT count(*) FROM alerts WHERE NOT resolved AND type = ANY($1))::int AS open_alerts`, [alertService.IMPORTANT_TYPES]);
  res.json({ stats: rows[0] });
}

const alerts = {
  async list(req, res) {
    res.json({ alerts: await alertService.list({ resolved: req.query.resolved === 'true' }) });
  },
  async resolve(req, res) {
    const alert = await alertService.resolve(req.valid.params.id);
    if (!alert) throw AppError.notFound('Alert');
    res.json({ alert });
  },
  async resolveAll(_req, res) {
    res.json({ resolved: await alertService.resolveAll() });
  },
  /** Speed limit settings: default for all buses + each bus's own limit. */
  async getSettings(_req, res) {
    const { rows } = await db.query('SELECT id, bus_number, speed_limit_kmh FROM buses ORDER BY bus_number');
    res.json({ defaultSpeedLimitKmh: await settingsService.defaultSpeedLimit(), buses: rows });
  },
  async saveSettings(req, res) {
    const { defaultSpeedLimitKmh, buses } = req.valid.body;
    if (defaultSpeedLimitKmh !== undefined) await settingsService.set('default_speed_limit_kmh', defaultSpeedLimitKmh);
    for (const b of buses || []) {
      await db.query('UPDATE buses SET speed_limit_kmh = $2 WHERE id = $1', [b.id, b.speedLimitKmh ?? null]);
    }
    tripStateRefresh();
    const { rows } = await db.query('SELECT id, bus_number, speed_limit_kmh FROM buses ORDER BY bus_number');
    res.json({ defaultSpeedLimitKmh: await settingsService.defaultSpeedLimit(), buses: rows });
  },
};

/** Running trips pick up a changed bus limit on their next GPS point. */
function tripStateRefresh() {
  // eslint-disable-next-line global-require
  for (const st of require('../services/tripState').all()) st.speedLimitCheckedAt = 0;
}

// ---------------- Notifications (inbox) ----------------
const notifications = {
  async list(req, res) {
    const { rows } = await db.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100', [req.user.id]);
    res.json({ notifications: rows });
  },
  async markRead(req, res) {
    await db.query('UPDATE notifications SET read = TRUE WHERE id = $1 AND user_id = $2', [req.valid.params.id, req.user.id]);
    res.json({ ok: true });
  },
  async markAllRead(req, res) {
    await db.query('UPDATE notifications SET read = TRUE WHERE user_id = $1 AND NOT read', [req.user.id]);
    res.json({ ok: true });
  },
  async remove(req, res) {
    await db.query('DELETE FROM notifications WHERE id = $1 AND user_id = $2', [req.valid.params.id, req.user.id]);
    res.status(204).end();
  },
  async clear(req, res) {
    await db.query('DELETE FROM notifications WHERE user_id = $1', [req.user.id]);
    res.status(204).end();
  },
};

module.exports = {
  trips, postLocation,
  dashboardStats, alerts, notifications,
};
