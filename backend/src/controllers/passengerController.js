// Passenger app: find a bus between two stops, track it live (ETA, crowd, driver messages),
// set a stop alert, share the trip, SOS, lend GPS as a backup source, lost item complaints.
const db = require('../config/db');
const AppError = require('../utils/AppError');
const busModel = require('../models/busModel');
const routeModel = require('../models/routeModel');
const trackingService = require('../services/trackingService');
const crowdService = require('../services/crowdService');
const passengerService = require('../services/passengerService');
const ops = require('../services/opsService');
const notificationService = require('../services/notificationService');
const realtime = require('../services/realtime');
const { stopsInTravelOrder } = require('../services/etaEngine');

const norm = (s) => String(s || '').trim().toLowerCase();

/** Live summary of one bus for passengers (position, ETA counted down in low network, crowd, last message). */
async function liveBus(bus) {
  const active = !!bus.active_trip_id;
  const eta = active ? trackingService.getPassengerEta(bus.id, bus.location_received_at) : null;
  const crowd = active ? await crowdService.current(bus.active_trip_id) : null;
  const { rows: msg } = active
    ? await db.query(
      `SELECT kind, minutes, message, created_at FROM trip_messages
        WHERE trip_id = $1 AND kind <> 'SOS' ORDER BY created_at DESC LIMIT 1`, [bus.active_trip_id])
    : { rows: [] };
  return {
    id: Number(bus.id),
    busNumber: bus.bus_number,
    busType: bus.bus_type,
    routeId: bus.active_trip_route_id || bus.route_id ? Number(bus.active_trip_route_id || bus.route_id) : null,
    routeName: bus.route_name,
    routeNumber: bus.route_number,
    running: active,
    tripId: active ? Number(bus.active_trip_id) : null,
    direction: active ? bus.active_trip_direction : null,
    status: bus.status,
    position: active && bus.latitude != null ? {
      latitude: bus.latitude, longitude: bus.longitude, heading: bus.heading, speedKmh: bus.speed != null ? Math.round(bus.speed * 3.6) : null,
      at: bus.location_received_at, source: bus.location_source,
    } : null,
    eta,
    crowd: crowd && { onboard: crowd.onboard, seats: crowd.seats, capacity: crowd.capacity, level: crowd.level, levelText: crowd.levelText },
    message: msg[0] ? { kind: msg[0].kind, minutes: msg[0].minutes, text: msg[0].message, at: msg[0].created_at } : null,
    isSimulation: !!bus.active_trip_is_simulation,
  };
}

// ---------------- Stops and search ----------------

/** GET /passenger/stops?q=&lat=&lng= : stop names for "From" / "To" (one entry per name, nearest first if lat/lng). */
async function stops(req, res) {
  const { q, lat, lng } = req.valid.query;
  const params = [];
  let where = 'r.active';
  if (q) { params.push(`%${norm(q)}%`); where += ` AND lower(s.stop_name) LIKE $${params.length}`; }
  const { rows } = await db.query(
    `SELECT s.stop_name, min(s.latitude) AS latitude, min(s.longitude) AS longitude, count(DISTINCT s.route_id)::int AS routes
       FROM stops s JOIN routes r ON r.id = s.route_id WHERE ${where}
      GROUP BY s.stop_name ORDER BY s.stop_name LIMIT 300`, params);
  let out = rows;
  if (lat != null && lng != null) {
    const d = (a) => (a.latitude - lat) ** 2 + ((a.longitude - lng) * Math.cos((lat * Math.PI) / 180)) ** 2;
    out = [...rows].sort((a, b) => d(a) - d(b));
  }
  res.json({ stops: out.slice(0, 50) });
}

/**
 * GET /passenger/search?from=&to= : routes that go from one stop to the other (either direction),
 * the buses running on them now with ETA to the "from" stop, and today's next departures.
 */
