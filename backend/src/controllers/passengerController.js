// Passenger app: find a bus between two stops, track it live (ETA, crowd, driver messages),
// set a stop alert, share the trip, SOS, lend GPS as a backup source, lost item complaints.
const db = require('../config/db');
const AppError = require('../utils/AppError');
const busModel = require('../models/busModel');
const routeModel = require('../models/routeModel');
const trackingService = require('../services/trackingService');
const crowdService = require('../services/crowdService');
const passengerService = require('../services/passengerService');
const stopAlarmService = require('../services/stopAlarmService');
const ops = require('../services/opsService');
const notificationService = require('../services/notificationService');
const realtime = require('../services/realtime');
const { stopsInTravelOrder } = require('../services/etaEngine');

const norm = (s) => String(s || '').trim().toLowerCase();
const cache = require('../utils/cache');

// Shared, short-lived copies of what every passenger screen needs (see utils/cache.js).
const net = {
  routes: () => cache.memo('net:routes', 30000, () => routeModel.list()),
  stops: () => cache.memo('net:stops', 30000, () => routeModel.listStops()),
  schedules: () => cache.memo('net:schedules', 30000, async () => (await db.query('SELECT * FROM route_schedules WHERE active ORDER BY departure_time')).rows),
  buses: () => cache.memo('buses', 2000, () => busModel.list()),
};

const CLASS_TEXT = { ORDINARY: 'Ordinary', EXPRESS: 'Express', DELUXE: 'Deluxe', ULTRA_DELUXE: 'Ultra Deluxe', SLEEPER: 'Sleeper' };
/** "AC Sleeper", "Non-AC Ultra Deluxe", "Ordinary". */
function classLabel(sc, ac) {
  const c = CLASS_TEXT[sc] || 'Ordinary';
  if (ac) return `AC ${c === 'Ordinary' ? 'Bus' : c}`;
  return sc === 'ULTRA_DELUXE' || sc === 'SLEEPER' || sc === 'DELUXE' ? `Non-AC ${c}` : c;
}
const busClass = (sc, ac) => ({ serviceClass: sc || 'ORDINARY', isAc: !!ac, label: classLabel(sc, ac) });

/** Live summary of one bus for passengers (position, ETA counted down in low network, crowd, last message). */
function liveBus(bus) {
  // Hundreds of phones ask about the same bus: one answer per bus and GPS point, for up to 1 s.
  const at = bus.location_received_at ? new Date(bus.location_received_at).getTime() : 0;
  return cache.memo(`live:${bus.id}:${bus.active_trip_id || 0}:${at}`, 1000, () => buildLiveBus(bus));
}

/** Where the bus is, in words a passenger knows: "Near Tada", "Tada → Gummidipoondi". */
function placeOf(eta) {
  if (!eta || !eta.stops.length) return null;
  const nextIdx = eta.stops.findIndex((s) => !s.passed);
  if (nextIdx < 0) return { last: eta.stops[eta.stops.length - 1].stopName, next: null, text: `Reached ${eta.stops[eta.stops.length - 1].stopName}` };
  const next = eta.stops[nextIdx];
  const last = nextIdx > 0 ? eta.stops[nextIdx - 1] : null;
  const text = next.remainingMeters != null && next.remainingMeters < 1500 ? `Near ${next.stopName}`
    : last ? `Crossed ${last.stopName}, next ${next.stopName}` : `Going to ${next.stopName}`;
  return { last: last ? last.stopName : null, next: next.stopName, nextMeters: next.remainingMeters ?? null, text };
}

