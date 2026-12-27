/** TRANSPORT = depot staff: tracking, alerts, logs, reports; cannot edit buses, routes or people. */
export type Role = "ADMIN" | "TRANSPORT" | "DRIVER" | "PASSENGER";
export type BusStatus = "ACTIVE" | "INACTIVE" | "MAINTENANCE" | "OFFLINE";
export type TripStatus = "SCHEDULED" | "ACTIVE" | "COMPLETED" | "CANCELLED";
export type Severity = "INFO" | "WARNING" | "CRITICAL";
/** UP = start terminus -> destination (stops in stored order). DOWN = the reverse. */
export type TripDirection = "UP" | "DOWN";
export type AccuracyLevel = "EXCELLENT" | "GOOD" | "FAIR" | "POOR" | "UNKNOWN";
export type BusType = "TOWN" | "MOFUSSIL" | "EXPRESS" | "DELUXE" | "AC";
export type CrewRole = "DRIVER" | "CONDUCTOR";
/** EMPTY · LOW "Seats available" · MEDIUM "Filling up" · HIGH "Standing only" · FULL "Full". */
export type CrowdLevel = "EMPTY" | "LOW" | "MEDIUM" | "HIGH" | "FULL";
/** Who sent the live position: CREW phone, POS (ticket machine) or a PASSENGER phone (backup). */
export type LocationSource = "CREW" | "POS" | "PASSENGER";

export interface User {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  role: Role;
  created_at?: string;
}

export interface Bus {
  id: number;
  bus_number: string;
  registration_number: string | null;
  bus_type: BusType | null;
  service_class?: ServiceClass | null;
  is_ac?: boolean | null;
  current_service_class?: ServiceClass | null;
  current_is_ac?: boolean | null;
  /** Seated passengers. */
  seats: number | null;
  /** Seated + standing. */
  capacity: number | null;
  depot: string | null;
  status: BusStatus;
  driver_id: number | null;
  conductor_id?: number | null;
  conductor_name?: string | null;
  /** Default route. */
  route_id: number | null;
  is_demo: boolean;
  driver_name: string | null;
  driver_employee_id?: string | null;
  driver_phone: string | null;
  route_name: string | null;
  route_number: string | null;
  active_trip_id: number | null;
  active_trip_route_id?: number | null;
  active_trip_start: string | null;
  active_trip_is_simulation: boolean | null;
  active_trip_direction: TripDirection | null;
  trip_start_latitude?: number | null;
  trip_start_longitude?: number | null;
  route_start?: string | null;
  route_destination?: string | null;
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  location_time: string | null;
  location_received_at?: string | null;
  location_source?: LocationSource | null;
  location_is_simulation: boolean | null;
  speed_limit_kmh?: number | null;
  /** Depot parking (null = not set). */
  parking_name?: string | null;
  parking_latitude?: number | null;
  parking_longitude?: number | null;
  parking_radius_m?: number | null;
  parking_state?: ParkingState | null;
  parking_state_at?: string | null;
}

/** PARKED: inside its parking area · TO_PARKING: driving there after a trip · NOT_PARKED: left outside. */
export type ParkingState = "PARKED" | "TO_PARKING" | "NOT_PARKED";

export interface Stop {
  id: number;
  route_id: number;
  stop_name: string;
  latitude: number;
  longitude: number;
  stop_order: number;
  geofence_radius: number;
  estimated_time: string | null;
  /** Timetable minutes from the start terminus (UP direction). */
  minutes_from_start: number | null;
}

export interface Route {
  id: number;
  route_name: string;
  route_number: string | null;
  route_type: BusType | null;
  description: string | null;
  start_location: string | null;
  destination: string | null;
  path: [number, number][] | null;
  active: boolean;
  is_demo: boolean;
  stop_count?: number;
  buses?: { id: number; bus_number: string }[] | null;
  stops?: Stop[];
}

