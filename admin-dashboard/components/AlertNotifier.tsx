"use client";
// Real-time alerts on every portal page (admins and depot staff): a toast in the top-right corner,
// a short two-tone beep and, when allowed, a desktop notification. SOS (crew and passenger) is handled by SosAlarm.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Bell, BellOff, BellRing, ExternalLink, Volume2, VolumeX, X } from "lucide-react";
import { useSocketEvents } from "@/hooks/useSocketEvents";
import { alertTitle, clock, localDate } from "@/lib/format";
import type { Alert } from "@/types";
import { ALERT_META, TONE_TILE, logsHref, mapsLink } from "./ops";
import { cn } from "./ui";

const MUTE_KEY = "busmate_alert_beep_muted";
const PREFS_EVENT = "busmate:alertprefs";

function readMuted(): boolean {
  try { return window.localStorage.getItem(MUTE_KEY) === "1"; } catch { return false; }
}
function writeMuted(v: boolean) {
  try { window.localStorage.setItem(MUTE_KEY, v ? "1" : "0"); } catch { /* storage blocked */ }
  try { window.dispatchEvent(new Event(PREFS_EVENT)); } catch { /* ignore */ }
}

// ---------- sound ----------
type AudioCtor = typeof AudioContext;
let audioCtx: AudioContext | null = null;
let interacted = false;

function getAudio(): AudioContext | null {
  if (!interacted) return null; // browsers block sound before a user gesture
  try {
    if (!audioCtx) {
      const Ctor: AudioCtor | undefined = window.AudioContext
        ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
      if (!Ctor) return null;
      audioCtx = new Ctor();
    }
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => undefined);
    return audioCtx;
  } catch {
    return null;
  }
}

/** Short two-tone "ding-dong". Fails silently. */
function beep() {
  if (readMuted()) return;
  const ctx = getAudio();
  if (!ctx) return;
  try {
    const start = ctx.currentTime + 0.03;
    [988, 740].forEach((freq, i) => {
      const t = start + i * 0.18;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.18);
    });
  } catch { /* audio not available */ }
}

// ---------- desktop notifications ----------
type Permission = "default" | "granted" | "denied" | "unsupported";
function notifPermission(): Permission {
  try {
    if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
    return Notification.permission as Permission;
  } catch { return "unsupported"; }
}

function alertLabel(type: string) {
  return ALERT_META[type]?.label ?? alertTitle(type);
}

/** Where "View" goes: the trip log for that bus and day, or the alerts page. */
function viewHref(a: Alert): string {
  if (a.event_id != null) return logsHref({ date: localDate(new Date(a.created_at)), busId: a.bus_id });
  return "/alerts";
}

function showDesktop(a: Alert, onClick: () => void) {
  if (notifPermission() !== "granted") return;
  try {
    const n = new Notification(`${a.bus_number ?? "Bus"} · ${alertLabel(a.type)}`, {
      body: a.message,
      tag: `busmate-alert-${a.id}`,
      requireInteraction: a.severity === "CRITICAL",
    });
    n.onclick = () => { try { window.focus(); } catch { /* ignore */ } onClick(); n.close(); };
  } catch { /* some browsers (Android Chrome) only allow notifications from a service worker */ }
}

const MAX = 5;

