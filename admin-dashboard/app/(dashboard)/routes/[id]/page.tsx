"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, CheckCircle2, ClipboardList, FileUp, MousePointerClick, Pencil, Printer, RefreshCw, Trash2,
} from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { routeApi, stopApi, type RoadRoute } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { minutesText, tripEnds } from "@/lib/format";
import type { BusType, Route, Stop } from "@/types";
import { FitBounds, GeofenceCircle, MapView, PinMarker, Polyline, StopMarker, routeLine, type LatLng } from "@/components/MapView";
import { BUS_TYPES, busTypeLabel } from "@/components/BusBadges";
import { RouteTimetable } from "@/components/RouteTimetable";
import { Badge, Button, Card, DemoBadge, ErrorBox, Field, Input, Modal, PageHeader, Select, Skeleton } from "@/components/ui";

type StopForm = { stop_name: string; latitude: string; longitude: string; geofence_radius: string; minutes_from_start: string };
const emptyStop: StopForm = { stop_name: "", latitude: "", longitude: "", geofence_radius: "100", minutes_from_start: "" };
type RouteForm = { route_number: string; route_name: string; route_type: BusType; start_location: string; destination: string; description: string };

export default function RouteDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const router = useRouter();
  const isAdmin = useIsAdmin();
  const route = useAsync(() => routeApi.get(id).then((r) => r.route), [id]);
  const [editingStop, setEditingStop] = useState<Stop | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [form, setForm] = useState<StopForm>(emptyStop);
  const [picked, setPicked] = useState<LatLng | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editRoute, setEditRoute] = useState(false);
  const [routeForm, setRouteForm] = useState<RouteForm>({ route_number: "", route_name: "", route_type: "TOWN", start_location: "", destination: "", description: "" });
  const [routeError, setRouteError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  // Shown when the road line could not be rebuilt (e.g. the routing service is unreachable).
  const [roadNote, setRoadNote] = useState<string | null>(null);
  const noteRoad = (roadRoute?: RoadRoute) => { if (roadRoute) setRoadNote(roadRoute.ok ? null : roadRoute.message); };

  const r = route.data;
  const stops = useMemo(() => [...(r?.stops ?? [])].sort((a, b) => a.stop_order - b.stop_order), [r]);
  const line = useMemo(() => routeLine(r?.path, stops), [r, stops]);
  const hasRoad = (r?.path?.length ?? 0) >= 2;
  const up = tripEnds("UP", r?.start_location, r?.destination);
  const down = tripEnds("DOWN", r?.start_location, r?.destination);
  const totalMinutes = stops.length ? Math.max(0, ...stops.map((s) => s.minutes_from_start ?? 0)) : null;

  // Setup checks shown to the admin.
  const norm = (x?: string | null) => (x ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const similar = (a?: string | null, b?: string | null) => !!norm(a) && !!norm(b) && (norm(a).includes(norm(b)) || norm(b).includes(norm(a)));
  const firstStop = stops[0]?.stop_name;
  const lastStop = stops[stops.length - 1]?.stop_name;
  const looksReversed = stops.length >= 2 && (similar(firstStop, r?.destination) || similar(lastStop, r?.start_location));
  const untimed = stops.filter((s) => s.minutes_from_start == null).length;
  const checks: string[] = [];
  if (r && (!r.start_location || !r.destination)) checks.push("Set the start and destination of the route.");
  if (stops.length < 2) checks.push("Add at least 2 stops: the start first and the destination last.");
  if (looksReversed) checks.push(`The stops look reversed: the first stop is "${firstStop}" and the last is "${lastStop}". Stops must be in UP order (start first).`);
  if (stops.length >= 2 && untimed) checks.push(`${untimed} stop${untimed === 1 ? " has" : "s have"} no minutes from start, so the Today board cannot show times there.`);

  function onMapClick(p: LatLng) {
    if (!isAdmin) return;
    setPicked(p);
    setForm((f) => ({ ...f, latitude: p.lat.toFixed(6), longitude: p.lng.toFixed(6) }));
    if (!stopOpen) { setEditingStop(null); setError(null); setForm({ ...emptyStop, latitude: p.lat.toFixed(6), longitude: p.lng.toFixed(6) }); setStopOpen(true); }
  }
  function openEdit(s: Stop) {
    setEditingStop(s);
    setError(null);
    setForm({
      stop_name: s.stop_name, latitude: String(s.latitude), longitude: String(s.longitude),
      geofence_radius: String(s.geofence_radius), minutes_from_start: s.minutes_from_start != null ? String(s.minutes_from_start) : "",
    });
    setStopOpen(true);
  }

  async function saveStop() {
    const mins = form.minutes_from_start.trim() === "" ? null : Number(form.minutes_from_start);
    if (mins != null && (!Number.isInteger(mins) || mins < 0 || mins > 2880)) { setError("Minutes from start: a whole number from 0 to 2880."); return; }
    setBusy(true); setError(null);
    const body = {
      stop_name: form.stop_name.trim(), latitude: Number(form.latitude), longitude: Number(form.longitude),
      geofence_radius: Number(form.geofence_radius) || 100, minutes_from_start: mins,
    };
    try {
      // The backend redraws the road line through the stops whenever a stop is added or moved.
      const saved = editingStop ? await stopApi.update(editingStop.id, body) : await stopApi.create({ ...body, route_id: id });
      noteRoad(saved.roadRoute);
      setStopOpen(false); setPicked(null);
      route.reload();
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  async function removeStop(s: Stop) {
    if (!confirm(`Delete stop "${s.stop_name}"?`)) return;
    try { await stopApi.remove(s.id); route.reload(); } catch (err) { alert(errorMessage(err)); }
  }

  async function move(index: number, dir: -1 | 1) {
    const ids = stops.map((s) => s.id);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    try { noteRoad((await routeApi.reorder(id, ids)).roadRoute); route.reload(); } catch (err) { alert(errorMessage(err)); }
  }

  async function regenerateRoad() {
    setRegenerating(true);
    try { noteRoad((await routeApi.generatePath(id)).roadRoute); route.reload(); }
    catch (err) { setRoadNote(errorMessage(err)); }
    finally { setRegenerating(false); }
  }

  async function updateRoute(body: Record<string, unknown>) {
    await routeApi.update(id, body);
    route.reload();
  }
  async function saveRouteForm() {
    setRouteError(null);
    try {
      await updateRoute({
        route_number: routeForm.route_number.trim() || null, route_name: routeForm.route_name.trim(), route_type: routeForm.route_type,
        start_location: routeForm.start_location.trim() || null, destination: routeForm.destination.trim() || null,
        description: routeForm.description.trim() || null,
      });
      setEditRoute(false);
    } catch (err) { setRouteError(errorMessage(err)); }
  }

  /** Stops must run start -> destination. If they were added the other way round, flip them. */
  async function reverseStops() {
    if (!confirm("Reverse the stop order? The first stop should be the start and the last stop the destination.")) return;
    try { noteRoad((await routeApi.reorder(id, [...stops].reverse().map((s) => s.id))).roadRoute); route.reload(); }
    catch (err) { alert(errorMessage(err)); }
  }

  function openEditRoute() {
    if (!r) return;
    setRouteForm({
      route_number: r.route_number ?? "", route_name: r.route_name, route_type: r.route_type ?? "TOWN",
      start_location: r.start_location ?? "", destination: r.destination ?? "", description: r.description ?? "",
    });
    setRouteError(null);
    setEditRoute(true);
  }

  async function deleteRoute() {
    if (!confirm("Delete this route with its stops and timetable? Buses using it as default route lose it.")) return;
    try { await routeApi.remove(id); router.replace("/routes"); } catch (err) { alert(errorMessage(err)); }
  }

  const set = (k: keyof StopForm) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setR = (k: keyof RouteForm) => (e: { target: { value: string } }) => setRouteForm((f) => ({ ...f, [k]: e.target.value }));
  const valid = form.stop_name.trim() && !Number.isNaN(parseFloat(form.latitude)) && !Number.isNaN(parseFloat(form.longitude));

  if (route.error) return <ErrorBox message={route.error} onRetry={route.reload} />;
  if (!r) return <Skeleton className="h-96" />;

  return (
    <>
      <Link href="/routes" className="text-muted mb-2 inline-flex items-center gap-1 text-xs font-medium hover:text-[var(--text)]"><ArrowLeft className="h-3.5 w-3.5" /> All routes</Link>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2.5">
          {r.route_number && <span className="rounded-lg bg-amber-brand px-2 py-0.5 text-[18px] font-extrabold text-ink-950">{r.route_number}</span>}
          {r.route_name}
        </span>}
        subtitle={`${busTypeLabel(r.route_type)} · ${stops.length} stops${totalMinutes ? ` · about ${minutesText(totalMinutes)} end to end` : ""}`}
        actions={<>
          {r.is_demo && <DemoBadge />}
          <Badge tone={r.active ? "green" : "slate"} dot>{r.active ? "Active" : "Disabled"}</Badge>
          {isAdmin && <>
            <Link href={`/routes/${id}/import`} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-3.5 py-2 text-[13px] font-semibold leading-5 text-white transition hover:bg-primary-hover">
              <FileUp className="h-3.5 w-3.5" /> Import stops
            </Link>
            <Button variant="secondary" loading={regenerating} disabled={stops.length < 2} onClick={regenerateRoad}><RefreshCw className="h-3.5 w-3.5" /> Road line</Button>
            <Button variant="secondary" onClick={openEditRoute}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
            <Button variant="secondary" onClick={() => updateRoute({ active: !r.active }).catch((err) => alert(errorMessage(err)))}>{r.active ? "Disable" : "Enable"}</Button>
            <Button variant="ghost" className="!text-red-600" onClick={deleteRoute} aria-label="Delete route" title="Delete route"><Trash2 className="h-4 w-4" /></Button>
          </>}
        </>} />

      {/* Directions */}
      <div className="mb-4 grid gap-3 md:grid-cols-2">
        <DirectionCard direction="UP" from={up.from} to={up.to} />
        <DirectionCard direction="DOWN" from={down.from} to={down.to} />
      </div>

      {checks.length > 0 ? (
        <div className="anim-fade-up mb-4 rounded-2xl border border-amber-300 bg-amber-50/70 p-4 dark:border-amber-400/30 dark:bg-amber-400/5">
          <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-amber-700 dark:text-amber-300"><AlertTriangle className="h-4 w-4" /> Finish setting up this route</div>
          <ul className="list-disc space-y-1 pl-6 text-[13px]">{checks.map((c) => <li key={c}>{c}</li>)}</ul>
          {isAdmin && <div className="mt-3 flex flex-wrap gap-2">
            {stops.length < 2 && <Link href={`/routes/${id}/import`} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[13px] font-semibold hover:bg-[var(--surface-2)]"><FileUp className="h-3.5 w-3.5" /> Import stops</Link>}
            {(!r.start_location || !r.destination) && <Button variant="secondary" onClick={openEditRoute}>Set start and destination</Button>}
            {looksReversed && <Button onClick={reverseStops}><ArrowUpDown className="h-4 w-4" /> Reverse stop order</Button>}
          </div>}
        </div>
      ) : (
        <div className="anim-fade-up mb-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] font-medium text-emerald-700 dark:border-emerald-400/20 dark:bg-emerald-400/10 dark:text-emerald-300"><CheckCircle2 className="h-4 w-4" /> Route is ready. Crew and passengers see these stops and times.</div>
      )}

      <div className="grid gap-4 xl:grid-cols-[1fr_400px]">
        <Card className="relative h-[520px] overflow-hidden p-0">
          <MapView className="h-full rounded-none" onClick={onMapClick}>
            <FitBounds points={line} />
            <Polyline path={line} color="#F5B301" weight={5} />
            {stops.map((s) => <GeofenceCircle key={`g${s.id}`} center={{ lat: s.latitude, lng: s.longitude }} radius={s.geofence_radius} />)}
            {stops.map((s) => <StopMarker key={s.id} stop={s} onClick={isAdmin ? () => openEdit(s) : undefined} />)}
            {picked && <PinMarker position={picked} />}
          </MapView>
          {isAdmin && <div className="surface absolute left-3 top-3 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold shadow-[var(--shadow-md)]">
            <MousePointerClick className="h-3.5 w-3.5 text-primary" /> Click the map to add a stop
          </div>}
          <div className={`surface absolute left-3 ${isAdmin ? "top-12" : "top-3"} max-w-[70%] rounded-lg px-2.5 py-1.5 text-xs shadow-[var(--shadow-md)]`}>
            <span className="font-semibold">{hasRoad ? "Line follows real roads" : stops.length < 2 ? "Add 2 stops to draw the route" : "Straight lines between stops"}</span>
            {roadNote && <span className="mt-0.5 block text-amber-600">{roadNote}</span>}
          </div>
        </Card>

        <Card className="flex h-[520px] flex-col overflow-hidden">
          <div className="border-app flex items-center justify-between border-b px-4 py-2.5">
            <h3 className="text-[15px] font-semibold">Stops · UP order <span className="text-muted text-xs font-medium">({stops.length})</span></h3>
            {isAdmin && <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={() => { setEditingStop(null); setError(null); setForm(emptyStop); setStopOpen(true); }}>Add stop</Button>}
          </div>
          <ol className="flex-1 divide-y divide-[var(--border)] overflow-y-auto">
            {!stops.length && (
              <li className="text-muted p-6 text-center text-[13px]">
                No stops yet. {isAdmin ? <>Press <b>Import stops</b> to paste the stop list, or click the map</> : "An admin can add stops"} in <b>UP order</b>: {up.from} first, {up.to} last. DOWN runs use the same stops in reverse.
              </li>
            )}
            {stops.map((s, i) => (
              <li key={s.id} className="group flex items-center gap-3 px-4 py-2.5 transition hover:bg-[var(--surface-2)]">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-primary-soft text-[11px] font-bold text-primary-text">{s.stop_order}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold">{s.stop_name}</div>
                  <div className="text-muted text-xs">
                    <span className={s.minutes_from_start != null ? "font-semibold text-[var(--text)]" : undefined} title="Minutes from the start (UP)">
                      {s.minutes_from_start != null ? `+${s.minutes_from_start} min` : "No time"}
                    </span>
                    {" "}· radius {s.geofence_radius} m
                  </div>
                </div>
                {isAdmin && <div className="flex">
                  <button className="text-muted rounded p-1 hover:bg-[var(--surface-3)] disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="h-4 w-4" /></button>
                  <button className="text-muted rounded p-1 hover:bg-[var(--surface-3)] disabled:opacity-30" disabled={i === stops.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="h-4 w-4" /></button>
                  <button className="text-muted rounded p-1 hover:bg-[var(--surface-3)]" onClick={() => openEdit(s)} aria-label="Edit"><Pencil className="h-4 w-4" /></button>
                  <button className="rounded p-1 text-red-600 hover:bg-[var(--surface-3)]" onClick={() => removeStop(s)} aria-label="Delete"><Trash2 className="h-4 w-4" /></button>
                </div>}
              </li>
            ))}
          </ol>
        </Card>
      </div>

      <RouteTimetable route={r} isAdmin={isAdmin} totalMinutes={totalMinutes} />
      <RouteSheet route={r} stops={stops} />

      <Modal open={stopOpen} title={editingStop ? "Edit stop" : "Add stop"} onClose={() => { setStopOpen(false); setPicked(null); }}
        footer={<><Button variant="secondary" onClick={() => setStopOpen(false)}>Cancel</Button><Button loading={busy} disabled={!valid} onClick={saveStop}>Save stop</Button></>}>
        {error && <ErrorBox message={error} />}
        <Field label="Stop name"><Input value={form.stop_name} onChange={set("stop_name")} placeholder="Puzhal" autoFocus /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Latitude" hint="Click the map to fill"><Input value={form.latitude} onChange={set("latitude")} /></Field>
          <Field label="Longitude"><Input value={form.longitude} onChange={set("longitude")} /></Field>
          <Field label="Minutes from start" hint={`Time from ${up.from} on an UP run`}><Input type="number" min={0} max={2880} value={form.minutes_from_start} onChange={set("minutes_from_start")} placeholder="0" /></Field>
          <Field label="Stop radius (m)" hint="The bus is at the stop inside this circle"><Input type="number" min={10} max={2000} value={form.geofence_radius} onChange={set("geofence_radius")} /></Field>
        </div>
        {!editingStop && <p className="text-muted text-xs">New stops are added at the end. Use the arrows to reorder.</p>}
      </Modal>

      <Modal open={editRoute} title="Edit route" onClose={() => setEditRoute(false)}
        footer={<><Button variant="secondary" onClick={() => setEditRoute(false)}>Cancel</Button><Button onClick={saveRouteForm} disabled={!routeForm.route_name.trim()}>Save</Button></>}>
        {routeError && <ErrorBox message={routeError} />}
        <div className="grid gap-4 sm:grid-cols-[120px_1fr]">
          <Field label="Route number"><Input value={routeForm.route_number} onChange={setR("route_number")} placeholder="57" /></Field>
          <Field label="Route name"><Input value={routeForm.route_name} onChange={setR("route_name")} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Type">
            <Select value={routeForm.route_type} onChange={setR("route_type")}>
              {BUS_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
          <Field label="Start" hint="UP starts here"><Input value={routeForm.start_location} onChange={setR("start_location")} placeholder="Redhills" /></Field>
          <Field label="Destination" hint="UP ends here"><Input value={routeForm.destination} onChange={setR("destination")} placeholder="Broadway" /></Field>
        </div>
        <Field label="Description"><Input value={routeForm.description} onChange={setR("description")} /></Field>
      </Modal>
    </>
  );
}

function DirectionCard({ direction, from, to }: { direction: "UP" | "DOWN"; from: string; to: string }) {
  return (
    <Card className="flex items-center gap-3 px-4 py-3">
      <Badge tone={direction === "UP" ? "blue" : "violet"}>{direction}</Badge>
      <span className="flex min-w-0 items-center gap-2 text-[14px] font-semibold">
        <span className="truncate">{from}</span><ArrowRight className="text-muted h-4 w-4 shrink-0" /><span className="truncate">{to}</span>
      </span>
    </Card>
  );
}

/** Printable stop list with minutes from the start. */
function RouteSheet({ route, stops }: { route: Route; stops: Stop[] }) {
  const timed = stops.filter((s) => s.minutes_from_start != null).length;
  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <ClipboardList className="text-muted h-4 w-4" />
          <h3 className="text-[15px] font-semibold">Stop list</h3>
          <span className="text-muted text-xs">{timed} of {stops.length} stops have a time</span>
        </div>
        {stops.length > 0 && (
          <button onClick={() => window.print()} className="text-muted inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold hover:bg-[var(--surface-3)] hover:text-[var(--text)] print:hidden">
            <Printer className="h-3.5 w-3.5" /> Print
          </button>
        )}
      </div>
      {!stops.length ? (
        <p className="text-muted px-4 py-6 text-center text-[13px]">No stops yet.</p>
      ) : (
        <ol className="grid gap-x-8 px-4 py-3 sm:grid-cols-2 lg:grid-cols-3">
          {stops.map((s, i) => (
            <li key={s.id} className="flex items-baseline gap-2 border-b border-dashed border-[var(--border)] py-1.5 text-[13px]">
              <span className="text-muted num w-6 shrink-0 text-right text-xs">{i + 1}.</span>
              <span className="min-w-0 flex-1 truncate font-medium" title={s.stop_name}>{s.stop_name}</span>
              <span className={`num shrink-0 text-xs font-semibold ${s.minutes_from_start != null ? "" : "text-subtle"}`}>{s.minutes_from_start != null ? `+${s.minutes_from_start} min` : "--"}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="text-muted border-t border-[var(--border)] px-4 py-2 text-[11px]">
        Minutes from {route.start_location || "the start"} on an UP run. DOWN runs use the same stops in reverse.
      </p>
    </Card>
  );
}
