"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAsync } from "@/hooks/useAsync";
import { api, errorMessage } from "@/lib/api";
import { opsApi, routeApi } from "@/services/busmate";
import type { OpsSettings } from "@/types";
import { Switch } from "@/components/ops";
import { API_URL, GOOGLE_MAPS_API_KEY } from "@/lib/config";
import { useAuth } from "@/components/AuthProvider";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ChangePasswordForm } from "@/components/PasswordForms";
import { Badge, Button, Card, Credit, ErrorBox, Input, PageHeader, Skeleton, cn } from "@/components/ui";

export default function SettingsPage() {
  const { user, logout } = useAuth();
  const health = useAsync(() => api<{ status: string; database: string }>("/health"));
  return (
    <>
      <PageHeader title="Settings" subtitle="Routes and timings, depot alert rules, server connection, your account and theme." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card delay={0} className="space-y-3 p-5 text-[13px]">
          <h3 className="text-[15px] font-semibold">Connection</h3>
          <div className="flex justify-between"><span className="text-muted">Backend URL</span><code className="rounded bg-[var(--surface-3)] px-1.5 py-0.5 text-xs">{API_URL}</code></div>
          <div className="flex justify-between"><span className="text-muted">Backend</span>
            {health.loading ? <Badge>checking</Badge> : health.data ? <Badge tone="green" dot>Online</Badge> : <Badge tone="red" dot>Unreachable</Badge>}</div>
          <div className="flex justify-between"><span className="text-muted">Database</span>
            <Badge tone={health.data?.database === "ok" ? "green" : "red"} dot>{health.data?.database ?? "unknown"}</Badge></div>
          <div className="flex justify-between"><span className="text-muted">Google Maps key</span>
            <Badge tone={GOOGLE_MAPS_API_KEY ? "green" : "amber"}>{GOOGLE_MAPS_API_KEY ? "Configured" : "Missing"}</Badge></div>
          <Button variant="secondary" onClick={health.reload}>Re-check</Button>
        </Card>
        <Card delay={1} className="space-y-3 p-5 text-[13px]">
          <h3 className="text-[15px] font-semibold">Account</h3>
          <div className="flex justify-between"><span className="text-muted">Name</span><span>{user?.name}</span></div>
          <div className="flex justify-between"><span className="text-muted">Email</span><span>{user?.email}</span></div>
          <div className="flex items-center justify-between"><span className="text-muted">Theme</span><ThemeToggle /></div>
          <div className="flex flex-wrap gap-2">
            <Link href="/profile" className="inline-flex items-center rounded-lg border border-[var(--border)] px-3.5 py-2 text-[13px] font-semibold transition hover:bg-[var(--surface-2)]">Edit my profile</Link>
            <Button variant="danger" onClick={logout}>Logout</Button>
          </div>
        </Card>
        <NetworkCard />
        <TransportRulesCard />
        <Card delay={2} className="space-y-3 p-5 text-[13px]">
          <h3 className="text-[15px] font-semibold">Change password</h3>
          <p className="text-muted">Forgot it? Log out and use "Forgot password?" on the sign-in page.</p>
          <ChangePasswordForm />
        </Card>
        <Card delay={3} className="p-5 text-[13px]">
          <h3 className="mb-2 text-[15px] font-semibold">About</h3>
          <p className="text-muted">BusMate tracks government buses live for the depot, crew and passengers. Arrival times are estimates, not guarantees. Data labelled DEMO / SIMULATION is never mixed with real tracking.</p>
          <Credit className="text-subtle mt-3" />
        </Card>
      </div>
    </>
  );
}

type RuleForm = { lateAlertMinutes: string; longStopMinutes: string; offRouteAlertKm: string; offRouteAlertBothWays: boolean; notStartedAlerts: boolean };
const toForm = (o: OpsSettings): RuleForm => ({
  lateAlertMinutes: String(o.lateAlertMinutes), longStopMinutes: String(o.longStopMinutes),
  offRouteAlertKm: String(o.offRouteAlertKm), offRouteAlertBothWays: o.offRouteAlertBothWays, notStartedAlerts: !!o.notStartedAlerts,
});

