// Transport team: Today board, trip logs, parking, location-off signals, team accounts,
// route-sheet import, and the transport alert settings.
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const AppError = require('../utils/AppError');
const busModel = require('../models/busModel');
const routeModel = require('../models/routeModel');
const userModel = require('../models/userModel');
const tripService = require('../services/tripService');
const tripState = require('../services/tripState');
const trackingService = require('../services/trackingService');
const geometryCache = require('../services/routeGeometryCache');
const ops = require('../services/opsService');
const fbAuth = require('../services/firebaseAuthService');
const { stopsInTravelOrder } = require('../services/etaEngine');

// ---------------- Driver phone signals ----------------

/** The driver's own bus (assigned to them), or 403. */
async function driverBus(user, busId) {
  const driver = await tripService.driverForUser(user);
  const bus = await ops.parkingOf(busId);
  if (!bus) throw AppError.notFound('Bus');
  const { rows } = await db.query('SELECT driver_id FROM buses WHERE id = $1', [busId]);
  if (String(rows[0].driver_id) !== String(driver.id)) throw AppError.forbidden('This bus is not assigned to you.');
  return bus;
}

/** POST /tracking/signal { busId, tripId?, kind: GPS_OFF | GPS_ON | APP_STOPPED, latitude?, longitude? } */
async function signal(req, res) {
  const { busId, tripId, kind, latitude, longitude } = req.valid.body;
  await driverBus(req.user, busId);
  if (kind === 'GPS_ON') {
    await ops.locationBackOn(busId, latitude != null ? { lat: latitude, lng: longitude } : null);
  } else {
    let activeTripId = tripId || null;
    if (activeTripId) {
      const state = await tripState.load(activeTripId);
      if (state) state.gpsOffSignalled = true;
      else activeTripId = null;
    }
    await ops.locationTurnedOff({ busId, tripId: activeTripId, reason: kind, latitude, longitude });
  }
  res.json({ ok: true });
}

/** POST /tracking/parking { busId, latitude, longitude, accuracy?, speed?, heading? } */
async function parkingLocation(req, res) {
  const bus = await driverBus(req.user, req.valid.body.busId);
  res.json(await ops.parkingPoint(bus, req.valid.body));
}

/** POST /tracking/parking/stop { busId } : driver stopped before reaching parking. */
async function parkingStop(req, res) {
  const bus = await driverBus(req.user, req.valid.body.busId);
  res.json(await ops.parkingStopped(bus));
}

// ---------------- Today board ----------------

