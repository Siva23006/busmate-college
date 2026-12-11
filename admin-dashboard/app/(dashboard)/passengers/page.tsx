"use client";
// Passengers: people who signed up in the passenger app. Admins can switch an account off (and on again).
import { useEffect, useState } from "react";
import { Search, UsersRound } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { passengerApi } from "@/services/busmate";
import { errorMessage } from "@/lib/api";
import { dateTime, timeAgo } from "@/lib/format";
import type { Passenger } from "@/types";
import { Badge, Button, Card, EmptyState, ErrorBox, Input, PageHeader, Table, TableSkeleton, Td, Toolbar } from "@/components/ui";

export default function PassengersPage() {
  const isAdmin = useIsAdmin();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const passengers = useAsync(() => passengerApi.list(query).then((r) => r.passengers), [query]);

  // Search on the server, a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  async function toggle(p: Passenger) {
    if (p.is_active && !confirm(`Deactivate ${p.name}? They will not be able to sign in.`)) return;
    setBusy(p.id);
    try {
      const { passenger } = await passengerApi.setActive(p.id, !p.is_active);
      passengers.setData((cur) => cur?.map((x) => (x.id === p.id ? { ...x, ...passenger } : x)) ?? cur);
    } catch (err) {
      alert(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const list = passengers.data ?? [];
  return (
    <>
      <PageHeader title="Passengers" subtitle="People using the passenger app. They sign up themselves." />
      {passengers.error && <div className="mb-4"><ErrorBox message={passengers.error} onRetry={passengers.reload} /></div>}
      <Card>
        <Toolbar right={<span className="text-muted text-xs">{list.length} passenger{list.length === 1 ? "" : "s"}</span>}>
          <div className="relative w-full sm:w-72">
            <Search className="text-muted pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
            <Input placeholder="Search name, phone or email" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
        </Toolbar>
        {passengers.loading && !passengers.data ? <TableSkeleton /> : !list.length ? (
          query
            ? <EmptyState icon={Search} title="No passengers match" text="Try a different name, phone number or email." />
            : <EmptyState icon={UsersRound} title="No passengers yet" text="Passengers appear here once they sign up in the passenger app." />
        ) : (
          <Table head={["Name", "Phone", "Email", "Joined", "Trips tracked", "Last used", "Account", ...(isAdmin ? [""] : [])]}>
            {list.map((p) => (
              <tr key={p.id} className="hover:bg-[var(--surface-2)]">
                <Td className="font-semibold">{p.name}</Td>
                <Td>{p.phone ?? <span className="text-muted">-</span>}</Td>
                <Td>{p.email ?? <span className="text-muted">-</span>}</Td>
                <Td><span title={dateTime(p.created_at)}>{new Date(p.created_at).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}</span></Td>
                <Td className="num">{p.trips_tracked}</Td>
                <Td><span title={p.last_used ? dateTime(p.last_used) : undefined}>{p.last_used ? timeAgo(p.last_used) : <span className="text-muted">Never</span>}</span></Td>
                <Td><Badge tone={p.is_active ? "green" : "slate"} dot>{p.is_active ? "Active" : "Deactivated"}</Badge></Td>
                {isAdmin && (
                  <Td className="text-right">
                    <Button variant="ghost" className="px-2 py-1.5 text-xs" loading={busy === p.id} onClick={() => toggle(p)}>
                      {p.is_active ? "Deactivate" : "Activate"}
                    </Button>
                  </Td>
                )}
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
