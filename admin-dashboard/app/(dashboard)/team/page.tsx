"use client";
// Team: admin and transport-team accounts for this portal (admins only). Data: /team.
import { useState } from "react";
import { Pencil, ShieldCheck, UserPlus, Users } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { teamApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { roleLabel, useAuth, useRole } from "@/components/AuthProvider";
import type { TeamMember } from "@/types";
import { AdminOnlyCard, Switch } from "@/components/ops";
import { Badge, Button, Card, EmptyState, ErrorBox, Field, Input, Modal, PageHeader, Select, Table, TableSkeleton, Td } from "@/components/ui";

type TeamRole = TeamMember["role"];
const TRANSPORT_HINT = "Transport team: can follow buses, see alerts, Today, Trip logs and reports. Cannot change buses, routes, stops or people.";
const ADMIN_HINT = "Admin: full access, including buses, routes, people, settings and this team page.";

export default function TeamPage() {
  const { isAdmin } = useRole();
  const { user } = useAuth();
  const team = useAsync(() => (isAdmin ? teamApi.list().then((r) => r.team) : Promise.resolve([] as TeamMember[])), [isAdmin]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TeamMember | null>(null);

  if (!isAdmin) return <AdminOnlyCard />;

  const list = [...(team.data ?? [])].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.role.localeCompare(b.role) || a.name.localeCompare(b.name));
  return (
    <>
      <PageHeader title="Team" subtitle="Who can sign in to this portal. Admins manage everything; the transport team follows buses, alerts, trip logs and reports."
        actions={<Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add member</Button>} />

      {team.error && <div className="mb-4"><ErrorBox message={team.error} onRetry={team.reload} /></div>}

      <Card>
        {team.loading && !team.data ? <TableSkeleton /> : !list.length ? (
          <EmptyState icon={Users} title="No team members yet" text="Add an admin or a transport-team account." action={<Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add member</Button>} />
        ) : (
          <Table head={["Name", "Email", "Phone", "Role", "Status", "Added", ""]}>
            {list.map((m) => (
              <tr key={m.id} className="hover:bg-[var(--surface-2)]">
                <Td className="font-semibold">{m.name}{user?.id === m.id && <span className="text-muted ml-1.5 text-xs font-normal">(you)</span>}</Td>
                <Td className="text-muted">{m.email ?? "-"}</Td>
                <Td className="text-muted">{m.phone ?? "-"}</Td>
                <Td><Badge tone={m.role === "ADMIN" ? "blue" : "violet"}>{m.role === "ADMIN" && <ShieldCheck className="h-3 w-3" />}{roleLabel(m.role)}</Badge></Td>
                <Td>{m.is_active ? <Badge tone="green" dot>Active</Badge> : <Badge tone="slate" dot>Disabled</Badge>}</Td>
                <Td className="text-muted text-xs">{dateTime(m.created_at)}</Td>
                <Td className="text-right">
                  <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setEditing(m)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {adding && <AddMemberModal onClose={() => setAdding(false)} onSaved={() => { setAdding(false); team.reload(); }} />}
      {editing && <EditMemberModal member={editing} isSelf={user?.id === editing.id} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); team.reload(); }} />}
    </>
  );
}

function RoleSelect({ value, onChange, disabled }: { value: TeamRole; onChange: (r: TeamRole) => void; disabled?: boolean }) {
  return (
    <Field label="Role" hint={value === "TRANSPORT" ? TRANSPORT_HINT : ADMIN_HINT}>
      <Select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value === "ADMIN" ? "ADMIN" : "TRANSPORT")}>
        <option value="TRANSPORT">Transport team</option>
        <option value="ADMIN">Admin</option>
      </Select>
    </Field>
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function AddMemberModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: "", email: "", phone: "", password: "", role: "TRANSPORT" as TeamRole });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: "name" | "email" | "phone" | "password") => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function save() {
    const name = f.name.trim(), email = f.email.trim(), phone = f.phone.trim();
    if (!name) { setError("Enter a name."); return; }
    if (!EMAIL_RE.test(email)) { setError("Enter a valid email address. It is used to sign in."); return; }
    if (f.password.length < 8) { setError("Password must be at least 8 characters."); return; }
    setBusy(true); setError(null);
    try {
      await teamApi.create({ name, email, phone: phone || null, password: f.password, role: f.role });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title="Add member" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Add member</Button></>}>
      {error && <ErrorBox message={error} />}
      <Field label="Name"><Input value={f.name} onChange={set("name")} autoFocus /></Field>
      <Field label="Email" hint="Used to sign in."><Input type="email" value={f.email} onChange={set("email")} autoComplete="off" /></Field>
      <Field label="Phone (optional)"><Input type="tel" value={f.phone} onChange={set("phone")} /></Field>
      <Field label="Password" hint="At least 8 characters. Share it with the person; they can change it in My profile.">
        <Input type="password" value={f.password} onChange={set("password")} autoComplete="new-password" />
      </Field>
      <RoleSelect value={f.role} onChange={(role) => setF((x) => ({ ...x, role }))} />
    </Modal>
  );
}

function EditMemberModal({ member, isSelf, onClose, onSaved }: { member: TeamMember; isSelf: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: member.name, phone: member.phone ?? "", role: member.role, active: member.is_active, password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const name = f.name.trim();
    if (!name) { setError("Name cannot be empty."); return; }
    if (f.password && f.password.length < 8) { setError("New password must be at least 8 characters, or leave it empty."); return; }
    const body: { name?: string; phone?: string | null; password?: string; is_active?: boolean; role?: TeamRole } = {};
    if (name !== member.name) body.name = name;
    const phone = f.phone.trim() || null;
    if (phone !== (member.phone ?? null)) body.phone = phone;
    if (f.role !== member.role) body.role = f.role;
    if (f.active !== member.is_active) body.is_active = f.active;
    if (f.password) body.password = f.password;
    if (!Object.keys(body).length) { onClose(); return; }
    setBusy(true); setError(null);
    try {
      await teamApi.update(member.id, body);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={`Edit ${member.name}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      {error && <ErrorBox message={error} />}
      <Field label="Email"><Input value={member.email ?? ""} disabled /></Field>
      <Field label="Name"><Input value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} /></Field>
      <Field label="Phone"><Input type="tel" value={f.phone} onChange={(e) => setF((x) => ({ ...x, phone: e.target.value }))} /></Field>
      <RoleSelect value={f.role} disabled={isSelf} onChange={(role) => setF((x) => ({ ...x, role }))} />
      <div className="flex items-center justify-between gap-4 text-[13px]">
        <div>
          <div className="font-medium">Active</div>
          <div className="text-muted text-xs">{isSelf ? "You cannot disable or demote your own account." : "A disabled member cannot sign in."}</div>
        </div>
        <Switch label="Active" checked={f.active} disabled={isSelf} onChange={(v) => setF((x) => ({ ...x, active: v }))} />
      </div>
      <Field label="New password (optional)" hint="Leave empty to keep the current password. At least 8 characters.">
        <Input type="password" value={f.password} onChange={(e) => setF((x) => ({ ...x, password: e.target.value }))} autoComplete="new-password" />
      </Field>
    </Modal>
  );
}
