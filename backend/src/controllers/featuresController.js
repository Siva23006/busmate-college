// Crew SOS + delay / breakdown messages, monthly report, own profile.
const db = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const tripService = require('../services/tripService');
const tripState = require('../services/tripState');
const alertService = require('../services/alertService');
const notificationService = require('../services/notificationService');
const realtime = require('../services/realtime');
const fbAuth = require('../services/firebaseAuthService');
const passengerService = require('../services/passengerService');
const userModel = require('../models/userModel');
const authController = require('./authController');

const mapLink = (lat, lng) => (lat != null && lng != null ? `https://maps.google.com/?q=${lat},${lng}` : null);

/** The running trip this crew member is on duty on (optionally on this bus), or null. */
async function activeTripFor(driver, busId) {
  const { rows } = await db.query(
    `SELECT t.*, b.bus_number FROM trips t JOIN buses b ON b.id = t.bus_id
       JOIN trip_crew tc ON tc.trip_id = t.id AND tc.crew_id = $1 AND tc.left_at IS NULL
      WHERE t.status = 'ACTIVE' ${busId ? 'AND t.bus_id = $2' : ''}
      ORDER BY t.start_time DESC LIMIT 1`,
    busId ? [driver.id, busId] : [driver.id],
  );
  return rows[0] || null;
}

async function lastPosition(busId) {
  const { rows } = await db.query('SELECT latitude, longitude FROM live_locations WHERE bus_id = $1', [busId]);
  return rows[0] || null;
}

// ---------------- Driver SOS ----------------
async function sos(req, res) {
  const driver = await tripService.driverForUser(req.user);
  const { busId, latitude, longitude, note } = req.valid.body;
  const trip = await activeTripFor(driver, busId);
  const bus = trip ? { id: trip.bus_id, bus_number: trip.bus_number }
    : busId ? (await db.query('SELECT id, bus_number FROM buses WHERE id = $1', [busId])).rows[0] : null;
  if (!bus) throw AppError.badRequest('Start duty on your bus first, so the depot knows which bus needs help.');
  const pos = latitude != null ? { latitude, longitude } : await lastPosition(bus.id);
  const link = pos ? mapLink(pos.latitude, pos.longitude) : null;
  const text = `SOS from ${driver.name} on ${bus.bus_number}${note ? `: ${note}` : ''}.${link ? ` Location: ${link}` : ''}`;

  await db.query(
    `INSERT INTO trip_messages (trip_id, bus_id, driver_id, kind, message, latitude, longitude)
     VALUES ($1,$2,$3,'SOS',$4,$5,$6)`,
    [trip ? trip.id : null, bus.id, driver.id, note || 'Emergency', pos ? pos.latitude : null, pos ? pos.longitude : null],
  );
  const alert = await alertService.raise({
    busId: bus.id, tripId: trip ? trip.id : null, type: 'SOS', severity: 'CRITICAL', message: text, throttle: false,
  });
  realtime.toAdmins('admin:sos', {
    busId: Number(bus.id), busNumber: bus.bus_number, driverName: driver.name, driverPhone: driver.phone,
    note: note || null, latitude: pos ? pos.latitude : null, longitude: pos ? pos.longitude : null, mapLink: link,
    at: new Date().toISOString(), alertId: alert ? alert.id : null,
  });
  res.json({ ok: true, message: 'SOS sent. The transport office has been alerted.' });
}

// ---------------- Driver delay / status message ----------------
const KIND_TEXT = {
  TRAFFIC: 'Heavy traffic',
  BREAKDOWN: 'Bus breakdown',
  LATE: 'Running late',
  OTHER: 'Message from driver',
};

