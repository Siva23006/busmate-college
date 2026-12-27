// In-memory state for each ACTIVE trip (rebuilt from the DB after a server restart).
const db = require('../config/db');
const tripModel = require('../models/tripModel');
const driverModel = require('../models/driverModel');

// Passengers watching the bus change often (they set and end alerts), so reload every minute.
const WATCHERS_REFRESH_MS = 60 * 1000;
const states = new Map();

async function load(tripId) {
  const key = String(tripId);
  if (states.has(key)) return states.get(key);
  const trip = await tripModel.findById(tripId);
  if (!trip || trip.status !== 'ACTIVE') return null;
  const driver = trip.driver_id ? await driverModel.findById(trip.driver_id) : null;
  const crewUserIds = await loadCrew(tripId);
  const { rows: events } = await db.query('SELECT * FROM trip_stop_events WHERE trip_id = $1', [tripId]);
  const state = {
    trip,
    driverUserId: driver ? String(driver.user_id) : null,
    // Everyone on duty on this trip (driver and conductor) may send its location and tickets.
    crewUserIds,
    // Latest point time per source: CREW phone, POS (ticket machine), PASSENGER phones.
    lastSourceAt: {},
    lastAlong: -Infinity,
    lastTimestamp: 0,
    lastReliable: null,
    insideStopId: events.find((e) => e.arrived_at && !e.departed_at)?.stop_id?.toString() || null,
    visitedStopIds: new Set(events.filter((e) => e.arrived_at).map((e) => String(e.stop_id))),
    notified: new Set(events.flatMap((e) => [
      e.near_1km_notified_at ? `near:${e.stop_id}` : null,
      e.approaching_notified_at ? `approach:${e.stop_id}` : null,
    ].filter(Boolean))),
    students: [],
    studentsLoadedAt: 0,
    offline: false,
    // Where the driver started (first reliable GPS fix), kept after a server restart.
    start: trip.start_latitude != null ? { latitude: trip.start_latitude, longitude: trip.start_longitude } : null,
  };
  states.set(key, state);
  return state;
}

async function loadCrew(tripId) {
  const { rows } = await db.query(
    `SELECT d.user_id FROM trip_crew tc JOIN drivers d ON d.id = tc.crew_id
      WHERE tc.trip_id = $1 AND tc.left_at IS NULL`, [tripId]);
  return new Set(rows.map((r) => String(r.user_id)));
}

/** A crew member joined or left: reload who may send for this trip. */
async function refreshCrew(tripId) {
  const st = states.get(String(tripId));
  if (st) st.crewUserIds = await loadCrew(tripId);
}

/** Passengers watching this bus (notification recipients). Named "students" for older callers. */
async function students(state) {
  if (Date.now() - state.studentsLoadedAt > WATCHERS_REFRESH_MS) {
    // eslint-disable-next-line global-require
    state.students = await require('./passengerService').watchersForBus(state.trip.bus_id);
    state.studentsLoadedAt = Date.now();
  }
  return state.students;
}

/** Route-level stop alarms for this trip, reloaded every 30 s (or at once when one is added). */
async function alarms(state) {
  if (!state.alarmsLoadedAt || Date.now() - state.alarmsLoadedAt > 30 * 1000) {
    state.alarmsLoadedAt = Date.now();
    // eslint-disable-next-line global-require
    state.alarms = await require('./stopAlarmService').forTrip(state.trip);
  }
  return state.alarms;
}

function drop(tripId) { states.delete(String(tripId)); }
function all() { return [...states.values()]; }

module.exports = { load, students, watchers: students, alarms, refreshCrew, drop, all };
