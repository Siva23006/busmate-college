const { z } = require('zod');

const id = z.coerce.number().int().positive();
const idParam = z.object({ id });
const optionalId = z.union([id, z.null()]).optional();
const text = (max = 200) => z.string().trim().min(1).max(max);
const optText = (max = 500) => z.string().trim().max(max).optional().nullable();
const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const password = z.string().min(8, 'Password must be at least 8 characters').max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /[0-9]/.test(p), 'Password must have at least one letter and one number')
  .refine((p) => !/^(.)\1+$/.test(p) && !['password1', '12345678a', 'abcd1234', 'qwerty123'].includes(p.toLowerCase()), 'That password is too easy to guess');
const email = z.string().trim().toLowerCase().email();

// ---------- Auth ----------
const login = z.object({
  // Email, driver employee ID, or student ID
  identifier: text(200),
  password: z.string().min(1).max(128),
});
const forgotPassword = z.object({ identifier: text(200) });
const changePassword = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: password,
});
const register = z.object({
  name: text(),
  email,
  phone: optText(30),
  password,
  role: z.enum(['ADMIN', 'DRIVER']),
});
// Passengers sign themselves up. Mobile: 10 digits (+91 / spaces allowed).
const signup = z.object({
  name: text(100),
  phone: z.string().trim().refine((v) => /^\+?\d[\d\s-]{8,15}$/.test(v) && v.replace(/\D/g, '').length >= 10, 'Enter a valid 10-digit mobile number'),
  email,
  password,
});

// ---------- Buses ----------
const busStatus = z.enum(['ACTIVE', 'INACTIVE', 'MAINTENANCE', 'OFFLINE']);
const dutyPhoto = z.string().max(380000)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'The photo is not valid')
  .refine((s) => s.startsWith('/9j/'), 'The photo must be a JPEG'); // base64 of the JPEG header FF D8 FF
const serviceClass = z.enum(['ORDINARY', 'EXPRESS', 'DELUXE', 'ULTRA_DELUXE', 'SLEEPER']);
const busCreate = z.object({
  bus_number: text(50),
  registration_number: optText(50),
  // seats = seated passengers; capacity = seated + standing.
  seats: z.coerce.number().int().min(5).max(120).optional(),
  capacity: z.coerce.number().int().positive().max(200).optional().nullable(),
  bus_type: z.enum(['TOWN', 'MOFUSSIL', 'EXPRESS', 'DELUXE', 'AC']).optional(),
  service_class: serviceClass.optional(),
  is_ac: z.boolean().optional(),
  depot: optText(100),
  status: busStatus.optional(),
  driver_id: optionalId,
  conductor_id: optionalId,
  route_id: optionalId,
});
const busUpdate = busCreate.partial();

// ---------- Routes & stops ----------
const routeCreate = z.object({
  route_name: text(100),
  route_number: optText(20),
  route_type: z.enum(['TOWN', 'MOFUSSIL', 'EXPRESS', 'DELUXE', 'AC']).optional(),
  description: optText(),
  start_location: optText(200),
  destination: optText(200),
  path: z.array(z.tuple([lat, lng])).min(2).max(5000).optional().nullable(),
  active: z.boolean().optional(),
});
const routeUpdate = routeCreate.partial();

const stopCreate = z.object({
  route_id: id,
  stop_name: text(100),
  latitude: lat,
  longitude: lng,
  stop_order: z.coerce.number().int().min(1).optional(),
  geofence_radius: z.coerce.number().int().min(10).max(2000).optional(),
  estimated_time: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'Use HH:MM').optional().nullable(),
  // Timetable minutes from the start terminus (UP direction).
  minutes_from_start: z.coerce.number().int().min(0).max(2880).optional().nullable(),
});
const stopUpdate = stopCreate.omit({ route_id: true }).partial();
const stopReorder = z.object({ stopIds: z.array(id).min(1) });
const stopsQuery = z.object({ routeId: id.optional() });

// ---------- Drivers ----------
const driverCreate = z.object({
  name: text(),
  email: email.optional().nullable(),
  phone: optText(30),
  password,
  employee_id: text(50),
  license_number: optText(50),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  crew_role: z.enum(['DRIVER', 'CONDUCTOR']).optional(),
  depot: optText(100),
  bus_id: optionalId,
});
const driverUpdate = driverCreate.partial().extend({ password: password.optional() });

