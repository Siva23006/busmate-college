"use client";
import Link from "next/link";
import { useState } from "react";
import { Bus as BusIcon, Crosshair, Pencil, Plus, Search, SquareParking, Trash2 } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { ParkingEditor } from "@/components/ParkingEditor";
import { BUS_TYPES, ParkingBadge, busTypeLabel } from "@/components/BusBadges";
import { busApi, routeApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { routeLabel, timeAgo } from "@/lib/format";
import type { Bus, BusType, ServiceClass } from "@/types";
import { SERVICE_CLASSES, busClassLabel } from "@/types";
import { Badge, Button, Card, DemoBadge, EmptyState, ErrorBox, Field, Input, Modal, PageHeader, Select, Table, TableSkeleton, Td, Toolbar, busStatusLabel, busStatusTone } from "@/components/ui";

type Form = {
  bus_number: string; registration_number: string; bus_type: BusType; seats: string; capacity: string; service_class: ServiceClass; is_ac: boolean;
  depot: string; route_id: string; status: Bus["status"];
};
const empty: Form = { bus_number: "", registration_number: "", bus_type: "MOFUSSIL", seats: "", capacity: "", depot: "", route_id: "", status: "ACTIVE", service_class: "ORDINARY", is_ac: false };
const STATUSES: Bus["status"][] = ["ACTIVE", "INACTIVE", "MAINTENANCE", "OFFLINE"];

export default function BusesPage() {
  const buses = useAsync(() => busApi.list().then((r) => r.buses));
  const routes = useAsync(() => routeApi.list().then((r) => r.routes));
  const [editing, setEditing] = useState<Bus | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(empty);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [parkingBus, setParkingBus] = useState<Bus | null>(null);
  const isAdmin = useIsAdmin();

  const openNew = () => { setEditing(null); setForm(empty); setFormError(null); setOpen(true); };
  const openEdit = (b: Bus) => {
    setEditing(b);
    setForm({
      bus_number: b.bus_number, registration_number: b.registration_number ?? "", bus_type: b.bus_type ?? "TOWN",
      seats: b.seats?.toString() ?? "", capacity: b.capacity?.toString() ?? "", depot: b.depot ?? "",
      service_class: (b.service_class ?? "ORDINARY") as ServiceClass, is_ac: !!b.is_ac,
      route_id: b.route_id?.toString() ?? "", status: b.status,
    });
    setFormError(null);
    setOpen(true);
  };

  async function save() {
    const seats = form.seats ? Number(form.seats) : null;
    const capacity = form.capacity ? Number(form.capacity) : null;
    if (seats != null && (!Number.isInteger(seats) || seats < 5 || seats > 120)) { setFormError("Seats: a whole number from 5 to 120."); return; }
    if (capacity != null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 200)) { setFormError("Capacity: a whole number up to 200."); return; }
    if (seats != null && capacity != null && capacity < seats) { setFormError("Capacity (seated + standing) cannot be less than the seats."); return; }
    setSaving(true);
    setFormError(null);
    const body: Record<string, unknown> = {
      bus_number: form.bus_number.trim(),
      registration_number: form.registration_number.trim() || null,
      bus_type: form.bus_type,
      service_class: form.service_class,
      is_ac: form.is_ac,
      capacity,
      depot: form.depot.trim() || null,
      status: form.status,
      route_id: form.route_id ? Number(form.route_id) : null,
    };
    if (seats != null) body.seats = seats;
    try {
      if (editing) await busApi.update(editing.id, body); else await busApi.create(body);
      setOpen(false);
      buses.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove(b: Bus) {
    if (!confirm(`Delete ${b.bus_number}? Its trip history is deleted too. Setting it Inactive keeps the history.`)) return;
    try { await busApi.remove(b.id); buses.reload(); } catch (err) { alert(errorMessage(err)); }
  }

  const all = buses.data ?? [];
  const list = all.filter((b) =>
    `${b.bus_number} ${b.registration_number ?? ""} ${b.depot ?? ""} ${b.route_name ?? ""} ${b.route_number ?? ""}`.toLowerCase().includes(search.toLowerCase())
    && (!typeFilter || b.bus_type === typeFilter)
    && (!statusFilter || (statusFilter === "ON_TRIP" ? !!b.active_trip_id : b.status === statusFilter)));
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <>
      <PageHeader title="Buses" subtitle="Every bus in the fleet. The crew picks the bus by its number when starting duty."
        actions={isAdmin ? <Button onClick={openNew}><Plus className="h-4 w-4" /> Add bus</Button> : undefined} />
      {buses.error && <div className="mb-4"><ErrorBox message={buses.error} onRetry={buses.reload} /></div>}
      <Card>
        <Toolbar right={<span className="text-muted text-xs">{list.length} of {all.length} buses</span>}>
          <div className="relative w-full sm:w-64">
            <Search className="text-muted pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
            <Input placeholder="Search bus, depot or route" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
          <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="sm:w-36" aria-label="Filter by type">
            <option value="">All types</option>
            {BUS_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </Select>
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="sm:w-40" aria-label="Filter by status">
            <option value="">All statuses</option>
            <option value="ON_TRIP">On a trip now</option>
            {STATUSES.map((s) => <option key={s} value={s}>{busStatusLabel(s)}</option>)}
          </Select>
        </Toolbar>
        {buses.loading ? <TableSkeleton /> : !list.length ? (
          all.length
            ? <EmptyState icon={Search} title="No buses match" text="Try a different search or clear the filters." />
            : <EmptyState icon={BusIcon} title="No buses yet" text="Add your first bus and give it a default route." action={isAdmin ? <Button onClick={openNew}><Plus className="h-4 w-4" /> Add bus</Button> : undefined} />
        ) : (
          <Table head={["Bus", "Type", "Seats / capacity", "Depot", "Default route", "Status", "Depot parking", "Last update", ""]}>
            {list.map((b) => (
              <tr key={b.id} className="hover:bg-[var(--surface-2)]">
                <Td>
                  <span className="flex items-center gap-2 font-semibold">{b.bus_number}{b.is_demo && <DemoBadge />}</span>
                  {b.registration_number && b.registration_number !== b.bus_number && <span className="text-muted block text-xs">{b.registration_number}</span>}
                </Td>
                <Td>{busClassLabel(b.service_class, b.is_ac)}</Td>
                <Td className="num">{b.seats ?? "-"}<span className="text-muted"> / {b.capacity ?? "-"}</span></Td>
                <Td>{b.depot ?? <span className="text-muted">-</span>}</Td>
                <Td>{b.route_number || b.route_name ? routeLabel(b.route_number, b.route_name) : <span className="text-muted">None</span>}</Td>
                <Td><span className="flex items-center gap-1.5"><Badge tone={busStatusTone(b.status)} dot>{busStatusLabel(b.status)}</Badge>{b.active_trip_id && <Badge tone="blue" dot pulse>On trip</Badge>}</span></Td>
                <Td>
                  {b.parking_latitude != null ? (
                    <span className="flex items-center gap-1.5">
                      <span className="max-w-[140px] truncate" title={b.parking_name ?? undefined}>{b.parking_name || "Set"}</span>
                      <ParkingBadge state={b.parking_state} />
                    </span>
                  ) : <span className="text-muted">Not set</span>}
                </Td>
                <Td>{timeAgo(b.location_time)}</Td>
                <Td>
                  <div className="flex justify-end gap-1">
                    <Link href={`/track?bus=${b.id}`} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-primary-text transition hover:bg-primary-soft" title="Track this bus"><Crosshair className="h-3.5 w-3.5" /> Track</Link>
                    {isAdmin && <>
                      <Button variant="ghost" className="px-2 py-1.5" onClick={() => setParkingBus(b)} aria-label="Depot parking" title="Depot parking"><SquareParking className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" className="px-2 py-1.5" onClick={() => openEdit(b)} aria-label="Edit" title="Edit"><Pencil className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" className="px-2 py-1.5 !text-red-600" onClick={() => remove(b)} aria-label="Delete" title="Delete"><Trash2 className="h-3.5 w-3.5" /></Button>
                    </>}
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <ParkingEditor bus={parkingBus} onClose={() => setParkingBus(null)}
        onSaved={(saved) => {
          setParkingBus(null);
          // The response may leave out joined fields (route, location): merge, then reload.
          buses.setData((cur) => cur?.map((x) => (x.id === saved.id ? { ...x, ...saved } : x)) ?? cur);
          buses.reload();
        }} />

      <Modal open={open} title={editing ? `Edit ${editing.bus_number}` : "Add bus"} onClose={() => setOpen(false)}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={saving} onClick={save} disabled={!form.bus_number.trim()}>Save bus</Button></>}>
        {formError && <ErrorBox message={formError} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bus number" hint="As painted on the bus"><Input value={form.bus_number} onChange={set("bus_number")} placeholder="TN 01 N 1057" /></Field>
          <Field label="Registration number"><Input value={form.registration_number} onChange={set("registration_number")} placeholder="TN 01 N 1057" /></Field>
          <Field label="Type">
            <Select value={form.bus_type} onChange={set("bus_type")}>
              {BUS_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
          <Field label="Bus type (passengers see)" hint={busClassLabel(form.service_class, form.is_ac)}>
            <div className="flex gap-2">
              <Select value={form.service_class} onChange={(e: { target: { value: string } }) => setForm((f) => ({ ...f, service_class: e.target.value as ServiceClass }))}>
                {SERVICE_CLASSES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
              <Select value={form.is_ac ? "AC" : "NONAC"} onChange={(e: { target: { value: string } }) => setForm((f) => ({ ...f, is_ac: e.target.value === "AC" }))}>
                <option value="NONAC">Non-AC</option>
                <option value="AC">AC</option>
              </Select>
            </div>
          </Field>
          <Field label="Depot"><Input value={form.depot} onChange={set("depot")} placeholder="SETC Chennai" /></Field>
          <Field label="Seats" hint="Seated passengers"><Input type="number" min={5} max={120} value={form.seats} onChange={set("seats")} placeholder="40" /></Field>
          <Field label="Capacity" hint="Seated + standing"><Input type="number" min={1} max={200} value={form.capacity} onChange={set("capacity")} placeholder="70" /></Field>
          <Field label="Default route">
            <Select value={form.route_id} onChange={set("route_id")}>
              <option value="">None</option>
              {routes.data?.map((r) => <option key={r.id} value={r.id}>{routeLabel(r.route_number, r.route_name)}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={form.status} onChange={set("status")}>
              {STATUSES.map((s) => <option key={s} value={s}>{busStatusLabel(s)}</option>)}
            </Select>
          </Field>
        </div>
      </Modal>
    </>
  );
}
