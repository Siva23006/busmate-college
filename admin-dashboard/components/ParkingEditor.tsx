"use client";
// Admin: choose where a bus must be parked (point + radius) on a map.
import { useEffect, useState } from "react";
import { Crosshair, MousePointerClick, Trash2 } from "lucide-react";
import { opsApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import type { Bus } from "@/types";
import { DraggableParkingPin, LastSeenMarker, MapView, PanTo, RadiusCircle, type LatLng } from "./MapView";
import { ParkingBadge, lastSeenText } from "./BusBadges";
import { Button, ErrorBox, Field, Input, Modal } from "./ui";

const MIN_R = 30;
const MAX_R = 2000;

export function ParkingEditor({ bus, onClose, onSaved }: { bus: Bus | null; onClose: () => void; onSaved: (bus: Bus) => void }) {
  const [pos, setPos] = useState<LatLng | null>(null);
  const [focus, setFocus] = useState<LatLng | null>(null);
  const [name, setName] = useState("");
  const [radius, setRadius] = useState(150);
  const [saving, setSaving] = useState<"save" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const last: LatLng | null = bus?.latitude != null && bus.longitude != null ? { lat: bus.latitude, lng: bus.longitude } : null;
  const hasParking = bus?.parking_latitude != null && bus.parking_longitude != null;

  useEffect(() => {
    if (!bus) return;
    const p = bus.parking_latitude != null && bus.parking_longitude != null ? { lat: bus.parking_latitude, lng: bus.parking_longitude } : null;
    setPos(p);
    setFocus(p ?? (bus.latitude != null && bus.longitude != null ? { lat: bus.latitude, lng: bus.longitude } : null));
    setName(bus.parking_name ?? "");
    setRadius(bus.parking_radius_m ?? 150);
    setError(null);
    setSaving(null);
  }, [bus?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!bus || !pos) return;
    setSaving("save"); setError(null);
    try {
      const r = Math.min(MAX_R, Math.max(MIN_R, Math.round(radius) || 150));
      const { bus: saved } = await opsApi.setParking(bus.id, { name: name.trim() || null, latitude: pos.lat, longitude: pos.lng, radiusM: r });
      onSaved(saved);
    } catch (err) { setError(errorMessage(err)); } finally { setSaving(null); }
  }

  async function clear() {
    if (!bus) return;
    if (!confirm(`Remove the depot parking for ${bus.bus_number}? Parking checks stop for this bus.`)) return;
    setSaving("clear"); setError(null);
    try { const { bus: saved } = await opsApi.setParking(bus.id, { clear: true }); onSaved(saved); }
    catch (err) { setError(errorMessage(err)); } finally { setSaving(null); }
  }

  function applyLast() {
    if (!last) return;
    setPos(last);
    setFocus({ ...last });
  }

  return (
    <Modal open={!!bus} wide title={bus ? `Depot parking · ${bus.bus_number}` : "Depot parking"} onClose={onClose}
      footer={<>
        {hasParking && <Button variant="ghost" className="mr-auto !text-red-600" loading={saving === "clear"} disabled={!!saving} onClick={clear}><Trash2 className="h-3.5 w-3.5" /> Clear parking</Button>}
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={saving === "save"} disabled={!pos || !!saving} onClick={save}>Save</Button>
      </>}>
      {error && <ErrorBox message={error} />}
      <p className="text-muted text-[13px]">
        After each trip the bus should end up inside this circle. Click the map to place the point, then drag the P pin to fine-tune.
        {bus?.parking_state && <span className="ml-1.5 inline-block align-middle"><ParkingBadge state={bus.parking_state} /></span>}
      </p>
      <div className="relative h-[320px] sm:h-[380px]">
        <MapView className="h-full" zoom={pos ? 16 : 13} center={focus} onClick={(p) => setPos(p)}>
          <PanTo target={focus} zoom={16} />
          {last && <LastSeenMarker position={last} label={bus!.bus_number} note={lastSeenText(bus!.location_time)} />}
          {pos && <RadiusCircle center={pos} radius={radius} color="#2563eb" fillOpacity={0.12} />}
          {pos && <DraggableParkingPin position={pos} onMove={setPos} />}
        </MapView>
        {!pos && (
          <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-semibold shadow-[var(--shadow-md)]">
            <MousePointerClick className="h-3.5 w-3.5 text-primary" /> Click the map to place the parking point
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={!last} onClick={applyLast} title={last ? undefined : "This bus has not sent a location yet"}>
          <Crosshair className="h-3.5 w-3.5" /> Use bus&apos;s last location
        </Button>
        <span className="text-muted num text-xs">{pos ? `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}` : "No point yet"}</span>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name"><Input value={name} onChange={(e: { target: { value: string } }) => setName(e.target.value)} placeholder="Basin Bridge depot, bay 3" maxLength={100} /></Field>
        <Field label={`Radius: ${radius} m`} hint="Inside this circle counts as parked (30–2000 m).">
          <div className="flex items-center gap-3 pt-1.5">
            <input type="range" min={MIN_R} max={MAX_R} step={10} value={radius} onChange={(e: { target: { value: string } }) => setRadius(Number(e.target.value))}
              className="h-2 w-full cursor-pointer accent-[var(--primary)]" aria-label="Parking radius in metres" />
            <Input type="number" min={MIN_R} max={MAX_R} value={radius} className="w-20"
              onChange={(e: { target: { value: string } }) => setRadius(Math.min(MAX_R, Math.max(0, Number(e.target.value) || 0)))}
              onBlur={() => setRadius((r) => Math.min(MAX_R, Math.max(MIN_R, r)))} />
          </div>
        </Field>
      </div>
    </Modal>
  );
}
