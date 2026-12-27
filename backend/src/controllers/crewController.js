// Crew app (drivers and conductors): duty, tracking batches, tickets (the app acts as the
// ticket POS machine), crowd correction, driving events (sudden braking / acceleration).
const db = require('../config/db');
const AppError = require('../utils/AppError');
const busModel = require('../models/busModel');
const routeModel = require('../models/routeModel');
const tripModel = require('../models/tripModel');
const crewService = require('../services/crewService');
const crowdService = require('../services/crowdService');
const trackingService = require('../services/trackingService');
const tripState = require('../services/tripState');
const alertService = require('../services/alertService');
const settingsService = require('../services/settingsService');
const realtime = require('../services/realtime');
const ops = require('../services/opsService');

/** GET /crew/home : profile, current duty (with route) and the bus list to choose from. */
async function home(req, res) {
  const crew = await crewService.crewForUser(req.user);
  const duty = await crewService.currentDuty(crew.id);
  const buses = (await busModel.list()).filter((b) => !b.is_demo || process.env.ALLOW_SIMULATION === 'true');
  let dutyBus = null;
  if (duty) {
    const bus = await busModel.findById(duty.bus_id);
    dutyBus = {
      ...bus,
      speed_limit_effective: await settingsService.speedLimitFor(bus.speed_limit_kmh),
      route: duty.route_id ? await routeModel.findById(duty.route_id) : null,
    };
  }
  res.json({
    crew: { id: crew.id, name: crew.name, staffId: crew.employee_id, crewRole: crew.crew_role || 'DRIVER', depot: crew.depot, phone: crew.phone },
    duty: duty && { trip: duty, bus: dutyBus, crowd: await crowdService.current(duty.id) },
    buses: buses.map((b) => ({
      id: b.id, bus_number: b.bus_number, registration_number: b.registration_number, bus_type: b.bus_type,
      seats: b.seats, capacity: b.capacity, status: b.status, route_id: b.route_id, route_name: b.route_name,
      route_number: b.route_number, active_trip_id: b.active_trip_id, depot: b.depot,
      parking_name: b.parking_name, parking_latitude: b.parking_latitude, parking_longitude: b.parking_longitude,
      parking_radius_m: b.parking_radius_m, parking_state: b.parking_state,
    })),
    routes: (await routeModel.list()).filter((r) => r.active).map((r) => ({
      id: r.id, route_name: r.route_name, route_number: r.route_number, start_location: r.start_location, destination: r.destination,
    })),
  });
}

/** POST /crew/duty/start { busNumber | busId, direction, routeId? } */
async function startDuty(req, res) {
  const { photo, faceCheck, ...duty } = req.valid.body;
  const result = await crewService.startDuty(req.user, duty);
  if (photo) {
    const crew = await crewService.crewForUser(req.user);
    const buf = Buffer.from(photo, 'base64');
    await db.query('INSERT INTO duty_photos (trip_id, crew_id, bytes, photo, face_check) VALUES ($1,$2,$3,$4,$5)',
      [result.trip.id, crew.id, buf.length, buf, faceCheck || 'NOT_CHECKED']);
  }
  const bus = await busModel.findById(result.trip.bus_id);
  res.status(result.resumed || result.joined ? 200 : 201).json({
    ...result,
    bus: { ...bus, speed_limit_effective: await settingsService.speedLimitFor(bus.speed_limit_kmh) },
    route: result.trip.route_id ? await routeModel.findById(result.trip.route_id) : null,
    crowd: await crowdService.current(result.trip.id),
  });
}

/** POST /crew/duty/end { tripId } : parking = { required, ... } when the bus must go to the depot. */
async function endDuty(req, res) {
  res.json(await crewService.endDuty(req.user, req.valid.body.tripId));
}

