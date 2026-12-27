// Transport-team rules on top of live tracking, plus the admin log (trip_events).
//
//  Route change  : bus leaves the route line (> ROUTE_DEVIATION_M) -> logged with the road it took.
//                  Morning: admin alert when it goes >= 2 km off route (setting). Evening: log only.
//  Long stop     : bus has not moved for >= 10 min (setting), except at either terminus, its depot parking
//                  area, or before it has left its starting point.
//  Late          : expected time at the next stop is >= 10 min (setting) after the timetable time
//                  (scheduled departure + the stop's minutes from start).
//  Not started   : no trip 10 min after a timetable departure.
//  Location off  : driver turned GPS off / stopped the app, or the phone stopped sending.
//  Parking       : after a trip the bus must reach its parking area; otherwise NOT_PARKED.
const db = require('../config/db');
const env = require('../config/env');
const { haversine } = require('../utils/geo');
const realtime = require('./realtime');
const alertService = require('./alertService');
const settingsService = require('./settingsService');

const TZ = () => env.APP_TIME_ZONE || 'Asia/Kolkata';

// ---------------- settings ----------------
const DEFAULTS = { lateAlertMinutes: 10, longStopMinutes: 10, offRouteAlertKm: 2, offRouteAlertBothWays: true, notStartedAlerts: false };
const KEYS = {
  lateAlertMinutes: 'late_alert_minutes',
  longStopMinutes: 'long_stop_minutes',
  offRouteAlertKm: 'off_route_alert_km',
  offRouteAlertBothWays: 'off_route_alert_both_ways',
  notStartedAlerts: 'not_started_alerts',
};

async function getSettings() {
  const out = {};
  for (const [name, key] of Object.entries(KEYS)) {
    const v = await settingsService.get(key, DEFAULTS[name]);
    out[name] = typeof DEFAULTS[name] === 'boolean' ? v === true : Number(v) || DEFAULTS[name];
  }
  return out;
}

async function saveSettings(values) {
  for (const [name, key] of Object.entries(KEYS)) {
    if (values[name] !== undefined) await settingsService.set(key, values[name]);
  }
  return getSettings();
}

// ---------------- time helpers ----------------
function zoneParts(date, tz = TZ()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return { y: get('year'), m: get('month'), d: get('day'), hh: get('hour'), mm: get('minute'), ss: get('second') };
}

/** 'YYYY-MM-DD' for today (or `date`) in the app time zone. */
function dayIn(date = new Date(), tz = TZ()) {
  const p = zoneParts(date, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** The instant when the clock in `tz` shows `day` `time` (time = 'HH:MM' or 'HH:MM:SS'). */
function zonedDateTime(day, time, tz = TZ()) {
  const [y, mo, d] = day.split('-').map(Number);
  const [hh, mm, ss = 0] = String(time).split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, hh, mm, ss);
  const p = zoneParts(new Date(guess), tz);
  const offset = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - guess;
  return new Date(guess - offset);
}

function clock(date, tz = TZ()) {
  return new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(date);
}

const mapLink = (lat, lng) => (lat != null && lng != null ? `https://maps.google.com/?q=${lat},${lng}` : null);
const km = (m) => `${(m / 1000).toFixed(1)} km`;
const dirWord = (d) => (d === 'DOWN' ? 'down' : 'up');

// ---------------- event log ----------------
async function logEvent({
  tripId = null, busId, type, direction = null, startedAt = null, endedAt = null,
  latitude = null, longitude = null, message = null, details = {},
}) {
  const { rows } = await db.query(
    `INSERT INTO trip_events (trip_id, bus_id, type, direction, started_at, ended_at, latitude, longitude, message, details)
     VALUES ($1,$2,$3,$4,COALESCE($5, now()),$6,$7,$8,$9,$10)
     RETURNING *, (SELECT bus_number FROM buses WHERE id = $2) AS bus_number`,
    [tripId, busId, type, direction, startedAt, endedAt, latitude, longitude, message, JSON.stringify(details || {})],
  );
  realtime.toAdmins('ops:event', rows[0]);
  return rows[0];
}

async function updateEvent(id, data) {
  const map = {
    endedAt: 'ended_at', endLatitude: 'end_latitude', endLongitude: 'end_longitude',
    message: 'message', details: 'details', alerted: 'alerted',
  };
  const cols = Object.keys(map).filter((k) => data[k] !== undefined);
  if (!cols.length) return null;
  const { rows } = await db.query(
    `UPDATE trip_events SET ${cols.map((k, i) => `${map[k]} = $${i + 2}`).join(', ')} WHERE id = $1
     RETURNING *, (SELECT bus_number FROM buses WHERE id = trip_events.bus_id) AS bus_number`,
    [id, ...cols.map((k) => (k === 'details' ? JSON.stringify(data[k]) : data[k]))],
  );
  if (rows[0]) realtime.toAdmins('ops:event', rows[0]);
  return rows[0] || null;
}

function pathLength(path) {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += haversine({ lat: path[i - 1][0], lng: path[i - 1][1] }, { lat: path[i][0], lng: path[i][1] });
  }
  return Math.round(total);
}

