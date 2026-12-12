"use client";
// Public shared-trip page: family members open <portal>/share/<token> without signing in.
// Data: GET /api/public/share/:token (no auth), polled every 15 s. Lives outside the (dashboard) group,
// and AuthProvider never redirects /share/* to the login page.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import { AdvancedMarker } from "@vis.gl/react-google-maps";
import { Clock3, Flag, Link2Off, MapPin, MapPinOff, MessageSquare, Navigation, RefreshCw, Route as RouteIcon, WifiOff } from "lucide-react";
import { ApiError } from "@/lib/api";
import { GOOGLE_MAPS_API_KEY } from "@/lib/config";
import { fetchPublicShare } from "@/services/busmate";
import { clock, etaMinutes, km, routeLabel, timeAgo } from "@/lib/format";
import type { LiveBusInfo, PublicShare } from "@/types";
import { Brand } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { CrowdChip } from "@/components/BusBadges";
import { BusMarker, FitBounds, MapView, Polyline, type LatLng } from "@/components/MapView";
import { Badge, Button, Card, Credit, LiveDot, Skeleton, cn } from "@/components/ui";

const POLL_MS = 15_000;
type LoadError = { kind: "expired" | "network" | "other"; message: string };

const isLive = (b: PublicShare["bus"] | undefined): b is LiveBusInfo => !!b && "id" in b;
const possessive = (name: string) => {
  const first = name.trim().split(/\s+/)[0] || "Shared";
  return /s$/i.test(first) ? `${first}' bus` : `${first}'s bus`;
};

export default function SharedTripPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<PublicShare | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const stopped = useRef(false);

  useEffect(() => {
    if (!token) return;
    stopped.current = false;
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const load = async () => {
      ctrl?.abort();
      ctrl = new AbortController();
      try {
        const d = await fetchPublicShare(token, ctrl.signal);
        setData(d);
        setError(null);
        setFetchedAt(Date.now());
        // Nothing more will change once the trip has ended.
        if (!d.active || !isLive(d.bus) || !d.bus.running) stopped.current = true;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && (err.status === 404 || err.status === 410 || err.status === 400)) {
          setError({ kind: "expired", message: err.message });
          stopped.current = true;
        } else if (err instanceof ApiError && err.status === 0) {
          setError({ kind: "network", message: err.message });
        } else {
          setError({ kind: "other", message: err instanceof Error ? err.message : "Could not load this trip." });
        }
      } finally {
        setLoading(false);
      }
      if (!stopped.current) timer = setTimeout(load, POLL_MS);
    };
    load();
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => { ctrl?.abort(); if (timer) clearTimeout(timer); clearInterval(tick); };
  }, [token]);

  const bus = isLive(data?.bus) ? data!.bus : null;
  const ended = !!data && (!data.active || !bus || !bus.running);

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg)]">
      <header className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
        <Brand size={30} />
        <ThemeToggle />
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-5">
        {loading && !data ? <LoadingView /> : error?.kind === "expired" || (!data && error) ? (
          <StateCard icon={error?.kind === "network" ? WifiOff : Link2Off}
            title={error?.kind === "expired" ? "This link has expired" : "Could not open this trip"}
            text={error?.kind === "expired"
              ? "Shared trip links work for 12 hours. Ask for a new link from the BusMate app."
              : error?.message ?? "Please try again in a moment."}
            action={error?.kind !== "expired" ? <Button variant="secondary" onClick={() => window.location.reload()}><RefreshCw className="h-4 w-4" /> Try again</Button> : undefined} />
        ) : data ? (
          <TripView data={data} bus={bus} ended={ended} now={now} fetchedAt={fetchedAt} offline={error?.kind === "network"} />
        ) : null}
      </main>

      <footer className="text-subtle flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3">
        <Credit />
        <span className="text-[11px]">BusMate · Government bus tracking</span>
      </footer>
    </div>
  );
}

function LoadingView() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

function StateCard({ icon: Icon, title, text, action }: { icon: typeof Link2Off; title: string; text: string; action?: ReactNode }) {
  return (
    <Card className="mx-auto mt-8 max-w-md p-6 text-center">
      <span className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-2xl bg-[var(--surface-3)] text-primary"><Icon className="h-5 w-5" /></span>
      <h1 className="text-base font-semibold">{title}</h1>
      <p className="text-muted mt-1 text-[13px]">{text}</p>
      {action && <div className="mt-4">{action}</div>}
    </Card>
  );
}

