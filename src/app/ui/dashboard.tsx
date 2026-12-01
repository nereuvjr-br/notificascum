import Link from "next/link";
import { getLeaderboard, getOverview, getRecentKills, getWeaponStats } from "@/lib/kills";
import { getSettings, serverName, type DiscordServer } from "@/lib/settings";
import { formatDateTime, formatDistance, formatKd, playerHref } from "./format";

function Card({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-surface px-4 py-3">
      <span className="text-xs uppercase tracking-wide text-muted">{label}</span>
      <span className="text-2xl font-semibold tabular-nums">{value}</span>
      {detail && <span className="truncate text-sm text-muted">{detail}</span>}
    </div>
  );
}

function Panel({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col rounded-lg border border-border bg-surface">
      <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </header>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

const th = "px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-muted";
const td = "px-4 py-2 tabular-nums";

function PlayerLink({ name, server }: { name: string; server?: string }) {
  return (
    <Link href={playerHref(name, server)} className="hover:text-accent hover:underline">
      {name}
    </Link>
  );
}

// "Todos" plus one tab per server, keeping the player filter.
function ServerTabs({ servers, current, player }: { servers: DiscordServer[]; current?: string; player?: string }) {
  const tabs = [{ channelId: undefined, name: "Todos" }, ...servers];
  return (
    <nav className="flex flex-wrap gap-2 text-sm">
      {tabs.map((tab) => {
        const query = { ...(player ? { jogador: player } : {}), ...(tab.channelId ? { servidor: tab.channelId } : {}) };
        const active = tab.channelId === current;
        return (
          <Link
            key={tab.channelId ?? "all"}
            href={{ pathname: "/", query }}
            className={`rounded-md border px-3 py-1 ${active ? "border-accent text-foreground" : "border-border text-muted hover:text-foreground"}`}
          >
            {tab.name}
          </Link>
        );
      })}
    </nav>
  );
}

type DashboardParams = { jogador?: string | string[]; servidor?: string | string[] };

export async function Dashboard({ searchParams }: { searchParams: Promise<DashboardParams> }) {
  const { jogador, servidor } = await searchParams;
  const player = typeof jogador === "string" && jogador ? jogador : undefined;
  const settings = getSettings();
  const multi = settings.servers.length > 1;
  const server = settings.servers.find((s) => s.channelId === servidor)?.channelId;

  const [overview, leaderboard, weapons, kills] = await Promise.all([
    getOverview(server),
    getLeaderboard(20, server),
    getWeaponStats(15, server),
    getRecentKills({ player, limit: 100, channelId: server }),
  ]);
  const tabs = multi && <ServerTabs servers={settings.servers} current={server} player={player} />;

  if (!overview.totalKills && server) {
    return (
      <>
        {tabs}
        <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center text-muted">
          Nenhuma kill salva deste servidor ainda.
        </div>
      </>
    );
  }
  if (!overview.totalKills) {
    return (
      <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center text-muted">
        Nenhuma kill salva ainda. Preencha o <code className="font-mono">.env.local</code> para ler o canal
        automaticamente, ou{" "}
        <Link href="/importar" className="text-accent hover:underline">
          importe mensagens copiadas do Discord
        </Link>
        .
      </div>
    );
  }

  const longest = overview.longest;
  const topWeapon = weapons[0];

  return (
    <>
      {tabs}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card
          label="Kills salvas"
          value={overview.totalKills.toLocaleString("pt-BR")}
          detail={`desde ${formatDateTime(overview.firstAt)}`}
        />
        <Card label="Jogadores" value={overview.players.toLocaleString("pt-BR")} />
        <Card
          label="Kill mais longa"
          value={formatDistance(longest?.distanceM ?? null)}
          detail={longest ? `${longest.killer} → ${longest.victim}` : undefined}
        />
        <Card
          label="Arma mais usada"
          value={topWeapon?.weapon ?? "—"}
          detail={topWeapon ? `${topWeapon.kills} kill(s)` : undefined}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Ranking">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>#</th>
                <th className={th}>Jogador</th>
                <th className={`${th} text-right`}>Kills</th>
                <th className={`${th} text-right`}>Mortes</th>
                <th className={`${th} text-right`}>K/D</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((p, i) => (
                <tr key={p.player} className="border-t border-border">
                  <td className={`${td} text-muted`}>{i + 1}</td>
                  <td className="px-4 py-2">
                    <PlayerLink name={p.player} server={server} />
                  </td>
                  <td className={`${td} text-right`}>{p.kills}</td>
                  <td className={`${td} text-right`}>{p.deaths}</td>
                  <td className={`${td} text-right text-muted`}>{formatKd(p.kills, p.deaths)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Armas">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>Arma</th>
                <th className={`${th} text-right`}>Kills</th>
                <th className={`${th} text-right`}>Maior distância</th>
              </tr>
            </thead>
            <tbody>
              {weapons.map((w) => (
                <tr key={w.weapon} className="border-t border-border">
                  <td className="px-4 py-2">{w.weapon}</td>
                  <td className={`${td} text-right`}>{w.kills}</td>
                  <td className={`${td} text-right text-muted`}>{formatDistance(w.longestM)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>

      <Panel
        title={player ? `Kills e mortes de ${player}` : "Últimas kills"}
        action={
          player && (
            <Link href={{ pathname: "/", query: server ? { servidor: server } : {} }} className="text-sm text-muted hover:text-foreground">
              Limpar filtro ✕
            </Link>
          )
        }
      >
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className={th}>Quando</th>
              <th className={th}>Killer</th>
              <th className={th}>Vítima</th>
              <th className={`${th} text-right`}>Distância</th>
              <th className={th}>Arma</th>
              {multi && !server && <th className={th}>Servidor</th>}
            </tr>
          </thead>
          <tbody>
            {kills.map((k) => (
              <tr key={k.id} className="border-t border-border">
                <td className={`${td} whitespace-nowrap text-muted`}>{formatDateTime(k.occurredAt)}</td>
                <td className={`px-4 py-2 ${player && k.killer === player ? "text-ok" : ""}`}>
                  <PlayerLink name={k.killer} server={server} />
                </td>
                <td className={`px-4 py-2 ${player && k.victim === player ? "text-accent" : ""}`}>
                  <PlayerLink name={k.victim} server={server} />
                </td>
                <td className={`${td} text-right`}>{formatDistance(k.distanceM)}</td>
                <td className="px-4 py-2" title={k.weaponRaw}>
                  {k.weapon}
                </td>
                {multi && !server && (
                  <td className="whitespace-nowrap px-4 py-2 text-muted">{serverName(k.channelId, settings)}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="grid animate-pulse grid-cols-2 gap-3 lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="h-24 rounded-lg border border-border bg-surface" />
      ))}
    </div>
  );
}
