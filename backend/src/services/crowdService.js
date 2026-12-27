// Live crowd count from tickets, without any sensor in the bus.
//
//   onboard = passengers on tickets whose destination stop the bus has not reached yet
//             + the conductor's manual correction (pass holders, people without tickets)
//
// Each ticket has a boarding stop and a destination stop (as printed by the ticket machine).
// When the bus passes a stop, tickets ending there are marked "alighted".
const db = require('../config/db');
const realtime = require('./realtime');

/** EMPTY / LOW / MEDIUM / HIGH / FULL from people on board vs seats and total capacity. */
function crowdLevel(onboard, seats, capacity) {
  const s = Math.max(1, Number(seats) || 40);
  const cap = Math.max(s, Number(capacity) || Math.round(s * 1.5));
  if (onboard <= 0) return 'EMPTY';
  if (onboard >= cap) return 'FULL';
  if (onboard > s) return 'HIGH'; // standing passengers
  if (onboard >= s * 0.6) return 'MEDIUM';
  return 'LOW';
}

/** Level from the crew's "bus is N % full" report (100 % = full capacity, standing included). */
function levelFromPercent(p) {
  if (p <= 0) return 'EMPTY';
  if (p <= 40) return 'LOW';
  if (p < 70) return 'MEDIUM';
  if (p < 90) return 'HIGH';
  return 'FULL';
}

const LEVEL_TEXT = {
  EMPTY: 'Empty', LOW: 'Seats available', MEDIUM: 'Filling up', HIGH: 'Standing only', FULL: 'Full',
};

async function current(tripId) {
  const { rows } = await db.query(
    `SELECT t.id, t.bus_id, t.crowd_adjust, t.peak_onboard, t.crowd_percent, t.crowd_set_at, b.seats, b.capacity,
            COALESCE((SELECT sum(passengers) FROM tickets k WHERE k.trip_id = t.id AND NOT k.alighted), 0)::int AS ticketed,
            COALESCE((SELECT sum(passengers) FROM tickets k WHERE k.trip_id = t.id), 0)::int AS issued,
            (SELECT count(*) FROM tickets k WHERE k.trip_id = t.id)::int AS tickets
       FROM trips t JOIN buses b ON b.id = t.bus_id WHERE t.id = $1`, [tripId]);
  const r = rows[0];
  if (!r) return null;
  const seats = Number(r.seats) || 40;
  const cap = Math.max(seats, Number(r.capacity) || Math.round(seats * 1.5));
  if (r.crowd_percent != null) {
    // Crew report "N % full" (no tickets). People on board estimated from the bus capacity.
    const percent = Number(r.crowd_percent);
    const onboard = Math.round((percent / 100) * cap);
    const level = levelFromPercent(percent);
    return {
      tripId: Number(r.id), busId: Number(r.bus_id), onboard, seats, capacity: r.capacity != null ? Number(r.capacity) : null,
      percent, level, levelText: LEVEL_TEXT[level], source: 'CREW', updatedAt: r.crowd_set_at,
      passengersToday: r.issued, tickets: r.tickets, adjust: r.crowd_adjust, peak: Math.max(r.peak_onboard, onboard),
    };
  }
  const onboard = Math.max(0, r.ticketed + r.crowd_adjust);
  return {
    percent: Math.min(100, Math.round((onboard / cap) * 100)),
    source: r.tickets ? 'TICKETS' : null,
    updatedAt: null,
    tripId: Number(r.id),
    busId: Number(r.bus_id),
    onboard,
    seats: Number(r.seats) || 40,
    capacity: r.capacity != null ? Number(r.capacity) : null,
    level: crowdLevel(onboard, r.seats, r.capacity),
    levelText: LEVEL_TEXT[crowdLevel(onboard, r.seats, r.capacity)],
    passengersToday: r.issued,
    tickets: r.tickets,
    adjust: r.crowd_adjust,
    peak: Math.max(r.peak_onboard, onboard),
  };
}

async function publish(tripId, state = null) {
  require('../utils/cache').clear(`crowd:${tripId}`);
  const crowd = await current(tripId);
  if (!crowd) return null;
  require('../utils/cache').clear(`live:${crowd.busId}:`);
  if (crowd.onboard > (state && state.crowd ? state.crowd.peak : 0)) {
    await db.query('UPDATE trips SET peak_onboard = GREATEST(peak_onboard, $2) WHERE id = $1', [tripId, crowd.onboard]);
  }
  if (state) state.crowd = crowd;
  realtime.toBusAndAdmins(crowd.busId, 'bus:crowd', crowd);
  return crowd;
}

/**
 * Store tickets from the crew app (it acts as the ticket machine). Tickets already stored
 * (same clientId, re-sent after a network drop) are skipped. passedStopIds: stops the bus
 * has already passed on this trip; a ticket to one of them is counted as alighted.
 */
async function issue({ trip, crewId, tickets, passedStopIds = new Set() }) {
  let stored = 0;
  for (const t of tickets) {
    const alighted = t.toStopId != null && passedStopIds.has(String(t.toStopId)) && String(t.toStopId) !== String(t.fromStopId);
    const { rowCount } = await db.query(
      `INSERT INTO tickets (trip_id, bus_id, from_stop_id, to_stop_id, passengers, ticket_type, fare, issued_by,
                            issued_at, latitude, longitude, client_id, alighted, alighted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9, now()),$10,$11,$12,$13, CASE WHEN $13 THEN now() END)
       ON CONFLICT (client_id) DO NOTHING`,
      [trip.id, trip.bus_id, t.fromStopId ?? null, t.toStopId ?? null, t.passengers || 1, t.type || 'REGULAR',
        t.fare ?? null, crewId, t.issuedAt ? new Date(t.issuedAt) : null, t.latitude ?? null, t.longitude ?? null,
        t.clientId || null, alighted],
    );
    stored += rowCount;
  }
  return stored;
}

/** Crew report: the bus is `percent` % full (0, 10, 30, 50, 70, 80, 100). */
async function setPercent(tripId, percent) {
  await db.query('UPDATE trips SET crowd_percent = $2, crowd_set_at = now() WHERE id = $1', [tripId, percent]);
}

/** Conductor's correction: + for pass holders / people without a ticket, - when they get down. */
async function adjust(tripId, delta) {
  await db.query('UPDATE trips SET crowd_adjust = GREATEST(crowd_adjust + $2, -500) WHERE id = $1', [tripId, delta]);
}

/** The bus reached / passed these stops: tickets ending there leave the bus. Records a snapshot. */
async function onStopsPassed(trip, stopIds, state) {
  if (!stopIds.length) return null;
  const { rowCount } = await db.query(
    `UPDATE tickets SET alighted = TRUE, alighted_at = now()
      WHERE trip_id = $1 AND NOT alighted AND to_stop_id = ANY($2::bigint[])`, [trip.id, stopIds]);
  const crowd = await publish(trip.id, state);
  if (crowd && !trip.is_simulation) {
    await db.query(
      `INSERT INTO crowd_snapshots (trip_id, bus_id, route_id, stop_id, onboard, seats, percent) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [trip.id, trip.bus_id, trip.route_id, stopIds[stopIds.length - 1], crowd.onboard, crowd.seats, crowd.percent ?? null]);
  }
  return { alighted: rowCount, crowd };
}

module.exports = { crowdLevel, levelFromPercent, LEVEL_TEXT, current, publish, issue, setPercent, adjust, onStopsPassed };