function TripView({ data, bus, ended, now, fetchedAt, offline }: {
  data: PublicShare; bus: LiveBusInfo | null; ended: boolean; now: number; fetchedAt: number | null; offline: boolean;
}) {
  const eta = bus?.eta ?? null;
  const destStop = eta?.stops.find((s) => s.stopId === data.destinationStopId) ?? null;
  const reached = !!destStop?.passed;
  const staleMin = eta?.staleSeconds ? Math.round(eta.staleSeconds / 60) : bus?.position?.at ? Math.round((now - new Date(bus.position.at).getTime()) / 60000) : null;
  const estimated = !!eta?.estimated || (staleMin != null && staleMin >= 3);
  const routeName = routeLabel(data.route?.number ?? bus?.routeNumber, data.route?.name ?? bus?.routeName);
  const ends = bus?.direction === "DOWN" ? [...(data.route?.stops ?? [])].sort((a, b) => b.order - a.order) : [...(data.route?.stops ?? [])].sort((a, b) => a.order - b.order);

  return (
    <div className="space-y-4">
      <div className="anim-fade-up">
        <p className="text-muted text-xs font-semibold uppercase tracking-[0.14em]">{possessive(data.passengerName)}</p>
        <h1 className="mt-0.5 text-[22px] font-bold leading-tight tracking-tight">{data.bus.busNumber}</h1>
        <div className="text-muted mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
          <span className="inline-flex items-center gap-1"><RouteIcon className="h-3.5 w-3.5" />{routeName}</span>
          {ends.length >= 2 && <span>{ends[0].name} → {ends[ends.length - 1].name}</span>}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ended ? <Badge tone="slate">Trip ended</Badge> : <Badge tone="green" dot pulse>On the way</Badge>}
          {!ended && bus?.crowd && <CrowdChip level={bus.crowd.level} onboard={bus.crowd.onboard} percent={bus.crowd.percent} seats={bus.crowd.seats} />}
          {!ended && estimated && <Badge tone="amber">Estimated{staleMin ? ` · last update ${staleMin} min ago` : ""}</Badge>}
          {bus?.isSimulation && <Badge tone="violet">DEMO</Badge>}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="order-2 lg:order-1">
          <ShareMap data={data} bus={ended ? null : bus} estimated={estimated} />
        </div>

        <div className="order-1 space-y-3 lg:order-2">
          {/* ETA to the destination stop */}
          <Card className="p-4">
            <div className="text-muted flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"><Flag className="h-3.5 w-3.5" /> {data.destinationStop ?? "Destination"}</div>
            {ended ? (
              <p className="mt-1 text-[15px] font-semibold">{reached ? "Reached" : "Trip ended"}</p>
            ) : reached ? (
              <p className="mt-1 text-[15px] font-semibold text-emerald-600 dark:text-emerald-400">Reached the stop</p>
            ) : destStop?.expectedAt ? (
              <>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="num text-[28px] font-bold leading-none">{etaMinutes(destStop.etaSeconds)}</span>
                  <span className="text-muted text-[13px]">· around {clock(destStop.expectedAt)}</span>
                </div>
                <p className="text-muted mt-1 text-xs">{km(destStop.remainingMeters)} to go{estimated ? " · estimated (bus in low network area)" : ""}</p>
              </>
            ) : (
              <p className="text-muted mt-1 text-[13px]">Waiting for the bus position…</p>
            )}
            {data.boardingStop && <p className="text-muted mt-3 flex items-center gap-1.5 border-t border-[var(--border)] pt-2 text-xs"><MapPin className="h-3.5 w-3.5" /> Boarded at {data.boardingStop}</p>}
          </Card>

          {!ended && eta?.nextStop && !reached && (
            <Card className="flex items-center gap-3 px-4 py-3 text-[13px]">
              <Navigation className="text-muted h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1"><span className="text-muted">Next stop </span><span className="font-semibold">{eta.nextStop.stopName}</span></span>
              <span className="num text-muted shrink-0 text-xs">{etaMinutes(eta.nextStop.etaSeconds)}</span>
            </Card>
          )}

          {!ended && bus?.message && (
            <div className={cn("flex items-start gap-2.5 rounded-xl border p-3 text-[13px]", bus.message.kind === "BREAKDOWN"
              ? "border-red-200 bg-red-50 text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
              : "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-100")}>
              <MessageSquare className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{bus.message.text}<span className="opacity-70"> · {timeAgo(bus.message.at, now)}</span></span>
            </div>
          )}

          {ended && (
            <Card className="px-4 py-3 text-[13px]">
              <p className="font-semibold">This trip has ended</p>
              <p className="text-muted mt-0.5 text-xs">Live tracking stops when the trip is over.</p>
            </Card>
          )}

          <p className="text-subtle flex items-center gap-1.5 px-1 text-[11px]">
            {!ended && <LiveDot tone={offline ? "amber" : "green"} pulse={!offline} />}
            <Clock3 className="h-3 w-3" />
            {offline ? "Connection lost, retrying…" : fetchedAt ? `Updated ${timeAgo(new Date(fetchedAt).toISOString(), now)}` : ""}
            {" · "}Link valid until {clock(data.expiresAt)}
          </p>
        </div>
      </div>
    </div>
  );
}