/** GET /ops/today?direction=TO_COLLEGE|FROM_COLLEGE : every bus vs the route sheet. */
async function today(req, res) {
  const direction = req.valid.query.direction || 'TO_COLLEGE';
  const day = ops.dayIn();
  const dayStart = ops.zonedDateTime(day, '00:00');
  const buses = (await busModel.list()).filter((b) => b.route_id && !b.is_demo);
  const { rows: trips } = await db.query(
    `SELECT DISTINCT ON (bus_id) id, bus_id, status, start_time, end_time, is_simulation
       FROM trips WHERE direction = $1 AND start_time >= $2 ORDER BY bus_id, start_time DESC`,
    [direction, dayStart]);
  const tripByBus = new Map(trips.map((t) => [String(t.bus_id), t]));
  const tripIds = trips.map((t) => t.id);
  const { rows: arrivals } = tripIds.length
    ? await db.query('SELECT trip_id, stop_id, arrived_at, departed_at FROM trip_stop_events WHERE trip_id = ANY($1)', [tripIds])
    : { rows: [] };
  const { rows: counts } = await db.query(
    `SELECT bus_id, type, count(*)::int AS n FROM trip_events
      WHERE started_at >= $1 AND (direction = $2 OR direction IS NULL) GROUP BY bus_id, type`,
    [dayStart, direction]);
  const allStops = await routeModel.listStops();

  const out = buses.map((b) => {
    const trip = tripByBus.get(String(b.id)) || null;
    const routeTime = direction === 'FROM_COLLEGE' ? b.route_evening_time : b.route_morning_time;
    const scheduledStart = routeTime ? ops.zonedDateTime(day, routeTime) : null;
    const eta = trip && trip.status === 'ACTIVE' ? trackingService.getLatestEta(b.id) : null;
    const etaById = new Map((eta ? eta.stops : []).map((s) => [String(s.stopId), s]));
    const arrivedById = new Map(arrivals.filter((a) => trip && String(a.trip_id) === String(trip.id)).map((a) => [String(a.stop_id), a]));
    const stops = stopsInTravelOrder(allStops.filter((s) => String(s.route_id) === String(b.route_id)), direction).map((s) => {
      const scheduledAt = direction === 'TO_COLLEGE' && s.estimated_time ? ops.zonedDateTime(day, s.estimated_time) : null;
      const arrived = arrivedById.get(String(s.id));
      const e = etaById.get(String(s.id));
      const expectedAt = !arrived && e && !e.passed && e.expectedAt ? new Date(e.expectedAt) : null;
      const actual = arrived && arrived.arrived_at ? new Date(arrived.arrived_at) : null;
      const ref = actual || expectedAt;
      return {
        id: Number(s.id), name: s.stop_name, order: s.travel_order,
        scheduledAt, arrivedAt: actual, expectedAt,
        passed: !!actual || !!(e && e.passed),
        lateMinutes: scheduledAt && ref ? Math.round((ref - scheduledAt) / 60000) : null,
      };
    });
    const c = counts.filter((x) => String(x.bus_id) === String(b.id));
    const count = (t) => (c.find((x) => x.type === t) || { n: 0 }).n;
    const late = trip && trip.status === 'ACTIVE' ? ops.getLateNow(b.id) : null;
    const lastArrived = [...stops].reverse().find((s) => s.arrivedAt && s.lateMinutes != null);
    return {
      busId: Number(b.id), busNumber: b.bus_number, status: b.status,
      routeId: Number(b.route_id), routeName: b.route_name,
      driverName: b.driver_name, driverPhone: b.driver_phone,
      scheduledStart,
      trip: trip && { id: Number(trip.id), status: trip.status, startTime: trip.start_time, endTime: trip.end_time, isSimulation: trip.is_simulation },
      startLateMinutes: trip && scheduledStart ? Math.round((new Date(trip.start_time) - scheduledStart) / 60000) : null,
      lateMinutes: late ? late.lateMinutes : lastArrived ? lastArrived.lateMinutes : null,
      lateStopName: late ? late.stopName : lastArrived ? lastArrived.name : null,
      lastLocation: b.latitude != null ? { latitude: b.latitude, longitude: b.longitude, time: b.location_time } : null,
      parking: b.parking_latitude != null ? {
        name: b.parking_name, latitude: b.parking_latitude, longitude: b.parking_longitude,
        radiusM: b.parking_radius_m, state: b.parking_state, stateAt: b.parking_state_at,
      } : null,
      counts: {
        routeChanges: count('ROUTE_CHANGE'), longStops: count('LONG_STOP'), locationOff: count('LOCATION_OFF'),
        late: count('LATE'), notStarted: count('NOT_STARTED'), notParked: count('NOT_PARKED'),
      },
      stops,
    };
  });
  res.json({ day, direction, timeZone: process.env.APP_TIME_ZONE || 'Asia/Kolkata', settings: await ops.getSettings(), buses: out });
}

// ---------------- Trip logs ----------------