/** A timetable departure (GET /routes/:id/schedules). departure_time is "HH:MM:SS". */
/** Bus type passengers see: Ordinary / Express / Deluxe / Ultra Deluxe / Sleeper (+ AC or Non-AC). */
export type ServiceClass = "ORDINARY" | "EXPRESS" | "DELUXE" | "ULTRA_DELUXE" | "SLEEPER";
export const SERVICE_CLASSES: { value: ServiceClass; label: string }[] = [
  { value: "ORDINARY", label: "Ordinary" }, { value: "EXPRESS", label: "Express" }, { value: "DELUXE", label: "Deluxe" },
  { value: "ULTRA_DELUXE", label: "Ultra Deluxe" }, { value: "SLEEPER", label: "Sleeper" },
];
/** "AC Sleeper", "Non-AC Ultra Deluxe", "Ordinary". */
export function busClassLabel(sc: ServiceClass | string | null | undefined, ac: boolean | null | undefined): string {
  const t = SERVICE_CLASSES.find((c) => c.value === sc)?.label ?? "Ordinary";
  if (ac) return `AC ${t === "Ordinary" ? "Bus" : t}`;
  return sc === "DELUXE" || sc === "ULTRA_DELUXE" || sc === "SLEEPER" ? `Non-AC ${t}` : t;
}

export interface Schedule {
  service_class?: ServiceClass | null;
  is_ac?: boolean | null;
  id: number;
  route_id: number;
  direction: TripDirection;
  departure_time: string;
  bus_id: number | null;
  bus_number: string | null;
  active: boolean;
  created_at?: string;
}

/** Crew member (drivers table row): a driver or a conductor. employee_id = staff ID. */
export interface Driver {
  id: number;
  user_id: number;
  name: string;
  email: string | null;
  phone: string | null;
  employee_id: string;
  license_number: string | null;
  status: "ACTIVE" | "INACTIVE";
  crew_role: CrewRole;
  depot: string | null;
  is_active: boolean;
  bus_id: number | null;
  bus_number: string | null;
  active_trip_id: number | null;
  created_at?: string;
}
export type Crew = Driver;

export interface Passenger {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  trips_tracked: number;
  last_used: string | null;
}

export type LostStatus = "OPEN" | "FOUND" | "RETURNED" | "CLOSED";
export interface LostItem {
  id: number;
  user_id: number;
  bus_id: number | null;
  trip_id: number | null;
  route_id: number | null;
  bus_number: string | null;
  travel_date: string | null;
  item: string;
  description: string | null;
  contact_phone: string | null;
  status: LostStatus;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
  passenger_name?: string | null;
  passenger_phone?: string | null;
  passenger_email?: string | null;
  route_name?: string | null;
  route_number?: string | null;
}

export interface Trip {
  id: number;
  bus_id: number | null;
  bus_number: string | null;
  driver_id: number | null;
  driver_name: string | null;
  route_id: number | null;
  route_name: string | null;
  trip_date: string;
  start_time: string | null;
  end_time: string | null;
  status: TripStatus;
  distance_meters: number | null;
  duration_seconds: number | null;
  is_simulation: boolean;
  direction: TripDirection;
  route_start?: string | null;
  route_destination?: string | null;
  start_latitude?: number | null;
  start_longitude?: number | null;
  stops_reached?: number;
  stops_total?: number;
  scheduled_departure?: string | null;
  peak_onboard?: number | null;
}

export interface Alert {
  id: number;
  bus_id: number | null;
  bus_number: string | null;
  trip_id: number | null;
  type: string;
  severity: Severity;
  message: string;
  resolved: boolean;
  created_at: string;
  resolved_at?: string | null;
  /** Where it happened (for "Open location"). */
  latitude?: number | null;
  longitude?: number | null;
  event_id?: number | null;
  /** Passenger SOS: the passenger's user id. */
  user_id?: number | null;
}

// ---------- Crowd ----------
/** Crowd on a bus (crew report "N % full"). The full object comes with bus:crowd; live positions carry part of it. */
export interface Crowd {
  tripId?: number;
  busId?: number;
  onboard: number | null;
  seats?: number | null;
  capacity?: number | null;
  level: CrowdLevel | null;
  levelText?: string | null;
  passengersToday?: number;
  tickets?: number;
  adjust?: number;
  peak?: number | null;
  /** How full the bus is (crew report: 10, 30, 50, 70, 80, 100). */
  percent?: number | null;
  updatedAt?: string | null;
}