const warn = (where) => (e) => console.warn(`[ops] ${where}:`, e.message);

// Latest "late" figure per running bus (for the Today board and live map).
const lateNow = new Map(); // busId -> { stopName, lateMinutes, scheduledAt, expectedAt, at }
// Open "location off" event per bus.
const locationOff = new Map(); // busId -> eventId

// ---------------- per GPS point ----------------
async function loadBusExtras(state, busId) {
  if (state.extrasAt && Date.now() - state.extrasAt < 60_000) return;
  state.extrasAt = Date.now();
  const { rows } = await db.query(
    `SELECT b.parking_latitude, b.parking_longitude, b.parking_radius_m, u.name AS driver_name, d.phone AS driver_phone
       FROM buses b LEFT JOIN drivers d ON d.id = COALESCE($2, b.driver_id) LEFT JOIN users u ON u.id = d.user_id
      WHERE b.id = $1`, [busId, state.trip.driver_id || null]);
  const r = rows[0] || {};
  state.parking = r.parking_latitude != null
    ? { lat: Number(r.parking_latitude), lng: Number(r.parking_longitude), radius: Number(r.parking_radius_m) || 150 }
    : null;
  state.driverName = r.driver_name || null;
  state.driverPhone = r.driver_phone || null;
  state.opsSettings = await getSettings();
}

const driverText = (state) => (state.driverName ? ` Driver: ${state.driverName}${state.driverPhone ? ` (${state.driverPhone})` : ''}.` : '');

