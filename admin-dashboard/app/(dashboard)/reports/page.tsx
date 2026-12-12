"use client";
// Reports for one month: Monthly (trips, on-time, passengers, safety per bus), Driver behaviour
// (overspeed, harsh braking / acceleration per crew member) and Crowd (occupancy per route, busiest hours).
// Each tab downloads as CSV (opens in Excel) or prints / saves as PDF.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlarmClock, CheckCircle2, FileBarChart, FileSpreadsheet, Gauge, History, Printer, Route as RouteIcon, Siren, Users,
} from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { reportApi } from "@/services/busmate";
import { downloadCsv } from "@/lib/csv";
import { localDate } from "@/lib/format";
import type { BehaviourRating, BehaviourReport, CrowdReport, MonthlyReport } from "@/types";
import { crewRoleLabel } from "@/components/BusBadges";
import {
  Badge, Button, Card, CardHeader, EmptyState, ErrorBox, IconTile, Input, PageHeader, Segmented, Skeleton, Table, Td, cn, type Tone,
} from "@/components/ui";

type Tab = "monthly" | "behaviour" | "crowd";

function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

const n0 = (v: number | null | undefined) => v ?? 0;
const pct = (v: number | null | undefined) => (v == null ? "-" : `${Math.round(v)}%`);
const num1 = (v: number | null | undefined) => (v == null ? "-" : (Math.round(v * 10) / 10).toLocaleString());
const pctTone = (v: number | null): Tone => (v == null ? "slate" : v >= 90 ? "green" : v >= 75 ? "amber" : "red");
const BAR: Record<Tone, string> = {
  green: "bg-emerald-500", amber: "bg-amber-500", red: "bg-red-500", slate: "bg-slate-300", blue: "bg-blue-500", violet: "bg-violet-500", sky: "bg-sky-500",
};
const TEXT: Record<Tone, string> = {
  green: "text-emerald-600", amber: "text-amber-600", red: "text-red-600", slate: "text-muted", blue: "text-blue-600", violet: "text-violet-600", sky: "text-sky-600",
};

function Kpi({ label, value, hint, icon, tone, delay }: { label: string; value: string; hint?: string; icon: typeof History; tone: Tone; delay: number }) {
  return (
    <Card hover delay={delay} className="print-avoid-break p-4">
      <div className="flex items-start justify-between gap-2">
        <span className="text-muted text-xs font-medium">{label}</span>
        <IconTile icon={icon} tone={tone} size="sm" />
      </div>
      <div className="num mt-1 text-[26px] font-bold leading-none tracking-tight">{value}</div>
      <div className="text-subtle mt-2 truncate text-[11px]">{hint ?? " "}</div>
    </Card>
  );
}

const TAB_TEXT: Record<Tab, { title: string; subtitle: string }> = {
  monthly: { title: "Monthly report", subtitle: "Trips, on-time starts, passengers and safety events per bus. Simulation trips are not counted." },
  behaviour: { title: "Driver behaviour", subtitle: "Overspeed, sudden braking and sudden acceleration per crew member. Fewer events per 100 km is better." },
  crowd: { title: "Crowd report", subtitle: "How full the buses were on each route, and the busiest hours of the day." },
};

