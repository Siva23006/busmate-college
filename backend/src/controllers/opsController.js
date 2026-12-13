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
const crowdService = require('../services/crowdService');

// ---------------- Driver phone signals ----------------

/** A bus this crew member is on duty on, or ran in the last 6 hours (driving it back to the depot), or 403. */
async function driverBus(user, busId) {
  const crew = await tripService.driverForUser(user);
  const bus = await ops.parkingOf(busId);
  if (!bus) throw AppError.notFound('Bus');
  const { rows } = await db.query(
    `SELECT 1 FROM trip_crew tc JOIN trips t ON t.id = tc.trip_id
      WHERE t.bus_id = $1 AND tc.crew_id = $2
        AND (t.status = 'ACTIVE' OR t.end_time > now() - interval '6 hours') LIMIT 1`, [busId, crew.id]);
  if (!rows.length) throw AppError.forbidden('You are not on duty on this bus.');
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

/**
 * GET /ops/today?direction=UP|DOWN (optional) : every timetable departure of today vs what actually ran,
 * plus running trips that match no departure. Times at stops = departure + the stop's minutes from start.
 */
async function today(req, res) {
  const only = req.valid.query.direction || null;
  const day = ops.dayIn();
  const dayStart = ops.zonedDateTime(day, '00:00');
  const { rows: schedules } = await db.query(
    `SELECT s.*, r.route_name, r.route_number, r.start_location, r.destination, b.bus_number AS planned_bus_number
       FROM route_schedules s JOIN routes r ON r.id = s.route_id LEFT JOIN buses b ON b.id = s.bus_id
      WHERE s.active AND r.active AND NOT r.is_demo ${only ? 'AND s.direction = $1' : ''}
      ORDER BY s.departure_time`, only ? [only] : []);
  const { rows: trips } = await db.query(
    `SELECT t.id, t.bus_id, t.route_id, t.direction, t.status, t.start_time, t.end_time, t.is_simulation,
            t.schedule_id, t.scheduled_departure, t.peak_onboard, b.bus_number, r.route_name, r.route_number,
            r.start_location, r.destination
       FROM trips t JOIN buses b ON b.id = t.bus_id LEFT JOIN routes r ON r.id = t.route_id
      WHERE (t.start_time >= $1 OR t.status = 'ACTIVE') ${only ? 'AND t.direction = $2' : ''}
      ORDER BY t.start_time`, only ? [dayStart, only] : [dayStart]);
  const tripIds = trips.map((t) => t.id);
  const { rows: arrivals } = tripIds.length
    ? await db.query('SELECT trip_id, stop_id, arrived_at FROM trip_stop_events WHERE trip_id = ANY($1)', [tripIds])
    : { rows: [] };
  const { rows: crewRows } = tripIds.length
    ? await db.query(
      `SELECT tc.trip_id, tc.crew_role, u.name, d.phone FROM trip_crew tc JOIN drivers d ON d.id = tc.crew_id
         JOIN users u ON u.id = d.user_id WHERE tc.trip_id = ANY($1) ORDER BY tc.joined_at`, [tripIds])
    : { rows: [] };
  const { rows: counts } = await db.query(
    `SELECT trip_id, type, count(*)::int AS n FROM trip_events WHERE started_at >= $1 AND trip_id IS NOT NULL GROUP BY trip_id, type`,
    [dayStart]);
  const { rows: live } = await db.query('SELECT bus_id, latitude, longitude, received_at, source FROM live_locations');
  const liveByBus = new Map(live.map((l) => [String(l.bus_id), l]));
  const allStops = await routeModel.listStops();

  const used = new Set();
  const rowFor = async (sc, trip) => {
    if (trip) used.add(String(trip.id));
    const routeId = trip ? trip.route_id : sc.route_id;
    const direction = trip ? trip.direction : sc.direction;
    const departure = sc ? ops.zonedDateTime(day, sc.departure_time) : trip.scheduled_departure ? new Date(trip.scheduled_departure) : null;
    const stopsAll = allStops.filter((x) => String(x.route_id) === String(routeId));
    const total = Math.max(0, ...stopsAll.map((x) => Number(x.minutes_from_start) || 0));
    const active = trip && trip.status === 'ACTIVE';
    const eta = active ? trackingService.getLatestEta(trip.bus_id) : null;
    const etaById = new Map((eta ? eta.stops : []).map((x) => [String(x.stopId), x]));
    const arrivedById = new Map(arrivals.filter((a) => trip && String(a.trip_id) === String(trip.id)).map((a) => [String(a.stop_id), a]));
    const stops = stopsInTravelOrder(stopsAll, direction).map((x) => {
      const m = x.minutes_from_start == null ? null : (direction === 'DOWN' ? total - Number(x.minutes_from_start) : Number(x.minutes_from_start));
      const scheduledAt = departure && m != null ? new Date(departure.getTime() + m * 60000) : null;
      const arrived = arrivedById.get(String(x.id));
      const e = etaById.get(String(x.id));
      const actual = arrived && arrived.arrived_at ? new Date(arrived.arrived_at) : null;
      const expectedAt = !actual && e && !e.passed && e.expectedAt ? new Date(e.expectedAt) : null;
      const ref = actual || expectedAt;
      return {
        id: Number(x.id), name: x.stop_name, order: x.travel_order, scheduledAt, arrivedAt: actual, expectedAt,
        passed: !!actual || !!(e && e.passed),
        lateMinutes: scheduledAt && ref ? Math.round((ref - scheduledAt) / 60000) : null,
      };
    });
    const late = active ? ops.getLateNow(trip.bus_id) : null;
    const lastArrived = [...stops].reverse().find((x) => x.arrivedAt && x.lateMinutes != null);
    const c = trip ? counts.filter((x) => String(x.trip_id) === String(trip.id)) : [];
    const count = (t) => (c.find((x) => x.type === t) || { n: 0 }).n;
    const busId = trip ? trip.bus_id : sc.bus_id;
    const l = busId ? liveByBus.get(String(busId)) : null;
    const crowd = active ? await crowdService.current(trip.id) : null;
    return {
      key: sc ? `s${sc.id}` : `t${trip.id}`,
      scheduleId: sc ? Number(sc.id) : null,
      routeId: routeId ? Number(routeId) : null,
      routeNumber: (trip || sc).route_number,
      routeName: (trip || sc).route_name,
      from: direction === 'DOWN' ? (trip || sc).destination : (trip || sc).start_location,
      to: direction === 'DOWN' ? (trip || sc).start_location : (trip || sc).destination,
      direction,
      departure,
      busId: busId ? Number(busId) : null,
      busNumber: trip ? trip.bus_number : sc.planned_bus_number || null,
      trip: trip && { id: Number(trip.id), status: trip.status, startTime: trip.start_time, endTime: trip.end_time, isSimulation: trip.is_simulation },
      crew: trip ? crewRows.filter((x) => String(x.trip_id) === String(trip.id)).map((x) => ({ name: x.name, role: x.crew_role, phone: x.phone })) : [],
      startLateMinutes: trip && departure ? Math.round((new Date(trip.start_time) - departure) / 60000) : null,
      lateMinutes: late ? late.lateMinutes : lastArrived ? lastArrived.lateMinutes : null,
      lateStopName: late ? late.stopName : lastArrived ? lastArrived.name : null,
      lastLocation: l ? { latitude: l.latitude, longitude: l.longitude, time: l.received_at, source: l.source } : null,
      crowd: crowd ? { onboard: crowd.onboard, level: crowd.level, seats: crowd.seats } : trip ? { onboard: null, level: null, peak: trip.peak_onboard } : null,
      counts: {
        routeChanges: count('ROUTE_CHANGE'), longStops: count('LONG_STOP'), locationOff: count('LOCATION_OFF'), late: count('LATE'),
      },
      stops,
    };
  };

  const rows = [];
  for (const sc of schedules) {
    const at = ops.zonedDateTime(day, sc.departure_time).getTime();
    // The trip that ran this departure: linked to it, else the planned bus (or any bus on the route) near the time.
    const trip = trips.find((t) => !used.has(String(t.id)) && String(t.schedule_id) === String(sc.id))
      || trips.find((t) => !used.has(String(t.id)) && !t.schedule_id && String(t.route_id) === String(sc.route_id)
        && t.direction === sc.direction && (!sc.bus_id || String(t.bus_id) === String(sc.bus_id))
        && Math.abs(new Date(t.start_time).getTime() - at) <= 90 * 60000);
    rows.push(await rowFor(sc, trip || null));
  }
  for (const t of trips) if (!used.has(String(t.id))) rows.push(await rowFor(null, t)); // ran without a timetable slot
  rows.sort((a, b) => (a.departure ? new Date(a.departure).getTime() : new Date(a.trip.startTime).getTime())
    - (b.departure ? new Date(b.departure).getTime() : new Date(b.trip.startTime).getTime()));
  res.json({ day, direction: only, timeZone: process.env.APP_TIME_ZONE || 'Asia/Kolkata', settings: await ops.getSettings(), departures: rows });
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
       LEFT JOIN buses b ON b.id = e.bus_id
       LEFT JOIN trips t ON t.id = e.trip_id
       LEFT JOIN routes r ON r.id = COALESCE(t.route_id, b.route_id, (e.details->>'routeId')::bigint)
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
    `SELECT e.*, b.bus_number, COALESCE(t.route_id, b.route_id, (e.details->>'routeId')::bigint) AS route_id
       FROM trip_events e LEFT JOIN buses b ON b.id = e.bus_id LEFT JOIN trips t ON t.id = e.trip_id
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
    token_version_bump: password ? true : undefined,
  });
  if (role) await db.query('UPDATE users SET role = $2 WHERE id = $1', [id, role]);
  fbAuth.syncAfterAdminSave(id, password);
  const { rows: out } = await db.query(`SELECT ${TEAM_COLS} FROM users WHERE id = $1`, [id]);
  res.json({ member: out[0] });
}

// ---------------- Route sheet import ----------------

/**
 * POST /routes/:id/stops/bulk { stops: [{ stop_name, latitude, longitude, minutes_from_start? | estimated_time? }], removeMissing? }
 * A route sheet gives either minutes from the start, or clock times of one run (turned into minutes from the first stop).
 * Stops keep their id when the name matches (students stay assigned); the list order becomes the stop order.
 */
async function bulkStops(req, res) {
  const routeId = req.valid.params.id;
  const { stops, removeMissing } = req.valid.body;
  const route = await routeModel.findById(routeId);
  if (!route) throw AppError.notFound('Route');
  const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const firstTimed = stops.find((x) => x.estimated_time);
  let prev = null;
  for (const x of stops) {
    if (x.minutes_from_start == null && x.estimated_time && firstTimed) {
      let m = toMin(x.estimated_time) - toMin(firstTimed.estimated_time);
      while (prev != null && m < prev) m += 1440; // a long-distance run past midnight
      x.minutes_from_start = Math.max(0, m);
    }
    if (x.minutes_from_start != null) prev = x.minutes_from_start;
  }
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
                  geofence_radius = COALESCE($7, geofence_radius), minutes_from_start = $8 WHERE id = $1`,
          [match.id, s.stop_name.trim(), s.latitude, s.longitude, i + 1, s.estimated_time || null, s.geofence_radius ?? null, s.minutes_from_start ?? null]);
        keep.add(String(match.id));
        updated += 1;
      } else {
        const { rows } = await client.query(
          `INSERT INTO stops (route_id, stop_name, latitude, longitude, stop_order, geofence_radius, estimated_time, minutes_from_start)
           VALUES ($1,$2,$3,$4,$5,COALESCE($6,100),$7,$8) RETURNING id`,
          [routeId, s.stop_name.trim(), s.latitude, s.longitude, i + 1, s.geofence_radius ?? null, s.estimated_time || null, s.minutes_from_start ?? null]);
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
