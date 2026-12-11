"use client";
// Trip logs: what happened on the road on one day — route changes, long stops, late running,
// trips not started, location turned off and parking. Live: new entries arrive over Socket.IO.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, MapPin, ScrollText, UserRound } from "lucide-react";
import { busApi, opsApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { dayLabel, localDate } from "@/lib/format";
import { useAsync } from "@/hooks/useAsync";
import { useSocketEvents } from "@/hooks/useSocketEvents";
import type { OpsEvent, OpsEventDetail } from "@/types";
import { Badge, Button, Card, EmptyState, ErrorBox, Input, Modal, PageHeader, Segmented, Select, TableSkeleton, cn } from "@/components/ui";
import { TONE_TILE, anyTime, eventFacts, eventTimeRange, mapsLink, opsMeta } from "@/components/ops";
import { LogMap } from "@/components/LogMap";

type TypeFilter = "ALL" | "ROUTE_CHANGE" | "LONG_STOP" | "LATE" | "NOT_STARTED" | "LOCATION_OFF" | "PARKING";
const TYPE_FILTERS: { value: TypeFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "ROUTE_CHANGE", label: "Route change" },
  { value: "LONG_STOP", label: "Long stop" },
  { value: "LATE", label: "Late" },
  { value: "NOT_STARTED", label: "Not started" },
  { value: "LOCATION_OFF", label: "Location off" },
  { value: "PARKING", label: "Parking" },
];
const matchesType = (f: TypeFilter, type: string) =>
  f === "ALL" || (f === "PARKING" ? type === "PARKED" || type === "NOT_PARKED" : type === f);

function parseQuery(search: string) {
  const p = new URLSearchParams(search);
  const date = p.get("date");
  const bus = Number(p.get("busId"));
  const rawType = p.get("type") ?? "";
  const type: TypeFilter = rawType === "PARKED" || rawType === "NOT_PARKED" ? "PARKING"
    : (TYPE_FILTERS.some((t) => t.value === rawType) ? rawType as TypeFilter : "ALL");
  return {
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDate(),
    busId: Number.isInteger(bus) && bus > 0 ? bus : null,
    type,
  };
}

const directionText = (d: string | null) => (d === "UP" || d === "DOWN" ? d : null);
/** Bus number, or the route when the entry has no bus (e.g. a departure that never started). */
const subjectOf = (e: Pick<OpsEvent, "bus_number" | "route_name">) => e.bus_number ?? e.route_name ?? "No bus";

