"use client";
// Timetable of one route: departures per direction (UP = start -> destination, DOWN = back),
// each with an optional bus. Admins add, edit, delete and switch departures on/off.
import { useMemo, useState } from "react";
import { CalendarClock, Pencil, Plus, Trash2 } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { busApi, scheduleApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { timeOfDay, tripEnds } from "@/lib/format";
import type { Route, Schedule, ServiceClass, TripDirection } from "@/types";
import { SERVICE_CLASSES, busClassLabel } from "@/types";
import { Switch } from "./ops";
import { Badge, Button, Card, ErrorBox, Field, Input, Modal, Select, Skeleton, cn } from "./ui";

type Form = { direction: TripDirection; time: string; bus_id: string; active: boolean; service_class: ServiceClass; is_ac: boolean };

/** "05:30:00" + 95 min -> "7:05 AM". */
function addMinutes(t: string, minutes: number): string {
  const [h, m] = t.split(":").map(Number);
  const total = (h * 60 + m + minutes) % 1440;
  return timeOfDay(`${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`);
}

export function RouteTimetable({ route, isAdmin, totalMinutes }: { route: Route; isAdmin: boolean; totalMinutes: number | null }) {
  const schedules = useAsync(() => scheduleApi.list(route.id).then((r) => r.schedules), [route.id]);
  const buses = useAsync(() => (isAdmin ? busApi.list().then((r) => r.buses) : Promise.resolve([])), [isAdmin]);
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>({ direction: "UP", time: "", bus_id: "", active: true, service_class: "ORDINARY", is_ac: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const groups = useMemo(() => {
    const list = [...(schedules.data ?? [])].sort((a, b) => a.departure_time.localeCompare(b.departure_time));
    return (["UP", "DOWN"] as TripDirection[]).map((d) => ({ direction: d, items: list.filter((s) => s.direction === d) }));
  }, [schedules.data]);
  // Buses on this route first, then the rest of the fleet.
  const busOptions = useMemo(() => [...(buses.data ?? [])].sort((a, b) =>
    Number(b.route_id === route.id) - Number(a.route_id === route.id) || a.bus_number.localeCompare(b.bus_number, undefined, { numeric: true })), [buses.data, route.id]);

  function openNew(direction: TripDirection) {
    setEditing(null);
    const defaultBus = busOptions.find((b) => b.route_id === route.id);
    setForm({ direction, time: "", bus_id: defaultBus ? String(defaultBus.id) : "", active: true,
      service_class: (defaultBus?.service_class ?? "ORDINARY") as ServiceClass, is_ac: !!defaultBus?.is_ac });
    setError(null);
    setOpen(true);
  }
  function openEdit(s: Schedule) {
    setEditing(s);
    setForm({ direction: s.direction, time: s.departure_time.slice(0, 5), bus_id: s.bus_id ? String(s.bus_id) : "", active: s.active,
      service_class: (s.service_class ?? "ORDINARY") as ServiceClass, is_ac: !!s.is_ac });
    setError(null);
    setOpen(true);
  }

  async function save() {
    if (!/^\d{2}:\d{2}$/.test(form.time)) { setError("Enter the departure time."); return; }
    setSaving(true); setError(null);
    const body = { direction: form.direction, departure_time: form.time, bus_id: form.bus_id ? Number(form.bus_id) : null, active: form.active,
      service_class: form.service_class, is_ac: form.is_ac };
    try {
      if (editing) await scheduleApi.update(editing.id, body); else await scheduleApi.create(route.id, body);
      setOpen(false);
      schedules.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(s: Schedule, active: boolean) {
    setBusy(s.id);
    schedules.setData((cur) => cur?.map((x) => (x.id === s.id ? { ...x, active } : x)) ?? cur);
    try { await scheduleApi.update(s.id, { active }); }
    catch (err) { alert(errorMessage(err)); schedules.reload(); }
    finally { setBusy(null); }
  }

  async function remove(s: Schedule) {
    if (!confirm(`Delete the ${s.direction} departure at ${timeOfDay(s.departure_time)}?`)) return;
    try { await scheduleApi.remove(s.id); schedules.reload(); } catch (err) { alert(errorMessage(err)); }
  }

  const count = schedules.data?.length ?? 0;
  return (
    <Card className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <CalendarClock className="text-muted h-4 w-4" />
          <h3 className="text-[15px] font-semibold">Timetable</h3>
          <span className="text-muted text-xs">{count} departure{count === 1 ? "" : "s"} a day</span>
        </div>
        {totalMinutes != null && totalMinutes > 0 && <span className="text-muted text-xs">Run time about {totalMinutes} min end to end</span>}
      </div>
      {schedules.error && <div className="p-4"><ErrorBox message={schedules.error} onRetry={schedules.reload} /></div>}
      {schedules.loading && !schedules.data ? (
        <div className="grid gap-4 p-4 md:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-40" />)}</div>
      ) : (
        <div className="grid divide-y divide-[var(--border)] md:grid-cols-2 md:divide-x md:divide-y-0">
          {groups.map((g) => {
            const ends = tripEnds(g.direction, route.start_location, route.destination);
            return (
              <section key={g.direction} className="min-w-0">
                <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Badge tone={g.direction === "UP" ? "blue" : "violet"}>{g.direction}</Badge>
                      <span className="truncate text-[13px] font-semibold">{ends.from} → {ends.to}</span>
                    </div>
                  </div>
                  {isAdmin && <Button variant="ghost" className="shrink-0 px-2 py-1 text-xs" onClick={() => openNew(g.direction)}><Plus className="h-3.5 w-3.5" /> Add</Button>}
                </div>
                {!g.items.length ? (
                  <p className="text-muted px-4 pb-4 pt-2 text-[13px]">No {g.direction} departures yet.</p>
                ) : (
                  <ul className="px-2 pb-2">
                    {g.items.map((s) => (
                      <li key={s.id} className={cn("group flex items-center gap-3 rounded-lg px-2 py-1.5 text-[13px] transition hover:bg-[var(--surface-2)]", !s.active && "opacity-55")}>
                        <span className="num w-[70px] shrink-0 font-semibold">{timeOfDay(s.departure_time)}</span>
                        <span className="min-w-0 flex-1 truncate">
                          {s.bus_number ?? <span className="text-muted">No bus</span>}
                          <span className={cn("ml-1.5 text-xs font-semibold", s.is_ac ? "text-sky-600 dark:text-sky-400" : "text-muted")}> · {busClassLabel(s.service_class, s.is_ac)}</span>
                          {totalMinutes ? <span className="text-subtle text-xs"> · arrives ~{addMinutes(s.departure_time, totalMinutes)}</span> : null}
                        </span>
                        {!s.active && <Badge tone="slate">Off</Badge>}
                        {isAdmin && (
                          <span className="flex shrink-0 items-center gap-1">
                            <Switch label={s.active ? "Switch off this departure" : "Switch on this departure"} checked={s.active} disabled={busy === s.id} onChange={(v) => toggle(s, v)} />
                            <button className="text-muted rounded p-1 hover:bg-[var(--surface-3)]" onClick={() => openEdit(s)} aria-label="Edit" title="Edit"><Pencil className="h-3.5 w-3.5" /></button>
                            <button className="rounded p-1 text-red-600 hover:bg-[var(--surface-3)]" onClick={() => remove(s)} aria-label="Delete" title="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      <Modal open={open} title={editing ? "Edit departure" : "Add departure"} onClose={() => setOpen(false)}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={saving} onClick={save} disabled={!form.time}>Save</Button></>}>
        {error && <ErrorBox message={error} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Direction">
            <Select value={form.direction} onChange={(e: { target: { value: string } }) => setForm((f) => ({ ...f, direction: e.target.value as TripDirection }))}>
              {(["UP", "DOWN"] as TripDirection[]).map((d) => {
                const e = tripEnds(d, route.start_location, route.destination);
                return <option key={d} value={d}>{d} · {e.from} → {e.to}</option>;
              })}
            </Select>
          </Field>
          <Field label="Departure time" hint={form.time ? timeOfDay(form.time) : "From the first stop"}>
            <Input type="time" value={form.time} onChange={(e: { target: { value: string } }) => setForm((f) => ({ ...f, time: e.target.value }))} />
          </Field>
          <Field label="Bus" hint="Optional">
            <Select value={form.bus_id} onChange={(e: { target: { value: string } }) => setForm((f) => ({ ...f, bus_id: e.target.value }))}>
              <option value="">No bus yet</option>
              {busOptions.map((b) => <option key={b.id} value={b.id}>{b.bus_number}{b.route_id === route.id ? "" : " (other route)"}</option>)}
            </Select>
          </Field>
          <Field label="Bus type" hint={busClassLabel(form.service_class, form.is_ac)}>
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
          <div className="flex items-end justify-between gap-3 pb-2">
            <span className="text-[13px] font-medium">Active</span>
            <Switch label="Active" checked={form.active} onChange={(v) => setForm((f) => ({ ...f, active: v }))} />
          </div>
        </div>
      </Modal>
    </Card>
  );
}
