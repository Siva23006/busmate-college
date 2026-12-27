// Typed wrappers around the BusMate REST API.
import { api, ApiError } from "@/lib/api";
import { API_URL } from "@/lib/config";
import type {
  Alert, BehaviourReport, Bus, CrowdReport, DashboardStats, Driver, DriverMessage, Eta, LiveBusInfo, LostItem, LostStatus, MonthlyReport,
  OpsEvent, OpsEventDetail, OpsSettings, Passenger, PublicShare, Route, RouteSheetStop, Schedule, Stop, TeamMember, TodayBoard, TrackData,
  Trip, TripDirection, User,
} from "@/types";

type Body = Record<string, unknown>;
/** Result of rebuilding a route's road line (OSRM). ok=false: straight lines / unchanged, see message. */
export interface RoadRoute { ok: boolean; points: number; message: string }

const qs = (q: Record<string, unknown>) => {
  const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const authApi = {
  login: (identifier: string, password: string) =>
    api<{ token: string; user: User }>("/auth/login", { method: "POST", body: { identifier, password } }),
  me: () => api<{ user: User }>("/auth/me"),
};

export const dashboardApi = {
  stats: () => api<{ stats: DashboardStats }>("/dashboard/stats"),
};

export const busApi = {
  list: () => api<{ buses: Bus[] }>("/buses"),
  get: (id: number) => api<{ bus: Bus; route: Route | null }>(`/buses/${id}`),
  create: (body: Body) => api<{ bus: Bus }>("/buses", { method: "POST", body }),
  update: (id: number, body: Body) => api<{ bus: Bus }>(`/buses/${id}`, { method: "PUT", body }),
  remove: (id: number) => api<void>(`/buses/${id}`, { method: "DELETE" }),
  eta: (id: number) => api<{ eta: Eta | null }>(`/buses/${id}/eta`),
  track: (id: number, date?: string) => api<TrackData>(`/buses/${id}/track${date ? `?date=${date}` : ""}`),
  /** Crew messages for the bus's running trip, newest first. */
  messages: (id: number) => api<{ messages: DriverMessage[] }>(`/buses/${id}/messages`),
  /** The bus as passengers see it: position, ETA (counted down in low network), crowd, last message. */
  live: (id: number) => api<{ bus: LiveBusInfo; route: Route | null }>(`/passenger/bus/${id}`),
};

export const routeApi = {
  list: () => api<{ routes: Route[] }>("/routes"),
  get: (id: number) => api<{ route: Route }>(`/routes/${id}`),
  create: (body: Body) => api<{ route: Route }>("/routes", { method: "POST", body }),
  update: (id: number, body: Body) => api<{ route: Route }>(`/routes/${id}`, { method: "PUT", body }),
  remove: (id: number) => api<void>(`/routes/${id}`, { method: "DELETE" }),
  reorder: (id: number, stopIds: number[]) => api<{ route: Route; roadRoute?: RoadRoute }>(`/routes/${id}/stops/order`, { method: "PUT", body: { stopIds } }),
  generatePath: (id: number) => api<{ route: Route; roadRoute: RoadRoute }>(`/routes/${id}/generate-path`, { method: "POST" }),
};

export const stopApi = {
  list: (routeId?: number) => api<{ stops: Stop[] }>(`/stops${routeId ? `?routeId=${routeId}` : ""}`),
  create: (body: Body) => api<{ stop: Stop; roadRoute?: RoadRoute }>("/stops", { method: "POST", body }),
  update: (id: number, body: Body) => api<{ stop: Stop; roadRoute?: RoadRoute }>(`/stops/${id}`, { method: "PUT", body }),
  remove: (id: number) => api<void>(`/stops/${id}`, { method: "DELETE" }),
};

/** Timetable departures of a route. departure_time is sent as "HH:MM". */
export const scheduleApi = {
  list: (routeId: number) => api<{ schedules: Schedule[] }>(`/routes/${routeId}/schedules`),
  create: (routeId: number, body: { direction: TripDirection; departure_time: string; bus_id?: number | null; active?: boolean }) =>
    api<{ schedule: Schedule }>(`/routes/${routeId}/schedules`, { method: "POST", body }),
  update: (id: number, body: { direction?: TripDirection; departure_time?: string; bus_id?: number | null; active?: boolean }) =>
    api<{ schedule: Schedule }>(`/schedules/${id}`, { method: "PUT", body }),
  remove: (id: number) => api<void>(`/schedules/${id}`, { method: "DELETE" }),
};

/** Crew = drivers and conductors (the /drivers endpoints). */
export const crewApi = {
  list: () => api<{ drivers: Driver[] }>("/drivers"),
  create: (body: Body) => api<{ driver: Driver }>("/drivers", { method: "POST", body }),
  update: (id: number, body: Body) => api<{ driver: Driver }>(`/drivers/${id}`, { method: "PUT", body }),
};
/** Old name, kept for existing imports. */
export const driverApi = crewApi;

export const passengerApi = {
  list: (q?: string) => api<{ passengers: Passenger[] }>(`/passengers${qs({ q: q?.trim() })}`),
  setActive: (id: number, is_active: boolean) => api<{ passenger: Passenger }>(`/passengers/${id}`, { method: "PUT", body: { is_active } }),
};

export const lostApi = {
  list: (status?: LostStatus) => api<{ items: LostItem[] }>(`/lost-items${qs({ status })}`),
  /** The passenger gets a notification with the new status / note. */
  update: (id: number, body: { status?: LostStatus; adminNote?: string | null }) =>
    api<{ item: LostItem }>(`/lost-items/${id}`, { method: "PUT", body }),
};

export const reportApi = {
  monthly: (month: string) => api<MonthlyReport>(`/reports/monthly?month=${encodeURIComponent(month)}`),
  behaviour: (month: string) => api<BehaviourReport>(`/reports/behaviour?month=${encodeURIComponent(month)}`),
  crowd: (month: string) => api<CrowdReport>(`/reports/crowd?month=${encodeURIComponent(month)}`),
};

/** The signed-in user's own account. */
export const meApi = {
  get: () => api<{ user: User }>("/me"),
  update: (body: { name?: string; email?: string; phone?: string }) => api<{ user: User }>("/me", { method: "PUT", body }),
};

export interface TripPoint { latitude: number; longitude: number; accuracy: number | null; speed: number | null; timestamp: string; is_reliable: boolean }
export interface StopEvent { stop_id: number; stop_name: string; stop_order: number; arrived_at: string | null; departed_at: string | null }

export interface DutyPhoto { id: number; takenAt: string; name: string; staffId: string; crewRole: string; faceCheck?: "OK" | "NOT_CHECKED"; dataUrl: string }

export const tripApi = {
  photos: (id: number) => api<{ photos: DutyPhoto[] }>(`/trips/${id}/photos`),
  list: (q: { status?: string; busId?: string; date?: string; limit?: number } = {}) =>
    api<{ trips: Trip[] }>(`/trips${qs(q)}`),
  get: (id: number) => api<{ trip: Trip; stopEvents: StopEvent[] }>(`/trips/${id}`),
  path: (id: number) => api<{ points: TripPoint[]; isSimulation: boolean }>(`/trips/${id}/path`),
  end: (tripId: number) => api<{ trip: Trip }>("/trips/end", { method: "POST", body: { tripId } }),
};

export const alertApi = {
  list: (resolved = false) => api<{ alerts: Alert[] }>(`/alerts?resolved=${resolved}`),
  resolve: (id: number) => api<{ alert: Alert }>(`/alerts/${id}/resolve`, { method: "PATCH" }),
  resolveAll: () => api<{ resolved: number }>("/alerts/resolve-all", { method: "POST" }),
  settings: () => api<SpeedSettings>("/settings/alerts"),
  saveSettings: (body: { defaultSpeedLimitKmh?: number; buses?: { id: number; speedLimitKmh: number | null }[] }) =>
    api<SpeedSettings>("/settings/alerts", { method: "PUT", body }),
};

export interface SpeedSettings {
  defaultSpeedLimitKmh: number;
  buses: { id: number; bus_number: string; speed_limit_kmh: number | null }[];
}

// ---------- Depot operations ----------
export const opsApi = {
  /** Every timetable departure today vs what actually ran. No direction = both. */
  today: (direction?: TripDirection) => api<TodayBoard>(`/ops/today${qs({ direction })}`),
  /** Trip log for one day (date "YYYY-MM-DD", default today). Paths are left out; use logDetail. */
  logs: (q: { date?: string; busId?: number; type?: string } = {}) =>
    api<{ day: string; logs: OpsEvent[] }>(`/ops/logs${qs(q)}`),
  logDetail: (id: number) => api<OpsEventDetail>(`/ops/logs/${id}`),
  settings: () => api<OpsSettings>("/ops/settings"),
  saveSettings: (body: Partial<OpsSettings>) => api<OpsSettings>("/ops/settings", { method: "PUT", body: body as Body }),
  /** Admin: set (or clear) a bus's depot parking. */
  setParking: (busId: number, body: { name?: string | null; latitude: number; longitude: number; radiusM?: number } | { clear: true }) =>
    api<{ bus: Bus }>(`/buses/${busId}/parking`, { method: "PUT", body: body as Body }),
  /** Admin: save a stop list as the route's stops (matching names keep their id). */
  importStops: (routeId: number, stops: RouteSheetStop[], removeMissing = false) =>
    api<{ created: number; updated: number; removed: number; keptOld: number; route: Route }>(
      `/routes/${routeId}/stops/bulk`, { method: "POST", body: { stops, removeMissing } }),
};

export const teamApi = {
  list: () => api<{ team: TeamMember[] }>("/team"),
  create: (body: { name: string; email: string; phone?: string | null; password: string; role: "ADMIN" | "TRANSPORT" }) =>
    api<{ member: TeamMember }>("/team", { method: "POST", body }),
  update: (id: number, body: { name?: string; phone?: string | null; password?: string; is_active?: boolean; role?: "ADMIN" | "TRANSPORT" }) =>
    api<{ member: TeamMember }>(`/team/${id}`, { method: "PUT", body }),
};

/**
 * Public shared-trip link (no login, no token). Uses fetch directly so a stale admin token is never sent
 * and a 401/404 never logs anyone out.
 */
export async function fetchPublicShare(token: string, signal?: AbortSignal): Promise<PublicShare> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/public/share/${encodeURIComponent(token)}`, { headers: { Accept: "application/json" }, signal, cache: "no-store" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK", "Cannot reach BusMate right now. Check your internet connection.");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (json as { error?: { code?: string; message?: string } })?.error ?? {};
    throw new ApiError(res.status, e.code ?? "ERROR", e.message ?? "Could not load this trip.");
  }
  return json as PublicShare;
}
