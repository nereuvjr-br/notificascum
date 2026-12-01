import { io } from "next/cache";
import { getSyncStatus } from "@/lib/discord";
import { formatDateTime } from "./format";
import { SyncButton } from "./sync-button";

export async function SyncPanel() {
  await io();
  const status = getSyncStatus();

  return (
    <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-surface px-4 py-3">
      <div className="flex flex-col gap-0.5 text-sm">
        {status.configured ? (
          <span>
            <span className="mr-2 inline-block size-2 rounded-full bg-ok align-middle" />
            Lendo {status.servers.map((server) => server.name).join(", ")} com token de{" "}
            {status.tokenType === "user" ? "usuário" : "bot"} a cada {status.pollSeconds}s
          </span>
        ) : (
          <span>
            <span className="mr-2 inline-block size-2 rounded-full bg-muted align-middle" />
            Sincronização desligada: preencha <code className="font-mono">DISCORD_TOKEN</code> no{" "}
            <code className="font-mono">.env.local</code> e os servidores em Configurações
          </span>
        )}
        <span className="text-muted">
          Última leitura: {formatDateTime(status.lastSyncAt)}
          {status.lastResult && ` · ${status.lastResult.inserted} kill(s) nova(s)`}
        </span>
        {status.lastError && <span className="text-accent">Erro: {status.lastError}</span>}
      </div>
      <SyncButton disabled={!status.configured} />
    </section>
  );
}
