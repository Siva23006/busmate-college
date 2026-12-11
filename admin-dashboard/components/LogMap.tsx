"use client";
// Map for one trip-log entry: the planned route in blue with its stops, the road actually taken
// (route change) in red with start/end pins, or a single pin for other entries.
import { useMemo } from "react";
import { AdvancedMarker } from "@vis.gl/react-google-maps";
import type { OpsEventDetail, Stop } from "@/types";
import { FitBounds, MapView, Polyline, StopMarker, type LatLng } from "./MapView";

function Pin({ position, label, color }: { position: LatLng; label: string; color: string }) {
  return (
    <AdvancedMarker position={position} zIndex={80} title={label}>
      <div className="flex flex-col items-center">
        <div className="whitespace-nowrap rounded-md px-2 py-0.5 text-[10px] font-bold text-white shadow" style={{ background: color }}>{label}</div>
        <div className="mt-0.5 h-3.5 w-3.5 rounded-full border-2 border-white shadow" style={{ background: color }} />
      </div>
    </AdvancedMarker>
  );
}

export function LogMap({ detail, className }: { detail: OpsEventDetail; className?: string }) {
  const { event, route } = detail;

  const stops: Stop[] = useMemo(() => [...(route?.stops ?? [])].sort((a, b) => a.order - b.order).map((s) => ({
    id: s.id, route_id: route?.id ?? 0, stop_name: s.name, latitude: s.latitude, longitude: s.longitude,
    stop_order: s.order, geofence_radius: 0, estimated_time: null, minutes_from_start: null,
  })), [route]);

  const planned: LatLng[] = useMemo(() => {
    if (route?.path && route.path.length >= 2) return route.path.map(([lat, lng]) => ({ lat, lng }));
    return stops.map((s) => ({ lat: s.latitude, lng: s.longitude }));
  }, [route, stops]);

  const taken: LatLng[] = useMemo(() => {
    const p = event.type === "ROUTE_CHANGE" ? event.details?.path : null;
    return Array.isArray(p) ? p.filter((x) => Array.isArray(x) && x.length >= 2).map(([lat, lng]) => ({ lat, lng })) : [];
  }, [event]);

  const start: LatLng | null = event.latitude != null && event.longitude != null ? { lat: event.latitude, lng: event.longitude }
    : taken[0] ?? null;
  const end: LatLng | null = event.end_latitude != null && event.end_longitude != null ? { lat: event.end_latitude, lng: event.end_longitude }
    : taken.length > 1 ? taken[taken.length - 1] : null;

  // Zoom to the incident (plus its route context for a route change).
  const focus = useMemo(() => {
    const pts: LatLng[] = [...taken];
    if (start) pts.push(start);
    if (end) pts.push(end);
    if (!pts.length) return planned;
    return pts;
  }, [taken, start?.lat, start?.lng, end?.lat, end?.lng, planned]); // eslint-disable-line react-hooks/exhaustive-deps

  const isRouteChange = event.type === "ROUTE_CHANGE";
  return (
    <MapView className={className} center={start ?? planned[0] ?? null} zoom={14}>
      {planned.length >= 2 && <Polyline path={planned} color="#2563eb" weight={4} opacity={0.75} />}
      {stops.map((s) => <StopMarker key={s.id} stop={s} />)}
      {taken.length >= 2 && <Polyline path={taken} color="#dc2626" weight={5} opacity={0.9} />}
      {start && <Pin position={start} label={isRouteChange ? "LEFT ROUTE" : end ? "START" : "HERE"} color={isRouteChange ? "#dc2626" : "#d97706"} />}
      {end && <Pin position={end} label={isRouteChange ? "BACK" : "END"} color={isRouteChange ? "#16a34a" : "#64748b"} />}
      <FitBounds points={focus} padding={50} />
    </MapView>
  );
}
