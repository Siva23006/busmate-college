// Handles every GPS point of a running bus:
// validate sender -> validate trip -> check accuracy -> pick location source -> store latest ->
// store history -> ETA -> geofence -> crowd -> broadcast -> notifications.
//
// Location sources, best first: CREW (driver / conductor phone), POS (ticket machine position,
// sent with tickets), PASSENGER (phones of passengers on board, used only when the crew phone
// and ticket machine have been silent for SOURCE_FRESH_MS).
const db = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const { accuracyLevel } = require('../utils/geo');
const locationModel = require('../models/locationModel');
const tripState = require('./tripState');
const geometryCache = require('./routeGeometryCache');
const { computeEta } = require('./etaEngine');
const { evaluateGeofence } = require('./geofenceEngine');
const realtime = require('./realtime');
const alertService = require('./alertService');
const settingsService = require('./settingsService');
const notificationService = require('./notificationService');
const opsService = require('./opsService');
const crowdService = require('./crowdService');
const passengerService = require('./passengerService');
const stopAlarmService = require('./stopAlarmService');

const SOURCE_RANK = { CREW: 3, POS: 2, PASSENGER: 1 };
const SOURCE_FRESH_MS = 45_000;

const latestEta = new Map(); // busId -> last computed ETA (served by GET /api/buses/:id/eta)

function parseTimestamp(ts) {
  const now = Date.now();
  let t = typeof ts === 'number' ? ts : ts ? Date.parse(ts) : NaN;
  // Phone clocks can be wrong; fall back to server time if it is missing or far off.
  if (!Number.isFinite(t) || t > now + 60_000 || t < now - 2 * 3600_000) t = now;
  return new Date(t);
}

const notifyQuietly = (recipients, msg) =>
  notificationService.notify(recipients, msg).catch((e) => console.warn('[notify]', e.message));

async function markStopEvent(tripId, stopId, column) {
  await db.query(
    `INSERT INTO trip_stop_events (trip_id, stop_id, ${column}) VALUES ($1, $2, now())
     ON CONFLICT (trip_id, stop_id) DO UPDATE SET ${column} = COALESCE(trip_stop_events.${column}, now())`,
    [tripId, stopId],
  );
}

/**
 * @param user     { id, role } from JWT
 * @param payload  validated location payload
 * @param opts     { source: CREW | POS | PASSENGER } (PASSENGER senders are checked by the caller)
 */
