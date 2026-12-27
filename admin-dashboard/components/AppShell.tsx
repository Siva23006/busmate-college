"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, Bell, Bus, ChevronDown, CircleUserRound, FileBarChart, LayoutDashboard, LogOut, MapPin, Menu,
  Navigation, Route as RouteIcon, Settings, History, Crosshair, X, CalendarClock, ScrollText, Users, UsersRound, IdCard, PackageSearch, BarChart3,
} from "lucide-react";
import { Brand } from "./Logo";
import { ThemeToggle } from "./ThemeToggle";
import { roleLabel, useAuth, useRole } from "./AuthProvider";
import { GlobalSearch, type SearchPage } from "./GlobalSearch";
import { alertApi } from "@/services/busmate";
import { SosAlarm } from "./SosAlarm";
import { AlertNotifier, AlertPrefsMenu } from "./AlertNotifier";
import { AdminOnlyCard } from "./ops";
import { Credit, RouteDash, cn } from "./ui";

/** adminOnly: hidden from depot staff (and the page shows "Only admins can open this page"). */
type NavItem = SearchPage & { adminOnly?: boolean };
const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  { title: "Monitor", items: [
    { href: "/", label: "Dashboard", icon: LayoutDashboard, hint: "Today at a glance" },
    { href: "/live", label: "Live map", icon: Navigation, hint: "All buses on one map" },
    { href: "/today", label: "Today", icon: CalendarClock, hint: "Every departure vs the timetable" },
    { href: "/alerts", label: "Alerts", icon: AlertTriangle, hint: "SOS, breakdown, overspeed, harsh driving, off route, late" },
    { href: "/logs", label: "Trip logs", icon: ScrollText, hint: "Route changes, long stops, late, location off, parking" },
    { href: "/reports", label: "Reports", icon: FileBarChart, hint: "Monthly, driver behaviour and crowd reports" },
    { href: "/lost", label: "Lost & Found", icon: PackageSearch, hint: "Items passengers lost on a bus" },
  ] },
  { title: "Manage", items: [
    { adminOnly: true, href: "/buses", label: "Buses", icon: Bus, hint: "Buses, type, seats, depot and default route" },
    { adminOnly: true, href: "/routes", label: "Routes & timetable", icon: RouteIcon, hint: "Routes, stops and departures" },
    { adminOnly: true, href: "/stops", label: "Stops", icon: MapPin, hint: "Every stop across routes" },
    { adminOnly: true, href: "/crew", label: "Crew", icon: IdCard, hint: "Drivers and conductors" },
    { adminOnly: true, href: "/passengers", label: "Passengers", icon: UsersRound, hint: "Passenger accounts" },
    { adminOnly: true, href: "/team", label: "Team", icon: Users, hint: "Admin and depot staff accounts" },
    { adminOnly: true, href: "/settings", label: "Settings", icon: Settings, hint: "Connection, depot rules, theme" },
  ] },
];
/** Reachable from search and links, not shown in the sidebar. */
const EXTRA_PAGES: NavItem[] = [
  { href: "/track", label: "Track bus", icon: Crosshair, hint: "Follow one bus and its day" },
  { href: "/trips", label: "Trips", icon: History, hint: "Trip history and replay" },
  { href: "/analytics", label: "Analytics", icon: BarChart3, hint: "Trips and distance" },
];
const PROFILE_PAGE: NavItem = { href: "/profile", label: "My profile", icon: CircleUserRound, hint: "Your name, email, phone and password" };
const ALL_PAGES = [...NAV_GROUPS.flatMap((g) => g.items), ...EXTRA_PAGES, PROFILE_PAGE];
const ADMIN_ONLY_PREFIXES = NAV_GROUPS.flatMap((g) => g.items).filter((i) => i.adminOnly).map((i) => i.href);
const isAdminOnlyPath = (pathname: string) => ADMIN_ONLY_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/** Number of open alerts, refreshed on navigation and every minute. */
function useOpenAlertCount(pathname: string) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = () => alertApi.list(false).then((r) => { if (!cancelled) setCount(r.alerts.length); }).catch(() => { /* keep last value */ });
    load();
    const t = setInterval(load, 60000);
    return () => { cancelled = true; clearInterval(t); };
  }, [pathname]);
  return count;
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user, logout } = useAuth();
  const { isAdmin } = useRole();
  const navGroups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => isAdmin || !i.adminOnly) })).filter((g) => g.items.length);
  const pages = isAdmin ? ALL_PAGES : ALL_PAGES.filter((p) => !(p as NavItem).adminOnly);
  const blocked = !isAdmin && isAdminOnlyPath(pathname);
  const [open, setOpen] = useState(false);
  const alerts = useOpenAlertCount(pathname);
  const isActive = (href: string) => (href === "/" ? pathname === "/"
    : pathname.startsWith(href) || (href === "/live" && pathname.startsWith("/track")) || (href === "/logs" && pathname.startsWith("/trips")));
  const initials = (user?.name ?? "Admin").split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();

  return (
    <div className="flex min-h-screen">
      {/* Sidebar */}
      <SosAlarm />
      <AlertNotifier />
      <aside className={cn(
        "dark no-print fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-[var(--border)] bg-ink-900 text-[var(--text)] transition-transform duration-300 lg:translate-x-0",
        open ? "translate-x-0 shadow-[var(--shadow-lg)]" : "-translate-x-full",
      )}>
        <div className="relative px-4 pb-2 pt-4">
          <div className="flex items-center justify-between">
            <Link href="/" onClick={() => setOpen(false)}><Brand size={34} /></Link>
            <button className="text-muted rounded-lg p-1.5 hover:bg-[var(--surface-3)] lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu"><X className="h-4 w-4" /></button>
          </div>
          <RouteDash className="mt-2 h-5 w-full opacity-80" stops={false} />
        </div>

        <nav className="flex-1 overflow-y-auto px-3 pb-3">
          {navGroups.map((g) => (
            <div key={g.title} className="mt-3 first:mt-1">
              <div className="text-subtle px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em]">{g.title}</div>
              <div className="space-y-0.5">
                {g.items.map(({ href, label, icon: Icon }) => {
                  const active = isActive(href);
                  return (
                    <Link key={href} href={href} onClick={() => setOpen(false)}
                      className={cn(
                        "group flex items-center gap-2.5 rounded-lg px-3 py-[7px] text-[13px] font-medium transition-all duration-150",
                        active ? "translate-x-1 bg-amber-brand text-ink-950 shadow-[0_3px_0_#a87a00]"
                          : "text-muted hover:bg-[var(--surface-3)] hover:text-[var(--text)]",
                      )}>
                      <Icon className={cn("h-4 w-4 shrink-0 transition-transform duration-150", !active && "group-hover:scale-110")} />
                      <span className="flex-1">{label}</span>
                      {href === "/alerts" && !!alerts && (
                        <span className={cn("num rounded-full px-1.5 text-[10px] font-bold leading-4", active ? "bg-ink-950 text-white" : "bg-red-500 text-white")}>{alerts}</span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-[var(--border)] p-3">
          <Link href="/profile" onClick={() => setOpen(false)}
            className={cn("mb-0.5 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition",
              isActive("/profile") ? "bg-amber-brand text-ink-950" : "text-muted hover:bg-[var(--surface-3)] hover:text-[var(--text)]")}>
            <CircleUserRound className="h-4 w-4" /> My profile
          </Link>
          <button onClick={logout} className="text-muted flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10">
            <LogOut className="h-4 w-4" /> Logout
          </button>
          <Credit stacked className="text-subtle px-3 pt-2" />
        </div>
      </aside>
      {open && <div className="no-print anim-fade-in fixed inset-0 z-30 bg-ink-950/40 backdrop-blur-[1px] lg:hidden" onClick={() => setOpen(false)} />}

      {/* Main */}
      <div className="print-full flex min-w-0 flex-1 flex-col lg:pl-60">
        <header className="no-print route-strip sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)]/85 px-4 backdrop-blur-md lg:px-6">
          <button className="text-muted rounded-lg p-2 hover:bg-[var(--surface-3)] lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <GlobalSearch pages={pages} />
          <div className="flex-1" />
          <ThemeToggle />
          <Link href="/alerts" className="text-muted relative rounded-lg p-2 transition hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            aria-label={alerts ? `${alerts} open alerts` : "Alerts"} title="Open alerts">
            <Bell className="h-[18px] w-[18px]" />
            {!!alerts && (
              <span className="num absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[9.5px] font-bold text-white ring-2 ring-[var(--surface)]">
                {alerts > 99 ? "99+" : alerts}
              </span>
            )}
          </Link>
          <UserMenu name={user?.name ?? "Admin"} role={roleLabel(user?.role)} isAdmin={isAdmin} initials={initials} onLogout={logout} />
        </header>
        <main key={pathname} className="anim-fade-in flex-1 px-4 py-5 lg:px-6">{blocked ? <AdminOnlyCard /> : children}</main>
        <footer className="no-print text-subtle flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3 lg:px-6">
          <Credit />
          <span className="text-[11px]">BusMate · Government bus tracking</span>
        </footer>
      </div>
    </div>
  );
}

/** Top-bar user chip: opens a small menu with "My profile", "Settings", alert options and "Log out". */
function UserMenu({ name, role, isAdmin, initials, onLogout }: { name: string; role: string; isAdmin: boolean; initials: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const pathname = usePathname();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const item = "flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] font-medium transition hover:bg-[var(--surface-2)]";
  return (
    <div ref={ref} className="relative border-l border-[var(--border)] pl-3">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}
        className="flex items-center gap-2.5 rounded-lg p-1 pr-1.5 text-left transition hover:bg-[var(--surface-3)]" title="Your account">
        <span className="grid h-8 w-8 place-items-center rounded-full bg-amber-brand text-[11px] font-bold text-ink-950 shadow-[0_2px_0_#a87a00]">{initials}</span>
        <span className="hidden leading-tight sm:block">
          <span className="block max-w-[140px] truncate text-[13px] font-semibold">{name}</span>
          <span className="text-muted block text-[11px]">{role}</span>
        </span>
        <ChevronDown className={cn("text-muted h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div role="menu" className="anim-scale-in absolute right-0 top-11 z-50 w-60 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] py-1 shadow-[var(--shadow-lg)]">
          <div className="border-b border-[var(--border)] px-3 pb-2 pt-1.5">
            <div className="truncate text-[13px] font-semibold">{name}</div>
            <div className="text-muted text-[11px]">{role}</div>
          </div>
          <Link href="/profile" role="menuitem" className={item} onClick={() => setOpen(false)}><CircleUserRound className="text-muted h-4 w-4" /> My profile</Link>
          {isAdmin && <Link href="/settings" role="menuitem" className={item} onClick={() => setOpen(false)}><Settings className="text-muted h-4 w-4" /> Settings</Link>}
          <div className="my-1 border-t border-[var(--border)]" />
          <AlertPrefsMenu itemClass={item} />
          <div className="my-1 border-t border-[var(--border)]" />
          <button type="button" role="menuitem" onClick={() => { setOpen(false); onLogout(); }} className={cn(item, "text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10")}>
            <LogOut className="h-4 w-4" /> Log out
          </button>
        </div>
      )}
    </div>
  );
}
