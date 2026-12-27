// Depot (admin) features for government buses: passengers, timetable, driver behaviour
// report, crowd report, dashboard numbers.
const db = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const alertService = require('../services/alertService');

// ---------------- Passengers ----------------
async function passengers(req, res) {
  const { q } = req.valid.query;
  const params = [];
  let where = "u.role = 'PASSENGER'";
  if (q) {
    params.push(`%${String(q).toLowerCase()}%`);
    where += ` AND (lower(u.name) LIKE $1 OR lower(COALESCE(u.email, '')) LIKE $1 OR COALESCE(u.phone, '') LIKE $1)`;
  }
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.email, u.phone, u.is_active, u.created_at,
            (SELECT count(*) FROM passenger_watches w WHERE w.user_id = u.id)::int AS trips_tracked,
            (SELECT max(created_at) FROM passenger_watches w WHERE w.user_id = u.id) AS last_used
       FROM users u WHERE ${where} ORDER BY u.created_at DESC LIMIT 500`, params);
  res.json({ passengers: rows });
}

async function passengerUpdate(req, res) {
  const { rows } = await db.query(
    `UPDATE users SET is_active = $2 WHERE id = $1 AND role = 'PASSENGER' RETURNING id, name, email, phone, is_active`,
    [req.valid.params.id, req.valid.body.is_active]);
  require('../middleware/auth').forgetAccount(req.valid.params.id);
  if (!rows[0]) throw AppError.notFound('Passenger');
  res.json({ passenger: rows[0] });
}

// ---------------- Timetable ----------------
async function schedules(req, res) {
  const { rows } = await db.query(
    `SELECT s.*, b.bus_number FROM route_schedules s LEFT JOIN buses b ON b.id = s.bus_id
      WHERE s.route_id = $1 ORDER BY s.direction, s.departure_time`, [req.valid.params.id]);
  res.json({ schedules: rows });
}

async function scheduleCreate(req, res) {
  const { direction, departure_time: time, bus_id: busId, active, service_class: sc, is_ac: ac } = req.valid.body;
  const { rows } = await db.query(
    `INSERT INTO route_schedules (route_id, direction, departure_time, bus_id, active, service_class, is_ac)
     VALUES ($1,$2,$3,$4,COALESCE($5, TRUE),$6,$7) RETURNING *`,
    [req.valid.params.id, direction, time, busId ?? null, active ?? null, sc ?? null, ac ?? null]);
  res.status(201).json({ schedule: rows[0] });
}

async function scheduleUpdate(req, res) {
  const map = { direction: 'direction', departure_time: 'departure_time', bus_id: 'bus_id', active: 'active', service_class: 'service_class', is_ac: 'is_ac' };
  const keys = Object.keys(map).filter((k) => req.valid.body[k] !== undefined);
  if (!keys.length) throw AppError.badRequest('Nothing to update.');
  const { rows } = await db.query(
    `UPDATE route_schedules SET ${keys.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
    [req.valid.params.id, ...keys.map((k) => req.valid.body[k])]);
  if (!rows[0]) throw AppError.notFound('Departure');
  res.json({ schedule: rows[0] });
}

async function scheduleRemove(req, res) {
  const { rowCount } = await db.query('DELETE FROM route_schedules WHERE id = $1', [req.valid.params.id]);
  if (!rowCount) throw AppError.notFound('Departure');
  res.status(204).end();
}

// ---------------- Reports ----------------
const monthRange = (month) => [`${month}-01`, env.APP_TIME_ZONE || 'Asia/Kolkata'];

/**
 * GET /reports/behaviour?month=YYYY-MM : per driver, overspeed / harsh braking / harsh acceleration,
 * distance driven and events per 100 km (lower is better).
 */
async function behaviour(req, res) {
  const [start, tz] = monthRange(req.valid.query.month);
  const { rows } = await db.query(
    `WITH ev AS (
       SELECT crew_id,
              count(*) FILTER (WHERE type = 'OVERSPEED')::int AS overspeed,
              count(*) FILTER (WHERE type = 'HARSH_BRAKE')::int AS harsh_brake,
              count(*) FILTER (WHERE type = 'HARSH_ACCEL')::int AS harsh_accel,
              max(value) FILTER (WHERE type = 'OVERSPEED') AS top_speed
         FROM driving_events
        WHERE (at AT TIME ZONE $2)::date >= $1::date AND (at AT TIME ZONE $2)::date < ($1::date + INTERVAL '1 month')
        GROUP BY crew_id
     ), tr AS (
       SELECT driver_id AS crew_id, count(*)::int AS trips, COALESCE(sum(distance_meters), 0) / 1000 AS km
         FROM trips
        WHERE trip_date >= $1::date AND trip_date < ($1::date + INTERVAL '1 month') AND NOT is_simulation
        GROUP BY driver_id
     )
     SELECT d.id AS crew_id, u.name, d.employee_id AS staff_id, d.crew_role, d.depot,
            COALESCE(tr.trips, 0)::int AS trips, round(COALESCE(tr.km, 0)::numeric, 1)::float AS distance_km,
            COALESCE(ev.overspeed, 0) AS overspeed, COALESCE(ev.harsh_brake, 0) AS harsh_brake,
            COALESCE(ev.harsh_accel, 0) AS harsh_accel, ev.top_speed
       FROM drivers d JOIN users u ON u.id = d.user_id
       LEFT JOIN ev ON ev.crew_id = d.id LEFT JOIN tr ON tr.crew_id = d.id
      WHERE d.crew_role = 'DRIVER' AND (tr.trips IS NOT NULL OR ev.crew_id IS NOT NULL)
      ORDER BY u.name`,
    [start, tz]);
  const drivers = rows.map((r) => {
    const events = r.overspeed + r.harsh_brake + r.harsh_accel;
    const per100 = r.distance_km > 0 ? Math.round((events / r.distance_km) * 1000) / 10 : null;
    // Simple score out of 100: fewer events per 100 km is better.
    const score = per100 == null ? null : Math.max(0, Math.round(100 - per100 * 5));
    return { ...r, events, events_per_100km: per100, score, rating: score == null ? null : score >= 85 ? 'GOOD' : score >= 60 ? 'FAIR' : 'POOR' };
  });
  res.json({ month: req.valid.query.month, drivers });
}