export function AlertNotifier() {
  const router = useRouter();
  const [items, setItems] = useState<Alert[]>([]);
  const timers = useRef<Record<number, ReturnType<typeof setTimeout>>>({});

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((p) => p.id !== id));
    const t = timers.current[id];
    if (t) { clearTimeout(t); delete timers.current[id]; }
  }, []);

  useEffect(() => {
    const unlock = () => { interacted = true; getAudio(); window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    const all = timers.current;
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      Object.values(all).forEach(clearTimeout);
    };
  }, []);

  const go = useCallback((href: string) => {
    router.push(href);
    // Same-path navigation does not remount the logs page; tell it to apply the new filters.
    try { window.dispatchEvent(new CustomEvent("busmate:logs", { detail: href })); } catch { /* ignore */ }
  }, [router]);

  useSocketEvents({
    "admin:alert": (a: Alert) => {
      if (!a || a.type === "SOS" || a.type === "PASSENGER_SOS") return; // SosAlarm shows SOS
      setItems((prev) => [a, ...prev.filter((p) => p.id !== a.id)].slice(0, MAX));
      if (a.severity !== "CRITICAL") {
        if (timers.current[a.id]) clearTimeout(timers.current[a.id]);
        timers.current[a.id] = setTimeout(() => remove(a.id), 20000);
      }
      beep();
      showDesktop(a, () => go(viewHref(a)));
    },
  });

  if (!items.length) return null;
  return (
    <div className="no-print fixed right-3 top-16 z-[60] w-[340px] max-w-[calc(100vw-24px)] space-y-2" aria-live="polite">
      {items.map((a) => {
        const meta = ALERT_META[a.type];
        const Icon = meta?.icon ?? AlertTriangle;
        const tone = meta?.tone ?? (a.severity === "CRITICAL" ? "red" : "amber");
        const link = mapsLink(a.latitude, a.longitude);
        return (
          <div key={a.id} role="alert" className={cn("anim-scale-in flex gap-3 rounded-xl border border-[var(--border)] border-l-4 bg-[var(--surface)] p-3 shadow-[var(--shadow-lg)]",
            a.severity === "CRITICAL" ? "border-l-red-600" : a.severity === "WARNING" ? "border-l-amber-500" : "border-l-blue-500")}>
            <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg", TONE_TILE[tone])}><Icon className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate font-semibold">{a.bus_number ?? "Alert"} · {alertLabel(a.type)}</span>
                <span className="text-subtle shrink-0 text-[11px]">{clock(a.created_at)}</span>
              </div>
              <div className="text-muted mt-0.5 text-xs">{a.message}</div>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs font-semibold">
                {link && (
                  <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary-text hover:underline">
                    <ExternalLink className="h-3.5 w-3.5" /> Open location
                  </a>
                )}
                <button type="button" onClick={() => { remove(a.id); go(viewHref(a)); }} className="text-primary-text hover:underline">View</button>
              </div>
            </div>
            <button onClick={() => remove(a.id)} aria-label="Close" className="self-start rounded p-0.5 hover:bg-[var(--surface-3)]"><X className="text-muted h-3.5 w-3.5" /></button>
          </div>
        );
      })}
    </div>
  );
}

/** Menu rows: "Desktop alerts" (asks the browser for permission) and "Alert sound" on/off. */
export function AlertPrefsMenu({ itemClass }: { itemClass: string }) {
  const [perm, setPerm] = useState<Permission>("unsupported");
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    setPerm(notifPermission());
    setMuted(readMuted());
    const sync = () => { setMuted(readMuted()); setPerm(notifPermission()); };
    window.addEventListener(PREFS_EVENT, sync);
    return () => window.removeEventListener(PREFS_EVENT, sync);
  }, []);

  async function enable() {
    if (perm !== "default") return;
    try {
      const p = await Notification.requestPermission();
      setPerm(p as Permission);
    } catch { setPerm(notifPermission()); }
  }

  const state = perm === "granted" ? "On" : perm === "denied" ? "Blocked" : perm === "unsupported" ? "Not supported" : "Off";
  return (
    <>
      <button type="button" role="menuitem" onClick={enable} disabled={perm !== "default"}
        title={perm === "denied" ? "Blocked in the browser. Allow notifications for this site in the browser settings." : perm === "default" ? "Show alerts even when this tab is in the background" : undefined}
        className={cn(itemClass, "disabled:cursor-default disabled:hover:bg-transparent")}>
        {perm === "granted" ? <BellRing className="h-4 w-4 text-emerald-600" /> : perm === "default" ? <Bell className="text-muted h-4 w-4" /> : <BellOff className="text-muted h-4 w-4" />}
        <span className="flex-1">{perm === "default" ? "Enable desktop alerts" : "Desktop alerts"}</span>
        <span className={cn("text-[11px]", perm === "granted" ? "text-emerald-600" : "text-muted")}>{state}</span>
      </button>
      <button type="button" role="menuitem" onClick={() => { const v = !muted; writeMuted(v); setMuted(v); }} className={itemClass}>
        {muted ? <VolumeX className="text-muted h-4 w-4" /> : <Volume2 className="text-muted h-4 w-4" />}
        <span className="flex-1">Alert sound</span>
        <span className="text-muted text-[11px]">{muted ? "Muted" : "On"}</span>
      </button>
    </>
  );
}
