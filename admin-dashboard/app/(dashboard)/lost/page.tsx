"use client";
// Lost & Found: items passengers reported lost on a bus. Updating the status (with a note) notifies the passenger.
// New reports arrive live over Socket.IO ('lost:new').
import { useMemo, useState } from "react";
import { Bus, CalendarDays, Mail, PackageSearch, Pencil, Phone, Route as RouteIcon } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { useSocketEvents } from "@/hooks/useSocketEvents";
import { lostApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { dateTime, routeLabel, timeAgo } from "@/lib/format";
import type { LostItem, LostStatus } from "@/types";
import { Badge, Button, Card, EmptyState, ErrorBox, Field, Modal, PageHeader, Segmented, Select, TableSkeleton, cn, type Tone } from "@/components/ui";

const STATUS: Record<LostStatus, { label: string; tone: Tone }> = {
  OPEN: { label: "Open", tone: "amber" },
  FOUND: { label: "Found", tone: "blue" },
  RETURNED: { label: "Returned", tone: "green" },
  CLOSED: { label: "Closed", tone: "slate" },
};
const ORDER: LostStatus[] = ["OPEN", "FOUND", "RETURNED", "CLOSED"];
type Filter = "ALL" | LostStatus;
const textareaCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] leading-5 text-[var(--text)] outline-none transition placeholder:text-[var(--subtle)] hover:border-[var(--border-strong)] focus:border-primary focus:ring-2 focus:ring-primary/20";

export default function LostFoundPage() {
  const items = useAsync(() => lostApi.list().then((r) => r.items));
  const [filter, setFilter] = useState<Filter>("OPEN");
  const [editing, setEditing] = useState<LostItem | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());

  useSocketEvents({
    "lost:new": (row: LostItem) => {
      if (!row?.id) return;
      // The event carries the plain row; add it now, then reload for passenger and route names.
      items.setData((cur) => (cur && !cur.some((x) => x.id === row.id) ? [row, ...cur] : cur));
      setFresh((s) => new Set(s).add(row.id));
      items.reload();
    },
  });

  const all = useMemo(() => [...(items.data ?? [])].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()), [items.data]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { ALL: all.length, OPEN: 0, FOUND: 0, RETURNED: 0, CLOSED: 0 };
    all.forEach((i) => { c[i.status] = (c[i.status] ?? 0) + 1; });
    return c;
  }, [all]);
  const shown = filter === "ALL" ? all : all.filter((i) => i.status === filter);

  return (
    <>
      <PageHeader title="Lost & Found" subtitle="Items passengers lost on a bus. Update the status when an item is found or returned — the passenger is notified." />

      <div className="-mx-4 mb-4 overflow-x-auto px-4 lg:mx-0 lg:px-0">
        <Segmented<Filter> value={filter} onChange={setFilter} size="sm" options={[
          ...ORDER.map((s) => ({ value: s as Filter, label: STATUS[s].label, count: items.data ? counts[s] : undefined })),
          { value: "ALL", label: "All", count: items.data ? counts.ALL : undefined },
        ]} />
      </div>

      {items.error && <div className="mb-4"><ErrorBox message={items.error} onRetry={items.reload} /></div>}

      {items.loading && !items.data ? <Card><TableSkeleton /></Card> : !shown.length ? (
        <Card>
          <EmptyState icon={PackageSearch} title={filter === "ALL" ? "No lost items reported" : `No ${STATUS[filter as LostStatus].label.toLowerCase()} items`}
            text={filter === "OPEN" ? "New reports from passengers appear here instantly." : "Pick another tab to see other items."} />
        </Card>
      ) : (
        <Card className="divide-y divide-[var(--border)] p-0">
          {shown.map((i) => <LostRow key={i.id} item={i} isNew={fresh.has(i.id)} onEdit={() => setEditing(i)} />)}
        </Card>
      )}

      {editing && (
        <UpdateModal item={editing} onClose={() => setEditing(null)}
          onSaved={(saved) => {
            items.setData((cur) => cur?.map((x) => (x.id === saved.id ? { ...x, ...saved } : x)) ?? cur);
            setEditing(null);
          }} />
      )}
    </>
  );
}