// ---------- Depot operations (/ops/*) ----------
/**
 * Trip log entry types:
 * ROUTE_CHANGE (bus left its route; details.path = road taken), LONG_STOP, LATE, NOT_STARTED,
 * LOCATION_OFF (details.reason GPS_OFF | APP_STOPPED | NO_UPDATES), PARKED, NOT_PARKED.
 */
export type OpsEventType = "ROUTE_CHANGE" | "LONG_STOP" | "LATE" | "NOT_STARTED" | "LOCATION_OFF" | "PARKED" | "NOT_PARKED" | string;

export interface OpsEvent {
  id: number;
  trip_id: number | null;
  /** null for NOT_STARTED departures without a bus. */
  bus_id: number | null;
  bus_number: string | null;
  route_name?: string | null;
  driver_name?: string | null;
  type: OpsEventType;
  direction: TripDirection | null;
  started_at: string;
  ended_at: string | null;
  latitude: number | null;
  longitude: number | null;
  end_latitude: number | null;
  end_longitude: number | null;
  message: string | null;
  /** ROUTE_CHANGE: { maxOffMeters, distanceMeters, nearStop, backNear, path? } · LONG_STOP: { minutes, nearStop }
   *  LATE: { maxLateMinutes, stopName, scheduledAt, expectedAt } · LOCATION_OFF: { reason } · NOT_PARKED: { distanceM, reason } */
  details: Record<string, unknown> & { path?: [number, number][] };
  /** Number of points in details.path (the list endpoint leaves the path out). */
  path_points?: number;
  alerted: boolean;
  created_at: string;
}

export interface OpsEventDetail {
  event: OpsEvent & { route_id: number | null };
  route: { id: number; name: string; path: [number, number][] | null; stops: { id: number; name: string; latitude: number; longitude: number; order: number }[] } | null;
}

export interface TodayStop {
  id: number;
  name: string;
  order: number;
  /** Timetable time at this stop. */
  scheduledAt: string | null;
  arrivedAt: string | null;
  expectedAt: string | null;
  passed: boolean;
  /** + late / - early vs the timetable, using actual (or expected) time. */
  lateMinutes: number | null;
}

/** One departure on the Today board (a timetable entry, or a trip run without one). */
export interface TodayDeparture {
  key: string;
  scheduleId: number | null;
  routeId: number;
  routeNumber: string | null;
  routeName: string | null;
  from: string | null;
  to: string | null;
  direction: TripDirection;
  departure: string | null;
  busId: number | null;
  busNumber: string | null;
  trip: { id: number; status: TripStatus; startTime: string; endTime: string | null; isSimulation: boolean } | null;
  crew: { name: string; role: CrewRole | string; phone: string | null }[];
  startLateMinutes: number | null;
  /** Running: minutes behind the timetable at the next stop. Finished: at the last reached stop. */
  lateMinutes: number | null;
  lateStopName: string | null;
  lastLocation: { latitude: number; longitude: number; time: string | null; source?: LocationSource | null } | null;
  crowd: { onboard: number | null; level: CrowdLevel | null; peak: number | null } | null;
  counts: { routeChanges: number; longStops: number; locationOff: number; late: number };
  stops: TodayStop[];
}

export interface TodayBoard {
  day: string;
  direction: TripDirection | null;
  timeZone: string;
  settings: OpsSettings;
  departures: TodayDeparture[];
}

export interface OpsSettings {
  lateAlertMinutes: number;
  longStopMinutes: number;
  offRouteAlertKm: number;
  /** Off-route alerts for UP and DOWN trips (off = only logged on DOWN). */
  offRouteAlertBothWays: boolean;
  notStartedAlerts?: boolean;
}

export interface TeamMember {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  role: "ADMIN" | "TRANSPORT";
  is_active: boolean;
  created_at: string;
}

export interface ParkingInfo {
  required?: boolean;
  parked?: boolean;
  name: string;
  latitude: number;
  longitude: number;
  radiusM: number;
  distanceM: number | null;
}

