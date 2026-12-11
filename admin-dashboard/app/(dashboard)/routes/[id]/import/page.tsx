"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Lock } from "lucide-react";
import { useAsync } from "@/hooks/useAsync";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { routeApi } from "@/services/busmate";
import { RouteSheetImport } from "@/components/RouteSheetImport";
import { Card, EmptyState, ErrorBox, PageHeader, Skeleton } from "@/components/ui";

export default function ImportRouteSheetPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const isAdmin = useIsAdmin();
  const route = useAsync(() => routeApi.get(id).then((r) => r.route), [id]);
  const r = route.data;

  return (
    <>
      <Link href={`/routes/${id}`} className="text-muted mb-2 inline-flex items-center gap-1 text-xs font-medium hover:text-[var(--text)]">
        <ArrowLeft className="h-3.5 w-3.5" /> {r ? r.route_name : "Back to route"}
      </Link>
      <PageHeader title="Import stops"
        subtitle={r ? `Paste the stops of ${r.route_number ? `route ${r.route_number}` : r.route_name} with minutes from the start. We find each one on the map; you check and save.` : "Paste the stops with minutes from the start."} />
      {route.error ? <ErrorBox message={route.error} onRetry={route.reload} />
        : !r ? <Skeleton className="h-80" />
          : !isAdmin ? <Card><EmptyState icon={Lock} title="Only admins can import stops" text="Ask an admin to update this route's stops." /></Card>
            : <RouteSheetImport route={r} />}
    </>
  );
}
