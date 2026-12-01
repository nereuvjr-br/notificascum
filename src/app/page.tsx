import { Suspense } from "react";
import { AutoRefresh } from "./ui/auto-refresh";
import { Dashboard, DashboardSkeleton } from "./ui/dashboard";
import { SyncPanel } from "./ui/sync-panel";

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <>
      <Suspense fallback={<div className="h-16 rounded-lg border border-border bg-surface" />}>
        <SyncPanel />
      </Suspense>
      <Suspense fallback={<DashboardSkeleton />}>
        <Dashboard searchParams={searchParams} />
      </Suspense>
      <AutoRefresh seconds={30} />
    </>
  );
}