async function search(req, res) {
  const { from, to } = req.valid.query;
  const allStops = await routeModel.listStops();
  const routes = (await routeModel.list()).filter((r) => r.active);
  const buses = await busModel.list();
  const day = ops.dayIn();
  const { rows: schedules } = await db.query('SELECT * FROM route_schedules WHERE active ORDER BY departure_time');
  const results = [];
  for (const r of routes) {
    const rs = allStops.filter((s) => String(s.route_id) === String(r.id));
    const a = rs.find((s) => norm(s.stop_name) === norm(from));
    const b = to ? rs.find((s) => norm(s.stop_name) === norm(to)) : null;
    if (!a || (to && !b)) continue;
    // UP visits stops in stored order; if "to" comes before "from", the trip is DOWN.
    const direction = !b || a.stop_order < b.stop_order ? 'UP' : 'DOWN';
    const ordered = stopsInTravelOrder(rs, direction);
    const total = Math.max(0, ...rs.map((s) => Number(s.minutes_from_start) || 0));
    const minutesAt = (s) => (s.minutes_from_start == null ? null : direction === 'DOWN' ? total - Number(s.minutes_from_start) : Number(s.minutes_from_start));
    const live = [];
    for (const bus of buses.filter((x) => x.active_trip_id && String(x.active_trip_route_id) === String(r.id) && x.active_trip_direction === direction)) {
      const info = await liveBus(bus);
      const atFrom = info.eta && info.eta.stops.find((s) => String(s.stopId) === String(a.id));
      if (atFrom && atFrom.passed) continue; // already gone past this stop
      live.push({ ...info, etaToFrom: atFrom ? { seconds: atFrom.etaSeconds, meters: atFrom.remainingMeters, expectedAt: atFrom.expectedAt } : null });
    }
    live.sort((x, y) => (x.etaToFrom ? x.etaToFrom.seconds : 1e9) - (y.etaToFrom ? y.etaToFrom.seconds : 1e9));
    const now = Date.now();
    const offsetA = minutesAt(a);
    const next = schedules
      .filter((s) => String(s.route_id) === String(r.id) && s.direction === direction)
      .map((s) => {
        const dep = ops.zonedDateTime(day, s.departure_time);
        const atStop = offsetA != null ? new Date(dep.getTime() + offsetA * 60000) : dep;
        return { scheduleId: Number(s.id), departure: dep, atStop, busId: s.bus_id ? Number(s.bus_id) : null };
      })
      .filter((s) => s.atStop.getTime() > now - 5 * 60000)
      .slice(0, 5);
    results.push({
      route: { id: Number(r.id), name: r.route_name, number: r.route_number, type: r.route_type, start: r.start_location, destination: r.destination },
      direction,
      from: { id: Number(a.id), name: a.stop_name },
      to: b ? { id: Number(b.id), name: b.stop_name } : null,
      stopsBetween: b ? Math.abs(ordered.findIndex((s) => s.id === b.id) - ordered.findIndex((s) => s.id === a.id)) : null,
      minutesBetween: b && minutesAt(a) != null && minutesAt(b) != null ? minutesAt(b) - minutesAt(a) : null,
      liveBuses: live,
      nextDepartures: next,
    });
  }
  results.sort((x, y) => (y.liveBuses.length - x.liveBuses.length) || ((x.minutesBetween ?? 999) - (y.minutesBetween ?? 999)));
  res.json({ results });
}

/** GET /passenger/bus/:id : one bus, live, with its route (stops in stored UP order). */
async function bus(req, res) {
  const b = await busModel.findById(req.valid.params.id);
  if (!b) throw AppError.notFound('Bus');
  const routeId = b.active_trip_route_id || b.route_id;
  res.json({ bus: await liveBus(b), route: routeId ? await routeModel.findById(routeId) : null });
}

/** GET /passenger/bus-by-number?number= : find a bus by the number painted on it. */
async function busByNumber(req, res) {
  const norm2 = String(req.valid.query.number).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const all = await busModel.list();
  const found = all.filter((x) => String(x.bus_number).toUpperCase().replace(/[^A-Z0-9]/g, '').includes(norm2)
    || String(x.registration_number || '').toUpperCase().replace(/[^A-Z0-9]/g, '').includes(norm2)).slice(0, 10);
  res.json({ buses: await Promise.all(found.map(liveBus)) });
}

// ---------------- Home, watches ----------------

async function home(req, res) {
  const watches = await passengerService.activeWatches(req.user.id);
  const withBus = await Promise.all(watches.map(async (w) => ({ ...w, bus: await liveBus(await busModel.findById(w.bus_id)) })));
  const { rows } = await db.query('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT read', [req.user.id]);
  const { rows: u } = await db.query('SELECT id, name, email, phone, alarm_style, notifications_enabled FROM users WHERE id = $1', [req.user.id]);
  res.json({ passenger: u[0], watches: withBus, unread: rows[0].n });
}

async function createWatch(req, res) {
  const watch = await passengerService.createWatch(req.user.id, req.valid.body);
  realtime.toUser(req.user.id, 'watch:updated', watch);
  res.status(201).json({ watch });
}
async function updateWatch(req, res) {
  res.json({ watch: await passengerService.updateWatch(req.user.id, req.valid.params.id, req.valid.body) });
}
async function endWatch(req, res) {
  await passengerService.endWatch(req.user.id, req.valid.params.id);
  res.status(204).end();
}
async function shareWatch(req, res) {
  res.json(await passengerService.share(req.user.id, req.valid.params.id));
}

/** POST /passenger/sos { watchId?, busId?, latitude?, longitude?, note? } */
async function sos(req, res) {
  const out = await passengerService.sos(req.user, req.valid.body);
  res.json({ ok: true, ...out, message: 'SOS sent. The depot control room has been alerted with your location.' });
}

/**
 * POST /passenger/location { watchId, latitude, longitude, accuracy, speed?, heading?, timestamp? }
 * Only for a passenger on board a running bus; used by the server only when the crew phone
 * and the ticket machine have both been silent (low network areas).
 */
