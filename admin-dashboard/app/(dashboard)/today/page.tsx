"use client";
// Today: every timetable departure against what actually ran, grouped by route.
// Data: GET /ops/today[?direction=UP|DOWN] · refreshed every 30 s and on live socket events.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlarmClock, AlertTriangle, CalendarClock, CheckCircle2, ChevronDown, Hourglass, LocateOff, Phone, Play, RefreshCw, Shuffle,
} from "lucide-react";
import { opsApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { routeLabel, timeAgo } from "@/lib/format";
import { useSocketEvents } from "@/hooks/useSocketEvents";
import type { Crowd, LiveLocation, TodayBoard, TodayDeparture, TripDirection } from "@/types";
import { CrewRoleBadge, CrowdChip, SourceBadge } from "@/components/BusBadges";
import { Badge, Button, Card, DemoBadge, EmptyState, ErrorBox, PageHeader, Segmented, Skeleton, cn, type Tone } from "@/components/ui";
import { TONE_TEXT, anyTime, lateTone, logsHref, signedMin } from "@/components/ops";

const DIR_KEY = "busmate_today_direction";
const STALE_MS = 3 * 60_000;

type DirFilter = "ALL" | TripDirection;
type State = "RUNNING" | "COMPLETED" | "OVERDUE" | "UPCOMING" | "CANCELLED";
type Filter = "ALL" | "RUNNING" | "LATE" | "NOT_STARTED" | "COMPLETED" | "ISSUES";

interface Row { d: TodayDeparture; state: State; late: boolean; issue: string | null; depMs: number }

/** bus:location also carries how late the bus is against the timetable. */
type LocationEvent = LiveLocation & { lateMinutes?: number | null; lateStopName?: string | null };

function classify(d: TodayDeparture, threshold: number, now: number): Row {
  const depMs = d.departure ? new Date(d.departure).getTime() : Number.MAX_SAFE_INTEGER;
  const st = d.trip?.status;
  const state: State = st === "ACTIVE" ? "RUNNING" : st === "COMPLETED" ? "COMPLETED" : st === "CANCELLED" ? "CANCELLED"
    : depMs < now ? "OVERDUE" : "UPCOMING";
  const started = state === "RUNNING" || state === "COMPLETED";
  const late = started && d.lateMinutes != null && d.lateMinutes >= threshold;
  let issue: string | null = null;
  if (state === "RUNNING") {
    const at = d.lastLocation?.time ? new Date(d.lastLocation.time).getTime() : null;
    if (at == null) issue = "No location yet";
    else if (now - at > STALE_MS) issue = `No location for ${Math.round((now - at) / 60000)} min`;
  }
  if (!issue && d.counts.routeChanges + d.counts.longStops + d.counts.locationOff > 0) issue = "Logged issues";
  return { d, state, late, issue, depMs };
}

const STATE_CHIP: Record<State, { tone: Tone; label: string }> = {
  RUNNING: { tone: "blue", label: "Running" },
  COMPLETED: { tone: "green", label: "Completed" },
  OVERDUE: { tone: "red", label: "Not started" },
  UPCOMING: { tone: "slate", label: "Not started" },
  CANCELLED: { tone: "slate", label: "Cancelled" },
};

function readDirection(): DirFilter {
  try {
    const v = window.localStorage.getItem(DIR_KEY);
    return v === "UP" || v === "DOWN" ? v : "ALL";
  } catch { return "ALL"; }
}

export default function TodayPage() {
  const [direction, setDirection] = useState<DirFilter | null>(null);
  const [board, setBoard] = useState<TodayBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("ALL");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(() => Date.now());
  const seq = useRef(0);
  const dirRef = useRef<DirFilter | null>(null);
  dirRef.current = direction;

  useEffect(() => { setDirection(readDirection()); }, []);

  const load = useCallback(async (silent = false) => {
    const dir = dirRef.current;
    if (!dir) return;
    const id = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const b = await opsApi.today(dir === "ALL" ? undefined : dir);
      if (id !== seq.current) return;
      setBoard(b);
      setError(null);
    } catch (err) {
      if (id === seq.current) setError(errorMessage(err));
    } finally {
      if (id === seq.current) { setLoading(false); setNow(Date.now()); }
    }
  }, []);

  useEffect(() => {
    if (!direction) return;
    load();
    const t = setInterval(() => load(true), 30000);
    return () => clearInterval(t);
  }, [direction, load]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  // Coalesce socket-driven refreshes: one refetch per burst.
  const timer = useRef<{ t: ReturnType<typeof setTimeout>; due: number } | null>(null);
  const scheduleRefetch = useCallback((delayMs: number) => {
    const due = Date.now() + delayMs;
    if (timer.current && timer.current.due <= due) return;
    if (timer.current) clearTimeout(timer.current.t);
    timer.current = { due, t: setTimeout(() => { timer.current = null; load(true); }, delayMs) };
  }, [load]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current.t); }, []);

  const patchTrip = (tripId: number, fn: (d: TodayDeparture) => TodayDeparture) =>
    setBoard((b) => b && { ...b, departures: b.departures.map((d) => (d.trip?.id === tripId ? fn(d) : d)) });

  useSocketEvents({
    "bus:location": (loc: LocationEvent) => {
      if (!loc?.tripId) return;
      patchTrip(loc.tripId, (d) => ({
        ...d,
        lateMinutes: loc.lateMinutes !== undefined ? loc.lateMinutes : d.lateMinutes,
        lateStopName: loc.lateStopName !== undefined ? loc.lateStopName : d.lateStopName,
        lastLocation: { latitude: loc.latitude, longitude: loc.longitude, time: loc.timestamp, source: loc.source ?? d.lastLocation?.source ?? null },
        crowd: loc.crowd ? { onboard: loc.crowd.onboard, level: loc.crowd.level, peak: loc.crowd.peak ?? d.crowd?.peak ?? null } : d.crowd,
      }));
      scheduleRefetch(20000);
    },
    "bus:crowd": (c: Crowd) => {
      if (!c?.tripId) return;
      patchTrip(c.tripId, (d) => ({ ...d, crowd: { onboard: c.onboard, level: c.level, peak: c.peak ?? d.crowd?.peak ?? null } }));
    },
    "trip:started": () => scheduleRefetch(1500),
    "trip:completed": () => scheduleRefetch(1500),
    "trip:crew": () => scheduleRefetch(1500),
    "ops:event": () => scheduleRefetch(1500),
  }, { onConnect: () => scheduleRefetch(500) });

  function changeDirection(d: DirFilter) {
    setDirection(d);
    setOpen({});
    try { window.localStorage.setItem(DIR_KEY, d); } catch { /* storage blocked */ }
  }

  const threshold = board?.settings.lateAlertMinutes ?? 10;
  const rows = useMemo(() => (board?.departures ?? []).map((d) => classify(d, threshold, now)), [board, threshold, now]);

  const counts = useMemo(() => ({
    ALL: rows.length,
    RUNNING: rows.filter((r) => r.state === "RUNNING").length,
    LATE: rows.filter((r) => r.late).length,
    NOT_STARTED: rows.filter((r) => r.state === "OVERDUE").length,
    COMPLETED: rows.filter((r) => r.state === "COMPLETED").length,
    ISSUES: rows.filter((r) => r.issue).length,
  }), [rows]);

  const shown = rows.filter((r) => {
    switch (filter) {
      case "RUNNING": return r.state === "RUNNING";
      case "LATE": return r.late;
      case "NOT_STARTED": return r.state === "OVERDUE";
      case "COMPLETED": return r.state === "COMPLETED";
      case "ISSUES": return !!r.issue;
      default: return true;
    }
  });

  // Group by route, routes by number; departures by time.
  const groups = useMemo(() => {
    const map = new Map<number, { routeId: number; number: string | null; name: string | null; rows: Row[] }>();
    for (const r of shown) {
      const g = map.get(r.d.routeId) ?? { routeId: r.d.routeId, number: r.d.routeNumber, name: r.d.routeName, rows: [] };
      g.rows.push(r);
      map.set(r.d.routeId, g);
    }
    const list = [...map.values()];
    list.forEach((g) => g.rows.sort((a, b) => a.depMs - b.depMs || (a.d.busNumber ?? "").localeCompare(b.d.busNumber ?? "")));
    return list.sort((a, b) => (a.number ?? "").localeCompare(b.number ?? "", undefined, { numeric: true }) || (a.name ?? "").localeCompare(b.name ?? ""));
  }, [shown]);

  const chips: { key: Exclude<Filter, "ALL">; label: string; tone: Tone; icon: typeof Play }[] = [
    { key: "RUNNING", label: "Running", tone: "blue", icon: Play },
    { key: "LATE", label: "Late", tone: "red", icon: AlarmClock },
    { key: "NOT_STARTED", label: "Not started", tone: "red", icon: CalendarClock },
    { key: "COMPLETED", label: "Completed", tone: "green", icon: CheckCircle2 },
    { key: "ISSUES", label: "Issues", tone: "amber", icon: AlertTriangle },
  ];

  return (
    <>
      <PageHeader
        title="Today"
        subtitle={`Every timetable departure and what actually ran. Late means ${threshold}+ min behind the timetable.`}
        actions={<>
          <Segmented<DirFilter> value={direction ?? "ALL"} onChange={changeDirection} options={[
            { value: "ALL", label: "All" },
            { value: "UP", label: "UP" },
            { value: "DOWN", label: "DOWN" },
          ]} />
          <Button variant="secondary" onClick={() => load()} loading={loading && !!board} aria-label="Refresh">
            {!(loading && board) && <RefreshCw className="h-4 w-4" />} Refresh
          </Button>
        </>}
      />

      {error && <div className="mb-4"><ErrorBox message={error} onRetry={() => load()} /></div>}

      {/* Summary chips (click to filter) */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {chips.map((c) => {
          const active = filter === c.key;
          const n = counts[c.key];
          return (
            <button key={c.key} type="button" onClick={() => setFilter(active ? "ALL" : c.key)} aria-pressed={active}
              className={cn("flex items-center gap-2.5 rounded-xl border bg-[var(--surface)] px-3 py-2.5 text-left shadow-card transition hover:border-[var(--border-strong)]",
                active ? "border-primary ring-2 ring-primary/20" : "border-[var(--border)]")}>
              <c.icon className={cn("h-4 w-4 shrink-0", n ? TONE_TEXT[c.tone] : "text-muted")} />
              <span className="min-w-0 flex-1">
                <span className="text-muted block truncate text-[11px] font-medium">{c.label}</span>
                {board ? <span className={cn("num block text-lg font-bold leading-tight", n && (c.tone === "red" || c.tone === "amber") ? TONE_TEXT[c.tone] : "")}>{n}</span>
                  : <Skeleton className="mt-1 h-5 w-8" />}
              </span>
            </button>
          );
        })}
      </div>

      {filter !== "ALL" && board && (
        <div className="text-muted mb-3 flex items-center gap-2 text-xs">
          <span>Showing {shown.length} of {rows.length} departures</span>
          <button type="button" onClick={() => setFilter("ALL")} className="font-semibold text-primary-text hover:underline">Show all</button>
        </div>
      )}

      {!board && !error ? (
        <Card className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</Card>
      ) : board && !rows.length ? (
        <Card><EmptyState icon={CalendarClock} title="No departures today" text="Add departures to a route's timetable on the Routes page." /></Card>
      ) : board && !shown.length ? (
        <Card><EmptyState icon={CheckCircle2} title="Nothing in this group" text="No departures match this filter right now." /></Card>
      ) : board ? (
        <div className={cn("space-y-4 transition-opacity", loading && "opacity-70")}>
          {groups.map((g, gi) => (
            <Card key={g.routeId} delay={gi} className="overflow-hidden p-0">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-2)] px-4 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  {g.number && <span className="rounded-md bg-amber-brand px-1.5 py-0.5 text-xs font-bold text-ink-950">{g.number}</span>}
                  <span className="truncate text-[13px] font-semibold">{g.name ?? routeLabel(g.number, null)}</span>
                </div>
                <span className="text-muted shrink-0 text-xs">{g.rows.length} departure{g.rows.length === 1 ? "" : "s"}</span>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {g.rows.map((r) => (
                  <DepartureRow key={r.d.key} row={r} threshold={threshold} now={now} day={board.day}
                    open={!!open[r.d.key]} onToggle={() => setOpen((o) => ({ ...o, [r.d.key]: !o[r.d.key] }))} />
                ))}
              </div>
            </Card>
          ))}
        </div>
      ) : null}
    </>
  );
}

