"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ApiError, tokenStore } from "@/lib/api";
import { authApi } from "@/services/busmate";
import type { Role, User } from "@/types";

/** Roles that may use this portal. TRANSPORT = transport team (tracking, alerts, logs, reports; no editing). */
const PORTAL_ROLES: Role[] = ["ADMIN", "TRANSPORT"];
export const canUsePortal = (role: Role | string | null | undefined) => PORTAL_ROLES.includes(role as Role);
export const isAdminRole = (role: Role | string | null | undefined) => role === "ADMIN";
/** "Admin" / "Transport team". */
export function roleLabel(role: Role | string | null | undefined): string {
  return role === "TRANSPORT" ? "Transport team" : role === "ADMIN" ? "Admin" : String(role ?? "");
}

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
    router.replace("/login");
  }, [router]);

  useEffect(() => {
    const onLogout = () => { setUser(null); router.replace("/login"); };
    window.addEventListener("busmate:logout", onLogout);
    if (!tokenStore.get()) { setReady(true); return () => window.removeEventListener("busmate:logout", onLogout); }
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
      throw new ApiError(403, "FORBIDDEN", user.role === "DRIVER" || user.role === "STUDENT"
        ? "This is a driver / student account. Please use the BusMate mobile app. Only admins and the transport team can sign in here."
        : "Only admins and the transport team can sign in here.");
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
