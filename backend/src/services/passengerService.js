// Passengers: "watch" a bus (waiting at a stop, or on board with a destination alarm),
// share the live trip with family, raise an SOS, and lend their phone's GPS as a backup
// location source when the crew phone is silent.
const crypto = require('crypto');
const db = require('../config/db');
const AppError = require('../utils/AppError');
const realtime = require('./realtime');

const WATCH_SELECT = `
  SELECT w.*, b.bus_number, r.route_name, r.route_number,
         bs.stop_name AS boarding_stop_name, ds.stop_name AS destination_stop_name
    FROM passenger_watches w
    JOIN buses b ON b.id = w.bus_id
    LEFT JOIN routes r ON r.id = w.route_id
    LEFT JOIN stops bs ON bs.id = w.boarding_stop_id
    LEFT JOIN stops ds ON ds.id = w.destination_stop_id`;

/**
 * Notification recipients for a bus: every passenger actively watching it.
 * Shape matches notificationService.notify; assigned_stop_id = the stop they wait at
 * (used by the "bus arriving in N min" alert), destination_stop_id = their stop alarm.
 */
async function watchersForBus(busId) {
  const { rows } = await db.query(
    `SELECT w.id AS watch_id, w.mode, w.boarding_stop_id AS assigned_stop_id, w.destination_stop_id,
            w.alert_minutes, w.alert_km, w.alarm_fired_at, w.trip_id,
            u.id AS user_id, u.name, u.phone, u.fcm_token, u.notifications_enabled, u.alarm_capable, u.alarm_style, u.is_demo
       FROM passenger_watches w JOIN users u ON u.id = w.user_id
      WHERE w.bus_id = $1 AND w.active AND u.is_active`, [busId]);
  return rows;
}

async function attachTrip(busId, tripId) {
  await db.query('UPDATE passenger_watches SET trip_id = $2 WHERE bus_id = $1 AND active AND trip_id IS NULL', [busId, tripId]);
}

/** The trip is over: its watches end (share links stop showing a live bus). */
async function onTripEnded(trip) {
  await db.query(
    `UPDATE passenger_watches SET active = FALSE, ended_at = now()
      WHERE active AND (trip_id = $1 OR (bus_id = $2 AND trip_id IS NULL AND created_at < now() - interval '12 hours'))`,
    [trip.id, trip.bus_id]);
}

async function markAlarmFired(watchIds) {
  if (watchIds.length) await db.query('UPDATE passenger_watches SET alarm_fired_at = now() WHERE id = ANY($1::bigint[])', [watchIds]);
}

async function getWatch(userId, id) {
  const { rows } = await db.query(`${WATCH_SELECT} WHERE w.id = $1 AND w.user_id = $2`, [id, userId]);
  if (!rows[0]) throw AppError.notFound('Trip alert');
  return rows[0];
}

async function activeWatches(userId) {
  const { rows } = await db.query(`${WATCH_SELECT} WHERE w.user_id = $1 AND w.active ORDER BY w.created_at DESC`, [userId]);
  return rows;
}

async function stopOnRoute(stopId, routeId) {
  if (stopId == null) return null;
  const { rows } = await db.query('SELECT id, route_id FROM stops WHERE id = $1', [stopId]);
  if (!rows[0]) throw AppError.notFound('Stop');
  if (routeId && String(rows[0].route_id) !== String(routeId)) throw AppError.badRequest('That stop is not on this bus route.');
  return rows[0].id;
}

/** One active watch per passenger: a new one replaces the old. */
async function createWatch(userId, { busId, boardingStopId, destinationStopId, mode = 'WAITING', alertMinutes = 10, alertKm = 2 }) {
  const { rows: bus } = await db.query(
    `SELECT b.id, b.route_id, t.id AS trip_id, t.route_id AS trip_route_id
       FROM buses b LEFT JOIN trips t ON t.bus_id = b.id AND t.status = 'ACTIVE' WHERE b.id = $1`, [busId]);
  if (!bus[0]) throw AppError.notFound('Bus');
  const routeId = bus[0].trip_route_id || bus[0].route_id;
  await stopOnRoute(boardingStopId, routeId);
  await stopOnRoute(destinationStopId, routeId);
  if (!boardingStopId && !destinationStopId) throw AppError.badRequest('Choose your stop.');
  // Locked per passenger, so a double tap cannot leave two active alerts.
  const { rows } = await db.withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('watch'), $1::int)", [Number(userId) % 2147483647]);
    await client.query('UPDATE passenger_watches SET active = FALSE, ended_at = now() WHERE user_id = $1 AND active', [userId]);
    return client.query(
    `INSERT INTO passenger_watches (user_id, bus_id, route_id, trip_id, boarding_stop_id, destination_stop_id, mode, alert_minutes, alert_km)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [userId, busId, routeId, bus[0].trip_id, boardingStopId ?? null, destinationStopId ?? null, mode, alertMinutes, alertKm]);
  });
  await refreshTripWatchers(busId);
  return getWatch(userId, rows[0].id);
}

async function updateWatch(userId, id, data) {
  const w = await getWatch(userId, id);
  if (!w.active) throw AppError.badRequest('This trip alert has ended.');
  if (data.destinationStopId !== undefined) await stopOnRoute(data.destinationStopId, w.route_id);
  if (data.boardingStopId !== undefined) await stopOnRoute(data.boardingStopId, w.route_id);
  const map = {
    mode: 'mode', alertMinutes: 'alert_minutes', alertKm: 'alert_km',
    destinationStopId: 'destination_stop_id', boardingStopId: 'boarding_stop_id',
  };
  const keys = Object.keys(map).filter((k) => data[k] !== undefined);
  if (keys.length) {
    // Changing the destination re-arms its alarm.
    const rearm = data.destinationStopId !== undefined || data.alertKm !== undefined ? ', alarm_fired_at = NULL' : '';
    await db.query(
      `UPDATE passenger_watches SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')}${rearm} WHERE id = $1`,
      [id, ...keys.map((k) => data[k])]);
    await refreshTripWatchers(w.bus_id);
  }
  return getWatch(userId, id);
}