function LateText({ minutes, threshold, prefix }: { minutes: number | null; threshold: number; prefix?: string }) {
  if (minutes == null) return null;
  const r = Math.round(minutes);
  const text = r > 0 ? `${r} min late` : r < 0 ? `${Math.abs(r)} min early` : "on time";
  return <span className={cn("font-semibold", TONE_TEXT[lateTone(minutes, threshold)])}>{prefix}{text}</span>;
}

function DepartureRow({ row, threshold, now, day, open, onToggle }:
  { row: Row; threshold: number; now: number; day: string; open: boolean; onToggle: () => void }) {
  const d = row.d;
  const chip = STATE_CHIP[row.state];
  const next = d.stops.find((s) => !s.passed) ?? null;
  const counters = [
    { n: d.counts.routeChanges, icon: Shuffle, label: "route change", type: "ROUTE_CHANGE" },
    { n: d.counts.longStops, icon: Hourglass, label: "long stop", type: "LONG_STOP" },
    { n: d.counts.locationOff, icon: LocateOff, label: "location off", type: "LOCATION_OFF" },
    { n: d.counts.late, icon: AlarmClock, label: "late", type: "LATE" },
  ].filter((c) => c.n > 0);
  const started = row.state === "RUNNING" || row.state === "COMPLETED";
  const mins = Math.round((row.depMs - now) / 60000);

  let line: ReactNode;
  if (row.state === "RUNNING") {
    line = next
      ? <>Next: <span className="font-semibold">{next.name}</span>{next.expectedAt && <> · expected {anyTime(next.expectedAt)}</>}{d.lateMinutes != null && <> · <LateText minutes={d.lateMinutes} threshold={threshold} />{d.lateStopName ? ` at ${d.lateStopName}` : ""}</>}</>
      : <>All stops passed</>;
  } else if (row.state === "COMPLETED") {
    line = <>Completed at {anyTime(d.trip?.endTime)}{d.lateMinutes != null && <> · <LateText minutes={d.lateMinutes} threshold={threshold} />{d.lateStopName ? ` at ${d.lateStopName}` : ""}</>}</>;
  } else if (row.state === "OVERDUE") {
    line = <span className="font-semibold text-red-600 dark:text-red-400">Should have left at {anyTime(d.departure)} · {Math.abs(mins)} min ago</span>;
  } else if (row.state === "UPCOMING") {
    line = <>Leaves in {mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`}</>;
  } else {
    line = <>Trip cancelled</>;
  }

  return (
    <div className={cn("border-l-4", row.state === "OVERDUE" || (row.state === "RUNNING" && row.late) ? "border-l-red-500" : row.issue && row.state === "RUNNING" ? "border-l-amber-500" : "border-l-transparent")}>
      <div className="flex items-start gap-3 px-3 py-3 sm:px-4">
        <button type="button" onClick={onToggle} aria-expanded={open} aria-label={open ? "Hide stops" : "Show stops"} disabled={!d.stops.length}
          className="text-muted mt-0.5 rounded-md p-1 transition hover:bg-[var(--surface-3)] disabled:opacity-30">
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
        </button>
        <div className="num w-[68px] shrink-0 pt-0.5 text-[15px] font-bold leading-tight">{anyTime(d.departure)}</div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={d.direction === "UP" ? "blue" : "violet"}>{d.direction}</Badge>
            <span className="text-[13px] font-semibold">{d.from ?? "-"} → {d.to ?? "-"}</span>
            <Badge tone={chip.tone} dot={row.state === "RUNNING" || row.state === "OVERDUE"} pulse={row.state === "RUNNING"}>{chip.label}</Badge>
            {row.late && <Badge tone="red">Late</Badge>}
            {row.state === "RUNNING" && d.crowd && (d.crowd.level || d.crowd.onboard != null) && <CrowdChip compact level={d.crowd.level} onboard={d.crowd.onboard} />}
            {d.trip?.isSimulation && <DemoBadge />}
          </div>

          <div className="text-muted mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="font-medium text-[var(--text)]">{d.busNumber ?? "No bus"}</span>
            {d.crew.length ? d.crew.map((c) => (
              <span key={`${c.role}-${c.name}`} className="inline-flex items-center gap-1">
                {c.name} <CrewRoleBadge role={c.role} />
                {c.phone && <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} className="text-primary-text" aria-label={`Call ${c.name}`} title={c.phone}><Phone className="h-3 w-3" /></a>}
              </span>
            )) : started ? <span>No crew info</span> : null}
            {started && d.trip && (
              <span>Started {anyTime(d.trip.startTime)}{d.startLateMinutes != null && Math.round(d.startLateMinutes) !== 0 && <> (<LateText minutes={d.startLateMinutes} threshold={threshold} />)</>}</span>
            )}
            {started && d.crowd?.peak != null && d.crowd.peak > 0 && <span>Peak {d.crowd.peak} on board</span>}
          </div>

          <div className="mt-1 text-[13px]">{line}</div>

          {(counters.length > 0 || (row.issue && row.issue !== "Logged issues")) && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {row.issue && row.issue !== "Logged issues" && <Badge tone="amber"><AlertTriangle className="h-3 w-3" /> {row.issue}</Badge>}
              {counters.map((c) => (
                <Link key={c.type} href={logsHref({ date: day, busId: d.busId, type: c.type })}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-3)] px-1.5 py-0.5 text-[11px] font-medium transition hover:bg-[var(--border)]"
                  title="Open in Trip logs">
                  <c.icon className="text-muted h-3 w-3" /> {c.n} {c.label}{c.n === 1 ? "" : "s"}
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="hidden shrink-0 flex-col items-end gap-1 text-right text-[11px] sm:flex">
          {row.state === "RUNNING" && d.lastLocation?.source && <SourceBadge source={d.lastLocation.source} />}
          {started && (d.lastLocation?.time
            ? <span className="text-subtle" title={anyTime(d.lastLocation.time)}>{timeAgo(d.lastLocation.time, now)}</span>
            : row.state === "RUNNING" ? <span className="text-subtle">no update</span> : null)}
        </div>
      </div>

      {open && d.stops.length > 0 && (
        <div className="anim-fade-in border-t border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 sm:pl-[7.5rem]">
          <div className="text-muted mb-1.5 grid grid-cols-[1fr_64px_64px_56px] gap-x-3 text-[10px] font-semibold uppercase tracking-wider sm:grid-cols-[1fr_80px_80px_80px_64px]">
            <span>Stop</span>
            <span>Scheduled</span>
            <span>Actual</span>
            <span className="hidden sm:block">Expected</span>
            <span className="text-right">+/-</span>
          </div>
          <ol className="space-y-1">
            {d.stops.map((s) => {
              const isNext = next?.id === s.id && row.state === "RUNNING";
              return (
                <li key={s.id} className="grid grid-cols-[1fr_64px_64px_56px] items-center gap-x-3 text-xs sm:grid-cols-[1fr_80px_80px_80px_64px]">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={cn("h-2 w-2 shrink-0 rounded-full", s.passed ? "bg-emerald-500" : isNext ? "pulse-dot bg-blue-500 text-blue-500" : "bg-[var(--border-strong)]")} />
                    <span className={cn("truncate", isNext && "font-semibold")}>{s.order}. {s.name}</span>
                  </span>
                  <span className="num text-muted">{anyTime(s.scheduledAt)}</span>
                  <span className="num">{s.arrivedAt ? anyTime(s.arrivedAt) : <span className="text-subtle">-</span>}</span>
                  <span className="num text-muted hidden italic sm:block">{!s.arrivedAt && s.expectedAt ? anyTime(s.expectedAt) : ""}</span>
                  <span className={cn("num text-right font-semibold", s.lateMinutes == null ? "text-subtle" : TONE_TEXT[lateTone(s.lateMinutes, threshold)])}>
                    {s.lateMinutes == null ? "-" : signedMin(s.lateMinutes)}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
