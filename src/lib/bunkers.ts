import { getState, setState } from "./db";
import { isMultiServer, type DiscordServer, type Settings } from "./settings";

// GUARDIAN keeps one message in the bunker channel and edits it: one embed per bunker, titled
// "Bunker A1", with one of these descriptions:
//   "**🟢 Ativo** · fecha <t:1794785074:R> · <t:1794785074:t>"          open
//   "**🟡 Perto de fechar** · fecha <t:...:R> · <t:...:t>"              open, about to close
//   "**🔵 Ativacao proxima** · abre <t:...:R> · <t:...:t>"              about to open
//   "**🔴 Inativo** · abre <t:...:R> · <t:...:t>"                       closed
//   "**⚪ Dados temporariamente desatualizados** · Aguardando novo snapshot."
export type BunkerStatus = "active" | "closing" | "opening" | "inactive" | "unknown";

export type Bunker = {
  name: string; // "A1"
  status: BunkerStatus;
  closesAt: number | null; // epoch ms, when active or closing
  opensAt?: number | null; // epoch ms, when opening or inactive
};

// `at` is when this app read the board; `updatedAt` is when GUARDIAN last edited it.
export type BunkerSnapshot = { at: string; updatedAt?: string; bunkers: Bunker[] };

type DiscordEmbedLike = { title?: string; description?: string };
type MessageLike = { embeds?: DiscordEmbedLike[]; timestamp?: string; edited_timestamp?: string | null };

const STALE = /desatualizad|aguardando/iu;
const CLOSING = /🟡|perto de fechar/iu;
const OPENING = /🔵|ativa[cç][aã]o\s+pr[oó]xima/iu;
const ACTIVE = /🟢|\bativo\b/iu;
const STAMP = /<t:(\d+)(?::[a-zA-Z])?>/;

function readStatus(description: string, stamp: number | null): BunkerStatus {
  if (STALE.test(description)) return "unknown";
  if (CLOSING.test(description) && stamp) return "closing";
  if (OPENING.test(description) && stamp) return "opening";
  if (ACTIVE.test(description) && stamp) return "active";
  return "inactive";
}

export function parseBunkers(messages: MessageLike[]): Bunker[] {
  const bunkers: Bunker[] = [];
  for (const message of messages) {
    for (const embed of message.embeds ?? []) {
      const title = embed.title?.match(/^\s*bunker\s+(.+?)\s*$/iu);
      if (!title) continue;
      const description = embed.description ?? "";
      const match = description.match(STAMP);
      const stamp = match ? Number(match[1]) * 1000 : null;
      const status = readStatus(description, stamp);
      const open = status === "active" || status === "closing";
      bunkers.push({
        name: title[1].toUpperCase(),
        status,
        closesAt: open ? stamp : null,
        opensAt: status === "opening" || status === "inactive" ? stamp : null,
      });
    }
    // The newest message with bunkers is the board.
    if (bunkers.length) break;
  }
  return bunkers.sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { numeric: true }));
}

// When the board message was last edited (or posted, if never edited).
export function boardUpdatedAt(messages: MessageLike[]): string | null {
  const board = messages.find((m) => parseBunkers([m]).length);
  return board ? (board.edited_timestamp ?? board.timestamp ?? null) : null;
}

const snapshotKey = (channelId: string) => `bunkers:${channelId}`;

export function getSnapshot(channelId: string): BunkerSnapshot | null {
  const stored = getState(snapshotKey(channelId));
  return stored ? (JSON.parse(stored) as BunkerSnapshot) : null;
}

// Bunkers that are open at `now` (including the ones about to close). A bunker whose time already
// passed is closed, even if the board has not been edited yet.
export const activeBunkers = (bunkers: Bunker[], now: number) =>
  bunkers.filter((b) => (b.status === "active" || b.status === "closing") && b.closesAt !== null && b.closesAt > now);

// The board says "outdated" while it waits for a new snapshot; a bunker that was open keeps its
// closing time until it passes.
function mergeWithPrevious(current: Bunker[], previous: Bunker[], now: number): Bunker[] {
  return current.map((bunker) => {
    if (bunker.status !== "unknown") return bunker;
    const before = previous.find((b) => b.name === bunker.name);
    return before && activeBunkers([before], now).length ? before : bunker;
  });
}

const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
const at = (ms: number) => clock.format(new Date(ms));