async function trackDeviation(ctx) {
  const { state, trip, p, eta, geometry, direction, settings } = ctx;
  if (!eta || !geometry || geometry.poly.points.length < 2) return;
  const off = eta.offRouteMeters;
  const threshold = env.ROUTE_DEVIATION_M;
  const d = state.dev || (state.dev = { active: false, out: 0, back: 0 });
  const near = eta.nextStop ? eta.nextStop.stopName : null;

  if (!d.active) {
    if (off > threshold) {
      d.out += 1;
      if (!d.first) d.first = [p.lat, p.lng];
    } else {
      d.out = 0;
      d.first = null;
    }
    if (d.out < 2) return; // two points in a row: not a GPS jump
    const path = [d.first, [p.lat, p.lng]];
    const ev = await logEvent({
      tripId: trip.id, busId: trip.bus_id, type: 'ROUTE_CHANGE', direction,
      latitude: d.first[0], longitude: d.first[1],
      message: `${trip.bus_number} left the route${near ? ` before ${near}` : ''} (${dirWord(direction)} trip).`,
      details: { maxOffMeters: off, path, nearStop: near },
    });
    Object.assign(d, { active: true, eventId: ev.id, maxOff: off, path, back: 0, alerted: false, saves: 0, nearStart: near });
    return;
  }

  d.maxOff = Math.max(d.maxOff, off);
  d.path.push([p.lat, p.lng]);
  if (d.path.length > 600) d.path = d.path.filter((_, i) => i % 2 === 0 || i === d.path.length - 1);
  d.back = off < threshold * 0.66 ? d.back + 1 : 0;

  const limitM = settings.offRouteAlertKm * 1000;
  const alertThisTrip = direction === 'UP' || settings.offRouteAlertBothWays;
  if (!d.alerted && alertThisTrip && d.maxOff >= limitM && !trip.is_simulation) {
    d.alerted = true;
    await alertService.raise({
      busId: trip.bus_id, tripId: trip.id, type: 'ROUTE_DEVIATION', severity: 'CRITICAL', throttle: false,
      latitude: p.lat, longitude: p.lng, eventId: d.eventId,
      message: `${trip.bus_number} is ${km(d.maxOff)} off its ${dirWord(direction)} route${d.nearStart ? ` (left near ${d.nearStart})` : ''}.${driverText(state)}`,
    });
    await updateEvent(d.eventId, { alerted: true });
  }

  const details = () => ({ maxOffMeters: d.maxOff, path: d.path, distanceMeters: pathLength(d.path), nearStop: d.nearStart, backNear: near });
  if (d.back >= 2) {
    const dist = pathLength(d.path);
    await updateEvent(d.eventId, {
      endedAt: new Date(), endLatitude: p.lat, endLongitude: p.lng, details: details(),
      message: `${trip.bus_number} took a different road for ${km(dist)} (up to ${km(d.maxOff)} off route, ${dirWord(direction)} trip).`,
    });
    state.dev = { active: false, out: 0, back: 0 };
  } else if (++d.saves % 10 === 0) {
    await updateEvent(d.eventId, { details: details() });
  }
}

async function trackLongStop(ctx) {
  const { state, trip, p, eta, geometry, direction, settings } = ctx;
  const now = Date.now();
  if (!state.leftStart) {
    const s = state.start;
    if (!s || haversine({ lat: Number(s.latitude), lng: Number(s.longitude) }, p) > 300) state.leftStart = true;
  }
  const st = state.still;
  if (!st || haversine({ lat: st.lat, lng: st.lng }, p) > 60) {
    if (st && st.eventId) {
      const minutes = Math.round((now - st.since) / 60000);
      await updateEvent(st.eventId, {
        endedAt: new Date(), details: { minutes, nearStop: st.near },
        message: `${trip.bus_number} stood still for ${minutes} min${st.near ? ` near ${st.near}` : ''}.`,
      });
    }
    state.still = { lat: p.lat, lng: p.lng, since: now, eventId: null, near: eta && eta.nextStop ? eta.nextStop.stopName : null };
    return;
  }
  const minutes = (now - st.since) / 60000;
  if (st.eventId || minutes < settings.longStopMinutes || !state.leftStart || trip.is_simulation) return;

  // Never at either terminus (buses wait there between trips) or the bus's own depot parking.
  if (geometry && geometry.stops.length) {
    for (const term of [geometry.stops[0], geometry.stops[geometry.stops.length - 1]]) {
      const r = Math.max(Number(term.geofence_radius) || 100, 300);
      if (haversine({ lat: Number(term.latitude), lng: Number(term.longitude) }, p) <= r) return;
    }
  }
  if (state.parking && haversine(state.parking, p) <= state.parking.radius + 50) return;

  const mins = Math.round(minutes);
  const ev = await logEvent({
    tripId: trip.id, busId: trip.bus_id, type: 'LONG_STOP', direction, startedAt: new Date(st.since),
    latitude: p.lat, longitude: p.lng,
    message: `${trip.bus_number} has not moved for ${mins} min${st.near ? ` near ${st.near}` : ''}.`,
    details: { minutes: mins, nearStop: st.near },
  });
  st.eventId = ev.id;
  await alertService.raise({
    busId: trip.bus_id, tripId: trip.id, type: 'LONG_STOP', severity: 'WARNING', throttle: false,
    latitude: p.lat, longitude: p.lng, eventId: ev.id,
    message: `${trip.bus_number} has been stopped for ${mins} min${st.near ? ` near ${st.near}` : ''}.${driverText(state)}`,
  });
  await updateEvent(ev.id, { alerted: true });
}

