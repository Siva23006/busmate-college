export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function clock(iso: string | null | undefined): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function duration(seconds: number | null | undefined): string {
  if (seconds == null) return "-";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}

export function km(meters: number | null | undefined): string {
  if (meters == null) return "-";
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

export function kmh(mps: number | null | undefined): string {
  if (mps == null) return "-";
  return `${Math.round(mps * 3.6)} km/h`;
}

/** "UP" / "DOWN" for a trip direction (UP = start terminus -> destination). */
export function directionLabel(direction: string | null | undefined): string {
  return direction === "DOWN" ? "DOWN" : "UP";
}

/**
 * Place names for a trip. The route has a start terminus (start_location) and a destination.
 * UP: start -> destination. DOWN: destination -> start.
 */
export function tripEnds(direction: string | null | undefined, start?: string | null, destination?: string | null) {
  const a = start?.trim() || "Start";
  const b = destination?.trim() || "Destination";
  return direction === "DOWN" ? { from: b, to: a } : { from: a, to: b };
}

/** "Redhills → Broadway" for a trip in its direction. */
export function tripTitle(direction: string | null | undefined, start?: string | null, destination?: string | null): string {
  const { from, to } = tripEnds(direction, start, destination);
  return `${from} → ${to}`;
}

/** "57 · Redhills - Broadway" (number first when the route has one). */
export function routeLabel(number: string | null | undefined, name: string | null | undefined): string {
  const n = number?.trim();
  const nm = name?.trim();
  if (n && nm) return `${n} · ${nm}`;
  return n || nm || "-";
}

/** "35 min" / "2 h 05 min" from a number of minutes. */
export function minutesText(m: number | null | undefined): string {
  if (m == null) return "-";
  const r = Math.round(m);
  if (r < 60) return `${r} min`;
  return `${Math.floor(r / 60)} h ${String(r % 60).padStart(2, "0")} min`;
}

/** "07:30:00" -> "7:30 AM" */
export function timeOfDay(t: string | null | undefined): string {
  if (!t) return "-";
  const [hh, mm] = t.split(":").map(Number);
  if (Number.isNaN(hh)) return t;
  const am = hh < 12;
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm ?? 0).padStart(2, "0")} ${am ? "AM" : "PM"}`;
}

export function etaMinutes(seconds: number | null | undefined): string {
  if (seconds == null) return "-";
  const m = Math.round(seconds / 60);
  return m < 1 ? "< 1 min" : `${m} min`;
}

const ALERT_TITLES: Record<string, string> = {
  GPS_POOR: "Poor GPS accuracy", BUS_OFFLINE: "Bus offline", OVERSPEED: "Overspeed", ROUTE_DEVIATION: "Off route", SOS: "Crew SOS", BREAKDOWN: "Bus breakdown",
  LATE: "Running late", LONG_STOP: "Long stop", LOCATION_OFF: "Location turned off", NOT_STARTED: "Trip not started", NOT_PARKED: "Not parked",
  PASSENGER_SOS: "Passenger SOS", HARSH_DRIVING: "Harsh driving",
};
/** Plain-language alert title: "BUS_OFFLINE" -> "Bus offline". */
export function alertTitle(type: string): string {
  return ALERT_TITLES[type] ?? type.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
}

/** Today's date as YYYY-MM-DD in the browser's time zone. */
export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "Today" / "Yesterday" / "Mon, 6 Oct 2026" for grouping lists by day. */
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (localDate(d) === localDate(today)) return "Today";
  if (localDate(d) === localDate(y)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
