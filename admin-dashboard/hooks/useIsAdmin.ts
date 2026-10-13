"use client";
import { useAuth } from "@/components/AuthProvider";

/** True when the signed-in user may edit buses, routes and stops (TRANSPORT users can only view). */
export function useIsAdmin(): boolean {
  const { user } = useAuth();
  return user?.role === "ADMIN";
}
