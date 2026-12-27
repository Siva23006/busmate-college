// CRUD for buses, routes, stops and crew (admin; some reads open to all roles).
const bcrypt = require('bcryptjs');
const fbAuth = require('../services/firebaseAuthService');
const db = require('../config/db');
const AppError = require('../utils/AppError');
const busModel = require('../models/busModel');
const routeModel = require('../models/routeModel');
const driverModel = require('../models/driverModel');
const userModel = require('../models/userModel');
const geometryCache = require('../services/routeGeometryCache');
const roadRouteService = require('../services/roadRouteService');
const trackingService = require('../services/trackingService');
const realtime = require('../services/realtime');

const idOf = (req) => req.valid.params.id;

// ---------------- Buses ----------------
const isStaff = (req) => req.user && ['ADMIN', 'TRANSPORT'].includes(req.user.role);
// Passengers and crew see the bus, not the crew's phone numbers or depot parking details.
const PRIVATE_BUS = ['driver_phone', 'driver_id', 'conductor_id', 'conductor_employee_id', 'driver_employee_id', 'parking_latitude', 'parking_longitude', 'parking_radius', 'parking_state', 'parking_name'];
const publicBus = (b) => Object.fromEntries(Object.entries(b).filter(([k]) => !PRIVATE_BUS.includes(k)));

/**
 * A bus can be given a route or crew only when the depot has entered its seats, total capacity and
 * bus type: passengers see "seats available" and "AC Sleeper", and both would be wrong otherwise.
 */
function checkAssignable(data, current = null) {
  const assigning = ['route_id', 'driver_id', 'conductor_id']
    .some((k) => data[k] != null && (!current || String(data[k]) !== String(current[k])));
  const v = (k) => (data[k] !== undefined ? data[k] : current ? current[k] : null);
  const seats = v('seats'); const capacity = v('capacity');
  if (assigning) {
    const missing = [seats == null && 'seats', capacity == null && 'total capacity', v('service_class') == null && 'bus type'].filter(Boolean);
    if (missing.length) throw AppError.badRequest(`Enter the ${missing.join(', ')} of this bus before assigning a route or crew.`);
  }
  if (seats != null && capacity != null && Number(capacity) < Number(seats)) {
    throw AppError.badRequest('Capacity (seated + standing) cannot be less than the seats.');
  }
}

/** The right role for each place, and one regular bus per crew member. */
async function placeCrew(busId, data) {
  for (const [col, role, label] of [['driver_id', 'DRIVER', 'driver'], ['conductor_id', 'CONDUCTOR', 'conductor']]) {
    if (data[col] == null) continue;
    const d = await driverModel.findById(data[col]);
    if (!d) throw AppError.notFound('Crew member');
    if ((d.crew_role || 'DRIVER') !== role) throw AppError.badRequest(`${d.name} is not a ${label}.`);
    await db.query(`UPDATE buses SET ${col} = NULL WHERE ${col} = $1 AND id <> $2`, [data[col], busId || 0]);
  }
}

const buses = {
  async list(req, res) {
    const list = await busModel.list();
    res.json({ buses: isStaff(req) ? list : list.map(publicBus) });
  },
  async get(req, res) {
    const bus = await busModel.findById(idOf(req));
    if (!bus) throw AppError.notFound('Bus');
    const route = bus.route_id ? await routeModel.findById(bus.route_id) : null;
    res.json({ bus: isStaff(req) ? bus : publicBus(bus), route });
  },
  async create(req, res) {
    checkAssignable(req.valid.body);
    await placeCrew(null, req.valid.body);
    res.status(201).json({ bus: await busModel.create(req.valid.body) });
  },
  async update(req, res) {
    const current = await busModel.findById(idOf(req));
    if (!current) throw AppError.notFound('Bus');
    // b.route_id / b.driver_id come from the bus itself, not from a running trip.
    checkAssignable(req.valid.body, current);
    await placeCrew(idOf(req), req.valid.body);
    const bus = await busModel.update(idOf(req), req.valid.body);
    if (!bus) throw AppError.notFound('Bus');
    realtime.toAdmins('bus:updated', bus);
    res.json({ bus });
  },
  async remove(req, res) {
    const active = await db.query(`SELECT 1 FROM trips WHERE bus_id = $1 AND status = 'ACTIVE'`, [idOf(req)]);
    if (active.rowCount) throw AppError.conflict('End the active trip before deleting this bus.');
    if (!(await busModel.remove(idOf(req)))) throw AppError.notFound('Bus');
    res.status(204).end();
  },
  async location(req, res) {
    const bus = await busModel.findById(idOf(req));
    if (!bus) throw AppError.notFound('Bus');
    res.json({
      busId: bus.id, busNumber: bus.bus_number, status: bus.status, activeTripId: bus.active_trip_id,
      location: bus.latitude == null ? null : {
        latitude: bus.latitude, longitude: bus.longitude, accuracy: bus.accuracy, speed: bus.speed,
        heading: bus.heading, timestamp: bus.location_time, isSimulation: bus.location_is_simulation,
        direction: bus.active_trip_direction,
      },
      // Where the driver actually started this trip (first good GPS fix).
      start: bus.active_trip_id && bus.trip_start_latitude != null
        ? { latitude: bus.trip_start_latitude, longitude: bus.trip_start_longitude } : null,
    });
  },
  async eta(req, res) {
    const bus = await busModel.findById(idOf(req));
    if (!bus) throw AppError.notFound('Bus');
    const eta = bus.active_trip_id ? trackingService.getLatestEta(bus.id) : null;
    res.json({ busId: bus.id, activeTripId: bus.active_trip_id, eta });
  },
};