export default function ReportsPage() {
  const thisMonth = localDate().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [tab, setTab] = useState<Tab>("monthly");
  const monthly = useAsync<MonthlyReport | null>(() => (tab === "monthly" ? reportApi.monthly(month) : Promise.resolve(null)), [month, tab]);
  const behaviour = useAsync<BehaviourReport | null>(() => (tab === "behaviour" ? reportApi.behaviour(month) : Promise.resolve(null)), [month, tab]);
  const crowd = useAsync<CrowdReport | null>(() => (tab === "crowd" ? reportApi.crowd(month) : Promise.resolve(null)), [month, tab]);
  const [exporter, setExporter] = useState<(() => void) | null>(null);

  const current = tab === "monthly" ? monthly : tab === "behaviour" ? behaviour : crowd;

  return (
    <>
      <PageHeader
        title={<>{TAB_TEXT[tab].title} <span className="text-muted font-semibold">· {monthLabel(month)}</span></>}
        subtitle={TAB_TEXT[tab].subtitle}
        actions={
          <div className="no-print flex flex-wrap items-center gap-2">
            <Input type="month" value={month} max={thisMonth} onChange={(e) => setMonth(e.target.value || thisMonth)} className="w-40" aria-label="Month" />
            <Button variant="secondary" disabled={!exporter} onClick={() => exporter?.()}><FileSpreadsheet className="h-4 w-4" /> CSV</Button>
            <Button variant="secondary" disabled={!current.data} onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / PDF</Button>
          </div>
        }
      />
      <div className="no-print mb-4">
        <Segmented<Tab> value={tab} onChange={(t) => { setTab(t); setExporter(null); }} options={[
          { value: "monthly", label: "Monthly" },
          { value: "behaviour", label: "Driver behaviour" },
          { value: "crowd", label: "Crowd" },
        ]} />
      </div>
      <p className="print-only mb-3 text-xs">BusMate · Government bus tracking · {TAB_TEXT[tab].title} · {monthLabel(month)} · printed {new Date().toLocaleString()}</p>

      {current.error && <div className="mb-4"><ErrorBox message={current.error} onRetry={current.reload} /></div>}

      {tab === "monthly" && <MonthlyTab data={monthly.data} loading={monthly.loading} month={month} setExporter={setExporter} />}
      {tab === "behaviour" && <BehaviourTab data={behaviour.data} loading={behaviour.loading} month={month} setExporter={setExporter} />}
      {tab === "crowd" && <CrowdTab data={crowd.data} loading={crowd.loading} month={month} setExporter={setExporter} />}
    </>
  );
}

type SetExporter = (value: (() => void) | null | ((prev: (() => void) | null) => (() => void) | null)) => void;

/** Registers this tab's CSV download with the header button while data is loaded. */
function useExporter(setExporter: SetExporter, ready: boolean, fn: () => void, key: unknown) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    setExporter(ready ? () => () => fnRef.current() : null);
  }, [ready, key, setExporter]);
}

function LoadingBlock() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[104px]" />)}</div>
      <Skeleton className="h-72" />
    </div>
  );
}

