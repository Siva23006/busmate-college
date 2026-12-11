"use client";
import Link from "next/link";
import { useState } from "react";
import { ChevronRight, Plus, Route as RouteIcon, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useAsync } from "@/hooks/useAsync";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { routeApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { BUS_TYPES, busTypeLabel } from "@/components/BusBadges";
import type { BusType } from "@/types";
import { Badge, Button, Card, DemoBadge, EmptyState, ErrorBox, Field, Input, Modal, PageHeader, Select, Table, TableSkeleton, Td, Toolbar } from "@/components/ui";

const emptyForm = { route_number: "", route_name: "", route_type: "TOWN" as BusType, start_location: "", destination: "", description: "" };

export default function RoutesPage() {
  const routes = useAsync(() => routeApi.list().then((r) => r.routes));
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importNext, setImportNext] = useState(true);
  const [search, setSearch] = useState("");
  const isAdmin = useIsAdmin();

  async function create() {
    setSaving(true); setError(null);
    try {
      const { route } = await routeApi.create({
        route_number: form.route_number.trim() || null, route_name: form.route_name.trim(), route_type: form.route_type,
        start_location: form.start_location.trim() || null, destination: form.destination.trim() || null,
        description: form.description.trim() || null,
      });
      router.push(importNext ? `/routes/${route.id}/import` : `/routes/${route.id}`);
    } catch (err) { setError(errorMessage(err)); } finally { setSaving(false); }
  }
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const openNew = () => { setForm(emptyForm); setError(null); setOpen(true); };

  const all = [...(routes.data ?? [])].sort((a, b) => (a.route_number ?? "").localeCompare(b.route_number ?? "", undefined, { numeric: true }) || a.route_name.localeCompare(b.route_name));
  const list = all.filter((r) => `${r.route_number ?? ""} ${r.route_name} ${r.start_location ?? ""} ${r.destination ?? ""}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <PageHeader title="Routes & timetable" subtitle="Each route has stops in UP order (start to destination) and a timetable of departures. DOWN runs use the same stops in reverse."
        actions={isAdmin ? <Button onClick={openNew}><Plus className="h-4 w-4" /> New route</Button> : undefined} />
      {routes.error && <div className="mb-4"><ErrorBox message={routes.error} onRetry={routes.reload} /></div>}
      <Card>
        {all.length > 0 && (
          <Toolbar right={<span className="text-muted text-xs">{list.length} of {all.length} routes</span>}>
            <div className="relative w-full sm:w-64">
              <Search className="text-muted pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
              <Input placeholder="Search number, name or place" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
            </div>
          </Toolbar>
        )}
        {routes.loading ? <TableSkeleton /> : !all.length ? (
          <EmptyState icon={RouteIcon} title="No routes yet" text="Create a route, import its stops, then add departures to its timetable." action={isAdmin ? <Button onClick={openNew}><Plus className="h-4 w-4" /> New route</Button> : undefined} />
        ) : !list.length ? (
          <EmptyState icon={Search} title="No routes match" text="Try a different route number or place." />
        ) : (
          <Table head={["No.", "Route", "Type", "Start → Destination", "Stops", "Buses", "Status", ""]}>
            {list.map((r) => (
              <tr key={r.id} className="cursor-pointer hover:bg-[var(--surface-2)]" onClick={() => router.push(`/routes/${r.id}`)}>
                <Td><span className="inline-grid min-w-[2.25rem] place-items-center rounded-md bg-amber-brand px-1.5 py-0.5 text-xs font-bold text-ink-950">{r.route_number || "-"}</span></Td>
                <Td className="font-semibold"><span className="flex items-center gap-2">{r.route_name}{r.is_demo && <DemoBadge />}</span></Td>
                <Td>{busTypeLabel(r.route_type)}</Td>
                <Td className="text-muted">{r.start_location ?? "-"} → {r.destination ?? "-"}</Td>
                <Td className="num">{r.stop_count ?? 0}</Td>
                <Td className="max-w-[220px] truncate">{r.buses?.map((b) => b.bus_number).join(", ") || <span className="text-muted">None</span>}</Td>
                <Td><Badge tone={r.active ? "green" : "slate"} dot>{r.active ? "Active" : "Disabled"}</Badge></Td>
                <Td><Link href={`/routes/${r.id}`} onClick={(e) => e.stopPropagation()} aria-label="Open route"><ChevronRight className="text-muted h-4 w-4" /></Link></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Modal open={open} title="New route" onClose={() => setOpen(false)}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={saving} onClick={create} disabled={!form.route_name.trim()}>{importNext ? "Create and import stops" : "Create route"}</Button></>}>
        {error && <ErrorBox message={error} />}
        <div className="grid gap-4 sm:grid-cols-[120px_1fr]">
          <Field label="Route number"><Input value={form.route_number} onChange={set("route_number")} placeholder="57" /></Field>
          <Field label="Route name"><Input value={form.route_name} onChange={set("route_name")} placeholder="Redhills - Broadway" /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Type">
            <Select value={form.route_type} onChange={set("route_type")}>
              {BUS_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
          <Field label="Start" hint="UP starts here"><Input value={form.start_location} onChange={set("start_location")} placeholder="Redhills" /></Field>
          <Field label="Destination" hint="UP ends here"><Input value={form.destination} onChange={set("destination")} placeholder="Broadway" /></Field>
        </div>
        <Field label="Description"><Input value={form.description} onChange={set("description")} /></Field>
        <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={importNext} onChange={(e: { target: { checked: boolean } }) => setImportNext(e.target.checked)} />
          <span><span className="font-medium">Next: import the stop list</span><span className="text-muted block text-xs">Paste stop names with minutes from the start. Untick to add stops by clicking the map.</span></span>
        </label>
      </Modal>
    </>
  );
}