// ---------- Trips & tracking ----------
const direction = z.enum(['UP', 'DOWN']);
const tripStart = z.object({ busId: id, simulation: z.boolean().optional(), direction: direction.default('UP') });
const tripEnd = z.object({ tripId: id });
const tripsQuery = z.object({
  status: z.enum(['SCHEDULED', 'ACTIVE', 'COMPLETED', 'CANCELLED']).optional(),
  busId: id.optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const point = z.object({
  latitude: lat,
  longitude: lng,
  accuracy: z.coerce.number().min(0).max(100000).nullable().optional(),
  speed: z.coerce.number().min(0).max(100).nullable().optional(),
  heading: z.coerce.number().min(0).max(360).nullable().optional(),
  timestamp: z.union([z.coerce.number(), z.string()]).optional(),
});
// Points saved while offline (low network), sent together.
const locationBatch = z.object({
  busId: id,
  tripId: id,
  source: z.enum(['CREW', 'POS']).optional(),
  points: z.array(point).min(1).max(300),
});

// ---------- Crew ----------
const dutyStart = z.object({
  busId: id.optional(),
  busNumber: z.string().trim().min(2).max(30).optional(),
  routeId: id.optional(),
  direction: direction.default('UP'),
  simulation: z.boolean().optional(),
  serviceClass: serviceClass.optional(),
  isAc: z.boolean().optional(),
  // Face photo from the front camera: a JPEG, base64, at most ~280 KB.
  photo: dutyPhoto.optional(),
  // What the phone's face detector found: OK = one clear face, eyes open, looking at the phone.
  faceCheck: z.enum(['OK', 'NOT_CHECKED']).optional(),
}).refine((v) => v.busId || v.busNumber, { message: 'Enter the bus number' });
const ticketType = z.enum(['REGULAR', 'CONCESSION', 'PASS', 'LUGGAGE', 'FREE']);
const tickets = z.object({
  tripId: id,
  tickets: z.array(z.object({
    clientId: z.string().trim().min(6).max(64),
    fromStopId: id.optional().nullable(),
    toStopId: id.optional().nullable(),
    passengers: z.coerce.number().int().min(1).max(60).default(1),
    type: ticketType.default('REGULAR'),
    fare: z.coerce.number().min(0).max(100000).optional().nullable(),
    issuedAt: z.union([z.coerce.number(), z.string()]).optional(),
    latitude: lat.optional().nullable(),
    longitude: lng.optional().nullable(),
    accuracy: z.coerce.number().min(0).max(100000).optional().nullable(),
  })).min(1).max(500),
});
const crowdLevel = z.object({ tripId: id, percent: z.coerce.number().int().min(0).max(100) });
const timetableQuery = z.object({ direction: direction.default('UP') });
const nearbyQuery = z.object({ lat, lng, radius: z.coerce.number().min(100).max(20000).default(2000) });
const crowdAdjust = z.object({ tripId: id, delta: z.coerce.number().int().min(-60).max(60).refine((v) => v !== 0, 'Use +1 or -1') });
const drivingEvents = z.object({
  tripId: id,
  events: z.array(z.object({
    type: z.enum(['HARSH_BRAKE', 'HARSH_ACCEL']),
    value: z.coerce.number().min(0).max(100).optional().nullable(),        // m/s^2
    speedKmh: z.coerce.number().min(0).max(250).optional().nullable(),
    latitude: lat.optional().nullable(),
    longitude: lng.optional().nullable(),
    at: z.union([z.coerce.number(), z.string()]).optional(),
  })).min(1).max(100),
});

// ---------- Passengers ----------
const passengerStopsQuery = z.object({ q: z.string().trim().max(100).optional(), lat: lat.optional(), lng: lng.optional() });
const searchQuery = z.object({ from: text(100), to: z.string().trim().max(100).optional() });
const busNumberQuery = z.object({ number: z.string().trim().min(2).max(30) });
const routeLiveQuery = z.object({
  number: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9 -]+$/, 'Enter a bus number such as 200'),
  stop: z.string().trim().max(100).optional(),
});
const stopAlarmCreate = z.object({
  stopId: id,
  direction,
  alertMinutes: z.coerce.number().int().min(1).max(60).default(10),
  everyBus: z.boolean().default(false),
});
const watchCreate = z.object({
  busId: id,
  boardingStopId: id.optional().nullable(),
  destinationStopId: id.optional().nullable(),
  mode: z.enum(['WAITING', 'ONBOARD']).default('WAITING'),
  alertMinutes: z.coerce.number().int().min(1).max(60).default(10),
  alertKm: z.coerce.number().min(0.5).max(10).default(2),
});
const watchUpdate = z.object({
  mode: z.enum(['WAITING', 'ONBOARD']).optional(),
  boardingStopId: id.optional().nullable(),
  destinationStopId: id.optional().nullable(),
  alertMinutes: z.coerce.number().int().min(1).max(60).optional(),
  alertKm: z.coerce.number().min(0.5).max(10).optional(),
});
const passengerSos = z.object({
  watchId: id.optional(),
  busId: id.optional(),
  latitude: lat.optional().nullable(),
  longitude: lng.optional().nullable(),
  note: optText(300),
});
const passengerLocation = point.extend({ watchId: id });
const lostCreate = z.object({
  busId: id.optional(),
  busNumber: z.string().trim().max(30).optional(),
  travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  item: text(100),
  description: optText(1000),
  contactPhone: optText(30),
});
const lostQuery = z.object({ status: z.enum(['OPEN', 'FOUND', 'RETURNED', 'CLOSED']).optional() });
const lostUpdate = z.object({
  status: z.enum(['OPEN', 'FOUND', 'RETURNED', 'CLOSED']).optional(),
  adminNote: optText(1000),
});
const passengersQuery = z.object({ q: z.string().trim().max(100).optional() });
const passengerUpdate = z.object({ is_active: z.boolean() });
const hhmm2 = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'Use HH:MM');
const scheduleCreate = z.object({
  direction: direction.default('UP'),
  departure_time: hhmm2,
  bus_id: optionalId,
  active: z.boolean().optional(),
  service_class: serviceClass.nullable().optional(),
  is_ac: z.boolean().nullable().optional(),
});
const scheduleUpdate = z.object({
  direction: direction.optional(),
  departure_time: hhmm2.optional(),
  bus_id: optionalId,
  active: z.boolean().optional(),
  service_class: serviceClass.nullable().optional(),
  is_ac: z.boolean().nullable().optional(),
});

