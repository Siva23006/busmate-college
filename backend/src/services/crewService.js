// Crew duty: a driver or conductor starts duty on a bus by its number. The first crew member
// starts the trip; a second one (usually the conductor) joins the same running trip, so both
// phones can send the location and the conductor can issue tickets.
const db = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const driverModel = require('../models/driverModel');
const tripModel = require('../models/tripModel');
const busModel = require('../models/busModel');
const realtime = require('./realtime');
const tripState = require('./tripState');
const opsService = require('./opsService');
const notificationService = require('./notificationService');
const passengerService = require('./passengerService');

async function crewForUser(user) {
  const crew = await driverModel.findByUserId(user.id);
  if (!crew) throw AppError.forbidden('This account is not linked to a crew (staff) profile.');
  if (crew.status !== 'ACTIVE' || !crew.is_active) throw AppError.forbidden('Your staff account is disabled. Contact the depot.');
  return crew;
}

/** The crew member's current duty (trip they are on and have not left), or null. */
async function currentDuty(crewId) {
  const { rows } = await db.query(
    `SELECT tc.trip_id FROM trip_crew tc JOIN trips t ON t.id = tc.trip_id
      WHERE tc.crew_id = $1 AND tc.left_at IS NULL AND t.status = 'ACTIVE'
      ORDER BY tc.joined_at DESC LIMIT 1`, [crewId]);
  return rows[0] ? tripModel.findById(rows[0].trip_id) : null;
}

async function isOnTrip(crewId, tripId) {
  const { rows } = await db.query(
    'SELECT 1 FROM trip_crew WHERE trip_id = $1 AND crew_id = $2 AND left_at IS NULL', [tripId, crewId]);
  return rows.length > 0;
}

