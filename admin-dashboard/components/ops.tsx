"use client";
// Shared bits for the depot pages (Today, Trip logs, alerts): labels, icons and colours per
// event type, time helpers, a small switch and the "admins only" card.
import Link from "next/link";
import {
  AlarmClock, CalendarX, Hourglass, Lock, LocateOff, MapPinOff, Shuffle, SquareParking, Siren, Activity,
} from "lucide-react";
import type { OpsEvent } from "@/types";
import { km, timeOfDay } from "@/lib/format";
import { Card, EmptyState, cn, type Tone } from "./ui";

type IconType = typeof Lock;

/** Trip-log event types (OpsEvent.type). */
export const OPS_META: Record<string, { label: string; icon: IconType; tone: Tone }> = {
  ROUTE_CHANGE: { label: "Route change", icon: Shuffle, tone: "violet" },
  LONG_STOP: { label: "Long stop", icon: Hourglass, tone: "amber" },
  LATE: { label: "Running late", icon: AlarmClock, tone: "red" },
  NOT_STARTED: { label: "Trip not started", icon: CalendarX, tone: "red" },
  LOCATION_OFF: { label: "Location off", icon: LocateOff, tone: "slate" },
  PARKED: { label: "Parked", icon: SquareParking, tone: "green" },
  NOT_PARKED: { label: "Not parked", icon: SquareParking, tone: "red" },
};
export function opsMeta(type: string) {
  return OPS_META[type] ?? { label: type.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()), icon: MapPinOff, tone: "slate" as Tone };
}

/** Alert types (Alert.type) raised by the depot rules. */
export const ALERT_META: Record<string, { label: string; icon: IconType; tone: Tone }> = {
  PASSENGER_SOS: { label: "Passenger SOS", icon: Siren, tone: "red" },
  HARSH_DRIVING: { label: "Harsh driving", icon: Activity, tone: "amber" },
  ROUTE_DEVIATION: { label: "Off route", icon: MapPinOff, tone: "violet" },
  LATE: { label: "Running late", icon: AlarmClock, tone: "amber" },
  LONG_STOP: { label: "Long stop", icon: Hourglass, tone: "amber" },
  LOCATION_OFF: { label: "Location turned off", icon: LocateOff, tone: "red" },
  NOT_STARTED: { label: "Trip not started", icon: CalendarX, tone: "red" },
  NOT_PARKED: { label: "Not parked", icon: SquareParking, tone: "amber" },
};

/** Icon tile / text colours per tone (kept here so new pages match ui.tsx). */
export const TONE_TILE: Record<Tone, string> = {
  green: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300",
  amber: "bg-amber-500/15 text-amber-600 dark:text-amber-300",
  red: "bg-red-500/10 text-red-600 dark:text-red-300",
  slate: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
  blue: "bg-blue-500/10 text-blue-600 dark:text-blue-300",
  violet: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
  sky: "bg-sky-500/10 text-sky-600 dark:text-sky-300",
};
export const TONE_TEXT: Record<Tone, string> = {
  green: "text-emerald-600 dark:text-emerald-400", amber: "text-amber-600 dark:text-amber-400", red: "text-red-600 dark:text-red-400",
  slate: "text-muted", blue: "text-blue-600 dark:text-blue-400", violet: "text-violet-600 dark:text-violet-400", sky: "text-sky-600 dark:text-sky-400",
};