async function onDuty(req, tripId, busId) {
  const crew = await crewService.crewForUser(req.user);
  const trip = await tripModel.findById(tripId);
  if (!trip || trip.status !== 'ACTIVE') throw AppError.badRequest('No active trip. Start duty first.');
  if (busId && String(trip.bus_id) !== String(busId)) throw AppError.badRequest('Bus does not match this trip.');
  if (!(await crewService.isOnTrip(crew.id, trip.id))) throw AppError.forbidden('You are not on duty on this trip.');
  return { crew, trip };
}

/** POST /tracking/batch { busId, tripId, points: [...] } : points saved while the network was down. */
async function locationBatch(req, res) {
  const { busId, tripId, points, source } = req.valid.body;
  res.json(await trackingService.processBatch(req.user, { busId, tripId, points }, { source: source || 'CREW' }));
}

/**
 * POST /crew/tickets { tripId, tickets: [{ clientId, fromStopId, toStopId, passengers, type, fare?, issuedAt?, latitude?, longitude? }] }
 * Works for one ticket or a backlog sent after the network came back. The ticket machine's
 * position is also used as a backup bus location (source POS).
 */
async function issueTickets(req, res) {
  const { tripId, tickets } = req.valid.body;
  const { crew, trip } = await onDuty(req, tripId);
  const state = await tripState.load(trip.id);
  const passed = state && state.crowdPassed ? state.crowdPassed : new Set();
  const stored = await crowdService.issue({ trip, crewId: crew.id, tickets, passedStopIds: passed });
  const crowd = await crowdService.publish(trip.id, state);
  // Newest ticket with a position: backup location if the crew phone's tracking is silent.
  const located = tickets.filter((t) => t.latitude != null && t.longitude != null)
    .sort((a, b) => new Date(b.issuedAt || 0) - new Date(a.issuedAt || 0))[0];
  if (located) {
    trackingService.processLocation(req.user, {
      busId: trip.bus_id, tripId: trip.id, latitude: located.latitude, longitude: located.longitude,
      accuracy: located.accuracy ?? 30, timestamp: located.issuedAt ? Date.parse(located.issuedAt) : Date.now(),
    }, { source: 'POS' }).catch(() => {});
  }
  res.status(201).json({ stored, received: tickets.length, crowd });
}

/** POST /crew/crowd { tripId, delta } : + pass holders / people without ticket, - when they get down. */
async function adjustCrowd(req, res) {
  const { tripId, delta } = req.valid.body;
  const { trip } = await onDuty(req, tripId);
  await crowdService.adjust(trip.id, delta);
  res.json({ crowd: await crowdService.publish(trip.id, await tripState.load(trip.id)) });
}

/** POST /crew/crowd-level { tripId, percent } : "the bus is N % full" (driver or conductor). */
async function crowdLevel(req, res) {
  const { tripId, percent } = req.valid.body;
  const { trip } = await onDuty(req, tripId);
  await crowdService.setPercent(trip.id, percent);
  res.json({ crowd: await crowdService.publish(trip.id, await tripState.load(trip.id)) });
}

/** GET /crew/trip/:id/tickets : this trip's tickets (newest first) and the crowd count. */
async function tripTickets(req, res) {
  const { trip } = await onDuty(req, req.valid.params.id);
  const { rows } = await db.query(
    `SELECT k.id, k.client_id, k.from_stop_id, k.to_stop_id, k.passengers, k.ticket_type, k.fare, k.issued_at, k.alighted,
            fs.stop_name AS from_stop_name, ts.stop_name AS to_stop_name
       FROM tickets k LEFT JOIN stops fs ON fs.id = k.from_stop_id LEFT JOIN stops ts ON ts.id = k.to_stop_id
      WHERE k.trip_id = $1 ORDER BY k.issued_at DESC LIMIT 200`, [trip.id]);
  res.json({ tickets: rows, crowd: await crowdService.current(trip.id) });
}