/** Thresholds for the depot alerts (GET/PUT /ops/settings). */
function TransportRulesCard() {
  const settings = useAsync(() => opsApi.settings(), []);
  const [form, setForm] = useState<RuleForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { if (settings.data) setForm(toForm(settings.data)); }, [settings.data]);

  const set = (k: "lateAlertMinutes" | "longStopMinutes" | "offRouteAlertKm") => (e: { target: { value: string } }) => {
    setForm((f) => (f ? { ...f, [k]: e.target.value } : f));
    setSaved(false);
  };

  async function save() {
    if (!form) return;
    const late = Number(form.lateAlertMinutes), stop = Number(form.longStopMinutes), offKm = Number(form.offRouteAlertKm);
    if (!Number.isInteger(late) || late < 3 || late > 60) { setError("Late alert: a whole number of minutes from 3 to 60."); return; }
    if (!Number.isInteger(stop) || stop < 3 || stop > 60) { setError("Long stop alert: a whole number of minutes from 3 to 60."); return; }
    if (!Number.isFinite(offKm) || offKm < 0.5 || offKm > 20) { setError("Off-route alert: a distance from 0.5 to 20 km."); return; }
    setBusy(true); setError(null); setSaved(false);
    try {
      const next = await opsApi.saveSettings({ lateAlertMinutes: late, longStopMinutes: stop, offRouteAlertKm: offKm, offRouteAlertBothWays: form.offRouteAlertBothWays, notStartedAlerts: form.notStartedAlerts });
      settings.setData(next);
      setForm(toForm(next));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const row = "flex items-center justify-between gap-4";
  return (
    <Card delay={2} className="space-y-3 p-5 text-[13px] lg:row-span-2">
      <div>
        <h3 className="text-[15px] font-semibold">Depot rules</h3>
        <p className="text-muted mt-0.5 text-xs">When admins and depot staff get an alert. Every event is still saved in Trip logs.</p>
      </div>
      {settings.error && <ErrorBox message={settings.error} onRetry={settings.reload} />}
      {!form ? (settings.loading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}</div> : null) : (
        <div className="divide-y divide-[var(--border)]">
          <div className={cn(row, "pb-3")}>
            <div>
              <div className="font-medium">Late alert after</div>
              <div className="text-muted text-xs">When a bus is this far behind the timetable at a stop.</div>
            </div>
            <span className="flex shrink-0 items-center gap-1.5"><Input className="h-8 w-20" type="number" min={3} max={60} value={form.lateAlertMinutes} onChange={set("lateAlertMinutes")} /> <span className="text-muted text-xs">min</span></span>
          </div>
          <div className={cn(row, "py-3")}>
            <div>
              <div className="font-medium">Long stop alert after</div>
              <div className="text-muted text-xs">When a bus on a trip has not moved for this long.</div>
            </div>
            <span className="flex shrink-0 items-center gap-1.5"><Input className="h-8 w-20" type="number" min={3} max={60} value={form.longStopMinutes} onChange={set("longStopMinutes")} /> <span className="text-muted text-xs">min</span></span>
          </div>
          <div className={cn(row, "py-3")}>
            <div>
              <div className="font-medium">Off-route alert at</div>
              <div className="text-muted text-xs">When a bus goes this far away from its route. Smaller detours are only logged.</div>
            </div>
            <span className="flex shrink-0 items-center gap-1.5"><Input className="h-8 w-20" type="number" min={0.5} max={20} step={0.5} value={form.offRouteAlertKm} onChange={set("offRouteAlertKm")} /> <span className="text-muted text-xs">km</span></span>
          </div>
          <div className={cn(row, "pt-3")}>
            <div>
              <div className="font-medium">Alert for both directions</div>
              <div className="text-muted text-xs">On: off-route alerts for UP and DOWN trips. Off: only UP trips alert; DOWN route changes are still logged.</div>
            </div>
            <Switch label="Alert for both directions" checked={form.offRouteAlertBothWays}
              onChange={(v) => { setForm((f) => (f ? { ...f, offRouteAlertBothWays: v } : f)); setSaved(false); }} />
          </div>
          <div className={cn(row, "pt-3")}>
            <div>
              <div className="font-medium">Alert when a timetabled bus has not started</div>
              <div className="text-muted text-xs">Turn on once the crew of every timetabled bus use the crew app; otherwise it alerts for every departure. The Today page always shows which departures have not started.</div>
            </div>
            <Switch label="Not-started alerts" checked={form.notStartedAlerts}
              onChange={(v) => { setForm((f) => (f ? { ...f, notStartedAlerts: v } : f)); setSaved(false); }} />
          </div>
        </div>
      )}
      {error && <ErrorBox message={error} />}
      <div className="flex items-center gap-3">
        <Button loading={busy} disabled={!form} onClick={save}>Save rules</Button>
        {saved && <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">Saved</span>}
      </div>
      <p className="text-muted border-t border-[var(--border)] pt-3 text-xs">
        Speed limits (default and per bus) are set on the <Link href="/alerts" className="font-semibold text-primary-text hover:underline">Alerts</Link> page under “Speed limits”.
      </p>
    </Card>
  );
}

/** Routes and timetables at a glance, with links to add a route or edit its stops and timings. */
function NetworkCard() {
  const routes = useAsync(() => routeApi.list(), []);
  const list = (routes.data?.routes ?? []).filter((r) => r.active);
  const town = list.filter((r) => r.route_type === "TOWN");
  const long = list.filter((r) => r.route_type !== "TOWN");
  const Row = ({ r }: { r: (typeof list)[number] }) => (
    <Link href={`/routes/${r.id}`} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition hover:bg-[var(--surface-2)]">
      <span className="min-w-[44px] rounded-md bg-amber-400 px-1.5 py-0.5 text-center text-xs font-extrabold text-slate-900">{r.route_number ?? "-"}</span>
      <span className="min-w-0 flex-1 truncate">{r.route_name}</span>
      <span className="text-muted text-xs">{r.stop_count ?? r.stops?.length ?? 0} stops</span>
    </Link>
  );
  return (
    <Card delay={1} className="space-y-3 p-5 text-[13px] lg:row-span-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[15px] font-semibold">Routes and timings</h3>
        <Link href="/routes" className="inline-flex items-center rounded-lg bg-primary px-3 py-1.5 text-[12.5px] font-semibold text-white transition hover:opacity-90">Add / edit routes</Link>
      </div>
      <p className="text-muted">Open a route to change its stops (with minutes from the start), its timetable (UP and DOWN departure times) and the bus for each departure.</p>
      {routes.loading ? <Skeleton className="h-40" /> : routes.error ? <ErrorBox message={routes.error} /> : (
        <div className="space-y-3">
          <div>
            <div className="text-subtle mb-1 text-[11px] font-bold uppercase tracking-wider">Long distance ({long.length})</div>
            {long.length ? long.map((r) => <Row key={r.id} r={r} />) : <p className="text-muted px-2">None yet.</p>}
          </div>
          <div>
            <div className="text-subtle mb-1 text-[11px] font-bold uppercase tracking-wider">City / town ({town.length})</div>
            {town.length ? town.map((r) => <Row key={r.id} r={r} />) : <p className="text-muted px-2">None yet.</p>}
          </div>
        </div>
      )}
    </Card>
  );
}