/** GET /ops/logs?date=YYYY-MM-DD&busId=&type= */
async function logs(req, res) {
  const { date, busId, type } = req.valid.query;
  const day = date || ops.dayIn();
  const from = ops.zonedDateTime(day, '00:00');
  const to = new Date(from.getTime() + 24 * 3600 * 1000);
  const params = [from, to];
  const where = ['e.started_at >= $1', 'e.started_at < $2'];
  if (busId) { params.push(busId); where.push(`e.bus_id = $${params.length}`); }
  if (type) { params.push(type); where.push(`e.type = $${params.length}`); }
  const { rows } = await db.query(
    `SELECT e.id, e.trip_id, e.bus_id, e.type, e.direction, e.started_at, e.ended_at, e.latitude, e.longitude,
            e.end_latitude, e.end_longitude, e.message, e.alerted, e.created_at,
            e.details - 'path' AS details, jsonb_array_length(COALESCE(e.details->'path', '[]'::jsonb)) AS path_points,
            b.bus_number, r.route_name, u.name AS driver_name
       FROM trip_events e
       JOIN buses b ON b.id = e.bus_id
       LEFT JOIN trips t ON t.id = e.trip_id
       LEFT JOIN routes r ON r.id = COALESCE(t.route_id, b.route_id)
       LEFT JOIN drivers d ON d.id = COALESCE(t.driver_id, b.driver_id)
       LEFT JOIN users u ON u.id = d.user_id
      WHERE ${where.join(' AND ')}
      ORDER BY e.started_at DESC LIMIT 500`,
    params);
  res.json({ day, logs: rows });
}

/** GET /ops/logs/:id : one entry with the planned route (and the road taken, for a route change). */
async function logDetail(req, res) {
  const { rows } = await db.query(
    `SELECT e.*, b.bus_number, COALESCE(t.route_id, b.route_id) AS route_id
       FROM trip_events e JOIN buses b ON b.id = e.bus_id LEFT JOIN trips t ON t.id = e.trip_id
      WHERE e.id = $1`, [req.valid.params.id]);
  const event = rows[0];
  if (!event) throw AppError.notFound('Log entry');
  const route = event.route_id ? await routeModel.findById(event.route_id) : null;
  res.json({
    event,
    route: route && {
      id: route.id, name: route.route_name, path: route.path,
      stops: route.stops.map((s) => ({ id: s.id, name: s.stop_name, latitude: s.latitude, longitude: s.longitude, order: s.stop_order })),
    },
  });
}

// ---------------- Parking area (admin) ----------------

/** PUT /buses/:id/parking { name, latitude, longitude, radiusM } or { clear: true } */
async function setParking(req, res) {
  const id = req.valid.params.id;
  const b = req.valid.body;
  if (b.clear) {
    await db.query(`UPDATE buses SET parking_name = NULL, parking_latitude = NULL, parking_longitude = NULL, parking_state = NULL WHERE id = $1`, [id]);
  } else {
    const { rowCount } = await db.query(
      `UPDATE buses SET parking_name = $2, parking_latitude = $3, parking_longitude = $4, parking_radius_m = COALESCE($5, parking_radius_m) WHERE id = $1`,
      [id, b.name || null, b.latitude, b.longitude, b.radiusM ?? null]);
    if (!rowCount) throw AppError.notFound('Bus');
  }
  for (const st of tripState.all()) if (String(st.trip.bus_id) === String(id)) st.extrasAt = 0;
  res.json({ bus: await busModel.findById(id) });
}

// ---------------- Team (admin + transport accounts) ----------------
const TEAM_COLS = 'id, name, email, phone, role, is_active, created_at';

async function teamList(_req, res) {
  const { rows } = await db.query(`SELECT ${TEAM_COLS} FROM users WHERE role IN ('ADMIN','TRANSPORT') ORDER BY role, name`);
  res.json({ team: rows });
}

async function teamCreate(req, res) {
  const { name, email, phone, password, role } = req.valid.body;
  const { rows: dup } = await db.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [email]);
  if (dup.length) throw AppError.conflict('An account with this email already exists.');
  const user = await userModel.create({ name, email, phone, role, password_hash: await bcrypt.hash(password, 12) });
  fbAuth.syncAfterAdminSave(user.id, password);
  res.status(201).json({ member: user });
}

async function teamUpdate(req, res) {
  const id = req.valid.params.id;
  const { name, phone, password, is_active: isActive, role } = req.valid.body;
  const { rows } = await db.query(`SELECT ${TEAM_COLS} FROM users WHERE id = $1 AND role IN ('ADMIN','TRANSPORT')`, [id]);
  if (!rows[0]) throw AppError.notFound('Team member');
  if (String(id) === String(req.user.id) && (isActive === false || (role && role !== 'ADMIN'))) {
    throw AppError.badRequest('You cannot disable or demote your own account.');
  }
  await userModel.update(id, {
    name, phone, is_active: isActive,
    password_hash: password ? await bcrypt.hash(password, 12) : undefined,
  });
  if (role) await db.query('UPDATE users SET role = $2 WHERE id = $1', [id, role]);
  fbAuth.syncAfterAdminSave(id, password);
  const { rows: out } = await db.query(`SELECT ${TEAM_COLS} FROM users WHERE id = $1`, [id]);
  res.json({ member: out[0] });
}