const location = z.object({
  busId: id,
  tripId: id,
  latitude: lat,
  longitude: lng,
  accuracy: z.coerce.number().min(0).max(100000).nullable().optional(),
  speed: z.coerce.number().min(0).max(100).nullable().optional(),       // m/s (100 m/s = 360 km/h cap)
  heading: z.coerce.number().min(0).max(360).nullable().optional(),
  timestamp: z.union([z.coerce.number(), z.string()]).optional(),       // ms epoch or ISO
});

// ---------- Me / settings ----------
const fcmToken = z.object({ token: z.string().min(10).max(4096), alarm: z.boolean().optional() });
const notificationPrefs = z.object({
  enabled: z.boolean().optional(),
  alertMinutes: z.coerce.number().int().min(1).max(60).optional(), // alert this many minutes before my stop
  alarmStyle: z.boolean().optional(), // ring like an alarm (full screen) instead of a normal notification
}).refine((v) => v.enabled !== undefined || v.alertMinutes !== undefined || v.alarmStyle !== undefined, { message: 'Nothing to update' });
const speedLimit = z.coerce.number().int().min(10).max(150);
const alertSettings = z.object({
  defaultSpeedLimitKmh: speedLimit.optional(),
  buses: z.array(z.object({ id, speedLimitKmh: speedLimit.nullable().optional() })).max(500).optional(),
});
const sos = z.object({
  busId: id.optional(),
  latitude: lat.optional(),
  longitude: lng.optional(),
  note: optText(300),
});
const driverDelay = z.object({
  busId: id.optional(),
  kind: z.enum(['TRAFFIC', 'BREAKDOWN', 'LATE', 'OTHER']),
  minutes: z.coerce.number().int().min(1).max(180).optional().nullable(),
  note: optText(300),
});
const reportQuery = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM') });
const updateMe = z.object({
  name: text().optional(),
  email: z.string().trim().email().max(200).optional().or(z.literal('')),
  phone: z.string().trim().max(30).optional(),
});
const chooseStop = z.object({ stopId: id });
const chooseBus = z.object({ busId: id });

const trackQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

// ---------- Transport operations ----------
const hhmm = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'Use HH:MM');
const trackingSignal = z.object({
  busId: id,
  tripId: id.optional().nullable(),
  kind: z.enum(['GPS_OFF', 'GPS_ON', 'APP_STOPPED']),
  latitude: lat.optional().nullable(),
  longitude: lng.optional().nullable(),
});
const parkingPoint = z.object({
  busId: id,
  latitude: lat,
  longitude: lng,
  accuracy: z.coerce.number().min(0).max(100000).nullable().optional(),
  speed: z.coerce.number().min(0).max(100).nullable().optional(),
  heading: z.coerce.number().min(0).max(360).nullable().optional(),
  timestamp: z.union([z.coerce.number(), z.string()]).optional(),
});
const busOnly = z.object({ busId: id });
const todayQuery = z.object({ direction: direction.optional() });
const logsQuery = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  busId: id.optional(),
  type: z.string().regex(/^[A-Z_]{2,30}$/).optional(),
});
const parkingSet = z.union([
  z.object({ clear: z.literal(true) }),
  z.object({
    clear: z.literal(false).optional(),
    name: optText(100),
    latitude: lat,
    longitude: lng,
    radiusM: z.coerce.number().int().min(30).max(2000).optional(),
  }),
]);
const teamCreate = z.object({
  name: text(),
  email,
  phone: optText(30),
  password,
  role: z.enum(['ADMIN', 'TRANSPORT']),
});
const teamUpdate = z.object({
  name: text().optional(),
  phone: optText(30),
  password: password.optional(),
  is_active: z.boolean().optional(),
  role: z.enum(['ADMIN', 'TRANSPORT']).optional(),
});
const bulkStops = z.object({
  stops: z.array(z.object({
    stop_name: text(100),
    latitude: lat,
    longitude: lng,
    estimated_time: hhmm.optional().nullable(),
    minutes_from_start: z.coerce.number().int().min(0).max(2880).optional().nullable(),
    geofence_radius: z.coerce.number().int().min(10).max(2000).optional().nullable(),
  })).min(1).max(200),
  removeMissing: z.boolean().optional(),
});
const opsSettings = z.object({
  lateAlertMinutes: z.coerce.number().int().min(3).max(60).optional(),
  longStopMinutes: z.coerce.number().int().min(3).max(60).optional(),
  offRouteAlertKm: z.coerce.number().min(0.5).max(20).optional(),
  offRouteAlertBothWays: z.boolean().optional(),
  notStartedAlerts: z.boolean().optional(),
});

module.exports = {
  timetableQuery,
  crowdLevel, nearbyQuery,
  trackQuery,
  trackingSignal, parkingPoint, busOnly, todayQuery, logsQuery, parkingSet, teamCreate, teamUpdate, bulkStops, opsSettings,
  idParam, login, forgotPassword, changePassword, register,
  busCreate, busUpdate,
  routeCreate, routeUpdate, stopCreate, stopUpdate, stopReorder, stopsQuery,
  driverCreate, driverUpdate, signup,
  tripStart, tripEnd, tripsQuery, location, locationBatch,
  dutyStart, tickets, crowdAdjust, drivingEvents,
  passengerStopsQuery, searchQuery, busNumberQuery, routeLiveQuery, stopAlarmCreate, watchCreate, watchUpdate, passengerSos, passengerLocation,
  lostCreate, lostQuery, lostUpdate, passengersQuery, passengerUpdate, scheduleCreate, scheduleUpdate,
  fcmToken, notificationPrefs, alertSettings, sos, driverDelay, reportQuery, updateMe, chooseStop, chooseBus,
};
