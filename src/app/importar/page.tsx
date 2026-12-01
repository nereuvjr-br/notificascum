import { io } from "next/cache";
import { Suspense } from "react";
import { ImportForm } from "../ui/import-form";

async function ImportFormWithToday() {
  await io();
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
  return <ImportForm today={today} />;
}

export default function ImportPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">Importar mensagens</h1>
        <p className="text-sm text-muted">
          No Discord, clique na primeira mensagem do #kill-feed, segure Shift e clique na última, copie com Ctrl+C
          e cole abaixo. Kills que já estão no banco são ignoradas.
        </p>
      </div>
      <Suspense fallback={<div className="h-80 rounded-lg border border-border bg-surface" />}>
        <ImportFormWithToday />
      </Suspense>
    </div>
  );
}
