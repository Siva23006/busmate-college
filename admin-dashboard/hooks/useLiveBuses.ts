"use client";
// Keeps a live map of all buses: initial state from REST, then updates from Socket.IO.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { API_URL, DELAYED_AFTER_MS, OFFLINE_AFTER_MS } from "@/lib/config";
import { tokenStore } from "@/lib/api";
import { busApi } from "@/services/busmate";
import type { Alert, Bus, BusMessageEvent, BusStatusEvent, Crowd, DriverMessage, Eta, LiveLocation, LocationSource, ParkingState, TripCrewEvent } from "@/types";

export type Connection = "connecting" | "online" | "offline";
export type Freshness = "LIVE" | "DELAYED" | "OFFLINE" | "IDLE";

/** "bus:location" with the timetable fields the server adds. */
export type LiveLocationEx = LiveLocation & {
  /** + minutes behind the timetable at the next timed stop. */
  lateMinutes?: number | null;
  lateStopName?: string | null;
  /** Currently off the planned route. */
  offRoute?: boolean;
};

/** Payload of the "bus:parking" socket event. While TO_PARKING it also carries the bus position (no trip). */
export interface BusParkingEvent {
  busId: number;
  state: ParkingState;
  latitude: number | null;
  longitude: number | null;
  distanceM: number | null;
  at: string;
}

type StatusEventEx = BusStatusEvent & { lastSeen?: string | null };
type LastPos = { latitude: number; longitude: number; time: string | null };

export interface LiveBus extends Bus {
  live: LiveLocationEx | null;
  eta: Eta | null;
  lastEvent: BusStatusEvent | null;
  freshness: Freshness;
  isMoving: boolean;
  /** Latest crew message received live (bus:message) for the running trip. */
  message: DriverMessage | null;
  /** Running trip: minutes behind the timetable (null = on time / unknown). */
  lateMinutes: number | null;
  lateStopName: string | null;
  offRoute: boolean;
  /** Distance to its parking area from the last bus:parking event (m). */
  parkingDistanceM: number | null;
  /** Crowd of the running trip (bus:crowd / bus:location), null until known. */
  crowd: Crowd | null;
  /** Who sent the latest position. */
  source: LocationSource | null;
  /** Bumped when a crew member joins or leaves the running trip (trip:crew). */
  crewVersion: number;
}

function freshnessOf(bus: Bus, live: LiveLocation | null, now: number): Freshness {
  if (!bus.active_trip_id) return "IDLE";
  if (bus.status === "OFFLINE") return "OFFLINE";
  const ts = live?.timestamp ?? bus.location_time;
  if (!ts) return "DELAYED";
  const age = now - new Date(ts).getTime();
  if (age > OFFLINE_AFTER_MS) return "OFFLINE";
  if (age > DELAYED_AFTER_MS) return "DELAYED";
  return "LIVE";
}

const tms = (t: string | null | undefined) => (t ? new Date(t).getTime() || 0 : 0);

