"use client";
import Link from "next/link";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  AlertTriangle, ArrowRight, Bell, CalendarClock, CheckCircle2, ChevronRight, Info, PackageSearch, Radio, Smartphone, Users, UsersRound, WifiOff,
} from "lucide-react";
import { useLiveBuses } from "@/hooks/useLiveBuses";
import { useAsync } from "@/hooks/useAsync";
import { useAuth } from "@/components/AuthProvider";
import { alertApi, dashboardApi, opsApi } from "@/services/busmate";
import { ConnectionPill, LiveFleet } from "@/components/LiveFleet";
import { ALERT_META, anyTime } from "@/components/ops";
import { Badge, Card, CardHeader, ErrorBox, IconTile, PageHeader, Skeleton, StatCard, cn, type Tone } from "@/components/ui";
import { alertTitle, timeAgo } from "@/lib/format";
import type { Alert, TodayBoard, TodayDeparture } from "@/types";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
const SEVERITY: Record<Alert["severity"], { tone: Tone; text: string }> = {
  CRITICAL: { tone: "red", text: "text-red-600 dark:text-red-400" },
  WARNING: { tone: "amber", text: "text-amber-600 dark:text-amber-400" },
  INFO: { tone: "blue", text: "text-blue-600 dark:text-blue-400" },
};
const alertLabel = (type: string) => ALERT_META[type]?.label ?? alertTitle(type);