async function delay(req, res) {
  const driver = await tripService.driverForUser(req.user);
  const { busId, kind, minutes, note } = req.valid.body;
  const trip = await activeTripFor(driver, busId);
  if (!trip) throw AppError.badRequest('Start duty first to send a message to passengers.');
  const head = KIND_TEXT[kind] || KIND_TEXT.OTHER;
  const text = `${head}${minutes ? ` · about ${minutes} min late` : ''}${note ? ` · ${note}` : ''}`;
  const pos = await lastPosition(trip.bus_id);

  const { rows } = await db.query(
    `INSERT INTO trip_messages (trip_id, bus_id, driver_id, kind, minutes, message, latitude, longitude)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [trip.id, trip.bus_id, driver.id, kind, minutes ?? null, text, pos ? pos.latitude : null, pos ? pos.longitude : null],
  );
  const msg = rows[0];
  require('../utils/cache').clear(`msg:${trip.id}`);
  require('../utils/cache').clear(`live:${trip.bus_id}:`);
  realtime.toBusAndAdmins(trip.bus_id, 'bus:message', {
    busId: Number(trip.bus_id), tripId: Number(trip.id), kind, minutes: minutes ?? null, text, at: msg.created_at,
  });
  if (kind === 'BREAKDOWN') {
    alertService.raise({
      busId: trip.bus_id, tripId: trip.id, type: 'BREAKDOWN', severity: 'CRITICAL',
      message: `${trip.bus_number}: breakdown reported by ${driver.name}.${pos ? ` Location: ${mapLink(pos.latitude, pos.longitude)}` : ''}`,
      throttle: false,
    }).catch(() => {});
  }
  {
    // Every passenger waiting for or riding this bus (only DEMO passengers for a DEMO trip).
    const state = await tripState.load(trip.id);
    const all = state ? await tripState.watchers(state) : await passengerService.watchersForBus(trip.bus_id);
    const watchers = trip.is_simulation ? all.filter((r) => r.is_demo) : all;
    notificationService.notify(watchers, {
      title: `${trip.bus_number}: ${head}`, message: text, type: 'DELAY', data: { busId: trip.bus_id },
    }).catch((e) => console.warn('[notify] delay:', e.message));
  }
  res.json({ ok: true, message: 'Sent to passengers.' });
}

/** Latest driver messages for a bus's running trip (student app banner, admin). */
async function busMessages(req, res) {
  const busId = req.valid.params.id;
  const { rows } = await db.query(
    `SELECT m.id, m.kind, m.minutes, m.message, m.created_at
       FROM trip_messages m JOIN trips t ON t.id = m.trip_id
      WHERE m.bus_id = $1 AND t.status = 'ACTIVE' AND m.kind <> 'SOS'
      ORDER BY m.created_at DESC LIMIT 5`,
    [busId],
  );
  res.json({ messages: rows });
}

// ---------------- Monthly report ----------------
async function monthlyReport(req, res) {
  const month = req.valid.query.month; // YYYY-MM
  const start = `${month}-01`;
  const tz = env.APP_TIME_ZONE || 'Asia/Kolkata';
  const { rows } = await db.query(
    `WITH t AS (
       SELECT t.*,
              (SELECT COALESCE(sum(k.passengers), 0) FROM tickets k WHERE k.trip_id = t.id)::int AS passengers
         FROM trips t
        WHERE t.trip_date >= $1::date AND t.trip_date < ($1::date + INTERVAL '1 month') AND NOT t.is_simulation
     ), a AS (
       SELECT bus_id,
              count(*) FILTER (WHERE type = 'OVERSPEED')::int AS overspeed,
              count(*) FILTER (WHERE type = 'BUS_OFFLINE')::int AS offline,
              count(*) FILTER (WHERE type = 'ROUTE_DEVIATION')::int AS off_route,
              count(*) FILTER (WHERE type IN ('SOS', 'BREAKDOWN', 'PASSENGER_SOS'))::int AS emergencies
         FROM alerts
        WHERE (created_at AT TIME ZONE $2)::date >= $1::date
          AND (created_at AT TIME ZONE $2)::date < ($1::date + INTERVAL '1 month')
        GROUP BY bus_id
     ), m AS (
       SELECT bus_id, count(*)::int AS delays
         FROM trip_messages
        WHERE kind IN ('TRAFFIC', 'BREAKDOWN', 'LATE', 'OTHER')
          AND (created_at AT TIME ZONE $2)::date >= $1::date
          AND (created_at AT TIME ZONE $2)::date < ($1::date + INTERVAL '1 month')
        GROUP BY bus_id
     ), e AS (
       SELECT bus_id,
              count(*) FILTER (WHERE type = 'ROUTE_CHANGE')::int AS route_changes,
              count(*) FILTER (WHERE type = 'LONG_STOP')::int AS long_stops,
              count(*) FILTER (WHERE type = 'LATE')::int AS late_trips,
              count(*) FILTER (WHERE type = 'LOCATION_OFF')::int AS location_off,
              count(*) FILTER (WHERE type = 'NOT_STARTED')::int AS not_started,
              count(*) FILTER (WHERE type = 'NOT_PARKED')::int AS not_parked
         FROM trip_events
        WHERE (started_at AT TIME ZONE $2)::date >= $1::date
          AND (started_at AT TIME ZONE $2)::date < ($1::date + INTERVAL '1 month')
        GROUP BY bus_id
     )
     SELECT b.id AS bus_id, b.bus_number,
            count(t.id)::int AS trips,
            count(t.id) FILTER (WHERE t.status = 'COMPLETED')::int AS completed,
            count(t.id) FILTER (WHERE t.direction = 'UP')::int AS up_trips,
            count(t.id) FILTER (WHERE t.direction = 'DOWN')::int AS down_trips,
            COALESCE(sum(t.passengers), 0)::int AS passengers,
            COALESCE(max(t.peak_onboard), 0)::int AS peak_onboard,
            round(COALESCE(sum(t.distance_meters), 0)::numeric / 1000, 1)::float AS distance_km,
            round(avg(EXTRACT(EPOCH FROM (t.end_time - t.start_time)) / 60) FILTER (WHERE t.end_time IS NOT NULL))::int AS avg_minutes,
            count(t.id) FILTER (WHERE t.scheduled_departure IS NOT NULL)::int AS scheduled,
            count(t.id) FILTER (WHERE t.scheduled_departure IS NOT NULL AND t.start_time > t.scheduled_departure + INTERVAL '5 minutes')::int AS late_starts,
            COALESCE(max(a.overspeed), 0)::int AS overspeed,
            COALESCE(max(a.offline), 0)::int AS offline,
            COALESCE(max(a.off_route), 0)::int AS off_route,
            COALESCE(max(a.emergencies), 0)::int AS emergencies,
            COALESCE(max(m.delays), 0)::int AS delay_messages,
            COALESCE(max(e.route_changes), 0)::int AS route_changes,
            COALESCE(max(e.long_stops), 0)::int AS long_stops,
            COALESCE(max(e.late_trips), 0)::int AS late_trips,
            COALESCE(max(e.location_off), 0)::int AS location_off,
            COALESCE(max(e.not_started), 0)::int AS not_started,
            COALESCE(max(e.not_parked), 0)::int AS not_parked
       FROM buses b
       LEFT JOIN t ON t.bus_id = b.id
       LEFT JOIN a ON a.bus_id = b.id
       LEFT JOIN m ON m.bus_id = b.id
       LEFT JOIN e ON e.bus_id = b.id
      GROUP BY b.id, b.bus_number
      ORDER BY b.bus_number`,
    [start, tz],
  );
  const buses = rows.map((r) => ({
    ...r,
    on_time_pct: r.scheduled ? Math.round(((r.scheduled - r.late_starts) / r.scheduled) * 100) : null,
  }));
  const sum = (k) => buses.reduce((s, b) => s + (Number(b[k]) || 0), 0);
  const scheduled = sum('scheduled');
  const totals = {
    trips: sum('trips'), completed: sum('completed'), distance_km: Math.round(sum('distance_km') * 10) / 10,
    up_trips: sum('up_trips'), down_trips: sum('down_trips'), passengers: sum('passengers'),
    late_starts: sum('late_starts'), overspeed: sum('overspeed'), offline: sum('offline'),
    off_route: sum('off_route'), emergencies: sum('emergencies'), delay_messages: sum('delay_messages'),
    route_changes: sum('route_changes'), long_stops: sum('long_stops'), late_trips: sum('late_trips'),
    location_off: sum('location_off'), not_started: sum('not_started'), not_parked: sum('not_parked'),
    on_time_pct: scheduled ? Math.round(((scheduled - sum('late_starts')) / scheduled) * 100) : null,
  };
  res.json({ month, timeZone: tz, lateAfterMinutes: 5, totals, buses });
}

// ---------------- My profile (any role; used by the admin portal) ----------------
async function getMe(req, res) {
  const { rows } = await db.query('SELECT id, name, email, phone, role, created_at FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) throw AppError.unauthorized();
  res.json({ user: rows[0] });
}

async function updateMe(req, res) {
  const { name, email, phone } = req.valid.body;
  await userModel.update(req.user.id, { name, email: email === '' ? null : email, phone: phone === '' ? null : phone });
  await fbAuth.syncAfterAdminSave(req.user.id);
  const user = await userModel.findById(req.user.id);
  res.json({ user: await authController.profileFor(user) });
}

module.exports = { sos, delay, busMessages, monthlyReport, getMe, updateMe, activeTripFor };
