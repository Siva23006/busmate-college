"use client";
// Extra live facts for one running bus: crew on duty (drivers + conductors on the trip) and the
// passenger-view snapshot (crowd, estimated ETA) used until socket updates arrive.
import { useEffect, useState } from "react";
import { Phone } from "lucide-react";
import type { LiveBus } from "@/hooks/useLiveBuses";
import { busApi, crewApi } from "@/services/busmate";
import type { Crowd, Driver, LiveBusInfo } from "@/types";
import { CrewRoleBadge } from "./BusBadges";

export function useBusLiveInfo(bus: LiveBus | null) {
  const busId = bus?.id ?? null;
  const tripId = bus?.active_trip_id ?? null;
  const crewVersion = bus?.crewVersion ?? 0;
  const [info, setInfo] = useState<{ tripId: number; bus: LiveBusInfo } | null>(null);
  const [crew, setCrew] = useState<{ tripId: number; list: Driver[] } | null>(null);

  useEffect(() => {
    if (!busId || !tripId) return;
    let cancelled = false;
    const load = () => {
      busApi.live(busId).then((r) => { if (!cancelled) setInfo({ tripId, bus: r.bus }); }).catch(() => { /* optional */ });
    };
    load();
    const t = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(t); };
  }, [busId, tripId]);

  useEffect(() => {
    if (!tripId) return;
    let cancelled = false;
    crewApi.list()
      .then((r) => { if (!cancelled) setCrew({ tripId, list: r.drivers.filter((d) => d.active_trip_id === tripId) }); })
      .catch(() => { /* optional */ });
    return () => { cancelled = true; };
  }, [tripId, crewVersion]);

  const snap = info && info.tripId === tripId ? info.bus : null;
  const crowd: Crowd | null = bus?.crowd ?? (snap?.crowd ? { ...snap.crowd } : null);
  return {
    crowd,
    seats: crowd?.seats ?? snap?.crowd?.seats ?? bus?.seats ?? null,
    estimated: !!snap?.eta?.estimated && !bus?.live,
    crew: crew && crew.tripId === tripId ? crew.list : null,
  };
}

/** "Murugan (Driver) · 90000 00001" lines. */
export function CrewList({ crew, fallback }: { crew: Driver[] | null; fallback?: string | null }) {
  if (!crew) return <span className="text-muted">{fallback ?? "-"}</span>;
  if (!crew.length) return <span className="text-muted">{fallback ?? "No crew on duty"}</span>;
  return (
    <span className="flex flex-col items-end gap-1">
      {crew.map((c) => (
        <span key={c.id} className="flex items-center gap-1.5">
          <span className="truncate">{c.name}</span>
          <CrewRoleBadge role={c.crew_role} />
          {c.phone && (
            <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} className="text-primary-text" title={c.phone} aria-label={`Call ${c.name}`}>
              <Phone className="h-3 w-3" />
            </a>
          )}
        </span>
      ))}
    </span>
  );
}
