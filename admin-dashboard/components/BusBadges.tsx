"use client";
// Small status chips for a bus: late vs the timetable, off route, parking, crowd, location source, bus type.
import { Users } from "lucide-react";
import type { BusType, CrewRole, CrowdLevel, LocationSource, ParkingState } from "@/types";
import { Badge, type Tone } from "./ui";

const PARKING: Record<ParkingState, { tone: Tone; label: string }> = {
  PARKED: { tone: "green", label: "Parked" },
  TO_PARKING: { tone: "violet", label: "Going to depot" },
  NOT_PARKED: { tone: "red", label: "Not parked" },
};

export function parkingInfo(state: ParkingState | null | undefined) {
  return state ? PARKING[state] ?? null : null;
}

export function ParkingBadge({ state }: { state: ParkingState | null | undefined }) {
  const p = parkingInfo(state);
  return p ? <Badge tone={p.tone} dot={state === "TO_PARKING"} pulse={state === "TO_PARKING"}>{p.label}</Badge> : null;
}

/** "Late +14 min": amber up to 10 min, red after. Nothing when on time or unknown. */
export function LateBadge({ minutes, stopName }: { minutes: number | null | undefined; stopName?: string | null }) {
  if (minutes == null || minutes < 1) return null;
  const m = Math.round(minutes);
  return (
    <span title={stopName ? `Behind the timetable at ${stopName}` : "Behind the timetable"}>
      <Badge tone={m > 10 ? "red" : "amber"}>Late +{m} min</Badge>
    </span>
  );
}

export function OffRouteBadge({ offRoute }: { offRoute: boolean | null | undefined }) {
  return offRoute ? <Badge tone="red" dot pulse>Off route</Badge> : null;
}

/** All three together, for a bus card or list row. Renders nothing when there is nothing to say. */
export function BusFlags({ lateMinutes, lateStopName, offRoute, parkingState, className }: {
  lateMinutes?: number | null; lateStopName?: string | null; offRoute?: boolean | null; parkingState?: ParkingState | null; className?: string;
}) {
  const hasLate = lateMinutes != null && lateMinutes >= 1;
  if (!hasLate && !offRoute && !parkingState) return null;
  return (
    <div className={className ?? "flex flex-wrap gap-1"}>
      <LateBadge minutes={lateMinutes} stopName={lateStopName} />
      <OffRouteBadge offRoute={offRoute} />
      <ParkingBadge state={parkingState} />
    </div>
  );
}

/** "Last seen 7:42 AM" today, "Last seen 12 Oct, 7:42 PM" on another day. */
export function lastSeenText(iso: string | null | undefined): string {
  if (!iso) return "Last seen: unknown";
  const d = new Date(iso);
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = new Date();
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return sameDay ? `Last seen ${t}` : `Last seen ${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${t}`;
}

// ---------- Crowd ----------
const CROWD: Record<CrowdLevel, { tone: Tone; label: string }> = {
  EMPTY: { tone: "slate", label: "Empty" },
  LOW: { tone: "green", label: "Seats available" },
  MEDIUM: { tone: "amber", label: "Filling up" },
  HIGH: { tone: "red", label: "Standing only" },
  FULL: { tone: "red", label: "Full" },
};
export function crowdInfo(level: CrowdLevel | string | null | undefined): { tone: Tone; label: string } | null {
  return level ? CROWD[level as CrowdLevel] ?? null : null;
}

/** "50% · Filling up" — how full the bus is (crew report), or people on board vs seats. */
export function CrowdChip({ level, onboard, seats, percent, compact }: {
  level: CrowdLevel | string | null | undefined; onboard?: number | null; seats?: number | null; percent?: number | null; compact?: boolean;
}) {
  const c = crowdInfo(level);
  if (!c && onboard == null && percent == null) return null;
  const count = percent != null ? `${percent}%` : onboard != null ? (seats ? `${onboard}/${seats}` : `${onboard} on board`) : null;
  return (
    <span title={percent != null ? `Bus ${percent}% full (crew report)` : count ? `${onboard} on board${seats ? ` · ${seats} seats` : ""}` : undefined}>
      <Badge tone={c?.tone ?? "slate"}>
        <Users className="h-3 w-3" />
        {compact ? (count ?? c?.label) : [c?.label, count].filter(Boolean).join(" · ")}
      </Badge>
    </span>
  );
}

// ---------- Location source ----------
const SOURCE: Record<LocationSource, { tone: Tone; label: string }> = {
  CREW: { tone: "blue", label: "Crew phone" },
  POS: { tone: "sky", label: "Ticket machine" },
  PASSENGER: { tone: "amber", label: "Passenger phone (backup)" },
};
export function sourceLabel(source: LocationSource | string | null | undefined): string | null {
  return source ? SOURCE[source as LocationSource]?.label ?? String(source) : null;
}
export function SourceBadge({ source }: { source: LocationSource | string | null | undefined }) {
  if (!source) return null;
  const s = SOURCE[source as LocationSource] ?? { tone: "slate" as Tone, label: String(source) };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** Minutes since the last position. Above 2 min the position is treated as estimated (low network). */
export const STALE_AFTER_MS = 120_000;
export function staleMinutes(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const ms = now - new Date(iso).getTime();
  return ms > STALE_AFTER_MS ? Math.round(ms / 60000) : null;
}
/** "Estimated · last update 6 min ago" when the bus has been silent for a while (or the ETA says so). */
export function StaleBadge({ minutes, estimated }: { minutes: number | null; estimated?: boolean }) {
  if (minutes == null && !estimated) return null;
  return <Badge tone="amber">Estimated{minutes != null ? ` · last update ${minutes} min ago` : ""}</Badge>;
}

// ---------- Bus type / crew role ----------
export const BUS_TYPES: { value: BusType; label: string }[] = [
  { value: "TOWN", label: "Town" },
  { value: "MOFUSSIL", label: "Mofussil" },
  { value: "EXPRESS", label: "Express" },
  { value: "DELUXE", label: "Deluxe" },
  { value: "AC", label: "AC" },
];
export function busTypeLabel(t: BusType | string | null | undefined): string {
  return BUS_TYPES.find((x) => x.value === t)?.label ?? (t ? String(t) : "-");
}

export function crewRoleLabel(role: CrewRole | string | null | undefined): string {
  return role === "CONDUCTOR" ? "Conductor" : "Driver";
}
export function CrewRoleBadge({ role }: { role: CrewRole | string | null | undefined }) {
  return <Badge tone={role === "CONDUCTOR" ? "violet" : "blue"}>{crewRoleLabel(role)}</Badge>;
}