async function endWatch(userId, id) {
  const w = await getWatch(userId, id);
  await db.query('UPDATE passenger_watches SET active = FALSE, ended_at = now() WHERE id = $1', [id]);
  await refreshTripWatchers(w.bus_id);
}

/** Running trips reload their watcher list on the next GPS point. */
async function refreshTripWatchers(busId) {
  // eslint-disable-next-line global-require
  for (const st of require('./tripState').all()) {
    if (String(st.trip.bus_id) === String(busId)) st.studentsLoadedAt = 0;
  }
}

/** A link family members can open without the app (valid 12 hours). */
async function share(userId, id) {
  const w = await getWatch(userId, id);
  const token = w.share_token && w.share_expires_at && new Date(w.share_expires_at) > new Date()
    ? w.share_token : crypto.randomBytes(12).toString('base64url');
  const { rows } = await db.query(
    `UPDATE passenger_watches SET share_token = $2, share_expires_at = now() + interval '12 hours'
      WHERE id = $1 RETURNING share_token, share_expires_at`, [id, token]);
  return { token: rows[0].share_token, expiresAt: rows[0].share_expires_at };
}

/** What a shared-trip link shows: bus, route, live position and the passenger's first name only. */
async function publicShare(token) {
  const { rows } = await db.query(
    `${WATCH_SELECT.replace('SELECT w.*', 'SELECT w.*, u.name AS passenger_name')}
      JOIN users u ON u.id = w.user_id
     WHERE w.share_token = $1 AND w.share_expires_at > now()`, [token]);
  const w = rows[0];
  if (!w) throw AppError.notFound('Shared trip');
  return w;
}

/** Passenger SOS: the depot sees it at once with the passenger's name, phone, bus and location. */
async function sos(user, { watchId, busId, latitude, longitude, note }) {
  // eslint-disable-next-line global-require
  const alertService = require('./alertService');
  let w = null;
  if (watchId) w = await getWatch(user.id, watchId);
  const bid = w ? w.bus_id : busId || null;
  const { rows: u } = await db.query('SELECT name, phone FROM users WHERE id = $1', [user.id]);
  const { rows: b } = bid ? await db.query('SELECT bus_number FROM buses WHERE id = $1', [bid]) : { rows: [] };
  const busNumber = b[0] ? b[0].bus_number : null;
  const link = latitude != null ? `https://maps.google.com/?q=${latitude},${longitude}` : null;
  const who = `${u[0].name}${u[0].phone ? ` (${u[0].phone})` : ''}`;
  const text = `PASSENGER SOS from ${who}${busNumber ? ` on ${busNumber}` : ''}${note ? `: ${note}` : ''}.${link ? ` Location: ${link}` : ''}`;
  const { rows: trip } = bid ? await db.query(`SELECT id FROM trips WHERE bus_id = $1 AND status = 'ACTIVE'`, [bid]) : { rows: [] };
  const alert = await alertService.raise({
    busId: bid, tripId: trip[0] ? trip[0].id : null, type: 'PASSENGER_SOS', severity: 'CRITICAL', throttle: false,
    message: text, latitude: latitude ?? null, longitude: longitude ?? null,
  });
  if (alert) await db.query('UPDATE alerts SET user_id = $2 WHERE id = $1', [alert.id, user.id]);
  realtime.toAdmins('admin:sos', {
    kind: 'PASSENGER', busId: bid ? Number(bid) : null, busNumber, passengerName: u[0].name, passengerPhone: u[0].phone,
    driverName: null, driverPhone: null, note: note || null, latitude: latitude ?? null, longitude: longitude ?? null,
    mapLink: link, at: new Date().toISOString(), alertId: alert ? alert.id : null,
  });
  return { alertId: alert ? alert.id : null };
}

module.exports = {
  watchersForBus, attachTrip, onTripEnded, markAlarmFired,
  getWatch, activeWatches, createWatch, updateWatch, endWatch, share, publicShare, sos,
};