// ---------------- Route sheet import ----------------

/**
 * POST /routes/:id/stops/bulk { stops: [{ stop_name, latitude, longitude, estimated_time? }], removeMissing? }
 * Stops keep their id when the name matches (students stay assigned); the list order becomes the stop order.
 */
async function bulkStops(req, res) {
  const routeId = req.valid.params.id;
  const { stops, removeMissing } = req.valid.body;
  const route = await routeModel.findById(routeId);
  if (!route) throw AppError.notFound('Route');
  const result = await db.withTransaction(async (client) => {
    const { rows: existing } = await client.query('SELECT id, stop_name FROM stops WHERE route_id = $1', [routeId]);
    const byName = new Map(existing.map((s) => [s.stop_name.trim().toLowerCase(), s]));
    const keep = new Set();
    let created = 0;
    let updated = 0;
    // Move current orders out of the way first (stop_order is not unique, but keeps things tidy).
    await client.query('UPDATE stops SET stop_order = stop_order + 10000 WHERE route_id = $1', [routeId]);
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      const match = byName.get(s.stop_name.trim().toLowerCase());
      if (match && !keep.has(String(match.id))) {
        await client.query(
          `UPDATE stops SET stop_name = $2, latitude = $3, longitude = $4, stop_order = $5, estimated_time = $6,
                  geofence_radius = COALESCE($7, geofence_radius) WHERE id = $1`,
          [match.id, s.stop_name.trim(), s.latitude, s.longitude, i + 1, s.estimated_time || null, s.geofence_radius ?? null]);
        keep.add(String(match.id));
        updated += 1;
      } else {
        const { rows } = await client.query(
          `INSERT INTO stops (route_id, stop_name, latitude, longitude, stop_order, geofence_radius, estimated_time)
           VALUES ($1,$2,$3,$4,$5,COALESCE($6,100),$7) RETURNING id`,
          [routeId, s.stop_name.trim(), s.latitude, s.longitude, i + 1, s.geofence_radius ?? null, s.estimated_time || null]);
        keep.add(String(rows[0].id));
        created += 1;
      }
    }
    let removed = 0;
    const leftovers = existing.filter((s) => !keep.has(String(s.id)));
    if (removeMissing) {
      for (const s of leftovers) { await client.query('DELETE FROM stops WHERE id = $1', [s.id]); removed += 1; }
    } else {
      // Keep them after the imported ones, in their old order.
      await client.query(
        `UPDATE stops SET stop_order = $2 + sub.rn FROM (
           SELECT id, row_number() OVER (ORDER BY stop_order) AS rn FROM stops WHERE route_id = $1 AND stop_order > 10000
         ) sub WHERE stops.id = sub.id`, [routeId, stops.length]);
    }
    // The road line no longer matches the stops; the admin regenerates it.
    await client.query('UPDATE routes SET path = NULL WHERE id = $1', [routeId]);
    return { created, updated, removed, keptOld: removeMissing ? 0 : leftovers.length };
  });
  geometryCache.invalidate(routeId);
  res.json({ ...result, route: await routeModel.findById(routeId) });
}

// ---------------- Settings ----------------
async function getSettings(_req, res) { res.json(await ops.getSettings()); }
async function saveSettings(req, res) {
  const saved = await ops.saveSettings(req.valid.body);
  for (const st of tripState.all()) st.extrasAt = 0;
  res.json(saved);
}

module.exports = {
  signal, parkingLocation, parkingStop,
  today, logs, logDetail, setParking,
  teamList, teamCreate, teamUpdate,
  bulkStops, getSettings, saveSettings,
};