async function trackLate(ctx) {
  const { state, trip, eta, geometry, direction, settings } = ctx;
  if (!eta || !geometry || !trip.scheduled_departure) return;
  const byId = new Map(geometry.stops.map((s) => [String(s.id), s]));
  // minutes_from_start is stored for the UP run; a DOWN run starts at the far end.
  const total = Math.max(0, ...geometry.stops.map((s) => (s.minutes_from_start == null ? 0 : Number(s.minutes_from_start))));
  const departure = new Date(trip.scheduled_departure).getTime();
  let found = null;
  for (const s of eta.stops) {
    if (s.passed) continue;
    const stop = byId.get(String(s.stopId));
    if (!stop || stop.minutes_from_start == null) continue;
    const offset = direction === 'DOWN' ? total - Number(stop.minutes_from_start) : Number(stop.minutes_from_start);
    const scheduled = new Date(departure + offset * 60000);
    const expected = new Date(Date.now() + s.etaSeconds * 1000);
    const lateMinutes = Math.round((expected - scheduled) / 60000);
    if (Math.abs(lateMinutes) > 240) return; // wrong data (e.g. times for another day)
    found = { stopId: Number(s.stopId), stopName: s.stopName, lateMinutes, scheduledAt: scheduled.toISOString(), expectedAt: expected.toISOString() };
    break;
  }
  if (!found) { lateNow.delete(String(trip.bus_id)); return; }
  lateNow.set(String(trip.bus_id), { ...found, at: new Date().toISOString() });
  state.late = found;

  const L = settings.lateAlertMinutes;
  if (found.lateMinutes < L || trip.is_simulation) return;
  const level = Math.floor((found.lateMinutes - L) / 10) + 1; // alert at 10, 20, 30 ... min late
  if (level <= (state.lateLevel || 0)) return;
  state.lateLevel = level;
  const text = `${trip.bus_number} is running about ${found.lateMinutes} min late: expected at ${found.stopName} ${clock(new Date(found.expectedAt))}, timetable ${clock(new Date(found.scheduledAt))}.`;
  const details = { maxLateMinutes: found.lateMinutes, stopName: found.stopName, scheduledAt: found.scheduledAt, expectedAt: found.expectedAt };
  if (state.lateEventId) {
    await updateEvent(state.lateEventId, { message: text, details, alerted: true });
  } else {
    const ev = await logEvent({ tripId: trip.id, busId: trip.bus_id, type: 'LATE', direction, message: text, details });
    state.lateEventId = ev.id;
    await updateEvent(ev.id, { alerted: true });
  }
  await alertService.raise({
    busId: trip.bus_id, tripId: trip.id, type: 'LATE', severity: 'WARNING', throttle: false,
    eventId: state.lateEventId, message: `${text}${driverText(state)}`,
  });
}

/** Called by trackingService for every reliable GPS point. Never throws. */
async function onPoint({ state, trip, loc, eta, geometry, direction }) {
  try {
    await loadBusExtras(state, trip.bus_id);
    const ctx = { state, trip, p: { lat: loc.latitude, lng: loc.longitude }, eta, geometry, direction, settings: state.opsSettings || DEFAULTS };
    if (locationOff.has(String(trip.bus_id))) await locationBackOn(trip.bus_id, ctx.p);
    await trackDeviation(ctx).catch(warn('deviation'));
    await trackLongStop(ctx).catch(warn('long stop'));
    await trackLate(ctx).catch(warn('late'));
  } catch (e) {
    warn('point')(e);
  }
  return state.late || null;
}