function LostRow({ item: i, isNew, onEdit }: { item: LostItem; isNew: boolean; onEdit: () => void }) {
  const st = STATUS[i.status] ?? STATUS.OPEN;
  const phone = i.contact_phone || i.passenger_phone;
  return (
    <div className={cn("flex flex-col gap-3 px-4 py-3.5 first:rounded-t-2xl last:rounded-b-2xl sm:flex-row sm:items-start", isNew && "anim-fade-in bg-amber-50/60 dark:bg-amber-400/5")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold">{i.item}</span>
          <Badge tone={st.tone} dot={i.status === "OPEN"}>{st.label}</Badge>
          {isNew && <Badge tone="amber">New</Badge>}
        </div>
        {i.description && <p className="text-muted mt-0.5 text-[13px]">{i.description}</p>}
        <div className="text-muted mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-1"><Bus className="h-3.5 w-3.5" />{i.bus_number ?? "Bus not given"}</span>
          {(i.route_number || i.route_name) && <span className="inline-flex items-center gap-1"><RouteIcon className="h-3.5 w-3.5" />{routeLabel(i.route_number, i.route_name)}</span>}
          {i.travel_date && <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" />Travelled {new Date(`${i.travel_date}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short" })}</span>}
        </div>
        {i.admin_note && <p className="mt-1.5 rounded-lg bg-[var(--surface-2)] px-2.5 py-1.5 text-xs"><span className="font-semibold">Note: </span>{i.admin_note}</p>}
      </div>
      <div className="shrink-0 text-[13px] sm:w-56">
        <div className="font-semibold">{i.passenger_name ?? "Passenger"}</div>
        {phone && <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="text-muted flex items-center gap-1 text-xs hover:text-primary-text"><Phone className="h-3 w-3" />{phone}</a>}
        {i.passenger_email && <a href={`mailto:${i.passenger_email}`} className="text-muted flex items-center gap-1 truncate text-xs hover:text-primary-text"><Mail className="h-3 w-3" />{i.passenger_email}</a>}
      </div>
      <div className="flex shrink-0 items-center gap-3 sm:flex-col sm:items-end sm:gap-1.5">
        <span className="text-subtle text-[11px]" title={dateTime(i.created_at)}>Reported {timeAgo(i.created_at)}</span>
        <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /> Update</Button>
      </div>
    </div>
  );
}

function UpdateModal({ item, onClose, onSaved }: { item: LostItem; onClose: () => void; onSaved: (i: LostItem) => void }) {
  const [status, setStatus] = useState<LostStatus>(item.status);
  const [note, setNote] = useState(item.admin_note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = status !== item.status || note.trim() !== (item.admin_note ?? "").trim();

  async function save() {
    setBusy(true); setError(null);
    try {
      const { item: saved } = await lostApi.update(item.id, { status, adminNote: note.trim() || null });
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={`Update · ${item.item}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!changed} onClick={save}>Save and notify</Button></>}>
      {error && <ErrorBox message={error} />}
      <Field label="Status">
        <Select value={status} onChange={(e: { target: { value: string } }) => setStatus(e.target.value as LostStatus)}>
          {ORDER.map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </Select>
      </Field>
      <Field label="Note to the passenger" hint="For example where to collect the item and when.">
        <textarea className={textareaCls} rows={3} maxLength={1000} value={note} onChange={(e: { target: { value: string } }) => setNote(e.target.value)}
          placeholder="Found at the depot. Collect from the office, 9 AM – 5 PM." />
      </Field>
      <p className="text-muted text-xs">{item.passenger_name ?? "The passenger"} gets a notification in the app.</p>
    </Modal>
  );
}