/**
 * POST /crew/driving-events { tripId, events: [{ type: HARSH_BRAKE | HARSH_ACCEL, value, speedKmh, latitude, longitude, at }] }
 * Detected on the phone from its motion sensor; recorded for the driver behaviour report.
 */
async function drivingEvents(req, res) {
  const { tripId, events } = req.valid.body;
  const { crew, trip } = await onDuty(req, tripId);
  for (const e of events) {
    await db.query(
      `INSERT INTO driving_events (trip_id, bus_id, crew_id, type, value, speed_kmh, latitude, longitude, at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9, now()))`,
      [trip.id, trip.bus_id, trip.driver_id || crew.id, e.type, e.value ?? null, e.speedKmh ?? null,
        e.latitude ?? null, e.longitude ?? null, e.at ? new Date(e.at) : null]);
  }
  if (events.length && !trip.is_simulation) {
    const last = events[events.length - 1];
    const what = last.type === 'HARSH_BRAKE' ? 'sudden braking' : 'sudden acceleration';
    // Throttled per bus (5 min) so a bumpy road does not flood the depot.
    const alert = await alertService.raise({
      busId: trip.bus_id, tripId: trip.id, type: 'HARSH_DRIVING', severity: 'WARNING',
      latitude: last.latitude ?? null, longitude: last.longitude ?? null,
      message: `${trip.bus_number}: ${what} detected${last.speedKmh ? ` at ${Math.round(last.speedKmh)} km/h` : ''}.`,
    });
    if (alert) realtime.toBusAndAdmins(trip.bus_id, 'bus:driving', { busId: Number(trip.bus_id), type: last.type, at: new Date().toISOString() });
  }
  res.status(201).json({ stored: events.length });
}

/** GET /crew/trips : this crew member's last 20 duties. */
async function myTrips(req, res) {
  const crew = await crewService.crewForUser(req.user);
  const { rows } = await db.query(
    `SELECT t.id, t.bus_id, b.bus_number, t.route_id, r.route_name, r.route_number, t.direction, t.status,
            t.start_time, t.end_time, t.distance_meters, t.peak_onboard, tc.crew_role,
            (SELECT COALESCE(sum(passengers), 0) FROM tickets k WHERE k.trip_id = t.id)::int AS passengers
       FROM trip_crew tc JOIN trips t ON t.id = tc.trip_id JOIN buses b ON b.id = t.bus_id
       LEFT JOIN routes r ON r.id = t.route_id
      WHERE tc.crew_id = $1 ORDER BY t.start_time DESC LIMIT 20`, [crew.id]);
  res.json({ trips: rows });
}

/** GET /trips/:id/photos (depot): the crew's duty-start face photos for a trip. */
async function tripPhotos(req, res) {
  const { rows } = await db.query(
    `SELECT p.id, p.taken_at, p.photo, p.face_check, d.employee_id, d.crew_role, u.name
       FROM duty_photos p JOIN drivers d ON d.id = p.crew_id JOIN users u ON u.id = d.user_id
      WHERE p.trip_id = $1 ORDER BY p.taken_at`, [req.valid.params.id]);
  res.json({
    photos: rows.map((r) => ({
      id: Number(r.id), takenAt: r.taken_at, name: r.name, staffId: r.employee_id, crewRole: r.crew_role, faceCheck: r.face_check || 'NOT_CHECKED',
      dataUrl: `data:image/jpeg;base64,${r.photo.toString('base64')}`,
    })),
  });
}

/**
 * GET /crew/today : "Today's trips for you". The departures planned for this crew member's bus today
 * (the bus the depot gave them, else the last one they worked on), each with its time to reach the
 * last stop and whether it is done, running, next or later, plus what they have done so far.
 */