// ---------------- location off ----------------
async function lastLocation(busId) {
  const { rows } = await db.query('SELECT latitude, longitude, received_at FROM live_locations WHERE bus_id = $1', [busId]);
  return rows[0] || null;
}

/**
 * Driver turned off GPS / stopped the app (signal from the phone), or the phone went silent
 * (offline monitor, alert = false because BUS_OFFLINE is raised there).
 */
async function locationTurnedOff({ busId, tripId = null, reason, latitude = null, longitude = null, alert = true }) {
  const key = String(busId);
  if (locationOff.has(key)) return null;
  const { rows: open } = await db.query(
    `SELECT id FROM trip_events WHERE bus_id = $1 AND type = 'LOCATION_OFF' AND ended_at IS NULL AND started_at > now() - interval '12 hours'
      ORDER BY id DESC LIMIT 1`, [busId]);
  if (open[0]) { locationOff.set(key, open[0].id); return null; }

  if (latitude == null) {
    const last = await lastLocation(busId);
    if (last) ({ latitude, longitude } = last);
  }
  const { rows } = await db.query(
    `SELECT b.bus_number, t.direction, u.name AS driver_name, d.phone AS driver_phone
       FROM buses b LEFT JOIN trips t ON t.id = $2 LEFT JOIN drivers d ON d.id = b.driver_id LEFT JOIN users u ON u.id = d.user_id
      WHERE b.id = $1`, [busId, tripId]);
  const b = rows[0] || {};
  const what = {
    GPS_OFF: 'turned off location (GPS)',
    APP_STOPPED: 'stopped the BusMate app',
    NO_UPDATES: 'stopped sending location',
  }[reason] || 'stopped sending location';
  const message = `${b.bus_number || 'Bus'}: driver ${what} at ${clock(new Date())}. Last location is saved.`;
  const ev = await logEvent({
    tripId, busId, type: 'LOCATION_OFF', direction: b.direction || null, latitude, longitude, message,
    details: { reason },
  });
  locationOff.set(key, ev.id);
  if (alert) {
    await alertService.raise({
      busId, tripId, type: 'LOCATION_OFF', severity: 'CRITICAL', throttle: false, latitude, longitude, eventId: ev.id,
      message: `${message}${b.driver_name ? ` Driver: ${b.driver_name}${b.driver_phone ? ` (${b.driver_phone})` : ''}.` : ''}`,
    });
    await updateEvent(ev.id, { alerted: true });
  }
  return ev;
}

async function locationBackOn(busId, p = null) {
  const key = String(busId);
  const id = locationOff.get(key);
  locationOff.delete(key);
  if (!id) return;
  const { rows } = await db.query('SELECT started_at, message FROM trip_events WHERE id = $1', [id]);
  if (!rows[0]) return;
  const minutes = Math.round((Date.now() - new Date(rows[0].started_at).getTime()) / 60000);
  await updateEvent(id, {
    endedAt: new Date(), endLatitude: p ? p.lat : undefined, endLongitude: p ? p.lng : undefined,
    message: `${rows[0].message.replace(/ Last location is saved\.$/, '')} Back on after ${minutes} min.`,
  });
}

// ---------------- trip start / end, parking ----------------
async function onTripStarted(trip) {
  await db.query(`UPDATE buses SET parking_state = NULL, parking_state_at = now() WHERE id = $1`, [trip.bus_id]).catch(warn('trip start'));
  lateNow.delete(String(trip.bus_id));
}

async function parkingOf(busId) {
  const { rows } = await db.query(
    `SELECT b.id, b.bus_number, b.parking_name, b.parking_latitude, b.parking_longitude, b.parking_radius_m, b.parking_state,
            u.name AS driver_name, d.phone AS driver_phone
       FROM buses b LEFT JOIN drivers d ON d.id = b.driver_id LEFT JOIN users u ON u.id = d.user_id
      WHERE b.id = $1`, [busId]);
  return rows[0] || null;
}