/** One line of an imported stop list, ready to save. */
export interface RouteSheetStop {
  stop_name: string;
  latitude: number;
  longitude: number;
  /** Minutes from the start terminus. */
  minutes_from_start?: number | null;
  /** Clock time of one run "HH:MM" (turned into minutes by the server). */
  estimated_time?: string | null;
}

export interface EtaStop {
  stopId: number;
  stopName: string;
  stopOrder: number;
  passed: boolean;
  remainingMeters?: number;
  etaSeconds?: number;
  expectedAt?: string;
}

export interface Eta {
  label?: string;
  direction?: TripDirection;
  nextStop: EtaStop | null;
  destination: EtaStop | null;
  stops: EtaStop[];
  offRouteMeters?: number;
  computedAt?: string;
  /** True when the bus is in a low network area and the ETA is counted down from the last fix. */
  estimated?: boolean;
  staleSeconds?: number;
  unreliable?: boolean;
}

/** Payload of the "bus:location" socket event. */
export interface LiveLocation {
  busId: number;
  busNumber: string;
  tripId: number;
  routeId: number | null;
  direction?: TripDirection;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  accuracyLevel: AccuracyLevel;
  speed: number | null;
  speedKmh: number | null;
  heading: number | null;
  timestamp: string;
  isSimulation: boolean;
  atStopId: number | null;
  source?: LocationSource | null;
  crowd?: Crowd | null;
  /** Where this trip started (first good GPS fix). */
  start?: { latitude: number; longitude: number } | null;
  eta: Eta | null;
}

export interface BusStatusEvent {
  busId: number;
  status: string; // ACTIVE | INACTIVE | OFFLINE | GPS_POOR | AT_STOP | DEPARTED
  stopId?: number;
  stopName?: string;
  at: string;
}

/** A bus as passengers (and the public share page) see it. */
export interface LiveBusInfo {
  id: number;
  busNumber: string;
  busType: BusType | null;
  routeId: number | null;
  routeName: string | null;
  routeNumber: string | null;
  running: boolean;
  tripId: number | null;
  direction: TripDirection | null;
  status: string | null;
  position: { latitude: number; longitude: number; heading: number | null; speedKmh: number | null; at: string | null; source: LocationSource | null } | null;
  eta: Eta | null;
  crowd: { onboard: number | null; seats: number | null; capacity: number | null; level: CrowdLevel | null; levelText: string | null; percent?: number | null } | null;
  message: { kind: string; minutes: number | null; text: string; at: string } | null;
  isSimulation: boolean;
}

/** GET /public/share/:token (no login). */
export interface PublicShare {
  passengerName: string;
  active: boolean;
  expiresAt: string;
  boardingStop: string | null;
  destinationStop: string | null;
  destinationStopId: number | null;
  bus: LiveBusInfo | { busNumber: string; running: false };
  route: {
    name: string | null;
    number: string | null;
    path: [number, number][] | null;
    stops: { id: number; name: string; latitude: number; longitude: number; order: number }[];
  } | null;
}

export interface DashboardStats {
  total_buses: number;
  active_buses: number;
  offline_buses: number;
  todays_trips: number;
  active_trips: number;
  total_passengers: number;
  active_crew: number;
  passengers_today: number;
  onboard_now: number;
  passengers_tracking: number;
  open_lost_items: number;
  open_alerts: number;
}

/** GET /api/buses/:id/track — one bus, one day. */
export interface TrackPlace { latitude: number; longitude: number; label: string | null }
export interface TrackStopEvent {
  stopId: number; stopName: string; order: number;
  arrivedAt: string | null; departedAt: string | null;
  scheduledTime: string | null; delayMinutes: number | null;
}
export interface TrackTrip {
  id: number; status: TripStatus; direction: TripDirection; isSimulation: boolean;
  driverName: string | null; routeName: string | null;
  startTime: string | null; endTime: string | null;
  durationSeconds: number | null; distanceMeters: number | null;
  stopsReached: number; stopsTotal: number;
  start: TrackPlace | null; end: TrackPlace | null;
  stopEvents: TrackStopEvent[];
}
export interface TrackData {
  date: string;
  timeZone: string;
  bus: Bus;
  route: Route | null;
  live: (TrackPlace & { speed: number | null; heading: number | null; accuracy: number | null; timestamp: string | null; isSimulation: boolean | null }) | null;
  activeTripId: number | null;
  activeTrip: TrackTrip | null;
  eta: Eta | null;
  /** morning* = first UP trip of the day, return* = first DOWN trip (server field names). */
  summary: {
    morningStart: string | null; morningEnd: string | null;
    returnStart: string | null; returnEnd: string | null;
    tripCount: number; distanceMeters: number;
  };
  trips: TrackTrip[];
  days: { trip_date: string; trips: number }[];
}

