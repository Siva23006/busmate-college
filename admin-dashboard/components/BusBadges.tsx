"use client";
// Small status chips for a bus: late vs the route sheet, off route, parking state.
import type { ParkingState } from "@/types";
import { Badge, type Tone } from "./ui";

const PARKING: Record<ParkingState, { tone: Tone; label: string }> = {
  PARKED: { tone: "green", label: "Parked" },
  TO_PARKING: { tone: "violet", label: "Going to parking" },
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
    <span title={stopName ? `Behind the route sheet at ${stopName}` : "Behind the route sheet"}>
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