const parkingInfo = (b, distanceM) => ({
  name: b.parking_name || 'Parking area',
  latitude: Number(b.parking_latitude),
  longitude: Number(b.parking_longitude),
  radiusM: Number(b.parking_radius_m) || 150,
  distanceM: distanceM == null ? null : Math.round(distanceM),
});

async function setParkingState(bus, state, { latitude = null, longitude = null, distanceM = null, reason = null } = {}) {
  await db.query('UPDATE buses SET parking_state = $2, parking_state_at = now() WHERE id = $1', [bus.id, state]);
  realtime.toAdmins('bus:parking', { busId: Number(bus.id), state, latitude, longitude, distanceM, at: new Date().toISOString() });
  if (state === 'PARKED') {
    await logEvent({ busId: bus.id, type: 'PARKED', latitude, longitude, message: `${bus.bus_number} parked at ${bus.parking_name || 'its parking area'}.` });
  } else if (state === 'NOT_PARKED') {
    const where = distanceM != null ? `${km(distanceM)} from ${bus.parking_name || 'its parking area'}` : 'outside its parking area';
    const why = reason === 'TIMEOUT' ? ' (did not reach parking in time)' : reason === 'STOPPED' ? ' (driver stopped tracking)' : '';
    const message = `${bus.bus_number} was left ${where}${why}.`;
    const ev = await logEvent({ busId: bus.id, type: 'NOT_PARKED', latitude, longitude, message, details: { distanceM, reason } });
    await alertService.raise({
      busId: bus.id, type: 'NOT_PARKED', severity: 'WARNING', throttle: false, latitude, longitude, eventId: ev.id,
      message: `${message}${bus.driver_name ? ` Driver: ${bus.driver_name}${bus.driver_phone ? ` (${bus.driver_phone})` : ''}.` : ''}`,
    });
    await updateEvent(ev.id, { alerted: true });
  }
}

/** After a trip ends: close its open log entries and decide whether the bus must drive to parking. */
async function onTripEnded(trip) {
  lateNow.delete(String(trip.bus_id));
  locationOff.delete(String(trip.bus_id));
  await db.query(
    `UPDATE trip_events SET ended_at = now() WHERE trip_id = $1 AND ended_at IS NULL AND type IN ('ROUTE_CHANGE','LONG_STOP','LOCATION_OFF')`,
    [trip.id],
  ).catch(warn('trip end'));
  const bus = await parkingOf(trip.bus_id);
  if (!bus || bus.parking_latitude == null) return null;
  const last = await lastLocation(trip.bus_id);
  const dist = last ? haversine({ lat: Number(last.latitude), lng: Number(last.longitude) }, { lat: Number(bus.parking_latitude), lng: Number(bus.parking_longitude) }) : null;
  const info = parkingInfo(bus, dist);
  if (dist != null && dist <= info.radiusM) {
    await setParkingState(bus, 'PARKED', { latitude: last.latitude, longitude: last.longitude, distanceM: dist });
    return { ...info, required: false, parked: true };
  }
  await setParkingState(bus, 'TO_PARKING', { latitude: last && last.latitude, longitude: last && last.longitude, distanceM: dist });
  return { ...info, required: true, parked: false };
}