/**
 * GET /reports/crowd?month=YYYY-MM : per route, average and peak people on board, passengers carried,
 * and the busiest hours (from crowd snapshots taken at every stop).
 */
async function crowd(req, res) {
  const [start, tz] = monthRange(req.valid.query.month);
  const { rows: routes } = await db.query(
    `WITH t AS (
       SELECT t.id, t.route_id, t.peak_onboard,
              (SELECT COALESCE(sum(passengers), 0) FROM tickets k WHERE k.trip_id = t.id)::int AS passengers
         FROM trips t
        WHERE t.trip_date >= $1::date AND t.trip_date < ($1::date + INTERVAL '1 month') AND NOT t.is_simulation
     ), s AS (
       SELECT route_id, round(avg(onboard))::int AS avg_onboard, max(onboard)::int AS peak_onboard,
              round(avg(onboard::numeric / NULLIF(seats, 0)) * 100)::int AS avg_occupancy_pct
         FROM crowd_snapshots
        WHERE (at AT TIME ZONE $2)::date >= $1::date AND (at AT TIME ZONE $2)::date < ($1::date + INTERVAL '1 month')
        GROUP BY route_id
     )
     SELECT r.id AS route_id, r.route_number, r.route_name,
            count(t.id)::int AS trips, COALESCE(sum(t.passengers), 0)::int AS passengers,
            COALESCE(max(s.avg_onboard), 0) AS avg_onboard, GREATEST(COALESCE(max(s.peak_onboard), 0), COALESCE(max(t.peak_onboard), 0)) AS peak_onboard,
            max(s.avg_occupancy_pct) AS avg_occupancy_pct
       FROM routes r LEFT JOIN t ON t.route_id = r.id LEFT JOIN s ON s.route_id = r.id
      GROUP BY r.id ORDER BY passengers DESC, r.route_name`,
    [start, tz]);
  const { rows: hours } = await db.query(
    `SELECT EXTRACT(HOUR FROM at AT TIME ZONE $2)::int AS hour, round(avg(onboard))::int AS avg_onboard, max(onboard)::int AS peak_onboard
       FROM crowd_snapshots
      WHERE (at AT TIME ZONE $2)::date >= $1::date AND (at AT TIME ZONE $2)::date < ($1::date + INTERVAL '1 month')
      GROUP BY 1 ORDER BY 1`,
    [start, tz]);
  res.json({ month: req.valid.query.month, routes, hours });
}

// ---------------- Dashboard ----------------
async function stats(_req, res) {
  const { rows } = await db.query(`
    SELECT
      (SELECT count(*) FROM buses)::int                                          AS total_buses,
      (SELECT count(*) FROM buses WHERE status = 'ACTIVE')::int                  AS active_buses,
      (SELECT count(*) FROM buses WHERE status = 'OFFLINE')::int                 AS offline_buses,
      (SELECT count(*) FROM trips WHERE trip_date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int           AS todays_trips,
      (SELECT count(*) FROM trips WHERE status = 'ACTIVE')::int                  AS active_trips,
      (SELECT count(*) FROM users WHERE role = 'PASSENGER')::int                 AS total_passengers,
      (SELECT count(*) FROM drivers WHERE status = 'ACTIVE')::int                AS active_crew,
      (SELECT count(*) FROM drivers WHERE status = 'ACTIVE')::int                AS active_drivers,
      -- Tickets where they were issued; otherwise the most people the crew reported on that trip.
      (SELECT COALESCE(sum(COALESCE((SELECT sum(k.passengers) FROM tickets k WHERE k.trip_id = t.id), t.peak_onboard)), 0)
         FROM trips t WHERE t.trip_date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int                   AS passengers_today,
      (SELECT COALESCE(sum(CASE WHEN t.crowd_percent IS NOT NULL
                THEN round(t.crowd_percent / 100.0 * GREATEST(COALESCE(b.capacity, 0), COALESCE(b.seats, 40)))
                ELSE COALESCE((SELECT sum(k.passengers) FROM tickets k WHERE k.trip_id = t.id AND NOT k.alighted), 0) END), 0)
         FROM trips t JOIN buses b ON b.id = t.bus_id WHERE t.status = 'ACTIVE')::int AS onboard_now,
      (SELECT count(*) FROM passenger_watches WHERE active)::int                 AS passengers_tracking,
      (SELECT count(*) FROM lost_items WHERE status = 'OPEN')::int               AS open_lost_items,
      (SELECT count(*) FROM alerts WHERE NOT resolved AND type = ANY($1))::int   AS open_alerts`, [alertService.IMPORTANT_TYPES]);
  res.json({ stats: rows[0] });
}

module.exports = {
  passengers, passengerUpdate, schedules, scheduleCreate, scheduleUpdate, scheduleRemove, behaviour, crowd, stats,
};
