// "Tell me when a bus is near my stop": works for every bus of the route in that direction.
const db = require('../config/db');
const AppError = require('../utils/AppError');

const SELECT = `
  SELECT a.id, a.route_id, a.stop_id, a.direction, a.alert_minutes, a.every_bus, a.active, a.last_fired_at,
         a.created_at, a.expires_at, s.stop_name, r.route_number, r.route_name, r.start_location, r.destination
    FROM stop_alarms a JOIN stops s ON s.id = a.stop_id JOIN routes r ON r.id = a.route_id`;

const shape = (a) => ({
  id: Number(a.id), routeId: Number(a.route_id), stopId: Number(a.stop_id), stopName: a.stop_name,
  routeNumber: a.route_number, routeName: a.route_name, direction: a.direction,
  towards: a.direction === 'DOWN' ? a.start_location : a.destination,
  alertMinutes: a.alert_minutes, everyBus: a.every_bus, lastFiredAt: a.last_fired_at, expiresAt: a.expires_at,
});

/** Running trips pick up a new or removed alarm on their next GPS point. */
function refresh(routeId) {
  // eslint-disable-next-line global-require
  for (const st of require('./tripState').all()) {
    if (String(st.trip.route_id) === String(routeId)) st.alarmsLoadedAt = 0;
  }
}

async function list(userId) {
  const { rows } = await db.query(`${SELECT} WHERE a.user_id = $1 AND a.active AND a.expires_at > now() ORDER BY a.created_at DESC`, [userId]);
  return rows.map(shape);
}

async function create(userId, { stopId, direction, alertMinutes, everyBus }) {
  const { rows: st } = await db.query(
    `SELECT s.id, s.route_id, s.stop_order, r.active,
            (SELECT min(stop_order) FROM stops WHERE route_id = s.route_id) AS first,
            (SELECT max(stop_order) FROM stops WHERE route_id = s.route_id) AS last
       FROM stops s JOIN routes r ON r.id = s.route_id WHERE s.id = $1`, [stopId]);
  const s = st[0];
  if (!s || !s.active) throw AppError.notFound('Stop');
  // A bus starts at its first stop: it can never be "coming" there.
  if (Number(s.stop_order) === Number(direction === 'DOWN' ? s.last : s.first)) {
    throw AppError.badRequest('Buses start from this stop, so there is no arrival to alert you about. See the departure times instead.');
  }
  const { rows: count } = await db.query(
    `SELECT count(*)::int AS n FROM stop_alarms WHERE user_id = $1 AND active AND expires_at > now() AND NOT (stop_id = $2 AND direction = $3)`,
    [userId, stopId, direction]);
  if (count[0].n >= 10) throw AppError.badRequest('You already have 10 alarms. Remove one first.');
  const { rows } = await db.query(
    `INSERT INTO stop_alarms (user_id, route_id, stop_id, direction, alert_minutes, every_bus)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (user_id, stop_id, direction) WHERE active
     DO UPDATE SET alert_minutes = EXCLUDED.alert_minutes, every_bus = EXCLUDED.every_bus, fired_trips = '{}',
                   created_at = now(), expires_at = now() + interval '18 hours'
     RETURNING id`, [userId, s.route_id, stopId, direction, alertMinutes, everyBus]);
  refresh(s.route_id);
  const { rows: out } = await db.query(`${SELECT} WHERE a.id = $1`, [rows[0].id]);
  return shape(out[0]);
}

async function remove(userId, id) {
  const { rows } = await db.query('UPDATE stop_alarms SET active = FALSE WHERE id = $1 AND user_id = $2 RETURNING route_id', [id, userId]);
  if (!rows[0]) throw AppError.notFound('Alarm');
  refresh(rows[0].route_id);
}

/** Alarms waiting on this route and direction, with what is needed to notify their owners. */
async function forTrip(trip) {
  const { rows } = await db.query(
    `SELECT a.id AS alarm_id, a.stop_id, a.alert_minutes, a.every_bus,
            u.id AS user_id, u.fcm_token, u.notifications_enabled, u.alarm_capable, u.alarm_style, u.is_demo
       FROM stop_alarms a JOIN users u ON u.id = a.user_id
      WHERE a.route_id = $1 AND a.direction = $2 AND a.active AND a.expires_at > now() AND u.is_active
        AND NOT ($3::bigint = ANY(a.fired_trips))`, [trip.route_id, trip.direction || 'UP', trip.id]);
  return rows;
}

/** Claims the alarms for this trip. Only the ids returned may ring (safe if two points arrive together). */
async function claim(ids, tripId) {
  const { rows } = await db.query(
    `UPDATE stop_alarms SET fired_trips = array_append(fired_trips, $2::bigint), last_fired_at = now(), active = every_bus
      WHERE id = ANY($1::bigint[]) AND active AND NOT ($2::bigint = ANY(fired_trips)) RETURNING id`, [ids, tripId]);
  return new Set(rows.map((r) => String(r.id)));
}

module.exports = { list, create, remove, forTrip, claim };
