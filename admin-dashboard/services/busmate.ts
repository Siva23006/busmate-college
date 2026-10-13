// Typed wrappers around the BusMate REST API.
import { api } from "@/lib/api";
import type {
  Alert, Bus, BulkStudentInput, OpsEvent, OpsEventDetail, OpsSettings, RouteSheetStop, TeamMember, TodayBoard, TripDirection, BulkStudentResult, DashboardStats, Driver, DriverMessage, MonthlyReport, Route, Stop, Student, Trip, User, Eta, TrackData,
} from "@/types";

type Body = Record<string, unknown>;
/** Result of rebuilding a route's road line (OSRM). ok=false: straight lines / unchanged, see message. */
export interface RoadRoute { ok: boolean; points: number; message: string }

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
  /** Driver messages for the bus's running trip, newest first. */
  messages: (id: number) => api<{ messages: DriverMessage[] }>(`/buses/${id}/messages`),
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

export const driverApi = {
  list: () => api<{ drivers: Driver[] }>("/drivers"),
  create: (body: Body) => api<{ driver: Driver }>("/drivers", { method: "POST", body }),
  update: (id: number, body: Body) => api<{ driver: Driver }>(`/drivers/${id}`, { method: "PUT", body }),
};

export const studentApi = {
  list: (q: { search?: string; department?: string; year?: string; routeId?: string } = {}) => {
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    return api<{ students: Student[] }>(`/students${params.toString() ? `?${params}` : ""}`);
  },
  create: (body: Body) => api<{ student: Student }>("/students", { method: "POST", body }),
  update: (id: number, body: Body) => api<{ student: Student }>(`/students/${id}`, { method: "PUT", body }),
  remove: (id: number) => api<void>(`/students/${id}`, { method: "DELETE" }),
  /** Up to 1000 students per call. */
  bulk: (students: BulkStudentInput[]) =>
    api<BulkStudentResult>("/students/bulk", { method: "POST", body: { students }, timeoutMs: 180000 }),
};

export const reportApi = {
  monthly: (month: string) => api<MonthlyReport>(`/reports/monthly?month=${encodeURIComponent(month)}`),
};

/** The signed-in admin's own account. */
export const meApi = {
  get: () => api<{ user: User }>("/me"),
  update: (body: { name?: string; email?: string; phone?: string }) => api<{ user: User }>("/me", { method: "PUT", body }),
};

export interface TripPoint { latitude: number; longitude: number; accuracy: number | null; speed: number | null; timestamp: string; is_reliable: boolean }
export interface StopEvent { stop_id: number; stop_name: string; stop_order: number; arrived_at: string | null; departed_at: string | null }

export const tripApi = {
  list: (q: { status?: string; busId?: string; date?: string; limit?: number } = {}) => {
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
    return api<{ trips: Trip[] }>(`/trips${params.toString() ? `?${params}` : ""}`);
  },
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

// ---------- Transport operations ----------
export const opsApi = {
  /** Every bus vs the route sheet for today. */
  today: (direction: TripDirection = "TO_COLLEGE") => api<TodayBoard>(`/ops/today?direction=${direction}`),
  /** Admin log for one day (date "YYYY-MM-DD", default today). Paths are left out; use logDetail. */
  logs: (q: { date?: string; busId?: number; type?: string } = {}) => {
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]));
    return api<{ day: string; logs: OpsEvent[] }>(`/ops/logs${params.toString() ? `?${params}` : ""}`);
  },
  logDetail: (id: number) => api<OpsEventDetail>(`/ops/logs/${id}`),
  settings: () => api<OpsSettings>("/ops/settings"),
  saveSettings: (body: Partial<OpsSettings>) => api<OpsSettings>("/ops/settings", { method: "PUT", body: body as Body }),
  /** Admin: set (or clear) a bus's parking area. */
  setParking: (busId: number, body: { name?: string | null; latitude: number; longitude: number; radiusM?: number } | { clear: true }) =>
    api<{ bus: Bus }>(`/buses/${busId}/parking`, { method: "PUT", body: body as Body }),
  /** Admin: save a route sheet as the route's stops (matching names keep their id). */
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
