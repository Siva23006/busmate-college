"use client";
// Face photos the crew take with the front camera when they start or join duty.
import { useEffect, useState } from "react";
import { Camera } from "lucide-react";
import { tripApi, type DutyPhoto } from "@/services/busmate";
import { clock } from "@/lib/format";
import { cn } from "@/components/ui";

export function DutyPhotos({ tripId, compact, className }: { tripId: number; compact?: boolean; className?: string }) {
  const [photos, setPhotos] = useState<DutyPhoto[] | null>(null);
  const [open, setOpen] = useState<DutyPhoto | null>(null);

  useEffect(() => {
    let alive = true;
    setPhotos(null);
    tripApi.photos(tripId).then((r) => { if (alive) setPhotos(r.photos); }).catch(() => { if (alive) setPhotos([]); });
    return () => { alive = false; };
  }, [tripId]);

  if (photos === null) return <div className={cn("text-muted text-xs", className)}>Loading duty photos…</div>;
  if (!photos.length) {
    return (
      <div className={cn("flex items-center gap-2 rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-300", className)}>
        <Camera className="h-3.5 w-3.5" /> No face photo for this trip
      </div>
    );
  }
  const size = compact ? "h-12 w-12" : "h-20 w-20";
  return (
    <div className={cn("flex flex-wrap gap-2.5", className)}>
      {photos.map((p) => (
        <button key={p.id} type="button" onClick={() => setOpen(p)} className="group text-left" title={`${p.name} · ${clock(p.takenAt)}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={p.dataUrl} alt={`Duty photo of ${p.name}`} className={cn(size, "rounded-xl object-cover ring-1 ring-black/10 transition group-hover:ring-2 group-hover:ring-amber-400")} />
          {!compact && (
            <div className="mt-1 max-w-[80px] text-[11px] leading-tight">
              <div className="truncate font-semibold">{p.name}</div>
              <div className={p.faceCheck === "OK" ? "font-semibold text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}>{p.faceCheck === "OK" ? "Face found" : "Not checked"}</div>
              <div className="text-muted">{p.crewRole === "CONDUCTOR" ? "Conductor" : "Driver"} · {clock(p.takenAt)}</div>
            </div>
          )}
        </button>
      ))}
      {open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-6" onClick={() => setOpen(null)} role="dialog" aria-label="Duty photo">
          <figure className="max-w-sm rounded-2xl bg-[var(--surface)] p-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={open.dataUrl} alt={`Duty photo of ${open.name}`} className="max-h-[70vh] w-full rounded-xl object-contain" />
            <figcaption className="mt-2 text-center text-[13px]">
              <span className="font-semibold">{open.name}</span> · {open.staffId} · {open.crewRole === "CONDUCTOR" ? "Conductor" : "Driver"} · taken {clock(open.takenAt)}
              <span className="text-muted block text-xs">{open.faceCheck === "OK" ? "The phone found one clear face, eyes open." : "The phone did not check this photo."} Compare it with the staff record.</span>
            </figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}
