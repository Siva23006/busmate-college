"use client";
// Today: every bus against the route sheet for the morning (or evening) run. Problems first.
// Data: GET /ops/today?direction=… · refreshed every 30 s and on live socket events.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlarmClock, CalendarClock, CheckCircle2, ChevronDown, Hourglass, LocateOff, Phone, Play, RefreshCw, Shuffle, Sunrise, Sunset, AlertTriangle,
} from "lucide-react";
import { opsApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useSocketEvents } from "@/hooks/useSocketEvents";
import type { LiveLocation, TodayBoard, TodayBus, TripDirection } from "@/types";
import { Badge, Button, Card, DemoBadge, EmptyState, ErrorBox, PageHeader, Segmented, Skeleton, cn, type Tone } from "@/components/ui";
import { TONE_TEXT, anyTime, anyTimeMs, lateTone, logsHref, signedMin } from "@/components/ops";

const DIR_KEY = "busmate_today_direction";
const STALE_MS = 3 * 60_000;

type State = "RUNNING" | "FINISHED" | "NOT_STARTED" | "WAITING" | "NO_RUN";
type Filter = "ALL" | "RUNNING" | "ON_TIME" | "LATE" | "NOT_STARTED" | "FINISHED" | "ISSUES";

interface Row {
  bus: TodayBus;
  state: State;
  late: boolean;
  onTime: boolean;
  issue: string | null;
  score: number;
}

/** bus:location now also carries how late the bus is against the route sheet. */
type LocationEvent = LiveLocation & { lateMinutes?: number | null; lateStopName?: string | null; offRoute?: boolean };

function classify(b: TodayBus, threshold: number, now: number): Row {
  const t = b.trip;
  let state: State;
  if (t?.status === "ACTIVE") state = "RUNNING";
  else if (t?.status === "COMPLETED") state = "FINISHED";
  else if (b.status === "MAINTENANCE" || b.status === "INACTIVE") state = "NO_RUN";
  else {
    const start = anyTimeMs(b.scheduledStart);
    state = start == null ? "NO_RUN" : start < now ? "NOT_STARTED" : "WAITING";
  }
  const started = state === "RUNNING" || state === "FINISHED";
  const late = started && b.lateMinutes != null && b.lateMinutes >= threshold;
  const onTime = started && !late;

  let issue: string | null = null;
  if (state === "RUNNING") {
    const at = b.lastLocation?.time ? new Date(b.lastLocation.time).getTime() : null;
    if (at == null) issue = "No location yet";
    else if (now - at > STALE_MS) issue = `No location for ${Math.round((now - at) / 60000)} min`;
  }
  if (!issue && b.parking?.state === "NOT_PARKED") issue = "Not parked";

  const lm = b.lateMinutes ?? 0;
  let score = 0;
  if (state === "RUNNING" && late) score = 100 + lm;
  else if (state === "NOT_STARTED") score = 90;
  else if (issue) score = 80;
  else if (late) score = 60 + lm;
  else if (state === "RUNNING" && lm >= 5) score = 50 + lm;
  else if (state === "RUNNING") score = 40;
  else if (state === "WAITING") score = 20;
  else if (state === "FINISHED") score = 10;
  return { bus: b, state, late, onTime, issue, score };
}

const STATE_CHIP: Record<State, { tone: Tone; label: (morning: boolean) => string }> = {
  RUNNING: { tone: "blue", label: () => "Running" },
  FINISHED: { tone: "green", label: (m) => (m ? "Reached college" : "Finished") },
  NOT_STARTED: { tone: "red", label: () => "Not started" },
  WAITING: { tone: "slate", label: () => "Waiting" },
  NO_RUN: { tone: "slate", label: () => "No run" },
};

function readDirection(): TripDirection {
  try {
    const v = window.localStorage.getItem(DIR_KEY);
    return v === "FROM_COLLEGE" ? "FROM_COLLEGE" : "TO_COLLEGE";
  } catch { return "TO_COLLEGE"; }
}