// ---------------- Routes ----------------
const routes = {
  async list(_req, res) { res.json({ routes: await routeModel.list() }); },
  async get(req, res) {
    const route = await routeModel.findById(idOf(req));
    if (!route) throw AppError.notFound('Route');
    res.json({ route });
  },
  async create(req, res) { res.status(201).json({ route: await routeModel.create(req.valid.body) }); },
  async update(req, res) {
    const route = await routeModel.update(idOf(req), req.valid.body);
    if (!route) throw AppError.notFound('Route');
    geometryCache.invalidate(route.id);
    res.json({ route });
  },
  async remove(req, res) {
    if (!(await routeModel.remove(idOf(req)))) throw AppError.notFound('Route');
    geometryCache.invalidate(idOf(req));
    res.status(204).end();
  },
  async reorderStops(req, res) {
    const ok = await routeModel.reorderStops(idOf(req), req.valid.body.stopIds);
    if (!ok) throw AppError.badRequest('stopIds must list every stop of this route exactly once.');
    geometryCache.invalidate(idOf(req));
    const roadRoute = await roadRouteService.regenerate(idOf(req));
    res.json({ route: await routeModel.findById(idOf(req)), roadRoute });
  },
  /** Admin button "Regenerate road route": rebuild routes.path from the stops via OSRM. */
  async generatePath(req, res) {
    if (!(await routeModel.findById(idOf(req)))) throw AppError.notFound('Route');
    const roadRoute = await roadRouteService.regenerate(idOf(req), { clearOnFailure: false });
    res.json({ route: await routeModel.findById(idOf(req)), roadRoute });
  },
};

// ---------------- Stops ----------------
const stops = {
  async list(req, res) { res.json({ stops: await routeModel.listStops(req.valid.query.routeId) }); },
  async create(req, res) {
    const route = await routeModel.findById(req.valid.body.route_id);
    if (!route) throw AppError.notFound('Route');
    const stop = await routeModel.createStop(req.valid.body);
    geometryCache.invalidate(stop.route_id);
    // The road line now has to pass through the new stop. regenerate() never throws.
    const roadRoute = await roadRouteService.regenerate(stop.route_id);
    res.status(201).json({ stop, roadRoute });
  },
  async update(req, res) {
    const stop = await routeModel.updateStop(idOf(req), req.valid.body);
    if (!stop) throw AppError.notFound('Stop');
    geometryCache.invalidate(stop.route_id);
    // Only a moved or re-ordered stop changes the road line (not a rename or a new radius).
    const moved = ['latitude', 'longitude', 'stop_order'].some((f) => req.valid.body[f] !== undefined);
    const roadRoute = moved ? await roadRouteService.regenerate(stop.route_id) : undefined;
    res.json({ stop, roadRoute });
  },
  async remove(req, res) {
    const removed = await routeModel.removeStop(idOf(req));
    if (!removed) throw AppError.notFound('Stop');
    geometryCache.invalidate(removed.route_id);
    await roadRouteService.regenerate(removed.route_id);
    res.status(204).end();
  },
};

// ---------------- Drivers ----------------
async function assignDriverBus(client, driverId, busId) {
  if (busId === undefined) return;
  const { rows } = await client.query('SELECT crew_role FROM drivers WHERE id = $1', [driverId]);
  const col = rows[0] && rows[0].crew_role === 'CONDUCTOR' ? 'conductor_id' : 'driver_id';
  await client.query('UPDATE buses SET driver_id = NULLIF(driver_id, $1), conductor_id = NULLIF(conductor_id, $1) WHERE $1 IN (driver_id, conductor_id)', [driverId]);
  if (busId) {
    const { rows: bus } = await client.query('SELECT seats, capacity, service_class FROM buses WHERE id = $1', [busId]);
    if (!bus[0]) throw AppError.notFound('Bus');
    checkAssignable({ driver_id: driverId }, bus[0]);
    await client.query(`UPDATE buses SET ${col} = $1 WHERE id = $2`, [driverId, busId]);
  }
}

const drivers = {
  async list(_req, res) { res.json({ drivers: await driverModel.list() }); },
  async get(req, res) {
    const driver = await driverModel.findById(idOf(req));
    if (!driver) throw AppError.notFound('Crew member');
    res.json({ driver });
  },
  async create(req, res) {
    const data = req.valid.body;
    const password_hash = await bcrypt.hash(data.password, 12);
    const id = await db.withTransaction(async (client) => {
      const user = await userModel.create({ ...data, role: 'DRIVER', password_hash }, client);
      const driverId = await driverModel.create(user.id, data, client);
      await assignDriverBus(client, driverId, data.bus_id);
      return driverId;
    });
    const created = await driverModel.findById(id);
    await fbAuth.syncAfterAdminSave(created.user_id, data.password);
    res.status(201).json({ driver: created });
  },
  async update(req, res) {
    const driver = await driverModel.findById(idOf(req));
    if (!driver) throw AppError.notFound('Crew member');
    const data = req.valid.body;
    const userData = { name: data.name, email: data.email, phone: data.phone };
    if (data.password) {
      userData.password_hash = await bcrypt.hash(data.password, 12);
      userData.token_version_bump = true; // the old login on that phone stops working
    }
    if (data.status) userData.is_active = data.status === 'ACTIVE';
    await db.withTransaction(async (client) => {
      await userModel.update(driver.user_id, userData, client);
      await driverModel.update(driver.id, data, client);
      await assignDriverBus(client, driver.id, data.bus_id);
    });
    await fbAuth.syncAfterAdminSave(driver.user_id, data.password);
    res.json({ driver: await driverModel.findById(driver.id) });
  },
};

module.exports = { buses, routes, stops, drivers };