export function formatRemaining(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 1) return "menos de 1 min";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h}h ${m}min` : `${h}h`) : `${m} min`;
}

const closesIn = (b: Bunker, now: number) => `fecha em ${formatRemaining(b.closesAt! - now)} (às ${at(b.closesAt!)})`;
const opensIn = (b: Bunker, now: number) => `abre em ${formatRemaining(b.opensAt! - now)} (às ${at(b.opensAt!)})`;

// What each bunker is at `now`, as the board shows it (an expired time no longer counts).
type Phase = "active" | "closing" | "opening" | null;

function phaseOf(bunker: Bunker, now: number): { phase: Phase; time: number | null } {
  if ((bunker.status === "active" || bunker.status === "closing") && bunker.closesAt && bunker.closesAt > now) {
    return { phase: bunker.status, time: bunker.closesAt };
  }
  if (bunker.status === "opening" && bunker.opensAt && bunker.opensAt > now) return { phase: "opening", time: bunker.opensAt };
  return { phase: null, time: null };
}

const header = (server: DiscordServer, settings: Settings) => (isMultiServer(settings) ? [`🖥️ *${server.name.toUpperCase()}*`] : []);
const updatedLine = (snapshot: BunkerSnapshot) => `🕒 Última atualização: ${at(Date.parse(snapshot.updatedAt ?? snapshot.at))}`;

export function formatBunkerStatus(server: DiscordServer, snapshot: BunkerSnapshot | null, settings: Settings, now: number): string {
  const lines = [...header(server, settings), "🏚️ *BUNKERS*"];
  if (!snapshot) return [...lines, "Ainda não li o canal de bunkers."].join("\n");

  const list = snapshot.bunkers.map((bunker) => ({ bunker, ...phaseOf(bunker, now) }));
  const inPhase = (phase: Phase) => list.filter((x) => x.phase === phase).map((x) => x.bunker);
  const [active, closing, opening] = [inPhase("active"), inPhase("closing"), inPhase("opening")];
  if (!active.length && !closing.length) lines.push("Nenhum bunker ativo agora.");
  for (const b of active) lines.push(`🟢 *Bunker ${b.name}*: ${closesIn(b, now)}`);
  for (const b of closing) lines.push(`🟡 *Bunker ${b.name}*: perto de fechar · ${closesIn(b, now)}`);
  for (const b of opening) lines.push(`🔵 *Bunker ${b.name}*: ativação próxima · ${opensIn(b, now)}`);

  const closed = list.filter((x) => x.phase === null && x.bunker.status !== "unknown");
  for (const { bunker } of closed) {
    lines.push(bunker.opensAt && bunker.opensAt > now ? `🔴 *Bunker ${bunker.name}*: fechado · ${opensIn(bunker, now)}` : `🔴 *Bunker ${bunker.name}*: fechado`);
  }
  const stale = list.filter((x) => x.phase === null && x.bunker.status === "unknown").map((x) => x.bunker.name);
  if (stale.length) lines.push(`⚪ Sem dados: ${stale.join(", ")}`);
  lines.push(updatedLine(snapshot));
  return lines.join("\n");
}

// "!bunker": every server that has a bunker channel.
export function bunkerReply(settings: Settings, now: number): string {
  const servers = settings.servers.filter((server) => server.bunkerChannelId);
  if (!servers.length) return "Nenhum canal de bunkers configurado. Coloque o ID em Configurações.";
  return servers
    .map((server) => formatBunkerStatus(server, getSnapshot(server.bunkerChannelId!), settings, now))
    .join("\n\n");
}

// Saves what the board says now to SQLite for the !bunker command.
export function updateBunkers(server: DiscordServer, messages: MessageLike[], now = Date.now()): boolean {
  const channelId = server.bunkerChannelId;
  if (!channelId) return false;

  const parsed = parseBunkers(messages);
  if (!parsed.length) return false;
  const updatedAt = boardUpdatedAt(messages);
  const previous = getSnapshot(channelId);
  const bunkers = mergeWithPrevious(parsed, previous?.bunkers ?? [], now);
  setState(
    snapshotKey(channelId),
    JSON.stringify({ at: new Date(now).toISOString(), updatedAt: updatedAt ?? undefined, bunkers } satisfies BunkerSnapshot),
  );
  return true;
}