async function location(req, res) {
  const { watchId, ...point } = req.valid.body;
  const w = await passengerService.getWatch(req.user.id, watchId);
  if (!w.active || w.mode !== 'ONBOARD') throw AppError.badRequest('Location sharing is only for passengers on board.');
  const { rows } = await db.query(`SELECT id FROM trips WHERE bus_id = $1 AND status = 'ACTIVE'`, [w.bus_id]);
  if (!rows[0]) return res.json({ accepted: false, used: false, reason: 'BUS_NOT_RUNNING' });
  const out = await trackingService.processLocation(req.user, { ...point, busId: w.bus_id, tripId: rows[0].id }, { source: 'PASSENGER' });
  return res.json({ accepted: out.accepted, used: out.used !== false && out.reliable !== false });
}

// ---------------- Lost items ----------------

async function reportLost(req, res) {
  const { busId, busNumber, travelDate, item, description, contactPhone } = req.valid.body;
  let bus = null;
  if (busId) bus = await busModel.findById(busId);
  else if (busNumber) {
    const n = busNumber.toUpperCase().replace(/[^A-Z0-9]/g, '');
    bus = (await busModel.list()).find((x) => String(x.bus_number).toUpperCase().replace(/[^A-Z0-9]/g, '') === n) || null;
  }
  const { rows } = await db.query(
    `INSERT INTO lost_items (user_id, bus_id, route_id, bus_number, travel_date, item, description, contact_phone)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [req.user.id, bus ? bus.id : null, bus ? bus.route_id : null, bus ? bus.bus_number : busNumber || null,
      travelDate || ops.dayIn(), item, description || null, contactPhone || null]);
  realtime.toAdmins('lost:new', rows[0]);
  res.status(201).json({ item: rows[0] });
}

async function myLost(req, res) {
  const { rows } = await db.query('SELECT * FROM lost_items WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [req.user.id]);
  res.json({ items: rows });
}

// ---------------- Admin: lost items ----------------

async function lostList(req, res) {
  const { status } = req.valid.query;
  const { rows } = await db.query(
    `SELECT l.*, u.name AS passenger_name, u.phone AS passenger_phone, u.email AS passenger_email, r.route_name, r.route_number
       FROM lost_items l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN routes r ON r.id = l.route_id
      ${status ? 'WHERE l.status = $1' : ''} ORDER BY l.created_at DESC LIMIT 300`, status ? [status] : []);
  res.json({ items: rows });
}

const STATUS_TEXT = {
  FOUND: 'Good news: your item has been found. Contact the depot to collect it.',
  RETURNED: 'Your item has been returned. Thank you for using BusMate.',
  CLOSED: 'Your lost item complaint has been closed.',
  OPEN: 'Your lost item complaint is open again.',
};

async function lostUpdate(req, res) {
  const { status, adminNote } = req.valid.body;
  const { rows } = await db.query(
    `UPDATE lost_items SET status = COALESCE($2, status), admin_note = COALESCE($3, admin_note), updated_at = now()
      WHERE id = $1 RETURNING *`, [req.valid.params.id, status ?? null, adminNote ?? null]);
  const item = rows[0];
  if (!item) throw AppError.notFound('Lost item');
  if (status && item.user_id) {
    const { rows: u } = await db.query('SELECT id AS user_id, fcm_token, notifications_enabled FROM users WHERE id = $1', [item.user_id]);
    await notificationService.notify(u, {
      title: `Lost item: ${item.item}`,
      message: `${STATUS_TEXT[status] || 'Your complaint was updated.'}${adminNote ? ` Note: ${adminNote}` : ''}`,
      type: 'LOST_ITEM', data: { lostItemId: item.id },
    }).catch((e) => console.warn('[notify] lost item:', e.message));
  }
  res.json({ item });
}

// ---------------- Public share page ----------------

/** GET /public/share/:token : what family members see (no login). */
async function publicShare(req, res) {
  const w = await passengerService.publicShare(req.params.token);
  const b = await busModel.findById(w.bus_id);
  const routeId = b.active_trip_route_id || w.route_id;
  const route = routeId ? await routeModel.findById(routeId) : null;
  res.json({
    passengerName: String(w.passenger_name || '').split(' ')[0],
    active: w.active,
    expiresAt: w.share_expires_at,
    boardingStop: w.boarding_stop_name,
    destinationStop: w.destination_stop_name,
    destinationStopId: w.destination_stop_id ? Number(w.destination_stop_id) : null,
    bus: w.active ? await liveBus(b) : { busNumber: b.bus_number, running: false },
    route: route && {
      name: route.route_name, number: route.route_number, path: route.path,
      stops: route.stops.map((s) => ({ id: Number(s.id), name: s.stop_name, latitude: s.latitude, longitude: s.longitude, order: s.stop_order })),
    },
  });
}

module.exports = {
  stops, search, bus, busByNumber, home, createWatch, updateWatch, endWatch, shareWatch, sos, location,
  reportLost, myLost, lostList, lostUpdate, publicShare, liveBus,
};