async function processLocation(user, payload, { source = 'CREW' } = {}) {
  // 1-2. Validate sender and active trip
  const state = await tripState.load(payload.tripId);
  if (!state) throw AppError.badRequest('No active trip. Start a trip first.');
  const { trip } = state;
  if (String(trip.bus_id) !== String(payload.busId)) throw AppError.badRequest('Bus does not match this trip.');
  if (source !== 'PASSENGER' && !state.crewUserIds.has(String(user.id))) {
    // Crew list may have changed since this trip was loaded (someone joined): check again once.
    await tripState.refreshCrew(trip.id);
    if (!state.crewUserIds.has(String(user.id))) throw AppError.forbidden('You are not on duty on this trip.');
  }

  // 3-4. Coordinates were validated by zod; classify accuracy (passenger phones must be precise)
  const level = accuracyLevel(payload.accuracy, source === 'PASSENGER' ? 40 : env.GPS_POOR_ACCURACY_M);
  const reliable = level !== 'POOR';
  const timestamp = parseTimestamp(payload.timestamp);
  const loc = {
    busId: trip.bus_id, tripId: trip.id,
    latitude: payload.latitude, longitude: payload.longitude,
    accuracy: payload.accuracy ?? null, speed: payload.speed ?? null, heading: payload.heading ?? null,
    timestamp, isSimulation: trip.is_simulation, source,
  };

  // A backup source is only used while every better source is silent.
  const now = Date.now();
  const better = Object.entries(state.lastSourceAt)
    .some(([src, at]) => SOURCE_RANK[src] > SOURCE_RANK[source] && now - at < SOURCE_FRESH_MS);
  if (better) {
    await locationModel.insertHistory(loc, false);
    return { accepted: true, used: false, reason: 'BETTER_SOURCE_ACTIVE' };
  }

  // 6. History (every point, flagged if unreliable). 5 (live) only for reliable, in-order points.
  await locationModel.insertHistory(loc, reliable);
  const outOfOrder = timestamp.getTime() < state.lastTimestamp;
  if (reliable) state.lastSourceAt[source] = now;

  state.gpsOffSignalled = false;
  if (state.offline) {
    state.offline = false;
    await db.query(`UPDATE buses SET status = 'ACTIVE' WHERE id = $1 AND status = 'OFFLINE'`, [trip.bus_id]);
    realtime.toBusAndAdmins(trip.bus_id, 'bus:status', { busId: Number(trip.bus_id), status: 'ACTIVE', reason: 'BACK_ONLINE', at: new Date().toISOString() });
  }

  if (!reliable) {
    // Weak GPS is common (traffic, tunnels) and not an admin alert; clients just show "GPS weak".
    // Preserve the last reliable location; tell clients GPS is weak.
    realtime.toBusAndAdmins(trip.bus_id, 'bus:status', {
      busId: Number(trip.bus_id), status: 'GPS_POOR', accuracy: loc.accuracy,
      lastReliable: state.lastReliable, at: new Date().toISOString(),
    });
    return { accepted: true, reliable: false, accuracyLevel: level };
  }
  if (outOfOrder) return { accepted: true, reliable: true, stale: true, accuracyLevel: level };

  state.lastTimestamp = timestamp.getTime();
  await locationModel.upsertLive(loc);
  if (!state.start) {
    // First reliable fix of the trip = where the driver started.
    state.start = { latitude: loc.latitude, longitude: loc.longitude };
    db.query(
      'UPDATE trips SET start_latitude = $2, start_longitude = $3 WHERE id = $1 AND start_latitude IS NULL',
      [trip.id, loc.latitude, loc.longitude],
    ).catch((e) => console.warn('[tracking] start location:', e.message));
  }

  const position = { lat: loc.latitude, lng: loc.longitude };
  const direction = trip.direction || 'UP';
  // Stops and road line in travel order: reversed for a DOWN trip.
  const geometry = await geometryCache.get(trip.route_id, direction);
  let eta = null;
  let stopEvent = null;
  // DEMO / SIMULATION trips only ever notify DEMO passengers (never real people).
  const watchers = await tripState.watchers(state);
  const recipients = trip.is_simulation ? watchers.filter((r) => r.is_demo) : watchers;

  if (geometry) {
    // 8. Geofence
    const fence = evaluateGeofence(geometry.stops, position, state.insideStopId);
    state.insideStopId = fence.insideStopId;
    const lastStop = geometry.stops[geometry.stops.length - 1];
    // geometry.stops are in travel order: first = starting terminus of this trip.
    const firstStop = geometry.stops[0];
    if (fence.exited) {
      await markStopEvent(trip.id, fence.exited.id, 'departed_at');
      stopEvent = { status: 'DEPARTED', stop: fence.exited };
    }
    if (fence.entered) {
      state.visitedStopIds.add(String(fence.entered.id));
      await markStopEvent(trip.id, fence.entered.id, 'arrived_at');
      stopEvent = { status: 'AT_STOP', stop: fence.entered };
      const enteredId = String(fence.entered.id);
      if (enteredId === String(lastStop.id) && geometry.stops.length > 1) {
        // End of the run: the terminus.
        notifyQuietly(recipients, { title: `${trip.bus_number} reached ${fence.entered.stop_name}`, message: `Bus has reached the last stop (${fence.entered.stop_name}).`, type: 'REACHED_LAST_STOP', data: { busId: trip.bus_id, stopId: fence.entered.id } });
      } else if (enteredId !== String(firstStop.id)) {
        // (Waiting at the starting terminus sends nothing: "Bus started" goes out at duty start.)
        const atStop = recipients.filter((r) => r.mode !== 'ONBOARD' && String(r.assigned_stop_id) === String(fence.entered.id));
        notifyQuietly(atStop, { title: `${trip.bus_number} is here`, message: `Bus has reached your stop (${fence.entered.stop_name}).`, type: 'REACHED_STOP', data: { busId: trip.bus_id, stopId: fence.entered.id } });
      }
    }

    // 7. ETA
    const speedMps = await locationModel.recentAverageSpeed(trip.id);
    eta = computeEta(geometry, position, {
      speedMps,
      lastAlong: state.lastAlong,
      visitedStopIds: state.visitedStopIds,
      defaultSpeedKmh: env.ETA_DEFAULT_SPEED_KMH,
      dwellSeconds: env.ETA_STOP_DWELL_SECONDS,
    });
    eta.direction = direction;
    state.lastAlong = eta.along;
    latestEta.set(String(trip.bus_id), eta);

    // Route changes, long stops and late running are handled by opsService (below).

    // Crowd: tickets ending at a stop the bus has now passed leave the bus.
    if (!state.crowdPassed) state.crowdPassed = new Set();
    const newlyPassed = eta.stops.filter((x) => x.passed && !state.crowdPassed.has(String(x.stopId))).map((x) => String(x.stopId));
    if (fence.entered && !state.crowdPassed.has(String(fence.entered.id)) && !newlyPassed.includes(String(fence.entered.id))) newlyPassed.push(String(fence.entered.id));
    if (newlyPassed.length) {
      newlyPassed.forEach((id) => state.crowdPassed.add(id));
      await crowdService.onStopsPassed(trip, newlyPassed, state).catch((e) => console.warn('[crowd]', e.message));
    }

    // Stop alarm: passengers on board are woken N km (their choice, default 2) before their stop.
    const alarmDue = [];
    for (const r of recipients) {
      if (!r.destination_stop_id || r.alarm_fired_at || state.notified.has(`alarm:${r.watch_id}`)) continue;
      const boardedPassed = r.assigned_stop_id == null || state.crowdPassed.has(String(r.assigned_stop_id));
      if (r.mode !== 'ONBOARD' && !boardedPassed) continue;
      const dest = eta.stops.find((x) => String(x.stopId) === String(r.destination_stop_id));
      if (!dest || dest.passed) continue;
      if (dest.remainingMeters <= Number(r.alert_km || 2) * 1000) alarmDue.push({ r, dest });
    }
    if (alarmDue.length) {
      alarmDue.forEach(({ r }) => { state.notified.add(`alarm:${r.watch_id}`); r.alarm_fired_at = new Date(); });
      await passengerService.markAlarmFired(alarmDue.map(({ r }) => r.watch_id));
      for (const { r, dest } of alarmDue) {
        const km = (dest.remainingMeters / 1000).toFixed(1);
        notifyQuietly([r], {
          title: `⏰ Your stop is coming: ${dest.stopName}`,
          message: `${trip.bus_number} is about ${km} km (${Math.max(1, Math.round(dest.etaSeconds / 60))} min) from ${dest.stopName}. Get ready to get down.`,
          type: 'STOP_ALERT',
          data: { busId: trip.bus_id, stopId: dest.stopId },
        });
      }
    }

    // Route alarms ("any 200 bus near Gummidipoondi"): ring once per bus, N minutes before the stop
    // (or within 2 km, for a bus that is close but crawling in traffic).
    const alarms = (await tripState.alarms(state)).filter((a) => !trip.is_simulation || a.is_demo);
    const near = alarms.map((a) => ({ a, s: eta.stops.find((x) => String(x.stopId) === String(a.stop_id)) }))
      .filter(({ a, s }) => s && !s.passed && (s.etaSeconds <= a.alert_minutes * 60 || s.remainingMeters <= 2000));
    if (near.length) {
      const claimed = await stopAlarmService.claim(near.map(({ a }) => a.alarm_id), trip.id);
      state.alarms = state.alarms.filter((a) => !near.some((n) => n.a === a));
      for (const { a, s } of near) {
        if (!claimed.has(String(a.alarm_id))) continue;
        // Already waiting for this very bus at this stop: that alert covers it.
        if (recipients.some((r) => String(r.user_id) === String(a.user_id) && String(r.assigned_stop_id) === String(a.stop_id))) continue;
        const mins = Math.max(1, Math.round(s.etaSeconds / 60));
        const label = trip.route_number ? `Bus ${trip.route_number}` : trip.bus_number;
        const toward = geometry.stops[geometry.stops.length - 1].stop_name;
        notifyQuietly([a], {
          title: `🚌 ${label} is near ${s.stopName}`,
          message: `${label} to ${toward} (${trip.bus_number}) reaches ${s.stopName} in about ${mins} min (${(s.remainingMeters / 1000).toFixed(1)} km away).`,
          type: 'APPROACHING',
          data: { busId: trip.bus_id, stopId: s.stopId },
        });
      }
    }

    // 10. Approaching notifications (once per stop per trip)
    for (const s of eta.stops) {
      if (s.passed) continue;
      const waiting = recipients.filter((r) => r.mode !== 'ONBOARD' && String(r.assigned_stop_id) === String(s.stopId));
      if (!waiting.length) continue;
      // "Bus is coming" alert: each student picks how many minutes before (default 10).
      // A key per (stop, minutes) so a 15-min student and a 5-min student both get theirs once.
      // `approach:<stop>` (loaded after a server restart) means this stop was already alerted.
      const due = new Map();
      for (const r of waiting) {
        const minutes = Number(r.alert_minutes) || env.APPROACHING_MINUTES;
        const key = `approach:${s.stopId}:${minutes}`;
        if (s.etaSeconds > minutes * 60 || state.notified.has(key) || state.notified.has(`approach:${s.stopId}`)) continue;
        if (!due.has(key)) due.set(key, []);
        due.get(key).push(r);
      }
      for (const [key, group] of due) {
        state.notified.add(key);
        const mins = Math.max(1, Math.round(s.etaSeconds / 60));
        notifyQuietly(group, {
          title: `🚌 ${trip.bus_number} arriving in ~${mins} min`,
          message: `Get ready at ${s.stopName}. Your bus is about ${mins} min away.`,
          type: 'APPROACHING',
          data: { busId: trip.bus_id, stopId: s.stopId },
        });
      }
      if (due.size) await markStopEvent(trip.id, s.stopId, 'approaching_notified_at');
      if (s.remainingMeters <= 1000 && !state.notified.has(`near:${s.stopId}`)) {
        state.notified.add(`near:${s.stopId}`);
        await markStopEvent(trip.id, s.stopId, 'near_1km_notified_at');
        notifyQuietly(waiting, { title: `${trip.bus_number} is close`, message: `Your bus is about 1 km from ${s.stopName}.`, type: 'NEAR_1KM', data: { busId: trip.bus_id, stopId: s.stopId } });
      }
    }
  }

  // Overspeed
  const speedKmh = loc.speed != null ? loc.speed * 3.6 : null;
  // Speed limit set by the admin (this bus's own limit, else the default). Re-read once a minute.
  if (!state.speedLimitCheckedAt || Date.now() - state.speedLimitCheckedAt > 60_000) {
    state.speedLimitCheckedAt = Date.now();
    const { rows } = await db.query('SELECT speed_limit_kmh FROM buses WHERE id = $1', [trip.bus_id]);
    state.speedLimit = await settingsService.speedLimitFor(rows[0] && rows[0].speed_limit_kmh);
  }
  const limit = state.speedLimit || env.OVERSPEED_KMH;
  if (speedKmh != null && speedKmh > limit && source === 'CREW') {
    alertService.raise({
      busId: trip.bus_id, tripId: trip.id, type: 'OVERSPEED', severity: 'CRITICAL',
      latitude: loc.latitude, longitude: loc.longitude,
      message: `${trip.bus_number}: overspeed ${Math.round(speedKmh)} km/h (limit ${limit} km/h).`,
    }).catch(() => {});
    // Driver behaviour report: one overspeed event per minute at most.
    if (!state.lastOverspeedEventAt || now - state.lastOverspeedEventAt > 60_000) {
      state.lastOverspeedEventAt = now;
      db.query(
        `INSERT INTO driving_events (trip_id, bus_id, crew_id, type, value, speed_kmh, latitude, longitude, at)
         VALUES ($1,$2,$3,'OVERSPEED',$4,$4,$5,$6,$7)`,
        [trip.id, trip.bus_id, trip.driver_id, Math.round(speedKmh), loc.latitude, loc.longitude, timestamp],
      ).catch((e) => console.warn('[driving]', e.message));
    }
  }

  state.lastReliable = { latitude: loc.latitude, longitude: loc.longitude, timestamp: timestamp.toISOString() };

  // Transport rules: route change log + 2 km alert (morning), long stop, late vs route sheet.
  const late = await opsService.onPoint({ state, trip, loc, eta, geometry, direction });

  if (!state.crowdLoaded) {
    state.crowdLoaded = true;
    state.crowd = await crowdService.current(trip.id).catch(() => null);
  }

  // 9. Broadcast
  const message = {
    busId: Number(trip.bus_id),
    busNumber: trip.bus_number,
    tripId: Number(trip.id),
    routeId: trip.route_id ? Number(trip.route_id) : null,
    direction,
    latitude: loc.latitude,
    longitude: loc.longitude,
    accuracy: loc.accuracy,
    accuracyLevel: level,
    speed: loc.speed,
    speedKmh: speedKmh != null ? Math.round(speedKmh) : null,
    heading: loc.heading,
    timestamp: timestamp.toISOString(),
    isSimulation: trip.is_simulation, // clients must show "DEMO / SIMULATION" when true
    atStopId: state.insideStopId ? Number(state.insideStopId) : null,
    start: state.start, // where this trip started: shown as the START pin on every map
    speedLimitKmh: limit,
    // Morning only: minutes behind the route sheet at the next timed stop (negative = early).
    lateMinutes: late ? late.lateMinutes : null,
    lateStopName: late ? late.stopName : null,
    offRoute: !!(state.dev && state.dev.active),
    // Where this point came from: CREW phone, POS ticket machine or a PASSENGER phone (backup).
    source,
    estimated: false,
    crowd: state.crowd || null,
    eta,
  };
  realtime.toBusAndAdmins(trip.bus_id, 'bus:location', message);
  if (stopEvent) {
    realtime.toBusAndAdmins(trip.bus_id, 'bus:status', {
      busId: Number(trip.bus_id), status: stopEvent.status,
      stopId: Number(stopEvent.stop.id), stopName: stopEvent.stop.stop_name, at: new Date().toISOString(),
    });
  }

  return {
    accepted: true, reliable: true, accuracyLevel: level,
    speedLimitKmh: limit, // the crew app turns the speed red above this
    crowd: state.crowd ? { onboard: state.crowd.onboard, level: state.crowd.level } : null,
    // Small ETA summary for the driver app's trip screen.
    eta: eta && {
      nextStop: eta.nextStop,
      destination: eta.destination,
      stopsPassed: eta.stops.filter((x) => x.passed).length,
      stopsTotal: eta.stops.length,
    },
  };
}

