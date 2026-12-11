"use client";
// Import a stop list: paste stop names with minutes from the start (or clock times of one run), find each stop
// on the map (Google Geocoder), fix anything that looks wrong, then save them as the route's stops in that order.
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, ClipboardList, Loader2, MapPin, MousePointerClick, Plus, Search, X,
} from "lucide-react";
import { opsApi, routeApi, stopApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { GOOGLE_MAPS_API_KEY } from "@/lib/config";
import { timeOfDay } from "@/lib/format";
import { parseMinutes, parseRouteSheet, parseTime } from "@/lib/routeSheet";
import type { Route, RouteSheetStop } from "@/types";
import {
  FitBounds, GeocoderBridge, GeocodeError, MapView, NumberedMarker, Polyline, distanceM,
  type GeoBounds, type GeocodeFn, type LatLng,
} from "./MapView";
import { Badge, Button, Card, ErrorBox, Field, Input, cn, type Tone } from "./ui";

type RowStatus = "pending" | "searching" | "found" | "notfound" | "manual" | "given" | "saved";
interface Row {
  key: string;
  name: string;
  /** Minutes from the start ("25") or a clock time ("06:45"), as typed. "" = no timing. */
  when: string;
  pos: LatLng | null;
  address: string | null;
  status: RowStatus;
  warning?: string;
}

const FAR_M = 15000;
const GAP_MS = 260; // ~4 lookups per second
const AREA_KEY = "busmate_sheet_area";
const EXAMPLE = "Redhills, 0\nPuzhal, 8\nMadhavaram, 15\nMoolakadai, 22\nBroadway, 45";
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Minutes ("25", "+25", "25 min") or a clock time ("06:45", "6:45 AM") from what was typed. */
function readWhen(raw: string): { minutes: number | null; time: string | null; bad: boolean } {
  const v = raw.trim();
  if (!v) return { minutes: null, time: null, bad: false };
  const minutes = parseMinutes(v);
  if (minutes != null) return { minutes, time: null, bad: false };
  const time = parseTime(v);
  return { minutes: null, time, bad: !time };
}
function whenText(raw: string): string {
  const w = readWhen(raw);
  if (w.minutes != null) return `+${w.minutes} min from start`;
  if (w.time) return timeOfDay(w.time);
  return w.bad ? "Not a number or time" : "No time";
}
const whenOf = (s: { time: string; minutes?: number }) => (s.minutes != null ? String(s.minutes) : s.time);
const textareaCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-[13px] leading-6 text-[var(--text)] outline-none transition placeholder:text-[var(--subtle)] hover:border-[var(--border-strong)] focus:border-primary focus:ring-2 focus:ring-primary/20";

function readArea(fallback: string): string {
  try { return window.localStorage.getItem(AREA_KEY) || fallback; } catch { return fallback; }
}
function saveArea(v: string) {
  try { window.localStorage.setItem(AREA_KEY, v); } catch { /* storage blocked */ }
}

/** Prefer results near the route's current stops (about 15 km around them). */
function boundsOf(route: Route): GeoBounds | null {
  const s = route.stops ?? [];
  if (!s.length) return null;
  const lats = s.map((x) => x.latitude);
  const lngs = s.map((x) => x.longitude);
  const pad = 0.15;
  return { north: Math.max(...lats) + pad, south: Math.min(...lats) - pad, east: Math.max(...lngs) + pad, west: Math.min(...lngs) - pad };
}

export function RouteSheetImport({ route }: { route: Route }) {
  const [step, setStep] = useState<"paste" | "review" | "done">("paste");
  const [text, setText] = useState("");
  const [area, setArea] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [skipped, setSkipped] = useState<{ line: number; text: string; reason: string }[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [geocode, setGeocode] = useState<GeocodeFn | null>(null);
  const [denied, setDenied] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [queue, setQueue] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [fitTick, setFitTick] = useState(0);
  const [removeMissing, setRemoveMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ summary: string; road: string; ok: boolean } | null>(null);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const keySeq = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setArea(readArea("")); }, []);

  const existing = useMemo(() => [...(route.stops ?? [])].sort((a, b) => a.stop_order - b.stop_order), [route.stops]);
  const existingByName = useMemo(() => {
    const m: Record<string, (typeof existing)[number]> = {};
    existing.forEach((s) => { m[norm(s.stop_name)] = s; });
    return m;
  }, [existing]);
  const bounds = useMemo(() => boundsOf(route), [route]);
  const newKey = () => `r${++keySeq.current}`;
  const patch = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  // ---------- Step 1 -> 2 ----------
  function startReview() {
    setError(null);
    const parsed = parseRouteSheet(text);
    if (!parsed.stops.length) { setError("No stops found. Put one stop per line, e.g. “Puzhal 6:52 AM”."); return; }
    saveArea(area.trim());
    const canSearch = !!GOOGLE_MAPS_API_KEY && !denied;
    const next: Row[] = parsed.stops.map((s) => {
      const known = existingByName[norm(s.name)];
      if (s.latitude != null && s.longitude != null) {
        return { key: newKey(), name: s.name, when: whenOf(s), pos: { lat: s.latitude, lng: s.longitude }, address: null, status: "given", warning: s.warning };
      }
      if (known) {
        return { key: newKey(), name: s.name, when: whenOf(s), pos: { lat: known.latitude, lng: known.longitude }, address: null, status: "saved", warning: s.warning };
      }
      return { key: newKey(), name: s.name, when: whenOf(s), pos: null, address: null, status: canSearch ? "pending" : "notfound", warning: s.warning };
    });
    setRows(next);
    setSkipped(parsed.skipped);
    setSelected(null);
    setLookupError(null);
    setStep("review");
    setFitTick((t) => t + 1);
    const toFind = next.filter((r) => r.status === "pending").map((r) => r.key);
    if (toFind.length) setQueue(toFind);
  }

  // ---------- Geocoding, one name at a time ----------
  useEffect(() => {
    if (!geocode || !queue.length || progress) return;
    const keys = queue;
    setQueue([]);
    void runLookups(keys, geocode);
  }, [geocode, queue, progress]); // eslint-disable-line react-hooks/exhaustive-deps

  async function runLookups(keys: string[], fn: GeocodeFn) {
    setLookupError(null);
    setProgress({ done: 0, total: keys.length });
    const where = area.trim();
    for (let i = 0; i < keys.length; i++) {
      if (!alive.current) return;
      const row = rowsRef.current.find((r) => r.key === keys[i]);
      if (!row || !row.name.trim()) { setProgress({ done: i + 1, total: keys.length }); continue; }
      patch(row.key, { status: "searching" });
      const query = where ? `${row.name.trim()}, ${where}` : row.name.trim();
      let attempt = 0;
      for (;;) {
        try {
          const hit = await fn(query, bounds);
          patch(row.key, hit ? { pos: { lat: hit.lat, lng: hit.lng }, address: hit.address, status: "found" } : { status: "notfound", address: null });
          break;
        } catch (err) {
          const code = err instanceof GeocodeError ? err.code : "ERROR";
          if (code === "OVER_QUERY_LIMIT" && attempt < 2) { attempt++; await sleep(1500 * attempt); continue; }
          if (code === "REQUEST_DENIED") {
            setDenied(true);
            const rest = new Set(keys.slice(i));
            setRows((rs) => rs.map((r) => (rest.has(r.key) && (r.status === "pending" || r.status === "searching") ? { ...r, status: "notfound" } : r)));
            setProgress(null);
            setFitTick((t) => t + 1);
            return;
          }
          patch(row.key, { status: "notfound" });
          setLookupError(code === "OVER_QUERY_LIMIT" ? "Google is limiting lookups right now. Wait a minute and press “Find again”." : `Lookup failed (${code}). Place those stops by clicking the map.`);
          break;
        }
      }
      setProgress({ done: i + 1, total: keys.length });
      if (i < keys.length - 1) await sleep(GAP_MS);
    }
    if (!alive.current) return;
    setProgress(null);
    setFitTick((t) => t + 1);
  }

  function findAgain(keys: string[]) {
    if (!keys.length || denied) return;
    saveArea(area.trim());
    setRows((rs) => rs.map((r) => (keys.includes(r.key) ? { ...r, status: "pending" } : r)));
    setQueue(keys);
  }

  // ---------- Row editing ----------
  function placeSelected(p: LatLng) {
    if (!selected) return;
    patch(selected, { pos: p, status: "manual", address: null });
  }
  function move(i: number, dir: -1 | 1) {
    setRows((rs) => {
      const j = i + dir;
      if (j < 0 || j >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }
  function addRow() {
    const key = newKey();
    setRows((rs) => [...rs, { key, name: "", when: "", pos: null, address: null, status: "notfound" }]);
    setSelected(key);
  }

  // ---------- Checks ----------
  const farFromPrev = useMemo(() => {
    const out: Record<string, number> = {};
    let prev: LatLng | null = null;
    rows.forEach((r) => {
      if (!r.pos) return;
      if (prev) { const d = distanceM(prev, r.pos); if (d > FAR_M) out[r.key] = d; }
      prev = r.pos;
    });
    return out;
  }, [rows]);
  const dupNames = useMemo(() => {
    const seen: Record<string, number> = {};
    rows.forEach((r) => { const n = norm(r.name); if (n) seen[n] = (seen[n] ?? 0) + 1; });
    return new Set(Object.keys(seen).filter((k) => seen[k] > 1));
  }, [rows]);
  const missingPos = rows.filter((r) => !r.pos).length;
  const missingName = rows.filter((r) => !r.name.trim()).length;
  const sheetNames = useMemo(() => new Set(rows.map((r) => norm(r.name))), [rows]);
  const notInSheet = existing.filter((s) => !sheetNames.has(norm(s.stop_name)));
  const updatesCount = rows.filter((r) => existingByName[norm(r.name)]).length;
  const longName = rows.find((r) => r.name.trim().length > 100);
  const badWhen = rows.find((r) => readWhen(r.when).bad);
  const blockReason = !rows.length ? "Add at least one stop."
    : rows.length > 200 ? "A stop list can have at most 200 stops."
    : longName ? `“${longName.name.slice(0, 30)}…” is too long (100 letters max).`
    : missingName ? `${missingName} stop${missingName > 1 ? "s have" : " has"} no name.`
      : dupNames.size ? `The same name is used twice: ${[...dupNames].join(", ")}. Make each name different.`
        : badWhen ? `Fix the minutes / time of “${badWhen.name || "(no name)"}”: use minutes (25) or a time (06:45).`
        : missingPos ? `${missingPos} stop${missingPos > 1 ? "s" : ""} still need${missingPos > 1 ? "" : "s"} a place on the map. Select the row, then click the map.`
          : progress ? "Wait for the search to finish." : null;

  const fitPoints = useMemo(() => rows.filter((r) => r.pos).map((r) => r.pos!),
    // refit only after a search or a new paste, not on every drag
    [fitTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const line = useMemo(() => rows.filter((r) => r.pos).map((r) => r.pos!), [rows]);
  const selectedIndex = rows.findIndex((r) => r.key === selected);
  const selectedRow = selectedIndex >= 0 ? rows[selectedIndex] : null;

  async function save() {
    if (blockReason) return;
    setSaving(true); setError(null);
    const stops: RouteSheetStop[] = rows.map((r) => {
      const t = readWhen(r.when);
      return {
        stop_name: r.name.trim(), latitude: Number(r.pos!.lat.toFixed(6)), longitude: Number(r.pos!.lng.toFixed(6)),
        ...(t.minutes != null ? { minutes_from_start: t.minutes } : t.time ? { estimated_time: t.time } : {}),
      };
    });
    try {
      const res = await opsApi.importStops(route.id, stops, removeMissing);
      // Make sure every stop given in minutes ends up with exactly those minutes (set them one by one if needed).
      const saved = res.route?.stops ?? (await routeApi.get(route.id)).route.stops ?? [];
      const byName = new Map(saved.map((x) => [norm(x.stop_name), x] as const));
      const fixes = stops.filter((x) => x.minutes_from_start != null).map((x) => ({ stop: byName.get(norm(x.stop_name)), minutes: x.minutes_from_start! }))
        .filter((f) => f.stop && f.stop.minutes_from_start !== f.minutes);
      for (const f of fixes) await stopApi.update(f.stop!.id, { minutes_from_start: f.minutes });
      const parts = [`${stops.length} stop${stops.length === 1 ? "" : "s"} saved (${res.created} new, ${res.updated} updated)`];
      if (res.removed) parts.push(`${res.removed} removed`);
      if (res.keptOld) parts.push(`${res.keptOld} old stop${res.keptOld === 1 ? "" : "s"} kept`);
      let road = "";
      let ok = true;
      try {
        const { roadRoute } = await routeApi.generatePath(route.id);
        ok = roadRoute.ok;
        road = roadRoute.ok ? "road line rebuilt" : roadRoute.message;
      } catch (err) {
        ok = false;
        road = `Road line not rebuilt: ${errorMessage(err)} Use “Road line” on the route page.`;
      }
      setResult({ summary: parts.join(" · "), road, ok });
      setStep("done");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  function statusChip(r: Row): { tone: Tone; text: string; spin?: boolean } {
    if (r.status === "searching") return { tone: "slate", text: "Searching…", spin: true };
    if (r.status === "pending") return { tone: "slate", text: "Waiting" };
    if (!r.pos) return { tone: "red", text: "Not found" };
    const far = farFromPrev[r.key];
    if (far) return { tone: "amber", text: `Check: ${(far / 1000).toFixed(0)} km from previous stop` };
    if (r.status === "manual") return { tone: "blue", text: "Placed by hand" };
    if (r.status === "given") return { tone: "green", text: "From sheet" };
    if (r.status === "saved") return { tone: "green", text: "Saved stop" };
    return { tone: "green", text: "Found" };
  }

  // ---------- Views ----------
  if (step === "done" && result) {
    return (
      <Card className="p-6 text-center">
        <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-emerald-600" />
        <h2 className="text-base font-semibold">Stops saved</h2>
        <p className="mt-1 text-[13px]">{result.summary}{result.ok ? ` · ${result.road}` : ""}</p>
        {!result.ok && <p className="mt-2 text-[13px] text-amber-700 dark:text-amber-300">{result.road}</p>}
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Link href={`/routes/${route.id}`} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-primary-hover">
            <ArrowLeft className="h-4 w-4" /> Back to {route.route_name}
          </Link>
          <Button variant="secondary" onClick={() => { setStep("paste"); setResult(null); setRows([]); }}>Import again</Button>
        </div>
      </Card>
    );
  }

  if (step === "paste") {
    return (
      <Card className="p-4 sm:p-5">
        <div className="space-y-4">
          {error && <ErrorBox message={error} />}
          <Field label="Stop list" hint="One stop per line in UP order (start first). After each name put the minutes from the start (“Puzhal, 8”) or the clock time of one run (“Puzhal, 05:38”). A spreadsheet paste with a header (stop_name, minutes or time, latitude, longitude) also works.">
            <textarea className={textareaCls} rows={12} value={text} onChange={(e: { target: { value: string } }) => setText(e.target.value)}
              placeholder={EXAMPLE} spellCheck={false} />
          </Field>
          <Field label="Area" hint="Added to each name when searching, so “Puzhal” is looked up in the right city.">
            <Input value={area} onChange={(e: { target: { value: string } }) => setArea(e.target.value)} placeholder="Chennai, Tamil Nadu" />
          </Field>
          {existing.length > 0 && (
            <p className="text-muted text-xs">This route has {existing.length} stop{existing.length === 1 ? "" : "s"}. Names that match keep their place; you can still move them.</p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!text.trim() && <Button variant="ghost" onClick={() => setText(EXAMPLE)}>Paste an example</Button>}
            <Button onClick={startReview} disabled={!text.trim()}><Search className="h-4 w-4" /> Find on map</Button>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <Card className="flex flex-wrap items-end gap-3 p-3">
        <Button variant="ghost" onClick={() => { setStep("paste"); setQueue([]); }} disabled={!!progress}><ArrowLeft className="h-4 w-4" /> Edit text</Button>
        <div className="min-w-[180px] flex-1">
          <Input value={area} onChange={(e: { target: { value: string } }) => setArea(e.target.value)} placeholder="Area, e.g. Chennai, Tamil Nadu" aria-label="Area" />
        </div>
        <Button variant="secondary" disabled={!!progress || denied || !GOOGLE_MAPS_API_KEY || !rows.some((r) => !r.pos || r.status === "found")}
          onClick={() => findAgain(rows.filter((r) => !r.pos || r.status === "found").map((r) => r.key))}
          title="Search again for stops that were found automatically or not found">
          <Search className="h-3.5 w-3.5" /> Find again
        </Button>
        {progress && (
          <span className="text-muted flex items-center gap-1.5 text-xs"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Finding {Math.min(progress.done + 1, progress.total)} of {progress.total}…</span>
        )}
      </Card>

      {denied && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-[13px] text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>Turn on the Geocoding API for your Google Maps key (Google Cloud Console → APIs &amp; Services → Library → Geocoding API → Enable). Until then, place each stop by clicking the map.</div>
        </div>
      )}
      {!GOOGLE_MAPS_API_KEY && (
        <ErrorBox message="The map is not set up, so stops cannot be found or placed. Only rows with latitude and longitude in the sheet can be saved." />
      )}
      {lookupError && !denied && <ErrorBox message={lookupError} />}
      {skipped.length > 0 && (
        <p className="text-muted text-xs">Skipped {skipped.length} line{skipped.length === 1 ? "" : "s"}: {skipped.map((s) => `line ${s.line} (${s.reason.toLowerCase()})`).join(", ")}.</p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        {/* Map */}
        <Card className="relative h-[380px] overflow-hidden p-0 sm:h-[520px]">
          <MapView className="h-full rounded-none" onClick={placeSelected}>
            <GeocoderBridge onReady={(fn) => setGeocode(() => fn)} />
            <FitBounds points={fitPoints} />
            <Polyline path={line} color="#2563eb" weight={3} dashed />
            {rows.map((r, i) => r.pos && (
              <NumberedMarker key={r.key} position={r.pos} n={i + 1} label={r.name || "(no name)"} selected={r.key === selected}
                warn={!!farFromPrev[r.key]} onClick={() => setSelected(r.key)}
                onMove={(p) => { patch(r.key, { pos: p, status: "manual", address: null }); setSelected(r.key); }} />
            ))}
          </MapView>
          <div className="pointer-events-none absolute left-3 right-3 top-3 flex">
            <span className="flex max-w-full items-center gap-1.5 truncate rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold shadow-[var(--shadow-md)]">
              <MousePointerClick className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="truncate">{selectedRow ? `Click the map to place #${selectedIndex + 1} ${selectedRow.name || "(no name)"}` : "Select a row, then click the map to place it. Drag a pin to fix it."}</span>
            </span>
          </div>
        </Card>

        {/* Review table */}
        <Card className="flex max-h-[640px] flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
            <h3 className="text-[15px] font-semibold">Check each stop <span className="text-muted text-xs font-medium">({rows.length})</span></h3>
            <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={addRow}><Plus className="h-3.5 w-3.5" /> Add stop</Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full min-w-[620px] text-left text-[13px]">
              <thead className="sticky top-0 z-10 bg-[var(--surface-2)]">
                <tr className="text-muted border-b border-[var(--border)] text-[11px] uppercase tracking-wider">
                  <th className="px-3 py-2 font-semibold">#</th>
                  <th className="px-2 py-2 font-semibold">Stop name</th>
                  <th className="px-2 py-2 font-semibold">Minutes / time</th>
                  <th className="px-2 py-2 font-semibold">Status</th>
                  <th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {rows.map((r, i) => {
                  const chip = statusChip(r);
                  const known = existingByName[norm(r.name)];
                  return (
                    <tr key={r.key} onClick={() => setSelected(r.key)}
                      className={cn("cursor-pointer align-top transition-colors", r.key === selected ? "bg-primary-soft" : "hover:bg-[var(--surface-2)]")}>
                      <td className="px-3 py-2">
                        <span className={cn("grid h-6 w-6 place-items-center rounded-full text-[11px] font-bold",
                          r.key === selected ? "bg-blue-600 text-white" : "bg-[var(--surface-3)]")}>{i + 1}</span>
                      </td>
                      <td className="px-2 py-1.5">
                        <Input value={r.name} onChange={(e: { target: { value: string } }) => patch(r.key, { name: e.target.value })}
                          className={cn("min-w-[150px] py-1.5", (dupNames.has(norm(r.name)) || !r.name.trim()) && "border-red-400")} placeholder="Stop name" />
                        <div className="text-muted mt-1 max-w-[260px] truncate text-[11px]" title={r.address ?? undefined}>
                          {known ? "Updates the saved stop" : "New stop"}{r.address ? ` · ${r.address}` : ""}
                        </div>
                      </td>
                      <td className="px-2 py-1.5">
                        <Input value={r.when} onChange={(e: { target: { value: string } }) => patch(r.key, { when: e.target.value, warning: undefined })}
                          className={cn("w-[104px] py-1.5", r.when.trim() && readWhen(r.when).bad && "border-amber-400")} placeholder="25 or 06:45" />
                        <div className={cn("mt-1 text-[11px]", r.warning || readWhen(r.when).bad ? "text-amber-600 dark:text-amber-400" : "text-muted")}>{r.warning ?? whenText(r.when)}</div>
                      </td>
                      <td className="px-2 py-2">
                        <Badge tone={chip.tone}>{chip.spin && <Loader2 className="h-3 w-3 animate-spin" />}{chip.text}</Badge>
                      </td>
                      <td className="px-2 py-1.5">
                        <div className="flex items-center" onClick={(e: { stopPropagation: () => void }) => e.stopPropagation()}>
                          <button className="text-muted rounded p-1 hover:bg-[var(--surface-3)] disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up" title="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
                          <button className="text-muted rounded p-1 hover:bg-[var(--surface-3)] disabled:opacity-30" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label="Move down" title="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
                          <button className="text-muted rounded p-1 hover:bg-[var(--surface-3)] disabled:opacity-30" disabled={!!progress || denied || !GOOGLE_MAPS_API_KEY || !r.name.trim()}
                            onClick={() => { setSelected(r.key); findAgain([r.key]); }} aria-label="Search this name" title="Search this name"><Search className="h-3.5 w-3.5" /></button>
                          <button className="rounded p-1 text-red-600 hover:bg-[var(--surface-3)]" onClick={() => { setRows((rs) => rs.filter((x) => x.key !== r.key)); if (selected === r.key) setSelected(null); }}
                            aria-label="Remove from sheet" title="Remove from sheet"><X className="h-3.5 w-3.5" /></button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr><td colSpan={5} className="text-muted px-4 py-8 text-center text-[13px]"><ClipboardList className="mx-auto mb-2 h-5 w-5" />No stops. Press “Add stop” or go back and paste the sheet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {/* Save */}
      <Card className="space-y-3 p-4">
        {error && <ErrorBox message={error} />}
        <div className="text-[13px]">
          <span className="font-semibold">{rows.length} stop{rows.length === 1 ? "" : "s"}</span>
          <span className="text-muted"> · {rows.length - updatesCount} new · {updatesCount} update saved stops</span>
        </div>
        {existing.length > 0 && (
          <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={removeMissing}
              onChange={(e: { target: { checked: boolean } }) => setRemoveMissing(e.target.checked)} />
            <span>
              <span className="font-medium">Remove stops that are not in this sheet</span>
              <span className="text-muted block text-xs">
                {notInSheet.length
                  ? `${notInSheet.length} saved stop${notInSheet.length === 1 ? "" : "s"} not in the sheet: ${notInSheet.map((s) => s.stop_name).join(", ")}. If unticked they are kept after the sheet's stops.`
                  : "Every saved stop is in the sheet."}
              </span>
              {removeMissing && notInSheet.length > 0 && (
                <span className="mt-1 flex items-center gap-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                  <AlertTriangle className="h-3.5 w-3.5" /> Passenger stop alerts on removed stops will stop working.
                </span>
              )}
            </span>
          </label>
        )}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {blockReason && <span className="text-muted flex items-center gap-1.5 text-xs"><MapPin className="h-3.5 w-3.5" /> {blockReason}</span>}
          <Button loading={saving} disabled={!!blockReason} onClick={save}>Save {rows.length} stop{rows.length === 1 ? "" : "s"}</Button>
        </div>
      </Card>
    </div>
  );
}
