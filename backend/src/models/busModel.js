const db = require('../config/db');

// A bus on a trip shows that trip's route and crew; otherwise its default route.
const BUS_SELECT = `
  SELECT b.*,
         cu.name          AS conductor_name,
         cd.employee_id   AS conductor_employee_id,
         u.name           AS driver_name,
         d.employee_id    AS driver_employee_id,
         d.phone          AS driver_phone,
         r.route_name,
         r.route_number,
         t.id             AS active_trip_id,
         t.route_id       AS active_trip_route_id,
         t.start_time     AS active_trip_start,
         t.is_simulation  AS active_trip_is_simulation,
         t.direction      AS active_trip_direction,
         COALESCE(t.service_class, b.service_class) AS current_service_class,
         COALESCE(t.is_ac, b.is_ac)                 AS current_is_ac,
         t.start_latitude AS trip_start_latitude,
         t.start_longitude AS trip_start_longitude,
         r.start_location AS route_start,
         r.destination    AS route_destination,
         ll.latitude, ll.longitude, ll.accuracy, ll.speed, ll.heading,
         ll.timestamp     AS location_time,
         ll.received_at   AS location_received_at,
         ll.source        AS location_source,
         ll.is_simulation AS location_is_simulation
    FROM buses b
    LEFT JOIN trips t          ON t.bus_id = b.id AND t.status = 'ACTIVE'
    LEFT JOIN drivers d        ON d.id = COALESCE(t.driver_id, b.driver_id)
    LEFT JOIN users u          ON u.id = d.user_id
    LEFT JOIN drivers cd       ON cd.id = b.conductor_id
    LEFT JOIN users cu         ON cu.id = cd.user_id
    LEFT JOIN routes r         ON r.id = COALESCE(t.route_id, b.route_id)
    LEFT JOIN live_locations ll ON ll.bus_id = b.id`;

async function list() {
  const { rows } = await db.query(`${BUS_SELECT} ORDER BY b.bus_number`);
  return rows;
}

async function findById(id) {
  const { rows } = await db.query(`${BUS_SELECT} WHERE b.id = $1`, [id]);
  return rows[0] || null;
}

async function findByDriverId(driverId) {
  const { rows } = await db.query(`${BUS_SELECT} WHERE b.driver_id = $1 ORDER BY b.bus_number`, [driverId]);
  return rows;
}

async function findByRouteId(routeId) {
  const { rows } = await db.query(`${BUS_SELECT} WHERE b.route_id = $1 ORDER BY b.bus_number`, [routeId]);
  return rows;
}

// driver_id: optional regular driver; any crew member can start duty on any bus.
const FIELDS = ['bus_number', 'registration_number', 'capacity', 'seats', 'bus_type', 'service_class', 'is_ac', 'depot', 'status', 'driver_id', 'conductor_id', 'route_id'];

async function create(data) {
  const cols = FIELDS.filter((f) => data[f] !== undefined);
  const { rows } = await db.query(
    `INSERT INTO buses (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`,
    cols.map((c) => data[c]),
  );
  return findById(rows[0].id);
}

async function update(id, data, client = db) {
  const cols = FIELDS.filter((f) => data[f] !== undefined);
  if (cols.length) {
    const { rowCount } = await client.query(
      `UPDATE buses SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [id, ...cols.map((c) => data[c])],
    );
    if (!rowCount) return null;
  }
  return client === db ? findById(id) : true;
}

async function remove(id) {
  const { rowCount } = await db.query('DELETE FROM buses WHERE id = $1', [id]);
  return rowCount > 0;
}

module.exports = { list, findById, findByDriverId, findByRouteId, create, update, remove };