/** GPS point while the driver drives to the parking area (no trip). */
async function parkingPoint(bus, loc) {
  if (bus.parking_state !== 'TO_PARKING' || bus.parking_latitude == null) {
    return { parked: bus.parking_state === 'PARKED', stop: true };
  }
  await db.query(
    `INSERT INTO live_locations (bus_id, trip_id, latitude, longitude, accuracy, speed, heading, timestamp, is_simulation, received_at)
     VALUES ($1, NULL, $2, $3, $4, $5, $6, now(), FALSE, now())
     ON CONFLICT (bus_id) DO UPDATE SET trip_id = NULL, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
       accuracy = EXCLUDED.accuracy, speed = EXCLUDED.speed, heading = EXCLUDED.heading, timestamp = now(),
       is_simulation = FALSE, received_at = now()`,
    [bus.id, loc.latitude, loc.longitude, loc.accuracy ?? null, loc.speed ?? null, loc.heading ?? null],
  );
  const dist = haversine({ lat: loc.latitude, lng: loc.longitude }, { lat: Number(bus.parking_latitude), lng: Number(bus.parking_longitude) });
  const info = parkingInfo(bus, dist);
  if (dist <= info.radiusM) {
    await setParkingState(bus, 'PARKED', { latitude: loc.latitude, longitude: loc.longitude, distanceM: dist });
    return { parked: true, stop: true, parking: info };
  }
  realtime.toAdmins('bus:parking', { busId: Number(bus.id), state: 'TO_PARKING', latitude: loc.latitude, longitude: loc.longitude, distanceM: Math.round(dist), at: new Date().toISOString() });
  return { parked: false, stop: false, parking: info };
}

/** Driver stopped "going to parking" before reaching it. */
async function parkingStopped(bus) {
  if (bus.parking_state !== 'TO_PARKING') return { parked: bus.parking_state === 'PARKED' };
  const last = await lastLocation(bus.id);
  const dist = last ? haversine({ lat: Number(last.latitude), lng: Number(last.longitude) }, { lat: Number(bus.parking_latitude), lng: Number(bus.parking_longitude) }) : null;
  const radius = Number(bus.parking_radius_m) || 150;
  if (dist != null && dist <= radius) {
    await setParkingState(bus, 'PARKED', { latitude: last.latitude, longitude: last.longitude, distanceM: dist });
    return { parked: true };
  }
  await setParkingState(bus, 'NOT_PARKED', { latitude: last && last.latitude, longitude: last && last.longitude, distanceM: dist, reason: 'STOPPED' });
  return { parked: false };
}

// ---------------- every minute ----------------
const notStartedDone = new Set(); // `${day}:${busId}:${direction}`

async function checkNotStarted(settings) {
  // Off by default: until every timetabled bus has crew using the app, it would alert all day.
  if (!settings.notStartedAlerts) return;
  const day = dayIn();
  const now = Date.now();
  const { rows } = await db.query(
    `SELECT s.id, s.route_id, s.direction, s.departure_time, s.bus_id, r.route_name, r.route_number, b.bus_number
       FROM route_schedules s JOIN routes r ON r.id = s.route_id
       LEFT JOIN buses b ON b.id = s.bus_id
      WHERE s.active AND r.active AND NOT r.is_demo AND (b.id IS NULL OR b.status <> 'MAINTENANCE')`);
  for (const sc of rows) {
    const key = `${day}:${sc.id}`;
    if (notStartedDone.has(key)) continue;
    const scheduled = zonedDateTime(day, sc.departure_time);
    const lateBy = (now - scheduled.getTime()) / 60000;
    if (lateBy < settings.lateAlertMinutes || lateBy > 180) continue;
    // Started = a trip linked to this departure, or (for a bus-assigned departure) that bus started near the time.
    const from = new Date(scheduled.getTime() - 90 * 60000);
    const { rows: trips } = await db.query(
      `SELECT 1 FROM trips WHERE (schedule_id = $1 OR (bus_id = $2 AND route_id = $3 AND direction = $4))
          AND start_time >= $5 LIMIT 1`, [sc.id, sc.bus_id, sc.route_id, sc.direction, from]);
    const { rows: logged } = await db.query(
      `SELECT 1 FROM trip_events WHERE type = 'NOT_STARTED' AND (details->>'scheduleId') = $1 AND started_at >= $2 LIMIT 1`,
      [String(sc.id), zonedDateTime(day, '00:00')]);
    notStartedDone.add(key);
    if (trips.length || logged.length) continue;
    const routeLabel = sc.route_number ? `Route ${sc.route_number}` : sc.route_name;
    const message = `${sc.bus_number || routeLabel}: the ${clock(scheduled)} ${dirWord(sc.direction)} departure${sc.bus_number ? ` (${routeLabel})` : ''} has not started.`;
    const ev = await logEvent({
      busId: sc.bus_id, type: 'NOT_STARTED', direction: sc.direction, message,
      details: { scheduleId: String(sc.id), routeId: Number(sc.route_id), scheduledAt: scheduled.toISOString() },
    });
    await alertService.raise({ busId: sc.bus_id, type: 'NOT_STARTED', severity: 'WARNING', throttle: false, eventId: ev.id, message });
    await updateEvent(ev.id, { alerted: true });
  }
  // Forget yesterday's keys.
  for (const k of notStartedDone) if (!k.startsWith(day)) notStartedDone.delete(k);
}

