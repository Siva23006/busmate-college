"use client";
// Crew: drivers and conductors. They sign in to the BusMate crew app with their staff ID and start duty on a bus.
import { useState } from "react";
import { IdCard, Pencil, Phone, Plus, Search } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { crewApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import type { CrewRole, Driver } from "@/types";
import { CrewRoleBadge } from "@/components/BusBadges";
import { Badge, Button, Card, EmptyState, ErrorBox, Field, Input, Modal, PageHeader, Segmented, Select, Table, TableSkeleton, Td, Toolbar } from "@/components/ui";

type Form = {
  name: string; crew_role: CrewRole; employee_id: string; depot: string; phone: string; email: string;
  license_number: string; password: string; status: "ACTIVE" | "INACTIVE";
};
const empty: Form = { name: "", crew_role: "DRIVER", employee_id: "", depot: "", phone: "", email: "", license_number: "", password: "", status: "ACTIVE" };
type RoleFilter = "ALL" | CrewRole;

export default function CrewPage() {
  const crew = useAsync(() => crewApi.list().then((r) => r.drivers));
  const [editing, setEditing] = useState<Driver | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(empty);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<RoleFilter>("ALL");
  const [statusFilter, setStatusFilter] = useState("");

  const openNew = () => { setEditing(null); setForm(empty); setFormError(null); setOpen(true); };
  const openEdit = (d: Driver) => {
    setEditing(d);
    setForm({
      name: d.name, crew_role: d.crew_role ?? "DRIVER", employee_id: d.employee_id, depot: d.depot ?? "", phone: d.phone ?? "",
      email: d.email ?? "", license_number: d.license_number ?? "", password: "", status: d.status,
    });
    setFormError(null);
    setOpen(true);
  };

  async function save() {
    setSaving(true);
    setFormError(null);
    const body: Record<string, unknown> = {
      name: form.name.trim(), crew_role: form.crew_role, employee_id: form.employee_id.trim(), depot: form.depot.trim() || null,
      phone: form.phone.trim() || null, email: form.email.trim() || null,
      license_number: form.crew_role === "DRIVER" ? form.license_number.trim() || null : null, status: form.status,
    };
    if (form.password) body.password = form.password;
    try {
      if (editing) await crewApi.update(editing.id, body); else await crewApi.create(body);
      setOpen(false);
      crew.reload();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(d: Driver) {
    const next = d.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    if (next === "INACTIVE" && !confirm(`Disable ${d.name}? They will not be able to sign in.`)) return;
    try { await crewApi.update(d.id, { status: next }); crew.reload(); } catch (err) { alert(errorMessage(err)); }
  }

  const all = crew.data ?? [];
  const list = all.filter((d) =>
    `${d.name} ${d.employee_id} ${d.phone ?? ""} ${d.email ?? ""} ${d.depot ?? ""} ${d.bus_number ?? ""}`.toLowerCase().includes(search.toLowerCase())
    && (role === "ALL" || d.crew_role === role)
    && (!statusFilter || (statusFilter === "ON_DUTY" ? !!d.active_trip_id : d.status === statusFilter)));
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const onDuty = all.filter((d) => d.active_trip_id).length;

  return (
    <>
      <PageHeader title="Crew" subtitle="Drivers and conductors. They sign in to the crew app with their staff ID and start duty by typing the bus number."
        actions={<Button onClick={openNew}><Plus className="h-4 w-4" /> Add crew</Button>} />
      {crew.error && <div className="mb-4"><ErrorBox message={crew.error} onRetry={crew.reload} /></div>}
      <Card>
        <Toolbar right={<span className="text-muted text-xs">{list.length} of {all.length} · {onDuty} on duty</span>}>
          <div className="relative w-full sm:w-64">
            <Search className="text-muted pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
            <Input placeholder="Search name, staff ID, phone or depot" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
          <Segmented<RoleFilter> size="sm" value={role} onChange={setRole} options={[
            { value: "ALL", label: "All", count: all.length },
            { value: "DRIVER", label: "Drivers", count: all.filter((d) => d.crew_role !== "CONDUCTOR").length },
            { value: "CONDUCTOR", label: "Conductors", count: all.filter((d) => d.crew_role === "CONDUCTOR").length },
          ]} />
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="sm:w-40" aria-label="Filter by status">
            <option value="">Any status</option>
            <option value="ON_DUTY">On duty now</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Disabled</option>
          </Select>
        </Toolbar>
        {crew.loading ? <TableSkeleton /> : !list.length ? (
          all.length
            ? <EmptyState icon={Search} title="No crew match" text="Try a different search or filter." />
            : <EmptyState icon={IdCard} title="No crew yet" text="Add drivers and conductors. They can then sign in to the crew app." action={<Button onClick={openNew}><Plus className="h-4 w-4" /> Add crew</Button>} />
        ) : (
          <Table head={["Name", "Role", "Staff ID", "Depot", "Phone", "Account", "Duty", ""]}>
            {list.map((d) => (
              <tr key={d.id} className="hover:bg-[var(--surface-2)]">
                <Td className="font-semibold">{d.name}</Td>
                <Td><CrewRoleBadge role={d.crew_role} /></Td>
                <Td className="font-mono text-xs">{d.employee_id}</Td>
                <Td>{d.depot ?? <span className="text-muted">-</span>}</Td>
                <Td>{d.phone ? <a href={`tel:${d.phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-1 hover:text-primary-text"><Phone className="text-muted h-3 w-3" />{d.phone}</a> : <span className="text-muted">-</span>}</Td>
                <Td><Badge tone={d.status === "ACTIVE" ? "green" : "slate"} dot>{d.status === "ACTIVE" ? "Active" : "Disabled"}</Badge></Td>
                <Td>{d.active_trip_id ? <Badge tone="blue" dot pulse>On duty{d.bus_number ? ` · ${d.bus_number}` : ""}</Badge> : <span className="text-muted">Off duty</span>}</Td>
                <Td>
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" className="px-2 py-1.5" onClick={() => openEdit(d)} aria-label="Edit" title="Edit"><Pencil className="h-3.5 w-3.5" /></Button>
                    <Button variant="ghost" className="px-2 py-1.5 text-xs" onClick={() => toggle(d)}>{d.status === "ACTIVE" ? "Disable" : "Enable"}</Button>
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Modal open={open} title={editing ? `Edit ${editing.name}` : "Add crew"} onClose={() => setOpen(false)}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
          <Button loading={saving} onClick={save} disabled={!form.name.trim() || !form.employee_id.trim() || (!editing && form.password.length < 8)}>Save</Button></>}>
        {formError && <ErrorBox message={formError} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name"><Input value={form.name} onChange={set("name")} /></Field>
          <Field label="Role">
            <Select value={form.crew_role} onChange={set("crew_role")}>
              <option value="DRIVER">Driver</option>
              <option value="CONDUCTOR">Conductor</option>
            </Select>
          </Field>
          <Field label="Staff ID" hint="Used to sign in"><Input value={form.employee_id} onChange={set("employee_id")} placeholder="DRV-1024" /></Field>
          <Field label="Depot"><Input value={form.depot} onChange={set("depot")} placeholder="Basin Bridge" /></Field>
          <Field label="Phone"><Input value={form.phone} onChange={set("phone")} inputMode="tel" /></Field>
          <Field label="Email" hint="Optional. Used for password reset"><Input type="email" value={form.email} onChange={set("email")} /></Field>
          {form.crew_role === "DRIVER" && <Field label="Licence number"><Input value={form.license_number} onChange={set("license_number")} /></Field>}
          <Field label="Account">
            <Select value={form.status} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Disabled</option></Select>
          </Field>
          <Field label={editing ? "New password" : "Password"} hint={editing ? "Leave empty to keep the current one" : "At least 8 characters"}>
            <Input type="password" value={form.password} onChange={set("password")} autoComplete="new-password" />
          </Field>
        </div>
      </Modal>
    </>
  );
}