export function useLiveBuses(onAlert?: (a: Alert) => void) {
  const [buses, setBuses] = useState<Bus[]>([]);
  const [live, setLive] = useState<Record<number, LiveLocationEx>>({});
  const [events, setEvents] = useState<Record<number, StatusEventEx>>({});
  const [messages, setMessages] = useState<Record<number, BusMessageEvent>>({});
  const [parking, setParking] = useState<Record<number, BusParkingEvent>>({});
  const [crowds, setCrowds] = useState<Record<number, Crowd>>({});
  const [crewVersions, setCrewVersions] = useState<Record<number, number>>({});
  /** Last position of a bus whose trip just ended (kept until REST catches up). */
  const [lastPos, setLastPos] = useState<Record<number, LastPos>>({});
  const [connection, setConnection] = useState<Connection>("connecting");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const onAlertRef = useRef(onAlert);
  onAlertRef.current = onAlert;
  const liveRef = useRef(live);
  liveRef.current = live;

  const refresh = useCallback(async () => {
    try {
      const { buses } = await busApi.list();
      setBuses(buses);
      setError(null);
    } catch {
      setError("Could not load buses.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const token = tokenStore.get();
    const socket: Socket = io(API_URL, { auth: { token }, transports: ["websocket", "polling"], reconnectionDelayMax: 5000 });
    socket.on("connect", () => { setConnection("online"); refresh(); });
    socket.on("disconnect", () => setConnection("offline"));
    socket.on("connect_error", () => setConnection("offline"));
    socket.on("bus:location", (loc: LiveLocationEx) => {
      setLive((prev) => ({ ...prev, [loc.busId]: loc }));
      if (loc.crowd) {
        const c = loc.crowd;
        setCrowds((prev) => ({ ...prev, [loc.busId]: { ...prev[loc.busId], ...c, tripId: c.tripId ?? loc.tripId } }));
      }
    });
    socket.on("bus:crowd", (c: Crowd) => {
      if (c?.busId == null) return;
      setCrowds((prev) => ({ ...prev, [c.busId!]: { ...prev[c.busId!], ...c } }));
    });
    socket.on("trip:crew", (ev: TripCrewEvent) => {
      if (ev?.busId == null) return;
      setCrewVersions((prev) => ({ ...prev, [ev.busId]: (prev[ev.busId] ?? 0) + 1 }));
    });
    socket.on("bus:status", (ev: StatusEventEx) => {
      setEvents((prev) => ({ ...prev, [ev.busId]: ev }));
      if (["ACTIVE", "INACTIVE", "OFFLINE"].includes(ev.status)) {
        setBuses((prev) => prev.map((b) => (b.id === ev.busId ? { ...b, status: ev.status as Bus["status"] } : b)));
      }
    });
    socket.on("bus:parking", (ev: BusParkingEvent) => setParking((prev) => ({ ...prev, [ev.busId]: ev })));
    socket.on("trip:started", refresh);
    socket.on("trip:completed", (ev: { busId: number }) => {
      // Keep where the bus was when the trip ended, so it stays on the map as "last seen".
      const l = liveRef.current[ev.busId];
      if (l) setLastPos((p) => ({ ...p, [ev.busId]: { latitude: l.latitude, longitude: l.longitude, time: l.timestamp } }));
      setLive((prev) => { const next = { ...prev }; delete next[ev.busId]; return next; });
      refresh();
    });
    socket.on("bus:updated", refresh);
    socket.on("bus:message", (m: BusMessageEvent) => setMessages((prev) => ({ ...prev, [m.busId]: m })));
    socket.on("admin:alert", (a: Alert) => onAlertRef.current?.(a));
    const tick = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(tick); socket.close(); };
  }, [refresh]);

  const merged: LiveBus[] = useMemo(() => buses.map((b) => {
    const l = live[b.id] && b.active_trip_id && live[b.id].tripId === b.active_trip_id ? live[b.id] : null;
    const speedKmh = l?.speedKmh ?? (b.speed != null ? b.speed * 3.6 : null);
    const m = messages[b.id];
    const message: DriverMessage | null = m && b.active_trip_id && m.tripId === b.active_trip_id
      ? { kind: m.kind, minutes: m.minutes, message: m.text, created_at: m.at } : null;

    // Position: the live trip point, else the newest of REST / ended trip / parking event.
    let latitude = b.latitude, longitude = b.longitude, locationTime = b.location_time;
    const lp = lastPos[b.id];
    if (lp && tms(lp.time) > tms(locationTime)) { latitude = lp.latitude; longitude = lp.longitude; locationTime = lp.time; }
    const pk = parking[b.id];
    if (!l && pk && pk.latitude != null && pk.longitude != null && tms(pk.at) >= tms(locationTime)) {
      latitude = pk.latitude; longitude = pk.longitude; locationTime = pk.at;
    }
    const pkNewer = pk && tms(pk.at) >= tms(b.parking_state_at);
    const ev = events[b.id];
    const cr = crowds[b.id];
    const crowd = cr && b.active_trip_id && (cr.tripId == null || cr.tripId === b.active_trip_id) ? cr : null;
    // An OFFLINE status tells when the phone last sent a point.
    if (!l && ev?.status === "OFFLINE" && ev.lastSeen && !locationTime) locationTime = ev.lastSeen;

    return {
      ...b,
      latitude: l?.latitude ?? latitude,
      longitude: l?.longitude ?? longitude,
      accuracy: l?.accuracy ?? b.accuracy,
      speed: l?.speed ?? b.speed,
      heading: l?.heading ?? b.heading,
      location_time: l?.timestamp ?? locationTime,
      parking_state: pkNewer ? pk.state : b.parking_state,
      parking_state_at: pkNewer ? pk.at : b.parking_state_at,
      live: l,
      eta: l?.eta ?? null,
      lastEvent: ev ?? null,
      freshness: freshnessOf(b, l, now),
      isMoving: speedKmh != null && speedKmh >= 5,
      message,
      lateMinutes: l?.lateMinutes ?? null,
      lateStopName: l?.lateStopName ?? null,
      offRoute: !!l?.offRoute,
      parkingDistanceM: pkNewer ? pk.distanceM : null,
      crowd,
      source: l?.source ?? b.location_source ?? null,
      crewVersion: crewVersions[b.id] ?? 0,
    };
  }), [buses, live, events, messages, parking, lastPos, crowds, crewVersions, now]);

  return { buses: merged, connection, loading, error, refresh, now };
}
