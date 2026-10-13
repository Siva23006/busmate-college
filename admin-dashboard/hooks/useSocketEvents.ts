"use client";
// Opens one Socket.IO connection (same pattern as useLiveBuses / SosAlarm) and calls the given
// handlers for named events. Handlers can change between renders; the connection stays open.
import { useEffect, useRef } from "react";
import { io, type Socket } from "socket.io-client";
import { API_URL } from "@/lib/config";
import { tokenStore } from "@/lib/api";

// `never` lets callers pass typed handlers, e.g. (a: Alert) => void.
type Handler = (payload: never) => void;

export function useSocketEvents(handlers: Record<string, Handler>, opts: { onConnect?: () => void } = {}) {
  const ref = useRef(handlers);
  ref.current = handlers;
  const connectRef = useRef(opts.onConnect);
  connectRef.current = opts.onConnect;
  const names = Object.keys(handlers).sort().join("|");

  useEffect(() => {
    const socket: Socket = io(API_URL, { auth: { token: tokenStore.get() }, transports: ["websocket", "polling"], reconnectionDelayMax: 5000 });
    socket.on("connect", () => connectRef.current?.());
    for (const name of names.split("|").filter(Boolean)) {
      socket.on(name, (payload: unknown) => {
        const fn = ref.current[name] as ((p: unknown) => void) | undefined;
        try { fn?.(payload); } catch { /* a bad payload must not break the socket */ }
      });
    }
    return () => { socket.close(); };
  }, [names]);
}