export default function TodayPage() {
  const [direction, setDirection] = useState<TripDirection | null>(null);
  const [board, setBoard] = useState<TodayBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("ALL");
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [now, setNow] = useState(() => Date.now());
  const seq = useRef(0);
  const dirRef = useRef<TripDirection | null>(null);
  dirRef.current = direction;

  useEffect(() => { setDirection(readDirection()); }, []);

  const load = useCallback(async (silent = false) => {
    const dir = dirRef.current;
    if (!dir) return;
    const id = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const b = await opsApi.today(dir);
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
    setBoard((b) => (b && b.direction === direction ? b : null));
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

  useSocketEvents({
    "bus:location": (loc: LocationEvent) => {
      if (!loc || (loc.direction && loc.direction !== dirRef.current)) return;
      setBoard((b) => b && {
        ...b,
        buses: b.buses.map((x) => x.busId !== loc.busId ? x : {
          ...x,
          lateMinutes: loc.lateMinutes !== undefined ? loc.lateMinutes : x.lateMinutes,
          lateStopName: loc.lateStopName !== undefined ? loc.lateStopName : x.lateStopName,
          lastLocation: { latitude: loc.latitude, longitude: loc.longitude, time: loc.timestamp },
        }),
      });
      scheduleRefetch(20000);
    },
    "trip:started": () => scheduleRefetch(1500),
    "trip:completed": () => scheduleRefetch(1500),
    "ops:event": () => scheduleRefetch(1500),
    "bus:parking": () => scheduleRefetch(1500),
  }, { onConnect: () => scheduleRefetch(500) });

  function changeDirection(d: TripDirection) {
    setDirection(d);
    setOpen({});
    try { window.localStorage.setItem(DIR_KEY, d); } catch { /* storage blocked */ }
  }

  const threshold = board?.settings.lateAlertMinutes ?? 10;
  const morning = (board?.direction ?? direction) !== "FROM_COLLEGE";
  const rows = useMemo(() => (board?.buses ?? [])
    .map((b) => classify(b, threshold, now))
    .sort((a, b) => b.score - a.score || a.bus.busNumber.localeCompare(b.bus.busNumber, undefined, { numeric: true })), [board, threshold, now]);

  const counts = useMemo(() => ({
    ALL: rows.length,
    RUNNING: rows.filter((r) => r.state === "RUNNING").length,
    ON_TIME: rows.filter((r) => r.onTime).length,
    LATE: rows.filter((r) => r.late).length,
    NOT_STARTED: rows.filter((r) => r.state === "NOT_STARTED").length,
    FINISHED: rows.filter((r) => r.state === "FINISHED").length,
    ISSUES: rows.filter((r) => r.issue).length,
  }), [rows]);

  const shown = rows.filter((r) => {
    switch (filter) {
      case "RUNNING": return r.state === "RUNNING";
      case "ON_TIME": return r.onTime;
      case "LATE": return r.late;
      case "NOT_STARTED": return r.state === "NOT_STARTED";
      case "FINISHED": return r.state === "FINISHED";
      case "ISSUES": return !!r.issue;
      default: return true;
    }
  });

  const chips: { key: Filter; label: string; tone: Tone; icon: typeof Play }[] = [
    { key: "RUNNING", label: "Running", tone: "blue", icon: Play },
    { key: "ON_TIME", label: "On time", tone: "green", icon: CheckCircle2 },
    { key: "LATE", label: "Late", tone: "red", icon: AlarmClock },
    { key: "NOT_STARTED", label: "Not started", tone: "red", icon: CalendarClock },
    { key: "FINISHED", label: morning ? "Reached" : "Finished", tone: "green", icon: CheckCircle2 },
    { key: "ISSUES", label: "Location / parking issues", tone: "amber", icon: LocateOff },
  ];

  return (
    <>
      <PageHeader
        title="Today"
        subtitle={morning
          ? `Every bus against the route sheet. Late means ${threshold}+ min behind the route sheet time. Problems are listed first.`
          : "Every bus on the evening run. Evening runs have no route-sheet stop times, so only actual and expected times are shown."}
        actions={<>
          <Segmented<TripDirection> value={direction ?? "TO_COLLEGE"} onChange={changeDirection} options={[
            { value: "TO_COLLEGE", label: <><Sunrise className="h-3.5 w-3.5" /> Morning</> },
            { value: "FROM_COLLEGE", label: <><Sunset className="h-3.5 w-3.5" /> Evening</> },
          ]} />
          <Button variant="secondary" onClick={() => load()} loading={loading && !!board} aria-label="Refresh">
            {!(loading && board) && <RefreshCw className="h-4 w-4" />} Refresh
          </Button>
        </>}
      />

      {error && <div className="mb-4"><ErrorBox message={error} onRetry={() => load()} /></div>}

      {/* Summary chips (click to filter) */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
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
                {board ? <span className={cn("num block text-lg font-bold leading-tight", n && c.tone !== "green" && c.tone !== "blue" ? TONE_TEXT[c.tone] : "")}>{n}</span>
                  : <Skeleton className="mt-1 h-5 w-8" />}
              </span>
            </button>
          );
        })}
      </div>

      {!board && !error ? (
        <Card className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</Card>
      ) : board && !rows.length ? (
        <Card><EmptyState icon={CalendarClock} title="No buses with a route" text="Buses appear here once they have a route with a morning or evening time." /></Card>
      ) : board ? (
        <Card className={cn("divide-y divide-[var(--border)] p-0 transition-opacity", loading && "opacity-70")}>
          {filter !== "ALL" && (
            <div className="text-muted flex items-center justify-between gap-2 bg-[var(--surface-2)] px-4 py-2 text-xs first:rounded-t-2xl">
              <span>Showing {shown.length} of {rows.length} buses</span>
              <button type="button" onClick={() => setFilter("ALL")} className="font-semibold text-primary-text hover:underline">Show all</button>
            </div>
          )}
          {!shown.length && <p className="text-muted px-4 py-6 text-center text-[13px]">No buses in this group right now.</p>}
          {shown.map((r) => (
            <BusRow key={r.bus.busId} row={r} morning={morning} threshold={threshold} now={now} day={board.day}
              open={!!open[r.bus.busId]} onToggle={() => setOpen((o) => ({ ...o, [r.bus.busId]: !o[r.bus.busId] }))} />
          ))}
        </Card>
      ) : null}
    </>
  );
}