export default function LogsPage() {
  const today = localDate();
  const [ready, setReady] = useState(false);
  const [date, setDate] = useState(today);
  const [busId, setBusId] = useState<number | null>(null);
  const [type, setType] = useState<TypeFilter>("ALL");
  const [logs, setLogs] = useState<OpsEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<OpsEvent | null>(null);
  const buses = useAsync(() => busApi.list().then((r) => r.buses), []);
  const seq = useRef(0);

  // Filters come from the URL (?date=&busId=&type=), also when another page links here while it is open.
  useEffect(() => {
    const apply = (search: string) => {
      const q = parseQuery(search);
      setDate(q.date); setBusId(q.busId); setType(q.type);
    };
    apply(window.location.search);
    setReady(true);
    const onPop = () => apply(window.location.search);
    const onLink = (e: Event) => {
      const href = (e as CustomEvent<string>).detail;
      if (typeof href === "string" && href.startsWith("/logs")) apply(href.includes("?") ? href.slice(href.indexOf("?")) : "");
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("busmate:logs", onLink);
    return () => { window.removeEventListener("popstate", onPop); window.removeEventListener("busmate:logs", onLink); };
  }, []);

  // Keep the URL in step so the page can be shared / reloaded.
  useEffect(() => {
    if (!ready) return;
    const p = new URLSearchParams();
    if (date !== today) p.set("date", date);
    if (busId) p.set("busId", String(busId));
    if (type !== "ALL") p.set("type", type);
    const next = `${window.location.pathname}${p.toString() ? `?${p}` : ""}`;
    try { window.history.replaceState(window.history.state, "", next); } catch { /* ignore */ }
  }, [ready, date, busId, type, today]);

  const load = useCallback(async (silent = false) => {
    const id = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const r = await opsApi.logs({ date, busId: busId ?? undefined });
      if (id !== seq.current) return;
      setLogs(r.logs);
      setError(null);
    } catch (err) {
      if (id === seq.current) setError(errorMessage(err));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [date, busId]);

  useEffect(() => { if (ready) load(); }, [ready, load]);

  // Live: upsert entries for the selected day (and bus).
  const filterRef = useRef({ date, busId });
  filterRef.current = { date, busId };
  useSocketEvents({
    "ops:event": (ev: OpsEvent) => {
      if (!ev || ev.id == null) return;
      const f = filterRef.current;
      if (localDate(new Date(ev.started_at)) !== f.date) return;
      if (f.busId && ev.bus_id !== f.busId) return;
      setLogs((prev) => {
        if (!prev) return prev;
        const i = prev.findIndex((x) => x.id === ev.id);
        if (i === -1) return [ev, ...prev];
        const next = [...prev];
        next[i] = { ...prev[i], ...ev };
        return next;
      });
      setSelected((s) => (s && s.id === ev.id ? { ...s, ...ev } : s));
    },
  }, { onConnect: () => { if (seq.current) load(true); } });

  const all = useMemo(() => [...(logs ?? [])].sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime()), [logs]);
  const counts = useMemo(() => {
    const c: Record<TypeFilter, number> = { ALL: all.length, ROUTE_CHANGE: 0, LONG_STOP: 0, LATE: 0, NOT_STARTED: 0, LOCATION_OFF: 0, PARKING: 0 };
    for (const e of all) for (const f of TYPE_FILTERS) if (f.value !== "ALL" && matchesType(f.value, e.type)) c[f.value] += 1;
    return c;
  }, [all]);
  const shown = all.filter((e) => matchesType(type, e.type));
  const busList = useMemo(() => [...(buses.data ?? [])].sort((a, b) => a.bus_number.localeCompare(b.bus_number, undefined, { numeric: true })), [buses.data]);
  const busName = busId ? busList.find((b) => b.id === busId)?.bus_number : null;

  return (
    <>
      <PageHeader
        title="Trip logs"
        subtitle="What happened on the road: route changes, long stops, late running, trips not started, location turned off and parking. Click an entry to see it on the map."
        actions={<>
          <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value || today)} className="w-40" aria-label="Day" />
          <Select value={busId ?? ""} onChange={(e) => setBusId(e.target.value ? Number(e.target.value) : null)} className="w-40" aria-label="Bus">
            <option value="">All buses</option>
            {busList.map((b) => <option key={b.id} value={b.id}>{b.bus_number}</option>)}
          </Select>
        </>}
      />

      <div className="-mx-4 mb-4 overflow-x-auto px-4 lg:mx-0 lg:px-0">
        <Segmented<TypeFilter> value={type} onChange={setType} size="sm"
          options={TYPE_FILTERS.map((f) => ({ value: f.value, label: f.label, count: logs ? counts[f.value] : undefined }))} />
      </div>

      {error && <div className="mb-4"><ErrorBox message={error} onRetry={() => load()} /></div>}

      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-[13px] font-semibold">{dayLabel(`${date}T12:00:00`)}{busName ? ` · ${busName}` : ""}</h3>
        {logs && <span className="text-muted text-xs">{shown.length} entr{shown.length === 1 ? "y" : "ies"}</span>}
      </div>

      {!logs && !error ? <Card><TableSkeleton /></Card> : logs && !shown.length ? (
        <Card>
          <EmptyState icon={ScrollText} title="Nothing logged"
            text={date === today ? "No route changes, long stops or other problems so far today. New entries appear here live." : "Nothing was logged for this day and filter."} />
        </Card>
      ) : logs ? (
        <Card className={cn("divide-y divide-[var(--border)] p-0 transition-opacity", loading && "opacity-60")}>
          {shown.map((e) => <LogRow key={e.id} e={e} onOpen={() => setSelected(e)} />)}
        </Card>
      ) : null}

      {selected && <LogDetailModal entry={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function LogRow({ e, onOpen }: { e: OpsEvent; onOpen: () => void }) {
  const meta = opsMeta(e.type);
  const facts = eventFacts(e);
  const dir = directionText(e.direction);
  const ongoing = !e.ended_at && ["ROUTE_CHANGE", "LONG_STOP", "LATE", "LOCATION_OFF", "NOT_PARKED"].includes(e.type);
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-start gap-3 px-4 py-3 text-left transition first:rounded-t-2xl last:rounded-b-2xl hover:bg-[var(--surface-2)]">
      <span className={cn("mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg", TONE_TILE[meta.tone])}><meta.icon className="h-4 w-4" /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[13px] font-semibold">{meta.label}</span>
          <Badge tone="slate">{subjectOf(e)}</Badge>
          {dir && <span className="text-muted text-[11px]">{dir}</span>}
          {ongoing && <Badge tone="amber" dot pulse>Ongoing</Badge>}
        </div>
        {e.message && <p className="text-muted mt-0.5 text-[13px]">{e.message}</p>}
        {facts.length > 0 && <p className="mt-0.5 text-xs font-medium">{facts.join(" · ")}</p>}
        {(e.driver_name || (e.bus_number && e.route_name)) && <p className="text-subtle mt-0.5 flex items-center gap-1 text-[11px]"><UserRound className="h-3 w-3" /> {[e.driver_name, e.bus_number ? e.route_name : null].filter(Boolean).join(" · ")}</p>}
      </div>
      <span className="text-muted num shrink-0 text-right text-xs">{eventTimeRange(e)}</span>
    </button>
  );
}

function LogDetailModal({ entry, onClose }: { entry: OpsEvent; onClose: () => void }) {
  const [detail, setDetail] = useState<OpsEventDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    opsApi.logDetail(entry.id).then(setDetail).catch((err) => setError(errorMessage(err)));
  }, [entry.id]);
  useEffect(() => { load(); }, [load]);

  // Live updates (e.g. the entry ended) come in through `entry`; keep the fetched path/route.
  const ev = detail ? { ...detail.event, ...entry, details: { ...detail.event.details, ...entry.details, path: entry.details?.path ?? detail.event.details?.path } } : entry;
  const meta = opsMeta(ev.type);
  const facts = eventFacts(ev);
  const link = mapsLink(ev.latitude, ev.longitude) ?? mapsLink(ev.end_latitude, ev.end_longitude);
  const dir = directionText(ev.direction);

  return (
    <Modal open wide title={`${meta.label} · ${subjectOf(ev)}`} onClose={onClose}
      footer={<>
        {link && (
          <a href={link} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3.5 py-2 text-[13px] font-semibold transition hover:bg-[var(--surface-2)]">
            <ExternalLink className="h-4 w-4" /> Open in Google Maps
          </a>
        )}
        <Button onClick={onClose}>Close</Button>
      </>}>
      <div className="grid gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-2">
        <div><span className="text-muted">Time: </span>{eventTimeRange(ev)}</div>
        <div><span className="text-muted">Bus: </span>{ev.bus_number ?? "None"}{dir ? ` · ${dir}` : ""}</div>
        {ev.driver_name && <div><span className="text-muted">Crew: </span>{ev.driver_name}</div>}
        {(detail?.route?.name ?? ev.route_name) && <div><span className="text-muted">Route: </span>{detail?.route?.name ?? ev.route_name}</div>}
        {ev.alerted && <div><span className="text-muted">Alert: </span>sent at {anyTime(ev.created_at)}</div>}
      </div>
      {ev.message && <p className="text-[13px]">{ev.message}</p>}
      {facts.length > 0 && <p className="text-[13px] font-semibold">{facts.join(" · ")}</p>}

      {error && <ErrorBox message={error} onRetry={load} />}
      {!detail && !error ? <div className="skeleton h-[340px] w-full rounded-2xl" /> : detail ? (
        ev.latitude == null && !(detail.event.details?.path?.length) && !detail.route ? (
          <div className="text-muted flex items-center gap-2 rounded-xl border border-dashed border-[var(--border)] p-4 text-[13px]"><MapPin className="h-4 w-4" /> No location saved for this entry.</div>
        ) : (
          <>
            <LogMap detail={{ ...detail, event: { ...detail.event, ...ev } }} className="h-[340px] border border-[var(--border)] sm:h-[400px]" />
            <div className="text-muted flex flex-wrap gap-4 text-[11px]">
              {detail.route && <span className="flex items-center gap-1.5"><span className="h-1 w-5 rounded bg-blue-600" /> Planned route</span>}
              {ev.type === "ROUTE_CHANGE" && <span className="flex items-center gap-1.5"><span className="h-1 w-5 rounded bg-red-600" /> Road taken</span>}
            </div>
          </>
        )
      ) : null}
    </Modal>
  );
}