async function checkParking() {
  const { rows } = await db.query(
    `SELECT b.id FROM buses b LEFT JOIN live_locations ll ON ll.bus_id = b.id
      WHERE b.parking_state = 'TO_PARKING'
        AND (b.parking_state_at < now() - interval '90 minutes' OR COALESCE(ll.received_at, b.parking_state_at) < now() - interval '5 minutes')`);
  for (const r of rows) {
    const bus = await parkingOf(r.id);
    if (!bus || bus.parking_state !== 'TO_PARKING') continue;
    const last = await lastLocation(bus.id);
    const dist = last && bus.parking_latitude != null
      ? haversine({ lat: Number(last.latitude), lng: Number(last.longitude) }, { lat: Number(bus.parking_latitude), lng: Number(bus.parking_longitude) })
      : null;
    await setParkingState(bus, 'NOT_PARKED', { latitude: last && last.latitude, longitude: last && last.longitude, distanceM: dist, reason: 'TIMEOUT' });
  }
}

/** Location still off 10 minutes into a trip: tell the depot a second time so someone calls the crew. */
async function checkLocationStillOff() {
  const { rows } = await db.query(
    `UPDATE trip_events e SET details = e.details || '{"escalated": true}'::jsonb
       FROM trips t JOIN buses b ON b.id = t.bus_id LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN users u ON u.id = d.user_id
      WHERE e.trip_id = t.id AND t.status = 'ACTIVE' AND e.type = 'LOCATION_OFF' AND e.ended_at IS NULL
        AND e.started_at < now() - interval '10 minutes' AND e.started_at > now() - interval '3 hours'
        AND NOT (e.details ? 'escalated')
      RETURNING e.id, e.bus_id, e.trip_id, e.latitude, e.longitude, b.bus_number, u.name, d.phone`);
  for (const r of rows) {
    await alertService.raise({
      busId: r.bus_id, tripId: r.trip_id, type: 'LOCATION_OFF', severity: 'CRITICAL', throttle: false,
      latitude: r.latitude, longitude: r.longitude, eventId: r.id,
      message: `${r.bus_number}: location is still OFF after 10 minutes. Please call the crew${r.name ? `: ${r.name}${r.phone ? ` (${r.phone})` : ''}` : ''}.`,
    });
  }
}

function start() {
  const tick = async () => {
    const settings = await getSettings();
    await checkNotStarted(settings).catch(warn('not started'));
    await checkParking().catch(warn('parking'));
    await checkLocationStillOff().catch(warn('location off'));
  };
  let running = false; // never run two ticks at once (a slow database could overlap them)
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick().catch(warn('monitor')).finally(() => { running = false; });
  }, 60_000);
  timer.unref();
  return timer;
}

module.exports = {
  getSettings, saveSettings, DEFAULTS,
  dayIn, zonedDateTime, clock, mapLink,
  logEvent, updateEvent,
  onPoint, onTripStarted, onTripEnded,
  locationTurnedOff, locationBackOn,
  parkingOf, parkingPoint, parkingStopped,
  getLateNow: (busId) => lateNow.get(String(busId)) || null,
  start, checkNotStarted, checkParking, checkLocationStillOff,
};