function LateBadge({ minutes, threshold }: { minutes: number | null; threshold: number }) {
  if (minutes == null) return null;
  const tone = lateTone(minutes, threshold);
  const r = Math.round(minutes);
  const text = r > 0 ? `+${r} min late` : r < 0 ? `${Math.abs(r)} min early` : "On time";
  return <Badge tone={tone}>{text}</Badge>;
}

const PARKING_CHIP: Record<string, { tone: Tone; label: string }> = {
  PARKED: { tone: "green", label: "Parked" },
  TO_PARKING: { tone: "blue", label: "Going to parking" },
  NOT_PARKED: { tone: "red", label: "Not parked" },
};

function BusRow({ row, morning, threshold, now, day, open, onToggle }:
  { row: Row; morning: boolean; threshold: number; now: number; day: string; open: boolean; onToggle: () => void }) {
  const b = row.bus;
  const chip = STATE_CHIP[row.state];
  const next = b.stops.find((s) => !s.passed) ?? null;
  const phone = b.driverPhone?.trim() || null;
  const parking = b.parking ? (b.parking.state ? PARKING_CHIP[b.parking.state] : { tone: "slate" as Tone, label: "Parking set" }) : null;
  const counters = [
    { n: b.counts.routeChanges, icon: Shuffle, label: "route change", type: "ROUTE_CHANGE" },
    { n: b.counts.longStops, icon: Hourglass, label: "long stop", type: "LONG_STOP" },
    { n: b.counts.locationOff, icon: LocateOff, label: "location off", type: "LOCATION_OFF" },
  ].filter((c) => c.n > 0);

  let line: ReactNode = null;
  if (row.state === "RUNNING" && next) {
    line = (
      <>
        <span className="font-semibold">Next: {next.name}</span>
        {morning && next.scheduledAt && <> · route sheet {anyTime(next.scheduledAt)}</>}
        {next.expectedAt && <> · expected {anyTime(next.expectedAt)}</>}
        {next.lateMinutes != null && <> · <span className={cn("font-semibold", TONE_TEXT[lateTone(next.lateMinutes, threshold)])}>{signedMin(next.lateMinutes)}</span></>}
      </>
    );
  } else if (row.state === "RUNNING") {
    line = <span>All stops passed{b.lateStopName ? ` · last timed stop ${b.lateStopName}` : ""}</span>;
  } else if (row.state === "FINISHED") {
    line = <span>Finished at {anyTime(b.trip?.endTime)}{b.lateStopName && b.lateMinutes != null ? ` · ${signedMin(b.lateMinutes)} at ${b.lateStopName}` : ""}</span>;
  } else if (row.state === "NOT_STARTED") {
    line = <span className="font-semibold text-red-600 dark:text-red-400">Should have started at {anyTime(b.scheduledStart)} · no trip yet</span>;
  } else if (row.state === "WAITING") {
    line = <span>Starts at {anyTime(b.scheduledStart)}</span>;
  } else {
    line = <span>{b.status === "MAINTENANCE" ? "In maintenance" : b.scheduledStart ? "Not running today" : `No ${morning ? "morning" : "evening"} time set for this route`}</span>;
  }

  return (
    <div className={cn(row.state === "NOT_STARTED" || (row.state === "RUNNING" && row.late) ? "border-l-4 border-l-red-500" : row.issue ? "border-l-4 border-l-amber-500" : "border-l-4 border-l-transparent")}>
      <div className="flex items-start gap-3 px-3 py-3 sm:px-4">
        <button type="button" onClick={onToggle} aria-expanded={open} aria-label={open ? "Hide stops" : "Show stops"} disabled={!b.stops.length}
          className="text-muted mt-0.5 rounded-md p-1 transition hover:bg-[var(--surface-3)] disabled:opacity-30">
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[14px] font-bold">{b.busNumber}</span>
            <span className="text-muted max-w-[220px] truncate text-xs">{b.routeName ?? "No route"}</span>
            <Badge tone={chip.tone} dot pulse={row.state === "RUNNING"}>{chip.label(morning)}</Badge>
            {(row.state === "RUNNING" || row.state === "FINISHED") && <LateBadge minutes={b.lateMinutes} threshold={threshold} />}
            {parking && <Badge tone={parking.tone}>{parking.label}</Badge>}
            {row.issue && row.issue !== "Not parked" && <Badge tone="amber"><AlertTriangle className="h-3 w-3" /> {row.issue}</Badge>}
            {b.trip?.isSimulation && <DemoBadge />}
          </div>

          <div className="text-muted mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
            <span>
              {b.driverName ?? "No driver"}
              {phone && <> · <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-0.5 font-medium text-primary-text hover:underline"><Phone className="h-3 w-3" />{phone}</a></>}
            </span>
            <span>
              Route time {anyTime(b.scheduledStart)}
              {b.trip && <> · started {anyTime(b.trip.startTime)}
                {b.startLateMinutes != null && Math.round(b.startLateMinutes) !== 0 && (
                  <span className={cn("font-semibold", TONE_TEXT[lateTone(b.startLateMinutes, threshold)])}> ({signedMin(b.startLateMinutes)})</span>
                )}</>}
            </span>
          </div>

          <div className="mt-1 text-[13px]">{line}</div>

          {counters.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {counters.map((c) => (
                <Link key={c.type} href={logsHref({ date: day, busId: b.busId, type: c.type })}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-3)] px-1.5 py-0.5 text-[11px] font-medium transition hover:bg-[var(--border)]"
                  title="Open in Trip logs">
                  <c.icon className="text-muted h-3 w-3" /> {c.n} {c.label}{c.n === 1 ? "" : "s"}
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="text-subtle shrink-0 text-right text-[11px]">
          {b.lastLocation?.time ? <span title={anyTime(b.lastLocation.time)}>{timeAgo(b.lastLocation.time, now)}</span> : row.state === "RUNNING" ? "no update" : null}
        </div>
      </div>

      {open && b.stops.length > 0 && (
        <div className="anim-fade-in border-t border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 sm:pl-12">
          <div className="text-muted mb-1.5 grid grid-cols-[1fr_auto_auto] gap-x-4 text-[10px] font-semibold uppercase tracking-wider sm:grid-cols-[1fr_90px_110px_70px]">
            <span>Stop</span>
            <span className="hidden sm:block">{morning ? "Route sheet" : ""}</span>
            <span>Actual</span>
            <span className="text-right">+/-</span>
          </div>
          <ol className="space-y-1">
            {b.stops.map((s) => {
              const isNext = next?.id === s.id && row.state === "RUNNING";
              return (
                <li key={s.id} className="grid grid-cols-[1fr_auto_auto] items-center gap-x-4 text-xs sm:grid-cols-[1fr_90px_110px_70px]">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={cn("h-2 w-2 shrink-0 rounded-full", s.passed ? "bg-emerald-500" : isNext ? "bg-blue-500" : "bg-[var(--border-strong)]")} />
                    <span className={cn("truncate", isNext && "font-semibold")}>{s.order}. {s.name}</span>
                    {morning && s.scheduledAt && <span className="text-muted sm:hidden">({anyTime(s.scheduledAt)})</span>}
                  </span>
                  <span className="num text-muted hidden sm:block">{morning ? anyTime(s.scheduledAt) : ""}</span>
                  <span className="num">
                    {s.arrivedAt ? anyTime(s.arrivedAt) : s.expectedAt ? <i className="text-muted">expected {anyTime(s.expectedAt)}</i> : <span className="text-subtle">-</span>}
                  </span>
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
