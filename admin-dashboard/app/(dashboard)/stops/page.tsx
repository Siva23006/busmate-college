"use client";
import Link from "next/link";
import { useState } from "react";
import { Check, MapPin, Pencil, X } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { routeApi, stopApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { routeLabel } from "@/lib/format";
import type { Stop } from "@/types";
import { Card, EmptyState, ErrorBox, Input, PageHeader, Select, Table, TableSkeleton, Td } from "@/components/ui";

export default function StopsPage() {
  const routes = useAsync(() => routeApi.list().then((r) => r.routes));
  const [routeId, setRouteId] = useState("");
  const stops = useAsync(() => stopApi.list(routeId ? Number(routeId) : undefined).then((r) => r.stops), [routeId]);
  const isAdmin = useIsAdmin();
  const routeName = (id: number) => { const r = routes.data?.find((x) => x.id === id); return r ? routeLabel(r.route_number, r.route_name) : `Route ${id}`; };
  const onSaved = (s: Stop) => stops.setData((cur) => cur?.map((x) => (x.id === s.id ? { ...x, ...s } : x)) ?? cur);

  return (
    <>
      <PageHeader title="Stops" subtitle="Every stop across all routes, with its minutes from the start. To add, move or reorder stops, open the route."
        actions={<Select value={routeId} onChange={(e: { target: { value: string } }) => setRouteId(e.target.value)} className="w-56">
          <option value="">All routes</option>
          {routes.data?.map((r) => <option key={r.id} value={r.id}>{routeLabel(r.route_number, r.route_name)}</option>)}
        </Select>} />
      {stops.error && <div className="mb-4"><ErrorBox message={stops.error} onRetry={stops.reload} /></div>}
      <Card>
        {stops.loading ? <TableSkeleton /> : !stops.data?.length ? <EmptyState icon={MapPin} title="No stops yet" text="Open a route and import its stop list, or click its map to add stops." action={<Link href="/routes" className="text-[13px] font-semibold text-primary-text hover:underline">Go to Routes →</Link>} /> : (
          <Table head={["#", "Stop", "Route", "Minutes from start", "Coordinates", "Radius", ""]}>
            {stops.data.map((s) => (
              <tr key={s.id} className="hover:bg-[var(--surface-2)]">
                <Td><span className="grid h-6 w-6 place-items-center rounded-full bg-primary-soft text-[11px] font-bold text-primary-text">{s.stop_order}</span></Td>
                <Td className="font-semibold">{s.stop_name}</Td>
                <Td>{routeName(s.route_id)}</Td>
                <Td><MinutesCell stop={s} editable={isAdmin} onSaved={onSaved} /></Td>
                <Td className="font-mono text-xs">{s.latitude.toFixed(5)}, {s.longitude.toFixed(5)}</Td>
                <Td>{s.geofence_radius} m</Td>
                <Td><Link className="text-xs font-semibold text-primary-text hover:underline" href={`/routes/${s.route_id}`}>{isAdmin ? "Edit on map →" : "View route →"}</Link></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

/** Minutes from the start shown as "+25 min"; admins can change it in place. */
function MinutesCell({ stop, editable, onSaved }: { stop: Stop; editable: boolean; onSaved: (s: Stop) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(stop.minutes_from_start != null ? String(stop.minutes_from_start) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const n = value.trim() === "" ? null : Number(value);
    if (n != null && (!Number.isInteger(n) || n < 0 || n > 2880)) { setError("A whole number from 0 to 2880."); return; }
    setBusy(true); setError(null);
    try {
      const { stop: saved } = await stopApi.update(stop.id, { minutes_from_start: n });
      onSaved(saved);
      setEditing(false);
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  if (!editing) {
    return (
      <span className="group inline-flex items-center gap-1.5">
        <span className={stop.minutes_from_start != null ? "num font-medium" : "text-muted"}>{stop.minutes_from_start != null ? `+${stop.minutes_from_start} min` : "-"}</span>
        {editable && (
          <button onClick={() => { setValue(stop.minutes_from_start != null ? String(stop.minutes_from_start) : ""); setError(null); setEditing(true); }}
            className="text-muted rounded p-1 opacity-60 transition hover:bg-[var(--surface-3)] hover:opacity-100 group-hover:opacity-100" aria-label="Change minutes" title="Change minutes">
            <Pencil className="h-3 w-3" />
          </button>
        )}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col">
      <span className="inline-flex items-center gap-1">
        <Input type="number" min={0} max={2880} value={value} onChange={(e: { target: { value: string } }) => setValue(e.target.value)} className="w-[90px] py-1" autoFocus
          onKeyDown={(e: { key: string }) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} />
        <span className="text-muted text-xs">min</span>
        <button onClick={save} disabled={busy} className="rounded p-1 text-emerald-600 hover:bg-[var(--surface-3)] disabled:opacity-40" aria-label="Save" title="Save"><Check className="h-4 w-4" /></button>
        <button onClick={() => setEditing(false)} className="text-muted rounded p-1 hover:bg-[var(--surface-3)]" aria-label="Cancel" title="Cancel"><X className="h-4 w-4" /></button>
      </span>
      {error && <span className="mt-0.5 max-w-[220px] whitespace-normal text-[11px] text-red-600">{error}</span>}
    </span>
  );
}