async function today(req, res) {
  const crew = await crewService.crewForUser(req.user);
  const day = ops.dayIn();
  const { rows: regular } = await db.query(
    'SELECT id FROM buses WHERE driver_id = $1 OR conductor_id = $1 ORDER BY bus_number LIMIT 1', [crew.id]);
  let assigned = true;
  let busId = regular[0] && regular[0].id;
  if (!busId) {
    assigned = false;
    const { rows: last } = await db.query(
      `SELECT t.bus_id FROM trip_crew tc JOIN trips t ON t.id = tc.trip_id
        WHERE tc.crew_id = $1 AND tc.joined_at > now() - interval '14 days' ORDER BY tc.joined_at DESC LIMIT 1`, [crew.id]);
    busId = last[0] && last[0].bus_id;
  }
  const { rows: done } = await db.query(
    `SELECT count(*) FILTER (WHERE t.status = 'COMPLETED')::int AS trips,
            COALESCE(sum(t.distance_meters) FILTER (WHERE t.status = 'COMPLETED'), 0)::float AS meters,
            COALESCE(sum(EXTRACT(EPOCH FROM (COALESCE(tc.left_at, t.end_time, now()) - tc.joined_at))), 0)::int AS seconds
       FROM trip_crew tc JOIN trips t ON t.id = tc.trip_id WHERE tc.crew_id = $1 AND t.trip_date = $2`, [crew.id, day]);
  const summary = { tripsDone: done[0].trips, km: Math.round(done[0].meters / 100) / 10, minutes: Math.round(done[0].seconds / 60) };
  if (!busId) { res.json({ bus: null, assigned: false, trips: [], summary }); return; }

  const bus = await busModel.findById(busId);
  const { rows } = await db.query(
    `SELECT s.id, s.direction, s.departure_time, s.route_id, r.route_number, r.route_name, r.start_location, r.destination,
            (SELECT COALESCE(max(minutes_from_start), 0) FROM stops WHERE route_id = r.id)::int AS total,
            t.id AS trip_id, t.status AS trip_status
       FROM route_schedules s JOIN routes r ON r.id = s.route_id
       LEFT JOIN LATERAL (SELECT id, status FROM trips WHERE schedule_id = s.id AND trip_date = $2 ORDER BY id DESC LIMIT 1) t ON TRUE
      WHERE s.bus_id = $1 AND s.active AND r.active ORDER BY s.departure_time`, [busId, day]);
  const now = Date.now();
  let nextGiven = false;
  const trips = rows.map((s) => {
    const departure = ops.zonedDateTime(day, s.departure_time);
    let status = 'LATER';
    if (s.trip_status === 'ACTIVE') status = 'RUNNING';
    else if (s.trip_status === 'COMPLETED') status = 'DONE';
    else if (departure.getTime() < now - 90 * 60000) status = 'MISSED';
    else if (!nextGiven) { status = 'NEXT'; nextGiven = true; }
    return {
      scheduleId: Number(s.id), routeId: Number(s.route_id), routeNumber: s.route_number, routeName: s.route_name, direction: s.direction,
      from: s.direction === 'DOWN' ? s.destination : s.start_location, to: s.direction === 'DOWN' ? s.start_location : s.destination,
      departure, arrival: new Date(departure.getTime() + s.total * 60000), minutes: s.total, status,
    };
  });
  // Nothing left today: show the first trip of tomorrow.
  const first = !trips.some((t) => t.status === 'NEXT' || t.status === 'RUNNING') ? trips[0] : null;
  const tomorrow = first && { ...first, status: 'LATER', departure: new Date(first.departure.getTime() + 86400000), arrival: new Date(first.arrival.getTime() + 86400000) };
  res.json({
    tomorrow: tomorrow || null,
    bus: { id: Number(bus.id), busNumber: bus.bus_number, routeNumber: bus.route_number, seats: bus.seats, capacity: bus.capacity,
      serviceClass: bus.service_class, isAc: bus.is_ac },
    assigned, trips, summary,
  });
}

module.exports = { today, tripPhotos, home, startDuty, endDuty, locationBatch, issueTickets, adjustCrowd, crowdLevel, tripTickets, drivingEvents, myTrips };
