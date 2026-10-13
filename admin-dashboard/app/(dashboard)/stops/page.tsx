"use client";
import Link from "next/link";
import { useState } from "react";
import { Check, MapPin, Pencil, X } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { routeApi, stopApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { timeOfDay } from "@/lib/format";
import type { Stop } from "@/types";
import { Card, EmptyState, ErrorBox, Input, PageHeader, Select, Table, TableSkeleton, Td } from "@/components/ui";

export default function StopsPage() {
  const routes = useAsync(() => routeApi.list().then((r) => r.routes));
  const [routeId, setRouteId] = useState("");
  const stops = useAsync(() => stopApi.list(routeId ? Number(routeId) : undefined).then((r) => r.stops), [routeId]);
  const isAdmin = useIsAdmin();
  const routeName = (id: number) => routes.data?.find((r) => r.id === id)?.route_name ?? `Route ${id}`;
  const onSaved = (s: Stop) => stops.setData((cur) => cur?.map((x) => (x.id === s.id ? { ...x, ...s } : x)) ?? cur);

  return (
    <>
      <PageHeader title="Stops" subtitle="Every pickup point across all routes, with its morning route sheet time. To add, move or reorder stops, open the route and use its map."
        actions={<Select value={routeId} onChange={(e: { target: { value: string } }) => setRouteId(e.target.value)} className="w-56">
          <option value="">All routes</option>
          {routes.data?.map((r) => <option key={r.id} value={r.id}>{r.route_name}</option>)}
        </Select>} />
      {stops.error && <div className="mb-4"><ErrorBox message={stops.error} onRetry={stops.reload} /></div>}
      <Card>
        {stops.loading ? <TableSkeleton /> : !stops.data?.length ? <EmptyState icon={MapPin} title="No stops yet" text="Open a route on the Routes page and import its route sheet or click its map to add stops." action={<Link href="/routes" className="text-[13px] font-semibold text-primary-text hover:underline">Go to Routes →</Link>} /> : (
          <Table head={["#", "Stop", "Route", "Morning time (route sheet)", "Coordinates", "Geofence", ""]}>
            {stops.data.map((s) => (
              <tr key={s.id} className="hover:bg-[var(--surface-2)]">
                <Td><span className="grid h-6 w-6 place-items-center rounded-full bg-primary-soft text-[11px] font-bold text-primary-text">{s.stop_order}</span></Td>
                <Td className="font-semibold">{s.stop_name}</Td>
                <Td>{routeName(s.route_id)}</Td>
                <Td><TimeCell stop={s} editable={isAdmin} onSaved={onSaved} /></Td>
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

/** Morning time shown as "6:45 AM"; admins can change it in place. */
function TimeCell({ stop, editable, onSaved }: { stop: Stop; editable: boolean; onSaved: (s: Stop) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(stop.estimated_time?.slice(0, 5) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true); setError(null);
    try {
      const { stop: saved } = await stopApi.update(stop.id, { estimated_time: value || null });
      onSaved(saved);
      setEditing(false);
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }

  if (!editing) {
    return (
      <span className="group inline-flex items-center gap-1.5">
        <span className={stop.estimated_time ? "num font-medium" : "text-muted"}>{stop.estimated_time ? timeOfDay(stop.estimated_time) : "-"}</span>
        {editable && (
          <button onClick={() => { setValue(stop.estimated_time?.slice(0, 5) ?? ""); setError(null); setEditing(true); }}
            className="text-muted rounded p-1 opacity-60 transition hover:bg-[var(--surface-3)] hover:opacity-100 group-hover:opacity-100" aria-label="Change time" title="Change time">
            <Pencil className="h-3 w-3" />
          </button>
        )}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col">
      <span className="inline-flex items-center gap-1">
        <Input type="time" value={value} onChange={(e: { target: { value: string } }) => setValue(e.target.value)} className="w-[118px] py-1" autoFocus
          onKeyDown={(e: { key: string }) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} />
        <button onClick={save} disabled={busy} className="rounded p-1 text-emerald-600 hover:bg-[var(--surface-3)] disabled:opacity-40" aria-label="Save" title="Save"><Check className="h-4 w-4" /></button>
        <button onClick={() => setEditing(false)} className="text-muted rounded p-1 hover:bg-[var(--surface-3)]" aria-label="Cancel" title="Cancel"><X className="h-4 w-4" /></button>
      </span>
      {error && <span className="mt-0.5 max-w-[220px] whitespace-normal text-[11px] text-red-600">{error}</span>}
    </span>
  );
}