async function findBus({ busId, busNumber }) {
  if (busId) return busModel.findById(busId);
  // "TN 33 N 1234", "tn33n1234" and "TN-33-N-1234" are the same bus.
  const norm = String(busNumber || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const { rows } = await db.query(
    `SELECT id FROM buses WHERE upper(regexp_replace(bus_number, '[^A-Za-z0-9]', '', 'g')) = $1
        OR upper(regexp_replace(COALESCE(registration_number, ''), '[^A-Za-z0-9]', '', 'g')) = $1
      LIMIT 1`, [norm]);
  return rows[0] ? busModel.findById(rows[0].id) : null;
}

/** Nearest timetable departure (within 90 min) for this route and direction, as a date-time today. */
async function matchSchedule(routeId, direction, busId) {
  const { rows } = await db.query(
    `SELECT id, departure_time, bus_id, service_class, is_ac FROM route_schedules
      WHERE route_id = $1 AND direction = $2 AND active`, [routeId, direction]);
  if (!rows.length) return null;
  const day = opsService.dayIn();
  const now = Date.now();
  let best = null;
  for (const r of rows) {
    // Yesterday / today / tomorrow, so a departure near midnight still matches.
    for (const offset of [-1, 0, 1]) {
      const at = new Date(opsService.zonedDateTime(day, r.departure_time).getTime() + offset * 86400000);
      const diff = Math.abs(at.getTime() - now);
      const prefer = r.bus_id && String(r.bus_id) === String(busId) ? 0 : 1; // this bus's own departure first
      if (diff <= 90 * 60000 && (!best || prefer < best.prefer || (prefer === best.prefer && diff < best.diff))) {
        best = { id: r.id, at, diff, prefer, busId: r.bus_id, serviceClass: r.service_class, isAc: r.is_ac };
      }
    }
  }
  // The departure's bus type only describes this bus if the departure is this bus's (or has no bus).
  const own = best && (!best.busId || String(best.busId) === String(busId));
  return best && {
    scheduleId: best.id, scheduledDeparture: best.at,
    serviceClass: own ? best.serviceClass : null, isAc: own ? best.isAc : null,
  };
}

/**
 * Start duty on a bus. Joins the running trip if the bus already has one; otherwise starts a trip.
 * direction: UP (start terminus -> end terminus, stops in stored order) or DOWN (reverse).
 */
async function startDuty(user, options) {
  try {
    return await startDutyOnce(user, options);
  } catch (err) {
    // Double tap, or driver and conductor starting in the same second: the other request created the
    // trip first. Run again: it now resumes or joins that trip.
    if (err.code !== '23505') throw err;
    return startDutyOnce(user, options);
  }
}

async function startDutyOnce(user, { busId, busNumber, routeId, direction = 'UP', simulation = false, serviceClass, isAc }) {
  if (simulation && !env.allowSimulation) throw AppError.forbidden('Simulation mode is disabled on this server.');
  const crew = await crewForUser(user);
  const bus = await findBus({ busId, busNumber });
  if (!bus) throw AppError.notFound('Bus');
  if (bus.status === 'MAINTENANCE') throw AppError.badRequest('This bus is marked as under maintenance.');

  // Already on duty somewhere else? Finish that first (same bus = resume).
  const duty = await currentDuty(crew.id);
  if (duty) {
    if (String(duty.bus_id) === String(bus.id)) {
      if (serviceClass || isAc != null) {
        await db.query('UPDATE trips SET service_class = COALESCE($2, service_class), is_ac = COALESCE($3, is_ac) WHERE id = $1',
          [duty.id, serviceClass || null, isAc ?? null]);
      }
      return { trip: duty, resumed: true, joined: false };
    }
    throw AppError.conflict(`You are still on duty on ${duty.bus_number}. End that duty first.`);
  }

  const running = await tripModel.findActiveByBus(bus.id);
  if (running) {
    await db.query(
      `INSERT INTO trip_crew (trip_id, crew_id, crew_role) VALUES ($1, $2, $3)
       ON CONFLICT (trip_id, crew_id) DO UPDATE SET left_at = NULL, joined_at = now()`,
      [running.id, crew.id, crew.crew_role || 'DRIVER']);
    tripState.refreshCrew(running.id);
    realtime.toAdmins('trip:crew', { tripId: Number(running.id), busId: Number(bus.id), crewName: crew.name, crewRole: crew.crew_role, joined: true });
    return { trip: await tripModel.findById(running.id), resumed: false, joined: true };
  }

  const route = routeId || bus.route_id;
  if (!route) throw AppError.badRequest('Choose the route for this trip (the bus has no default route).');
  const schedule = await matchSchedule(route, direction, bus.id);
  const tripId = await db.withTransaction(async (client) => {
    const id = await tripModel.createActive({ busId: bus.id, driverId: crew.id, routeId: route, isSimulation: !!simulation, direction }, client);
    await client.query(
      `UPDATE trips SET schedule_id = $2, scheduled_departure = $3, service_class = $4, is_ac = $5,
              trip_date = COALESCE($6::date, trip_date) WHERE id = $1`,
      [id, schedule ? schedule.scheduleId : null, schedule ? schedule.scheduledDeparture : null,
        // What the driver picked; else what the timetable says runs; else the bus's own type.
        serviceClass || (schedule && schedule.serviceClass) || bus.service_class || 'ORDINARY',
        isAc ?? (schedule && schedule.isAc) ?? bus.is_ac ?? false,
        schedule ? opsService.dayIn(schedule.scheduledDeparture) : null]); // an 11:50 PM bus that leaves at 12:05 stays on its own day
    await client.query('INSERT INTO trip_crew (trip_id, crew_id, crew_role) VALUES ($1, $2, $3)', [id, crew.id, crew.crew_role || 'DRIVER']);
    await client.query(`UPDATE buses SET status = 'ACTIVE' WHERE id = $1`, [bus.id]);
    return id;
  });
  const trip = await tripModel.findById(tripId);
  await opsService.onTripStarted(trip);

  const event = { tripId, busId: Number(bus.id), busNumber: bus.bus_number, routeId: Number(route), startTime: trip.start_time, isSimulation: !!simulation, direction };
  realtime.toBusAndAdmins(bus.id, 'trip:started', event);
  realtime.toBusAndAdmins(bus.id, 'bus:status', { busId: Number(bus.id), status: 'ACTIVE', tripId, direction, at: new Date().toISOString() });

  {
    // Passengers who are watching this bus (e.g. set an alert before it started).
    // A DEMO / SIMULATION trip only notifies DEMO passengers.
    const all = await passengerService.watchersForBus(bus.id);
    const watchers = simulation ? all.filter((r) => r.is_demo) : all;
    await passengerService.attachTrip(bus.id, tripId);
    const toward = direction === 'DOWN' ? trip.route_start : trip.route_destination;
    notificationService.notify(watchers, {
      title: `${bus.bus_number} started`,
      message: `Your bus has started${toward ? ` towards ${toward}` : ''}. Track it live in BusMate.`,
      type: 'TRIP_STARTED',
      data: { busId: bus.id, tripId, direction },
    }).catch((e) => console.warn('[notify] trip start:', e.message));
  }
  return { trip, resumed: false, joined: false };
}

/**
 * End duty. A driver ending duty ends the trip; a conductor just leaves it, unless nobody
 * else is left on the trip. Returns { trip, ended, parking }.
 */
async function endDuty(user, tripId, { byStaff = false } = {}) {
  const trip = await tripModel.findById(tripId);
  if (!trip) throw AppError.notFound('Trip');
  if (trip.status !== 'ACTIVE') throw AppError.badRequest('This trip is not active.');
  // eslint-disable-next-line global-require
  const tripService = require('./tripService');
  if (byStaff) {
    const done = await tripService.endTrip(user, tripId, { byAdmin: true });
    return { trip: done, ended: true, parking: done.parking || null };
  }
  const crew = await crewForUser(user);
  if (!(await isOnTrip(crew.id, tripId))) throw AppError.forbidden('You are not on duty on this trip.');
  await db.query('UPDATE trip_crew SET left_at = now() WHERE trip_id = $1 AND crew_id = $2 AND left_at IS NULL', [tripId, crew.id]);
  const { rows } = await db.query('SELECT count(*)::int AS n FROM trip_crew WHERE trip_id = $1 AND left_at IS NULL', [tripId]);
  if (crew.crew_role === 'CONDUCTOR' && rows[0].n > 0) {
    tripState.refreshCrew(tripId);
    realtime.toAdmins('trip:crew', { tripId: Number(tripId), busId: Number(trip.bus_id), crewName: crew.name, crewRole: crew.crew_role, joined: false });
    return { trip: await tripModel.findById(tripId), ended: false, parking: null };
  }
  const done = await tripService.endTrip(user, tripId, { byAdmin: true });
  await db.query('UPDATE trip_crew SET left_at = now() WHERE trip_id = $1 AND left_at IS NULL', [tripId]);
  return { trip: done, ended: true, parking: done.parking || null };
}

module.exports = { crewForUser, currentDuty, isOnTrip, findBus, matchSchedule, startDuty, endDuty };
