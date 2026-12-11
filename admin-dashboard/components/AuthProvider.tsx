"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ApiError, tokenStore } from "@/lib/api";
import { authApi } from "@/services/busmate";
import type { Role, User } from "@/types";

/** Roles that may use this portal. TRANSPORT = depot staff (tracking, alerts, logs, reports; no editing). */
const PORTAL_ROLES: Role[] = ["ADMIN", "TRANSPORT"];
export const canUsePortal = (role: Role | string | null | undefined) => PORTAL_ROLES.includes(role as Role);
export const isAdminRole = (role: Role | string | null | undefined) => role === "ADMIN";
/** "Admin" / "Depot staff". */
export function roleLabel(role: Role | string | null | undefined): string {
  return role === "TRANSPORT" ? "Depot staff" : role === "ADMIN" ? "Admin" : String(role ?? "");
}

/** Public pages (shared trip links) work without signing in and must never redirect to /login. */
export function isPublicPath(pathname: string): boolean {
  return pathname === "/share" || pathname.startsWith("/share/");
}
const onPublicPage = () => typeof window !== "undefined" && isPublicPath(window.location.pathname);

interface AuthState {
  user: User | null;
  ready: boolean;
  login: (identifier: string, password: string) => Promise<void>;
  logout: () => void;
  /** Re-load the signed-in user from the server (e.g. after editing the profile). */
  refresh: () => Promise<void>;
  /** Replace the cached user with fresh data the caller already has (e.g. the PUT /me response). */
  updateUser: (user: User) => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const router = useRouter();

  const logout = useCallback(() => {
    tokenStore.clear();
    setUser(null);
    if (!onPublicPage()) router.replace("/login");
  }, [router]);

  useEffect(() => {
    const onLogout = () => { setUser(null); if (!onPublicPage()) router.replace("/login"); };
    window.addEventListener("busmate:logout", onLogout);
    // Public pages need no account: skip the session check (an expired token must not bounce the visitor).
    if (onPublicPage() || !tokenStore.get()) { setReady(true); return () => window.removeEventListener("busmate:logout", onLogout); }
    authApi.me()
      .then(({ user }) => {
        if (!canUsePortal(user.role)) { tokenStore.clear(); return; }
        setUser(user);
      })
      .catch(() => { /* 401 handled by api(); network errors keep the user on the login page */ })
      .finally(() => setReady(true));
    return () => window.removeEventListener("busmate:logout", onLogout);
  }, [router]);

  const login = useCallback(async (identifier: string, password: string) => {
    const { token, user } = await authApi.login(identifier, password);
    if (!canUsePortal(user.role)) {
      throw new ApiError(403, "FORBIDDEN", user.role === "DRIVER" || user.role === "PASSENGER"
        ? "This is a crew or passenger account. Please use the BusMate mobile app. Only admins and depot staff can sign in here."
        : "Only admins and depot staff can sign in here.");
    }
    tokenStore.set(token);
    setUser(user);
  }, []);

  const refresh = useCallback(async () => {
    const { user } = await authApi.me();
    if (canUsePortal(user.role)) setUser(user);
  }, []);

  const updateUser = useCallback((next: User) => {
    setUser((cur) => (cur ? { ...cur, ...next } : next));
  }, []);

  return <AuthContext.Provider value={{ user, ready, login, logout, refresh, updateUser }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

/** The signed-in user's role: { role, isAdmin, isTransport, label }. */
export function useRole() {
  const { user } = useAuth();
  const role = user?.role ?? null;
  return { role, isAdmin: isAdminRole(role), isTransport: role === "TRANSPORT", label: roleLabel(role) };
}