function getLatestEta(busId) {
  return latestEta.get(String(busId)) || null;
}

/**
 * ETA as passengers should see it. In low network areas the crew phone may be silent for a while:
 * then the last ETA is counted down by the time passed (the bus keeps moving) and marked estimated.
 */
function getPassengerEta(busId, lastSeenAt) {
  const eta = latestEta.get(String(busId));
  if (!eta) return null;
  const seen = lastSeenAt ? new Date(lastSeenAt).getTime() : Date.now();
  const staleSeconds = Math.max(0, Math.round((Date.now() - seen) / 1000));
  if (staleSeconds < 100) return { ...eta, estimated: false, staleSeconds }; // a standing bus reports every 30 s
  if (staleSeconds > 20 * 60) return { ...eta, estimated: true, staleSeconds, unreliable: true };
  const shift = (x) => x && { ...x, etaSeconds: Math.max(0, x.etaSeconds - staleSeconds) };
  return {
    ...eta,
    estimated: true,
    staleSeconds,
    nextStop: shift(eta.nextStop),
    destination: shift(eta.destination),
    stops: eta.stops.map((x) => (x.passed ? x : shift(x))),
  };
}

/**
 * Low network: the crew app stores points while offline and sends them in one request
 * when the signal returns. Points are processed oldest first; the last answer is returned.
 */
async function processBatch(user, { busId, tripId, points }, { source = 'CREW' } = {}) {
  const sorted = [...points].sort((a, b) => (Number(a.timestamp) || Date.parse(a.timestamp) || 0) - (Number(b.timestamp) || Date.parse(b.timestamp) || 0));
  let last = null;
  let used = 0;
  for (const p of sorted) {
    last = await processLocation(user, { ...p, busId, tripId }, { source });
    if (last.accepted && last.used !== false) used += 1;
  }
  return { ...(last || { accepted: false }), received: points.length, used };
}

module.exports = { processLocation, processBatch, getLatestEta, getPassengerEta };