/** A time that may be "HH:MM[:SS]" (timetable) or an ISO timestamp -> "7:21 AM". */
export function anyTime(t: string | null | undefined): string {
  if (!t) return "-";
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return timeOfDay(t);
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return t;
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Same as anyTime but as epoch ms (today's date for "HH:MM"). null when unknown. */
export function anyTimeMs(t: string | null | undefined, base = new Date()): number | null {
  if (!t) return null;
  const m = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const d = new Date(base);
    d.setHours(Number(m[1]), Number(m[2]), Number(m[3] ?? 0), 0);
    return d.getTime();
  }
  const ms = new Date(t).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** "+14 min" / "-3 min" / "on time". */
export function signedMin(n: number | null | undefined): string {
  if (n == null) return "-";
  const r = Math.round(n);
  if (r === 0) return "on time";
  return `${r > 0 ? "+" : "−"}${Math.abs(r)} min`;
}

/** green on time / early, amber from 5 min, red from the late-alert setting. */
export function lateTone(n: number | null | undefined, lateAlertMinutes: number): Tone {
  if (n == null) return "slate";
  if (n >= lateAlertMinutes) return "red";
  if (n >= 5) return "amber";
  return "green";
}

const DURATION_TYPES = new Set(["ROUTE_CHANGE", "LONG_STOP", "LATE", "LOCATION_OFF", "NOT_PARKED"]);

/** "7:12 – 7:31 AM · 19 min", "7:12 AM · ongoing" or just "7:12 AM". */
export function eventTimeRange(e: Pick<OpsEvent, "type" | "started_at" | "ended_at">): string {
  const start = anyTime(e.started_at);
  if (!DURATION_TYPES.has(e.type)) return start;
  if (!e.ended_at) return `${start} · ongoing`;
  const mins = Math.max(0, Math.round((new Date(e.ended_at).getTime() - new Date(e.started_at).getTime()) / 60000));
  const end = anyTime(e.ended_at);
  // "7:12 AM – 7:31 AM" -> "7:12 – 7:31 AM" when both share AM/PM.
  const sa = start.slice(-2), ea = end.slice(-2);
  const left = sa === ea && /[AP]M$/i.test(start) ? start.slice(0, -3) : start;
  return `${left} – ${end} · ${mins} min`;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

const LOCATION_REASON: Record<string, string> = {
  GPS_OFF: "Crew turned off GPS", APP_STOPPED: "Crew app stopped", NO_UPDATES: "No location updates",
};

/** Key facts of a log entry in plain words, e.g. "up to 2.4 km off route · 5.1 km driven". */
export function eventFacts(e: Pick<OpsEvent, "type" | "details">): string[] {
  const d = e.details ?? {};
  const out: string[] = [];
  switch (e.type) {
    case "ROUTE_CHANGE": {
      const off = num(d.maxOffMeters), dist = num(d.distanceMeters);
      if (off != null) out.push(`up to ${km(off)} off route`);
      if (dist != null) out.push(`${km(dist)} driven`);
      if (str(d.nearStop)) out.push(`left near ${str(d.nearStop)}`);
      if (str(d.backNear)) out.push(`back near ${str(d.backNear)}`);
      break;
    }
    case "LONG_STOP": {
      const m = num(d.minutes);
      out.push(`stood ${m != null ? `${Math.round(m)} min` : "a long time"}${str(d.nearStop) ? ` near ${str(d.nearStop)}` : ""}`);
      break;
    }
    case "LATE": {
      const m = num(d.maxLateMinutes);
      if (m != null) out.push(`${signedMin(m)}${str(d.stopName) ? ` at ${str(d.stopName)}` : ""}`);
      if (str(d.scheduledAt)) out.push(`timetable ${anyTime(str(d.scheduledAt))}`);
      if (str(d.expectedAt)) out.push(`expected ${anyTime(str(d.expectedAt))}`);
      break;
    }
    case "LOCATION_OFF": {
      const r = str(d.reason);
      if (r) out.push(LOCATION_REASON[r] ?? r.replace(/_/g, " ").toLowerCase());
      break;
    }
    case "NOT_PARKED": {
      const m = num(d.distanceM);
      if (m != null) out.push(`${km(m)} from parking`);
      break;
    }
  }
  return out;
}

/** Google Maps link for a point. */
export function mapsLink(lat: number | null | undefined, lng: number | null | undefined): string | null {
  if (lat == null || lng == null) return null;
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
}

/** /logs link for a bus on a day. */
export function logsHref(q: { date?: string; busId?: number | null; type?: string }): string {
  const p = new URLSearchParams();
  if (q.date) p.set("date", q.date);
  if (q.busId != null) p.set("busId", String(q.busId));
  if (q.type) p.set("type", q.type);
  const s = p.toString();
  return `/logs${s ? `?${s}` : ""}`;
}

/** Small on/off switch. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cn("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50",
        checked ? "bg-primary" : "bg-[var(--border-strong)]")}>
      <span className={cn("inline-block h-4 w-4 rounded-full bg-white shadow transition-transform", checked ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}

/** Shown to depot staff instead of an admin-only page. */
export function AdminOnlyCard() {
  return (
    <Card className="mx-auto mt-6 max-w-lg">
      <EmptyState icon={Lock} title="Only admins can open this page"
        text="Depot staff can follow buses and see alerts, trip logs and reports, but cannot change buses, routes or people."
        action={<Link href="/today" className="inline-flex items-center rounded-lg bg-primary px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-primary-hover">Go to Today</Link>} />
    </Card>
  );
}