function ShareMap({ data, bus, estimated }: { data: PublicShare; bus: LiveBusInfo | null; estimated: boolean }) {
  const stops = useMemo(() => [...(data.route?.stops ?? [])].sort((a, b) => a.order - b.order), [data.route]);
  const line = useMemo<LatLng[]>(() => {
    const p = data.route?.path;
    if (p && p.length >= 2) return p.map(([lat, lng]) => ({ lat, lng }));
    return stops.map((s) => ({ lat: s.latitude, lng: s.longitude }));
  }, [data.route, stops]);
  const busPos: LatLng | null = bus?.position ? { lat: bus.position.latitude, lng: bus.position.longitude } : null;
  const dest = stops.find((s) => s.id === data.destinationStopId) ?? null;
  // Fit once to the bus and the destination (or the whole route), not on every update.
  const fitKey = `${busPos ? "b" : ""}${dest?.id ?? ""}`;
  const fitPoints = useMemo<LatLng[]>(() => {
    const pts: LatLng[] = [];
    if (busPos) pts.push(busPos);
    if (dest) pts.push({ lat: dest.latitude, lng: dest.longitude });
    return pts.length >= 2 ? pts : line;
  }, [fitKey, line]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!GOOGLE_MAPS_API_KEY) {
    return (
      <Card className="grid h-[300px] place-items-center p-6 text-center sm:h-[440px]">
        <div>
          <MapPinOff className="text-muted mx-auto mb-2 h-5 w-5" />
          <p className="text-sm font-semibold">Map not available</p>
          <p className="text-muted mt-1 text-[13px]">The arrival time and stops are still shown here.</p>
        </div>
      </Card>
    );
  }
  return (
    <Card className="h-[320px] overflow-hidden p-0 sm:h-[460px]">
      <MapView className="h-full rounded-none" zoom={12}>
        <FitBounds points={fitPoints} padding={70} />
        <Polyline path={line} color="#F5B301" weight={5} />
        {stops.map((s) => {
          const isDest = s.id === data.destinationStopId;
          return (
            <AdvancedMarker key={s.id} position={{ lat: s.latitude, lng: s.longitude }} title={s.name} zIndex={isDest ? 20 : 1}>
              {isDest ? (
                <div className="flex flex-col items-center">
                  <div className="whitespace-nowrap rounded-md bg-amber-brand px-2 py-0.5 text-[11px] font-bold text-ink-950 shadow">{s.name}</div>
                  <div className="mt-0.5 h-4 w-4 rounded-full border-[3px] border-white bg-amber-brand shadow" />
                </div>
              ) : (
                <div className="h-2.5 w-2.5 rounded-full border-2 border-white bg-ink-700 shadow" />
              )}
            </AdvancedMarker>
          );
        })}
        {busPos && bus && (
          <BusMarker position={busPos} label={bus.busNumber} heading={bus.position?.heading ?? null}
            freshness={estimated ? "DELAYED" : "LIVE"} speedKmh={bus.position?.speedKmh != null ? Math.round(bus.position.speedKmh) : null} selected />
        )}
      </MapView>
    </Card>
  );
}