async function buildLiveBus(bus) {
  const active = !!bus.active_trip_id;
  const eta = active ? trackingService.getPassengerEta(bus.id, bus.location_received_at) : null;
  const crowd = active ? await cache.memo(`crowd:${bus.active_trip_id}`, 3000, () => crowdService.current(bus.active_trip_id)) : null;
  const { rows: msg } = active
    ? await cache.memo(`msg:${bus.active_trip_id}`, 5000, () => db.query(
      `SELECT kind, minutes, message, created_at FROM trip_messages
        WHERE trip_id = $1 AND kind <> 'SOS' ORDER BY created_at DESC LIMIT 1`, [bus.active_trip_id]))
    : { rows: [] };
  return {
    id: Number(bus.id),
    busNumber: bus.bus_number,
    busType: bus.bus_type,
    busClass: busClass(bus.current_service_class || bus.service_class, bus.current_is_ac ?? bus.is_ac),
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
    place: placeOf(eta),
    seats: bus.seats, capacity: bus.capacity,
    crowd: crowd && { onboard: crowd.onboard, seats: crowd.seats, capacity: crowd.capacity, level: crowd.level, levelText: crowd.levelText, percent: crowd.percent ?? null, updatedAt: crowd.updatedAt || null },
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
  const allStops = await net.stops();
  const routes = (await net.routes()).filter((r) => r.active);
  const buses = await net.buses();
  const day = ops.dayIn();
  const schedules = await net.schedules();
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
      const atTo = b && info.eta && info.eta.stops.find((s) => String(s.stopId) === String(b.id));
      live.push({ ...info, etaToFrom: atFrom ? { seconds: atFrom.etaSeconds, meters: atFrom.remainingMeters, expectedAt: atFrom.expectedAt } : null,
        etaToDestination: atTo ? { seconds: atTo.etaSeconds, meters: atTo.remainingMeters, expectedAt: atTo.expectedAt } : null });
    }
    live.sort((x, y) => (x.etaToFrom ? x.etaToFrom.seconds : 1e9) - (y.etaToFrom ? y.etaToFrom.seconds : 1e9));
    const now = Date.now();
    const offsetA = minutesAt(a);
    const next = schedules
      .filter((s) => String(s.route_id) === String(r.id) && s.direction === direction)
      .map((s) => {
        const dep = ops.zonedDateTime(day, s.departure_time);
        const atStop = offsetA != null ? new Date(dep.getTime() + offsetA * 60000) : dep;
        return { scheduleId: Number(s.id), departure: dep, atStop, busId: s.bus_id ? Number(s.bus_id) : null, busClass: busClass(s.service_class, s.is_ac) };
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
  // The bus that gets the passenger there first, over all routes ("Fastest").
  const all = results.flatMap((r) => r.liveBuses).filter((x) => (x.etaToDestination || x.etaToFrom));
  if (all.length > 1) {
    const secs = (x) => (x.etaToDestination || x.etaToFrom).seconds;
    all.reduce((m, x) => (secs(x) < secs(m) ? x : m)).fastest = true;
  }
  results.sort((x, y) => (y.liveBuses.length - x.liveBuses.length) || ((x.minutesBetween ?? 999) - (y.minutesBetween ?? 999)));
  res.json({ results });
}

const R = 6371000;
function meters(aLat, aLng, bLat, bLng) {
  const toR = Math.PI / 180;
  const dLat = (bLat - aLat) * toR; const dLng = (bLng - aLng) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * toR) * Math.cos(bLat * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * GET /passenger/nearby?lat=&lng=&radius= : the bus stops / bus stands nearest to the passenger
 * (one entry per stop name, up to 6 within `radius` m, else the nearest 3), and for each the buses
 * coming there now (with ETA, crowd, direction "A → B") and the next timetable departures.
 */
async function nearby(req, res) {
  const { lat, lng, radius } = req.valid.query;
  const allStops = await net.stops();
  const routes = new Map((await net.routes()).filter((r) => r.active).map((r) => [String(r.id), r]));
  const byName = new Map();
  for (const s of allStops) {
    if (!routes.has(String(s.route_id))) continue;
    const d = meters(lat, lng, Number(s.latitude), Number(s.longitude));
    const key = norm(s.stop_name);
    const e = byName.get(key) || { name: s.stop_name, latitude: Number(s.latitude), longitude: Number(s.longitude), distance: d, stops: [] };
    if (d < e.distance) Object.assign(e, { latitude: Number(s.latitude), longitude: Number(s.longitude), distance: d });
    e.stops.push(s);
    byName.set(key, e);
  }
  let list = [...byName.values()].sort((a, b) => a.distance - b.distance);
  const within = list.filter((e) => e.distance <= radius);
  list = (within.length ? within : list).slice(0, within.length ? 6 : 3);

  // Only the buses running on routes that serve these stops.
  const nearRoutes = new Set(list.flatMap((e) => e.stops.map((s) => String(s.route_id))));
  const buses = (await net.buses()).filter((b) => b.active_trip_id && nearRoutes.has(String(b.active_trip_route_id)));
  const live = new Map();
  await Promise.all(buses.map(async (b) => live.set(String(b.id), await liveBus(b))));
  const day = ops.dayIn();
  const schedules = await net.schedules();
  const now = Date.now();

  const out = list.map((e) => {
    const coming = [];
    const departures = [];
    for (const s of e.stops) {
      const r = routes.get(String(s.route_id));
      const rs = allStops.filter((x) => String(x.route_id) === String(r.id));
      const ordered = [...rs].sort((a, b) => a.stop_order - b.stop_order);
      const first = ordered[0]; const last = ordered[ordered.length - 1];
      const total = Math.max(0, ...rs.map((x) => Number(x.minutes_from_start) || 0));
      for (const b of buses.filter((x) => String(x.active_trip_route_id) === String(r.id))) {
        const info = live.get(String(b.id));
        const at = info.eta && info.eta.stops.find((x) => String(x.stopId) === String(s.id));
        if (!at || at.passed) continue;
        const dir = info.direction;
        coming.push({
          ...info,
          towards: dir === 'DOWN' ? first.stop_name : last.stop_name,
          stopId: Number(s.id),
          etaToStop: { seconds: at.etaSeconds, meters: at.remainingMeters, expectedAt: at.expectedAt },
        });
      }
      for (const sc of schedules.filter((x) => String(x.route_id) === String(r.id))) {
        const m = s.minutes_from_start == null ? 0 : (sc.direction === 'DOWN' ? total - Number(s.minutes_from_start) : Number(s.minutes_from_start));
        const dep = ops.zonedDateTime(day, sc.departure_time);
        const atStop = new Date(dep.getTime() + m * 60000);
        if (atStop.getTime() < now - 2 * 60000 || atStop.getTime() > now + 6 * 3600000) continue;
        if ((sc.direction === 'UP' && s.id === last.id) || (sc.direction === 'DOWN' && s.id === first.id)) continue; // ends here
        departures.push({
          routeId: Number(r.id), routeNumber: r.route_number, routeName: r.route_name, routeType: r.route_type, direction: sc.direction,
          towards: sc.direction === 'DOWN' ? first.stop_name : last.stop_name, departure: dep, atStop,
          busClass: busClass(sc.service_class, sc.is_ac),
        });
      }
    }
    coming.sort((a, b) => a.etaToStop.seconds - b.etaToStop.seconds);
    departures.sort((a, b) => a.atStop - b.atStop);
    return {
      name: e.name, latitude: e.latitude, longitude: e.longitude, distanceMeters: Math.round(e.distance),
      walkMinutes: Math.max(1, Math.round(e.distance / 75)),
      routes: [...new Set(e.stops.map((s) => routes.get(String(s.route_id)).route_number).filter(Boolean))],
      buses: coming.slice(0, 8),
      nextDepartures: departures.slice(0, 6),
    };
  });
  res.json({ stops: out });
}

/**
 * GET /passenger/route-live?number=200&stop=Gummidipoondi : everything about one bus number, both ways.
 *   running  : buses that have started, with where they are now ("Near Tada") and, if a stop is given,
 *              the time they reach it (soonest first; buses that already passed it are listed last)
 *   upcoming : departures in the next 8 hours that have not started yet
 */
async function routeLive(req, res) {
  const { number, stop } = req.valid.query;
  const clean = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const q = clean(number);
  const [allRoutes, allStops, schedules, allBuses] = await Promise.all([net.routes(), net.stops(), net.schedules(), net.buses()]);
  const active = allRoutes.filter((r) => r.active);
  const routes = active.filter((r) => clean(r.route_number) === q);
  if (!routes.length) {
    // Nothing with that number: offer the numbers that start with it.
    const near = q ? active.filter((r) => clean(r.route_number).startsWith(q)) : [];
    res.json({ routes: [], suggestions: near.slice(0, 8).map((r) => ({ number: r.route_number, name: r.route_name })) });
    return;
  }
  const day = ops.dayIn();
  const now = Date.now();
  const ids = routes.map((r) => r.id);
  const { rows: started } = await cache.memo(`started:${day}:${ids.join(',')}`, 3000, () => db.query(
    'SELECT schedule_id FROM trips WHERE route_id = ANY($1::bigint[]) AND trip_date = $2 AND schedule_id IS NOT NULL', [ids, day]));
  const startedIds = new Set(started.map((t) => String(t.schedule_id)));
  const plate = new Map(allBuses.map((x) => [String(x.id), x]));

  const out = await Promise.all(routes.map(async (r) => {
    const rs = allStops.filter((s) => String(s.route_id) === String(r.id)).sort((x, y) => x.stop_order - y.stop_order);
    const total = Math.max(0, ...rs.map((s) => Number(s.minutes_from_start) || 0));
    const mine = stop ? rs.find((s) => norm(s.stop_name) === norm(stop)) : null;
    const end = (dir) => (dir === 'DOWN' ? rs[0] : rs[rs.length - 1]);
    const begin = (dir) => (dir === 'DOWN' ? rs[rs.length - 1] : rs[0]);
    const running = await Promise.all(allBuses
      .filter((x) => x.active_trip_id && String(x.active_trip_route_id) === String(r.id))
      .map(async (x) => {
        const info = await liveBus(x);
        const at = mine && info.eta && info.eta.stops.find((s) => String(s.stopId) === String(mine.id));
        return {
          ...info,
          towards: end(info.direction) ? end(info.direction).stop_name : null,
          startedAt: x.active_trip_start,
          etaToStop: at && !at.passed ? { seconds: at.etaSeconds, meters: at.remainingMeters, expectedAt: at.expectedAt } : null,
          passedStop: !!(at && at.passed),
        };
      }));
    running.sort((x, y) => (x.passedStop - y.passedStop) || ((x.etaToStop ? x.etaToStop.seconds : 1e9) - (y.etaToStop ? y.etaToStop.seconds : 1e9)));
    const coming = running.filter((x) => x.etaToStop);
    if (coming.length > 1) coming[0].fastest = true;
    // Today's and tomorrow's departures, so the first morning buses show late in the evening too.
    const upcoming = [0, 1].flatMap((dayOffset) => schedules
      .filter((s) => String(s.route_id) === String(r.id) && !(dayOffset === 0 && startedIds.has(String(s.id))))
      .filter((s) => !mine || String(end(s.direction).id) !== String(mine.id)) // it ends at this stop
      .map((s) => {
        const departure = new Date(ops.zonedDateTime(day, s.departure_time).getTime() + dayOffset * 86400000);
        const m = !mine || mine.minutes_from_start == null ? 0
          : s.direction === 'DOWN' ? total - Number(mine.minutes_from_start) : Number(mine.minutes_from_start);
        const b = s.bus_id ? plate.get(String(s.bus_id)) : null;
        return {
          scheduleId: Number(s.id), direction: s.direction, departure, atStop: mine ? new Date(departure.getTime() + m * 60000) : null,
          from: begin(s.direction).stop_name, towards: end(s.direction).stop_name, busNumber: b ? b.bus_number : null,
          busClass: busClass(s.service_class || (b && b.service_class), s.is_ac ?? (b && b.is_ac)),
          late: departure.getTime() < now, // should have left already
        };
      }))
      .filter((s) => s.departure.getTime() > now - 20 * 60000 && s.departure.getTime() < now + 8 * 3600000)
      .sort((x, y) => (x.atStop || x.departure) - (y.atStop || y.departure))
      .slice(0, 16);
    return {
      id: Number(r.id), number: r.route_number, name: r.route_name, start: rs[0] ? rs[0].stop_name : r.start_location,
      destination: rs.length ? rs[rs.length - 1].stop_name : r.destination, minutes: total,
      stops: rs.map((s) => ({ id: Number(s.id), name: s.stop_name, latitude: Number(s.latitude), longitude: Number(s.longitude) })),
      stop: mine ? { id: Number(mine.id), name: mine.stop_name } : null,
      running, upcoming,
    };
  }));
  res.json({ routes: out, suggestions: [] });
}

// ---------------- Stop alarms ----------------
async function listAlarms(req, res) { res.json({ alarms: await stopAlarmService.list(req.user.id) }); }
async function createAlarm(req, res) { res.status(201).json({ alarm: await stopAlarmService.create(req.user.id, req.valid.body) }); }
async function removeAlarm(req, res) { await stopAlarmService.remove(req.user.id, req.valid.params.id); res.status(204).end(); }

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
  if (!norm2) { res.json({ buses: [] }); return; }
  const clean = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const all = await net.buses();
  // "200" means route 200 first (running buses on top), then number plates containing 200.
  const byRoute = all.filter((x) => clean(x.route_number) === norm2).sort((x, y) => !!y.active_trip_id - !!x.active_trip_id);
  const byPlate = all.filter((x) => !byRoute.includes(x) && (clean(x.bus_number).includes(norm2) || clean(x.registration_number).includes(norm2)));
  const found = [...byRoute, ...byPlate].slice(0, 20);
  res.json({ buses: await Promise.all(found.map(liveBus)) });
}

// ---------------- Home, watches ----------------

async function home(req, res) {
  const watches = await passengerService.activeWatches(req.user.id);
  const alarms = await stopAlarmService.list(req.user.id);
  const withBus = await Promise.all(watches.map(async (w) => ({ ...w, bus: await liveBus(await busModel.findById(w.bus_id)) })));
  const { rows } = await db.query('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT read', [req.user.id]);
  const { rows: u } = await db.query('SELECT id, name, email, phone, alarm_style, notifications_enabled FROM users WHERE id = $1', [req.user.id]);
  res.json({ passenger: u[0], watches: withBus, alarms, unread: rows[0].n });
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
  // Sent twice (double tap, or retry on a weak network): keep the first report.
  const { rows: same } = await db.query(
    `SELECT * FROM lost_items WHERE user_id = $1 AND item = $2 AND bus_number IS NOT DISTINCT FROM $3 AND created_at > now() - interval '2 minutes' LIMIT 1`,
    [req.user.id, item, bus ? bus.bus_number : busNumber || null]);
  if (same[0]) { res.status(200).json({ item: same[0] }); return; }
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

// ---------------- All-day timetable (like "Where is my Train") ----------------

/** GET /passenger/routes : every active route with its two directions and today's departure counts. */
async function routesList(_req, res) {
  const [routes, stops, schedules] = await Promise.all([net.routes(), net.stops(), net.schedules()]);
  const out = routes.filter((r) => r.active).map((r) => {
    const rs = stops.filter((s) => String(s.route_id) === String(r.id)).sort((a, b) => a.stop_order - b.stop_order);
    const sc = schedules.filter((x) => String(x.route_id) === String(r.id));
    const total = Math.max(0, ...rs.map((s) => Number(s.minutes_from_start) || 0));
    return {
      id: Number(r.id), number: r.route_number, name: r.route_name, type: r.route_type,
      operator: /SETC/i.test(r.description || '') ? 'SETC' : 'TNSTC',
      first: rs[0] ? rs[0].stop_name : r.start_location, last: rs.length ? rs[rs.length - 1].stop_name : r.destination,
      stops: rs.length, minutes: total,
      departures: { UP: sc.filter((x) => x.direction === 'UP').length, DOWN: sc.filter((x) => x.direction === 'DOWN').length },
    };
  }).sort((a, b) => String(a.number).localeCompare(String(b.number), 'en', { numeric: true }));
  res.json({ routes: out });
}

/**
 * GET /passenger/routes/:id/timetable?direction=UP|DOWN : every departure of the day (first to last),
 * each with the time at every stop and, for today's buses, the live status:
 *   SCHEDULED (not yet due) · RUNNING (with minutes late / early and where it is) · ARRIVED · NO_LIVE (due, but no app signal)
 */
async function timetable(req, res) {
  const routeId = String(req.valid.params.id);
  const direction = req.valid.query.direction;
  const [routes, stops, schedules] = await Promise.all([net.routes(), net.stops(), net.schedules()]);
  const route = routes.find((r) => String(r.id) === routeId && r.active);
  if (!route) throw AppError.notFound('Route');
  const rs = stops.filter((s) => String(s.route_id) === routeId).sort((a, b) => a.stop_order - b.stop_order);
  const total = Math.max(0, ...rs.map((s) => Number(s.minutes_from_start) || 0));
  const ordered = direction === 'DOWN' ? [...rs].reverse() : rs;
  const offset = (s) => (s.minutes_from_start == null ? null
    : direction === 'DOWN' ? total - Number(s.minutes_from_start) : Number(s.minutes_from_start));

  const day = ops.dayIn();
  const { rows: trips } = await db.query(
    `SELECT t.id, t.schedule_id, t.status, t.bus_id, t.start_time, t.end_time, b.bus_number
       FROM trips t JOIN buses b ON b.id = t.bus_id
      WHERE t.route_id = $1 AND t.direction = $2 AND t.trip_date = $3 AND t.schedule_id IS NOT NULL`,
    [routeId, direction, day]);
  const tripBySchedule = new Map(trips.map((t) => [String(t.schedule_id), t]));
  const buses = await net.buses();
  const busNo = new Map(buses.map((b) => [String(b.id), b.bus_number]));
  const now = Date.now();

  const departures = [];
  for (const sc of schedules.filter((x) => String(x.route_id) === routeId && x.direction === direction)) {
    const dep = ops.zonedDateTime(day, sc.departure_time);
    const arrive = new Date(dep.getTime() + total * 60000);
    const t = tripBySchedule.get(String(sc.id));
    let status = 'SCHEDULED';
    let live = null;
    if (t && t.status === 'ACTIVE') {
      status = 'RUNNING';
      const bus = buses.find((b) => String(b.id) === String(t.bus_id));
      const info = bus ? await liveBus(bus) : null;
      const next = info && info.eta && info.eta.stops.find((x) => !x.passed);
      let lateMinutes = null;
      if (next) {
        const st = ordered.find((s) => String(s.id) === String(next.stopId));
        if (st && offset(st) != null) {
          const planned = dep.getTime() + offset(st) * 60000;
          lateMinutes = Math.round((new Date(next.expectedAt).getTime() - planned) / 60000);
        }
      }
      live = {
        busId: Number(t.bus_id), tripId: Number(t.id),
        nextStopId: next ? Number(next.stopId) : null, nextStop: next ? next.stopName : null,
        passedStopIds: info && info.eta ? info.eta.stops.filter((x) => x.passed).map((x) => Number(x.stopId)) : [],
        expected: info && info.eta ? Object.fromEntries(info.eta.stops.filter((x) => !x.passed).map((x) => [x.stopId, x.expectedAt])) : {},
        lateMinutes, estimated: !!(info && info.eta && info.eta.estimated),
        crowd: info && info.crowd ? { percent: info.crowd.percent, levelText: info.crowd.levelText, level: info.crowd.level } : null,
        busClass: info ? info.busClass : null,
      };
    } else if (t && t.status === 'COMPLETED') {
      status = 'ARRIVED';
    } else if (now > dep.getTime() + 10 * 60000) {
      status = now > arrive.getTime() ? 'DONE' : 'NO_LIVE';
    }
    departures.push({
      scheduleId: Number(sc.id), departure: dep, arrival: arrive, time: String(sc.departure_time).slice(0, 5),
      busNumber: t ? t.bus_number : (sc.bus_id ? busNo.get(String(sc.bus_id)) || null : null),
      busClass: (live && live.busClass) || busClass(sc.service_class, sc.is_ac),
      status, live,
    });
  }
  departures.sort((a, b) => a.departure - b.departure);
  res.json({
    route: { id: Number(route.id), number: route.route_number, name: route.route_name, minutes: total },
    direction, from: ordered[0] ? ordered[0].stop_name : null, to: ordered.length ? ordered[ordered.length - 1].stop_name : null,
    stops: ordered.map((s) => ({ id: Number(s.id), name: s.stop_name, minutes: offset(s) })),
    departures,
  });
}

module.exports = {
  routeLive, listAlarms, createAlarm, removeAlarm,
  routesList,
  timetable,
  nearby,
  stops, search, bus, busByNumber, home, createWatch, updateWatch, endWatch, shareWatch, sos, location,
  reportLost, myLost, lostList, lostUpdate, publicShare, liveBus,
};
