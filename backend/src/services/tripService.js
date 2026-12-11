const db = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const { haversine } = require('../utils/geo');
const busModel = require('../models/busModel');
const driverModel = require('../models/driverModel');
const tripModel = require('../models/tripModel');
const realtime = require('./realtime');
const notificationService = require('./notificationService');
const tripState = require('./tripState');
const opsService = require('./opsService');

async function driverForUser(user) {
  const driver = await driverModel.findByUserId(user.id);
  if (!driver) throw AppError.forbidden('This account is not linked to a crew (staff) profile.');
  if (driver.status !== 'ACTIVE' || !driver.is_active) throw AppError.forbidden('Your staff account is disabled. Contact the depot.');
  return driver;
}

/** Sum of distances between consecutive reliable points, ignoring impossible GPS jumps. */
function pathDistance(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (!a.is_reliable || !b.is_reliable) continue;
    const d = haversine({ lat: a.latitude, lng: a.longitude }, { lat: b.latitude, lng: b.longitude });
    const dt = (new Date(b.timestamp) - new Date(a.timestamp)) / 1000;
    if (dt > 0 && d / dt > 50) continue; // > 180 km/h: GPS glitch
    total += d;
  }
  return Math.round(total);
}

async function endTrip(user, tripId, { byAdmin = false } = {}) {
  const trip = await tripModel.findById(tripId);
  if (!trip) throw AppError.notFound('Trip');
  if (trip.status !== 'ACTIVE') throw AppError.badRequest('This trip is not active.');
  if (!byAdmin) {
    const crew = await driverForUser(user);
    const { rows } = await db.query('SELECT 1 FROM trip_crew WHERE trip_id = $1 AND crew_id = $2 AND left_at IS NULL', [tripId, crew.id]);
    if (!rows.length) throw AppError.forbidden('You are not on duty on this trip.');
  }
  const distance = pathDistance(await tripModel.path(tripId));
  await db.withTransaction(async (client) => {
    await tripModel.complete(tripId, distance, client);
    await client.query(`UPDATE buses SET status = 'INACTIVE' WHERE id = $1`, [trip.bus_id]);
  });
  tripState.drop(tripId);
  const done = await tripModel.findById(tripId);
  // Close open log entries; if the bus has a parking area and is not in it, the driver app
  // keeps tracking until the bus is parked ("Drive to parking").
  let parking = null;
  if (!done.is_simulation) {
    parking = await opsService.onTripEnded(done).catch((e) => { console.warn('[ops] trip end:', e.message); return null; });
  }
  done.parking = parking;
  // Passengers' alerts for this trip end; family share links stop showing a live bus.
  // eslint-disable-next-line global-require
  await require('./passengerService').onTripEnded(done).catch((e) => console.warn('[passengers] trip end:', e.message));
  await db.query('UPDATE trip_crew SET left_at = now() WHERE trip_id = $1 AND left_at IS NULL', [tripId]);
  const event = {
    tripId: Number(tripId), busId: Number(trip.bus_id), busNumber: trip.bus_number,
    startTime: done.start_time, endTime: done.end_time, durationSeconds: done.duration_seconds,
    distanceMeters: distance, isSimulation: done.is_simulation, direction: done.direction,
  };
  realtime.toBusAndAdmins(trip.bus_id, 'trip:completed', event);
  realtime.toBusAndAdmins(trip.bus_id, 'bus:status', { busId: Number(trip.bus_id), status: 'INACTIVE', tripId: Number(tripId), at: new Date().toISOString() });
  return done;
}

module.exports = { endTrip, pathDistance, driverForUser };