/** A status message the crew sent for the running trip (GET /buses/:id/messages). */
export type DriverMessageKind = "TRAFFIC" | "BREAKDOWN" | "LATE" | "OTHER";
export interface DriverMessage {
  id?: number;
  kind: DriverMessageKind;
  minutes: number | null;
  message: string;
  created_at: string;
}

/** Payload of the "bus:message" socket event. */
export interface BusMessageEvent {
  busId: number;
  tripId: number;
  kind: DriverMessageKind;
  minutes: number | null;
  text: string;
  at: string;
}

/** Payload of the "admin:sos" socket event. kind 'PASSENGER' = passenger SOS, otherwise crew SOS. */
export interface SosEvent {
  kind?: "PASSENGER" | "CREW";
  busId: number | null;
  busNumber: string | null;
  driverName: string | null;
  driverPhone: string | null;
  passengerName?: string | null;
  passengerPhone?: string | null;
  note: string | null;
  latitude: number | null;
  longitude: number | null;
  mapLink: string | null;
  at: string;
  alertId: number | null;
}

/** Payload of the "trip:crew" socket event (a crew member joined or left a running trip). */
export interface TripCrewEvent {
  tripId: number;
  busId: number;
  crewName: string;
  crewRole: CrewRole;
  joined: boolean;
}

// ---------- Reports ----------
/** Trip-log counts for the month (per bus and in totals). */
export interface MonthlyOpsCounts {
  route_changes?: number;
  long_stops?: number;
  late_trips?: number;
  location_off?: number;
  not_started?: number;
  not_parked?: number;
}
/** GET /reports/monthly?month=YYYY-MM */
export interface MonthlyReportTotals extends MonthlyOpsCounts {
  trips: number; completed: number; distance_km: number; late_starts: number;
  up_trips: number; down_trips: number; passengers: number;
  overspeed: number; offline: number; off_route: number; emergencies: number; delay_messages: number;
  on_time_pct: number | null;
}
export interface MonthlyReportBus extends MonthlyOpsCounts {
  bus_id: number; bus_number: string;
  trips: number; completed: number; up_trips: number; down_trips: number;
  passengers: number; peak_onboard: number;
  distance_km: number; avg_minutes: number | null; scheduled: number; late_starts: number; on_time_pct: number | null;
  overspeed: number; offline: number; off_route: number; emergencies: number; delay_messages: number;
}
export interface MonthlyReport {
  month: string;
  timeZone: string;
  lateAfterMinutes: number;
  totals: MonthlyReportTotals;
  buses: MonthlyReportBus[];
}

export type BehaviourRating = "GOOD" | "FAIR" | "POOR";
/** GET /reports/behaviour?month= */
export interface BehaviourRow {
  crew_id: number;
  name: string;
  staff_id: string;
  crew_role: CrewRole;
  depot: string | null;
  trips: number;
  distance_km: number;
  overspeed: number;
  harsh_brake: number;
  harsh_accel: number;
  top_speed: number | null;
  events: number;
  events_per_100km: number | null;
  score: number | null;
  rating: BehaviourRating | null;
}
export interface BehaviourReport { month: string; drivers: BehaviourRow[] }

/** GET /reports/crowd?month= */
export interface CrowdRouteRow {
  route_id: number;
  route_number: string | null;
  route_name: string;
  trips: number;
  passengers: number;
  avg_onboard: number;
  peak_onboard: number;
  avg_occupancy_pct: number | null;
}
export interface CrowdHourRow { hour: number; avg_onboard: number; peak_onboard: number }
export interface CrowdReport { month: string; routes: CrowdRouteRow[]; hours: CrowdHourRow[] }