export default function DashboardPage() {
  const { user } = useAuth();
  const [liveAlerts, setLiveAlerts] = useState<Alert[]>([]);
  // Pop-ups for new alerts come from AlertNotifier (AppShell) on every page.
  const { buses, connection, loading } = useLiveBuses((a) => { setLiveAlerts((x) => [a, ...x.filter((y) => y.id !== a.id)]); });
  const today = useAsync(() => opsApi.today());
  const stats = useAsync(() => dashboardApi.stats().then((r) => r.stats));
  const alerts = useAsync(() => alertApi.list(false).then((r) => r.alerts));

  // Keep counters fresh as trips start and end.
  useEffect(() => {
    const t = setInterval(() => { stats.reload(); today.reload(); }, 30000);
    return () => clearInterval(t);
  }, [stats.reload, today.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const s = stats.data;
  const running = buses.filter((b) => b.active_trip_id).length;
  const offline = buses.filter((b) => b.freshness === "OFFLINE" || b.status === "OFFLINE").length;
  const knownIds = new Set((alerts.data ?? []).map((a) => a.id));
  const openAlerts = s ? s.open_alerts + liveAlerts.filter((a) => !knownIds.has(a.id)).length : undefined;
  const recent = [...liveAlerts, ...(alerts.data ?? [])].filter((a, i, arr) => arr.findIndex((x) => x.id === a.id) === i).slice(0, 4);

  const firstName = user?.name?.split(/\s+/)[0] ?? "Admin";
  const dateLabel = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const ready = !!s && !loading;

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${firstName}`}
        subtitle="Buses, passengers and alerts for today."
        actions={<>
          <span className="text-muted hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium sm:inline-flex">{dateLabel}</span>
          <ConnectionPill connection={connection} />
        </>}
      />
      {stats.error && <div className="mb-4"><ErrorBox message={stats.error} onRetry={stats.reload} /></div>}

      <RoadScene buses={buses.filter((b) => b.active_trip_id).map((b) => b.route_number || b.bus_number)} loading={loading} />

      {/* KPI row */}
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7 [&>*:first-child]:col-span-2 2xl:[&>*:first-child]:col-span-1">
        <StatCard delay={0} label="Running buses" value={ready ? running : undefined} icon={Radio} tone="green"
          caption={s ? `of ${s.total_buses} buses` : undefined} />
        <StatCard delay={1} label="On board now" value={s?.onboard_now} icon={Users} tone="blue"
          caption="Passengers on running buses" />
        <StatCard delay={2} label="Passengers today" value={s?.passengers_today} icon={UsersRound} tone="violet"
          caption={s ? `${s.todays_trips} trips today` : undefined} />
        <StatCard delay={3} label="Tracking a bus" value={s?.passengers_tracking} icon={Smartphone} tone="sky"
          caption="Passengers with a live alert" />
        <StatCard delay={4} label="Open alerts" value={openAlerts} icon={Bell} tone={openAlerts ? "red" : "green"}
          caption={openAlerts ? "Need attention" : "All clear"} captionTone={openAlerts ? "red" : "slate"} />
        <StatCard delay={5} label="Lost items" value={s?.open_lost_items} icon={PackageSearch} tone="amber"
          caption="Open reports" />
        <StatCard delay={6} label="Offline buses" value={ready ? Math.max(offline, s?.offline_buses ?? 0) : undefined} icon={WifiOff} tone="red"
          caption={offline ? "Not sending location" : "All reporting"} captionTone={offline ? "red" : "slate"} />
      </div>

      <DeparturesCard board={today.data} loading={today.loading && !today.data} error={today.error} />

      {/* Live map + bus list + recent alerts */}
      <LiveFleet buses={buses} loading={loading} mapHeight="h-[580px]" aside={
        <Card delay={2} animate className="shrink-0">
          <CardHeader title="Recent alerts" subtitle={openAlerts ? `${openAlerts} open` : undefined}
            actions={<Link href="/alerts" className="inline-flex items-center gap-1 text-xs font-semibold text-primary-text hover:underline">View all <ArrowRight className="h-3 w-3" /></Link>} />
          {alerts.loading && !recent.length ? (
            <div className="space-y-2 p-4">{[0, 1].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          ) : !recent.length ? (
            <div className="flex items-center gap-3 px-4 py-4">
              <IconTile icon={CheckCircle2} tone="green" size="sm" />
              <div className="text-[13px]"><div className="font-semibold">No open alerts</div><div className="text-muted text-xs">New alerts appear here instantly.</div></div>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {recent.map((a) => {
                const sev = SEVERITY[a.severity] ?? SEVERITY.INFO;
                return (
                  <li key={a.id} className="anim-fade-in flex items-start gap-3 px-4 py-2.5">
                    <IconTile icon={a.severity === "INFO" ? Info : AlertTriangle} tone={sev.tone} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className={cn("truncate text-[13px] font-semibold", sev.text)}>{alertLabel(a.type)}{a.bus_number ? ` · ${a.bus_number}` : ""}</span>
                        <span className="text-subtle shrink-0 text-[11px]">{timeAgo(a.created_at)}</span>
                      </div>
                      <p className="text-muted truncate text-xs">{a.message}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      } />
    </>
  );
}

/** The fleet as a 3D road: one bus for each running bus (up to 4), with its route number on the side. */
function RoadScene({ buses, loading }: { buses: string[]; loading: boolean }) {
  const shown = buses.slice(0, 4);
  return (
    <div className="road-scene anim-fade-up relative mb-4 h-[164px] rounded-2xl bg-[linear-gradient(#0c1322,#2a3a5f_60%)] shadow-card">
      <div className="absolute left-5 top-3.5 z-10 text-white">
        <div className="text-[17px] font-bold leading-tight">{loading ? "Checking the road…" : buses.length ? `${buses.length} ${buses.length === 1 ? "bus" : "buses"} on the road` : "No bus is running now"}</div>
        <div className="text-[13px] text-slate-300">{buses.length ? `Bus ${[...new Set(buses)].slice(0, 6).join(", ")}` : loading ? "" : "Buses appear here when a crew starts duty"}</div>
      </div>
      <div className="road-plane" aria-hidden>
        {shown.map((n, i) => (
          <div key={i} className="bus3d" style={{ "--lane": i % 2 ? "54px" : "2px", "--t": `${15 + i * 4}s`, "--w": `${-i * 5 - 3}s`, "--i": i } as CSSProperties}>
            <i className="wheel" style={{ left: 14 }} /><i className="wheel" style={{ left: 76 }} />
            <i className="side">{n}</i><i className="front" /><i className="top" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Today's departures: counts by state and the next few to leave. Links to /today. */
function DeparturesCard({ board, loading, error }: { board: TodayBoard | null; loading: boolean; error: string | null }) {
  const summary = useMemo(() => {
    if (!board) return null;
    const now = Date.now();
    const limit = board.settings.lateAlertMinutes;
    let running = 0, late = 0, notStarted = 0, completed = 0;
    const upcoming: TodayDeparture[] = [];
    for (const d of board.departures) {
      const st = d.trip?.status;
      const dep = d.departure ? new Date(d.departure).getTime() : null;
      if (st === "ACTIVE") running++;
      if (st === "COMPLETED") completed++;
      if ((st === "ACTIVE" || st === "COMPLETED") && d.lateMinutes != null && d.lateMinutes >= limit) late++;
      if (!d.trip && dep != null) { if (dep < now) notStarted++; else upcoming.push(d); }
    }
    upcoming.sort((a, b) => new Date(a.departure!).getTime() - new Date(b.departure!).getTime());
    return { total: board.departures.length, running, late, notStarted, completed, next: upcoming.slice(0, 4) };
  }, [board]);
  if (error) return null; // the Today page shows the error in full

  const items: { label: string; value: number | undefined; cls?: string }[] = [
    { label: "Running", value: summary?.running },
    { label: "Late", value: summary?.late, cls: summary?.late ? "text-red-600 dark:text-red-400" : "" },
    { label: "Not started", value: summary?.notStarted, cls: summary?.notStarted ? "text-red-600 dark:text-red-400" : "" },
    { label: "Completed", value: summary?.completed },
    { label: "Scheduled", value: summary?.total },
  ];
  return (
    <Card delay={1} className="mb-4">
      <CardHeader title="Today's departures" icon={CalendarClock} subtitle="Timetable vs what actually ran"
        actions={<Link href="/today" className="inline-flex items-center gap-1 text-xs font-semibold text-primary-text hover:underline">Open Today <ChevronRight className="h-3.5 w-3.5" /></Link>} />
      <div className="grid gap-4 px-4 py-3 lg:grid-cols-[auto_1fr] lg:items-center">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {items.map((i) => (
            <span key={i.label} className="flex items-baseline gap-1.5">
              {loading || i.value == null ? <Skeleton className="h-5 w-6" /> : <span className={cn("num text-lg font-bold", i.cls)}>{i.value}</span>}
              <span className="text-muted text-xs">{i.label}</span>
            </span>
          ))}
        </div>
        <div className="min-w-0 lg:border-l lg:border-[var(--border)] lg:pl-4">
          {loading ? <Skeleton className="h-6 w-full" /> : summary?.next.length ? (
            <ul className="flex flex-wrap gap-2">
              {summary.next.map((d) => (
                <li key={d.key} className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2 py-1 text-xs">
                  <span className="num font-semibold">{anyTime(d.departure)}</span>
                  {d.routeNumber && <span className="rounded bg-amber-brand px-1 text-[10px] font-bold text-ink-950">{d.routeNumber}</span>}
                  <Badge tone={d.direction === "UP" ? "blue" : "violet"}>{d.direction}</Badge>
                  <span className="text-muted max-w-[160px] truncate">→ {d.to ?? "-"}</span>
                </li>
              ))}
            </ul>
          ) : <span className="text-muted text-xs">{summary?.total ? "No more departures waiting today." : "No timetable departures today."}</span>}
        </div>
      </div>
    </Card>
  );
}