// ---------- Monthly ----------
function MonthlyTab({ data, loading, month, setExporter }: { data: MonthlyReport | null; loading: boolean; month: string; setExporter: SetExporter }) {
  const t = data?.totals;
  const late = data?.lateAfterMinutes ?? 5;
  const buses = useMemo(() => [...(data?.buses ?? [])].sort((a, b) => a.bus_number.localeCompare(b.bus_number, undefined, { numeric: true })), [data]);

  useExporter(setExporter, !!data, () => {
    if (!data || !t) return;
    const head = ["Bus", "Trips", "Completed", "UP trips", "DOWN trips", "Passengers", "Peak on board", "Scheduled", "On-time %",
      `Late starts (> ${late} min)`, "Avg trip (min)", "Distance (km)", "Overspeed", "Offline", "Off route", "Emergencies", "Delay messages",
      "Route changes", "Long stops", "Late trips", "Location off", "Not started", "Not parked"];
    const rows: unknown[][] = buses.map((b) => [
      b.bus_number, b.trips, b.completed, n0(b.up_trips), n0(b.down_trips), n0(b.passengers), n0(b.peak_onboard), b.scheduled,
      b.on_time_pct == null ? "" : Math.round(b.on_time_pct), b.late_starts,
      b.avg_minutes == null ? "" : Math.round(b.avg_minutes), Math.round(b.distance_km * 10) / 10,
      b.overspeed, b.offline, b.off_route, b.emergencies, b.delay_messages,
      n0(b.route_changes), n0(b.long_stops), n0(b.late_trips), n0(b.location_off), n0(b.not_started), n0(b.not_parked),
    ]);
    rows.push(["All buses", t.trips, t.completed, n0(t.up_trips), n0(t.down_trips), n0(t.passengers), "", "", t.on_time_pct == null ? "" : Math.round(t.on_time_pct), t.late_starts,
      "", Math.round(t.distance_km * 10) / 10, t.overspeed, t.offline, t.off_route, t.emergencies, t.delay_messages,
      n0(t.route_changes), n0(t.long_stops), n0(t.late_trips), n0(t.location_off), n0(t.not_started), n0(t.not_parked)]);
    downloadCsv(`busmate-monthly-${data.month}.csv`, [
      [`BusMate monthly report · ${monthLabel(data.month)}`],
      [`Time zone: ${data.timeZone}. A late start is a trip that started more than ${late} min after its timetable time. Simulation trips are not counted.`],
      [], head, ...rows,
    ]);
  }, data);

  if (loading && !data) return <LoadingBlock />;
  if (!data || !t) return null;
  const hasData = t.trips > 0 || buses.some((b) => b.trips > 0 || b.overspeed || b.offline || b.off_route || b.emergencies);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi delay={0} label="Trips" value={t.trips.toLocaleString()} hint={`${n0(t.up_trips)} UP · ${n0(t.down_trips)} DOWN`} icon={History} tone="blue" />
        <Kpi delay={1} label="Passengers" value={n0(t.passengers).toLocaleString()} hint="Estimated from crowd reports" icon={Users} tone="violet" />
        <Kpi delay={2} label="On-time %" value={pct(t.on_time_pct)} hint={`Started within ${late} min`} icon={CheckCircle2} tone={pctTone(t.on_time_pct)} />
        <Kpi delay={3} label="Late starts" value={t.late_starts.toLocaleString()} hint={`${n0(t.not_started)} not started`} icon={AlarmClock} tone={t.late_starts ? "amber" : "green"} />
        <Kpi delay={4} label="Distance" value={`${num1(t.distance_km)} km`} hint={`${t.completed} trips completed`} icon={RouteIcon} tone="sky" />
        <Kpi delay={5} label="Safety events" value={(t.overspeed + t.emergencies).toLocaleString()} hint={`${t.overspeed} overspeed · ${t.emergencies} SOS / breakdown`} icon={t.emergencies ? Siren : Gauge} tone={t.overspeed + t.emergencies ? "red" : "green"} />
      </div>

      {!hasData ? (
        <Card><EmptyState icon={FileBarChart} title={`No trips in ${monthLabel(month)}`} text="Pick another month. Real trips appear here once the crew runs them." /></Card>
      ) : (
        <>
          <Card delay={6} className="print-avoid-break">
            <CardHeader title="Buses" subtitle="UP / DOWN trips, estimated passengers and peak on board in one trip." />
            <Table head={["Bus", "Trips (UP/DOWN)", "Passengers", "Peak on board", "On-time %", "Late starts", "Avg trip min", "Distance km", "Overspeed", "Offline", "Off route", "Emergencies",
              "Route changes", "Long stops", "Location off", "Not started"]}>
              {buses.map((b) => (
                <tr key={b.bus_id} className="hover:bg-[var(--surface-2)]">
                  <Td className="font-semibold">{b.bus_number}</Td>
                  <Td className="num">{b.trips} <span className="text-muted">({n0(b.up_trips)}/{n0(b.down_trips)})</span></Td>
                  <Td className="num">{n0(b.passengers).toLocaleString()}</Td>
                  <Td className="num">{n0(b.peak_onboard)}</Td>
                  <Td className={cn("num font-semibold", TEXT[pctTone(b.on_time_pct)])}>{pct(b.on_time_pct)}</Td>
                  <Td className={cn("num", b.late_starts > 0 && "font-semibold text-amber-600")}>{b.late_starts}{b.scheduled ? <span className="text-muted font-normal"> / {b.scheduled}</span> : null}</Td>
                  <Td className="num">{b.avg_minutes == null ? "-" : Math.round(b.avg_minutes)}</Td>
                  <Td className="num">{num1(b.distance_km)}</Td>
                  <Td className={cn("num", b.overspeed > 0 && "font-semibold text-red-600")}>{b.overspeed}</Td>
                  <Td className="num">{b.offline}</Td>
                  <Td className="num">{b.off_route}</Td>
                  <Td className={cn("num", b.emergencies > 0 && "font-semibold text-red-600")}>{b.emergencies}</Td>
                  <Td className="num">{n0(b.route_changes)}</Td>
                  <Td className="num">{n0(b.long_stops)}</Td>
                  <Td className={cn("num", n0(b.location_off) > 0 && "font-semibold text-red-600")}>{n0(b.location_off)}</Td>
                  <Td className={cn("num", n0(b.not_started) > 0 && "font-semibold text-red-600")}>{n0(b.not_started)}</Td>
                </tr>
              ))}
              <tr className="bg-[var(--surface-2)] font-semibold">
                <Td>All buses</Td>
                <Td className="num">{t.trips} <span className="text-muted font-normal">({n0(t.up_trips)}/{n0(t.down_trips)})</span></Td>
                <Td className="num">{n0(t.passengers).toLocaleString()}</Td>
                <Td className="num">-</Td>
                <Td className="num">{pct(t.on_time_pct)}</Td>
                <Td className="num">{t.late_starts}</Td>
                <Td className="num">-</Td>
                <Td className="num">{num1(t.distance_km)}</Td>
                <Td className="num">{t.overspeed}</Td>
                <Td className="num">{t.offline}</Td>
                <Td className="num">{t.off_route}</Td>
                <Td className="num">{t.emergencies}</Td>
                <Td className="num">{n0(t.route_changes)}</Td>
                <Td className="num">{n0(t.long_stops)}</Td>
                <Td className="num">{n0(t.location_off)}</Td>
                <Td className="num">{n0(t.not_started)}</Td>
              </tr>
            </Table>
          </Card>

          <Card delay={7} className="print-avoid-break">
            <CardHeader title="On-time starts per bus" subtitle={`Share of trips that started within ${late} min of the timetable`} />
            <div className="space-y-2.5 px-4 py-4">
              {buses.map((b) => {
                const tone = pctTone(b.on_time_pct);
                const w = b.on_time_pct == null ? 0 : Math.max(0, Math.min(100, b.on_time_pct));
                return (
                  <div key={b.bus_id} className="flex items-center gap-3 text-[13px]">
                    <span className="w-32 shrink-0 truncate font-semibold">{b.bus_number}</span>
                    <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-3)]">
                      <div className={cn("h-full rounded-full transition-[width] duration-700", BAR[tone])} style={{ width: `${w}%` }} />
                    </div>
                    <span className={cn("num w-28 shrink-0 text-right text-xs", b.on_time_pct == null && "text-muted")}>
                      {b.on_time_pct == null ? "no timetable" : `${pct(b.on_time_pct)} · ${b.late_starts} late`}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

// ---------- Driver behaviour ----------
const RATING: Record<BehaviourRating, { tone: Tone; label: string }> = {
  GOOD: { tone: "green", label: "Good" },
  FAIR: { tone: "amber", label: "Fair" },
  POOR: { tone: "red", label: "Poor" },
};

function BehaviourTab({ data, loading, month, setExporter }: { data: BehaviourReport | null; loading: boolean; month: string; setExporter: SetExporter }) {
  const rows = useMemo(() => [...(data?.drivers ?? [])].sort((a, b) =>
    (a.score ?? 101) - (b.score ?? 101) || b.events - a.events || a.name.localeCompare(b.name)), [data]);

  useExporter(setExporter, !!data, () => {
    if (!data) return;
    downloadCsv(`busmate-behaviour-${data.month}.csv`, [
      [`BusMate driver behaviour · ${monthLabel(data.month)}`],
      [],
      ["Name", "Staff ID", "Role", "Depot", "Trips", "Distance (km)", "Overspeed", "Sudden braking", "Sudden acceleration", "Top speed (km/h)", "Events", "Events per 100 km", "Score", "Rating"],
      ...rows.map((r) => [r.name, r.staff_id, crewRoleLabel(r.crew_role), r.depot ?? "", r.trips, Math.round(r.distance_km * 10) / 10, r.overspeed, r.harsh_brake, r.harsh_accel,
        r.top_speed ?? "", r.events, r.events_per_100km ?? "", r.score ?? "", r.rating ? RATING[r.rating].label : ""]),
    ]);
  }, data);

  if (loading && !data) return <Skeleton className="h-72" />;
  if (!data) return null;
  if (!rows.length) return <Card><EmptyState icon={Gauge} title={`No driving data in ${monthLabel(month)}`} text="Scores appear once drivers run trips with the crew app." /></Card>;

  const counts = { GOOD: 0, FAIR: 0, POOR: 0 } as Record<BehaviourRating, number>;
  rows.forEach((r) => { if (r.rating) counts[r.rating] += 1; });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <Kpi delay={0} label="Good" value={String(counts.GOOD)} hint="Score 80 and above" icon={CheckCircle2} tone="green" />
        <Kpi delay={1} label="Fair" value={String(counts.FAIR)} hint="Needs attention" icon={Gauge} tone="amber" />
        <Kpi delay={2} label="Poor" value={String(counts.POOR)} hint="Talk to the driver" icon={Siren} tone="red" />
      </div>
      <Card delay={3} className="print-avoid-break">
        <CardHeader title="Crew" subtitle="Lowest score first. No score = not enough distance driven." />
        <Table head={["Name", "Staff ID", "Depot", "Trips", "Distance km", "Overspeed", "Sudden braking", "Sudden accel.", "Top speed", "Events / 100 km", "Score", "Rating"]}>
          {rows.map((r) => (
            <tr key={r.crew_id} className="hover:bg-[var(--surface-2)]">
              <Td className="font-semibold">{r.name}{r.crew_role === "CONDUCTOR" && <span className="text-muted ml-1 text-xs font-normal">(conductor)</span>}</Td>
              <Td className="font-mono text-xs">{r.staff_id}</Td>
              <Td>{r.depot ?? "-"}</Td>
              <Td className="num">{r.trips}</Td>
              <Td className="num">{num1(r.distance_km)}</Td>
              <Td className={cn("num", r.overspeed > 0 && "font-semibold text-red-600")}>{r.overspeed}</Td>
              <Td className={cn("num", r.harsh_brake > 0 && "font-semibold text-amber-600")}>{r.harsh_brake}</Td>
              <Td className={cn("num", r.harsh_accel > 0 && "font-semibold text-amber-600")}>{r.harsh_accel}</Td>
              <Td className="num">{r.top_speed != null ? `${Math.round(r.top_speed)} km/h` : "-"}</Td>
              <Td className="num">{r.events_per_100km != null ? num1(r.events_per_100km) : "-"}</Td>
              <Td className="num font-semibold">{r.score != null ? Math.round(r.score) : "-"}</Td>
              <Td>{r.rating ? <Badge tone={RATING[r.rating].tone}>{RATING[r.rating].label}</Badge> : <span className="text-muted">-</span>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------- Crowd ----------
const occTone = (p: number | null): Tone => (p == null ? "slate" : p >= 100 ? "red" : p >= 75 ? "amber" : "green");
const hourText = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;

function CrowdTab({ data, loading, month, setExporter }: { data: CrowdReport | null; loading: boolean; month: string; setExporter: SetExporter }) {
  const routes = useMemo(() => [...(data?.routes ?? [])].sort((a, b) => (b.avg_occupancy_pct ?? -1) - (a.avg_occupancy_pct ?? -1)
    || (a.route_number ?? "").localeCompare(b.route_number ?? "", undefined, { numeric: true })), [data]);
  const hours = useMemo(() => {
    const byHour = new Map((data?.hours ?? []).map((h) => [h.hour, h] as const));
    return Array.from({ length: 24 }, (_, h) => byHour.get(h) ?? { hour: h, avg_onboard: 0, peak_onboard: 0 });
  }, [data]);
  const maxHour = Math.max(1, ...hours.map((h) => h.avg_onboard));
  const busiest = [...(data?.hours ?? [])].sort((a, b) => b.avg_onboard - a.avg_onboard)[0];

  useExporter(setExporter, !!data, () => {
    if (!data) return;
    downloadCsv(`busmate-crowd-${data.month}.csv`, [
      [`BusMate crowd report · ${monthLabel(data.month)}`],
      [],
      ["Route number", "Route", "Trips", "Passengers", "Avg on board", "Peak on board", "Avg occupancy %"],
      ...routes.map((r) => [r.route_number ?? "", r.route_name, r.trips, r.passengers, num1(r.avg_onboard), r.peak_onboard, r.avg_occupancy_pct == null ? "" : Math.round(r.avg_occupancy_pct)]),
      [],
      ["Hour", "Avg on board", "Peak on board"],
      ...hours.map((h) => [`${String(h.hour).padStart(2, "0")}:00`, num1(h.avg_onboard), h.peak_onboard]),
    ]);
  }, data);

  if (loading && !data) return <Skeleton className="h-72" />;
  if (!data) return null;
  const hasTrips = routes.some((r) => r.trips > 0);
  if (!hasTrips && !data.hours.length) return <Card><EmptyState icon={Users} title={`No crowd data in ${monthLabel(month)}`} text="Crowd figures come from the crew\u2019s \u201chow full\u201d reports (10\u2013100 %). They appear once buses run." /></Card>;

  return (
    <div className="space-y-4">
      <Card delay={0} className="print-avoid-break">
        <CardHeader title="Routes" subtitle="Average occupancy = people on board vs seats, across all trips." />
        <Table head={["Route", "Trips", "Passengers", "Avg on board", "Peak", "Avg occupancy"]}>
          {routes.map((r) => {
            const p = r.avg_occupancy_pct;
            const tone = occTone(p);
            return (
              <tr key={r.route_id} className="hover:bg-[var(--surface-2)]">
                <Td>
                  <span className="flex items-center gap-2">
                    {r.route_number && <span className="rounded bg-amber-brand px-1.5 py-0.5 text-[11px] font-bold text-ink-950">{r.route_number}</span>}
                    <span className="font-semibold">{r.route_name}</span>
                  </span>
                </Td>
                <Td className="num">{r.trips}</Td>
                <Td className="num">{r.passengers.toLocaleString()}</Td>
                <Td className="num">{num1(r.avg_onboard)}</Td>
                <Td className="num">{r.peak_onboard}</Td>
                <Td>
                  <span className="flex items-center gap-2">
                    <span className="relative h-2 w-28 overflow-hidden rounded-full bg-[var(--surface-3)]">
                      <span className={cn("absolute inset-y-0 left-0 rounded-full transition-[width] duration-700", BAR[tone])} style={{ width: `${Math.min(100, p ?? 0)}%` }} />
                    </span>
                    <span className={cn("num w-10 text-xs font-semibold", TEXT[tone])}>{pct(p)}</span>
                  </span>
                </Td>
              </tr>
            );
          })}
        </Table>
      </Card>

      <Card delay={1} className="print-avoid-break">
        <CardHeader title="Busiest hours" subtitle={busiest && busiest.avg_onboard > 0 ? `Busiest: ${hourText(busiest.hour)} · ${num1(busiest.avg_onboard)} on board on average` : "Average people on board by hour of day"} />
        <div className="px-4 pb-3 pt-5">
          <div className="flex h-40 items-end gap-[3px]" role="img" aria-label="Average people on board by hour">
            {hours.map((h) => (
              <div key={h.hour} className="group relative flex h-full flex-1 flex-col justify-end" title={`${hourText(h.hour)} · avg ${num1(h.avg_onboard)} · peak ${h.peak_onboard}`}>
                <div className={cn("w-full rounded-t-[3px] transition-colors", h.avg_onboard ? "bg-primary/75 group-hover:bg-primary" : "bg-[var(--surface-3)]")}
                  style={{ height: `${Math.max(2, (h.avg_onboard / maxHour) * 100)}%` }} />
              </div>
            ))}
          </div>
          <div className="text-muted mt-1.5 flex justify-between text-[10px]">
            {[0, 6, 12, 18, 23].map((h) => <span key={h}>{hourText(h)}</span>)}
          </div>
        </div>
      </Card>
    </div>
  );
}
