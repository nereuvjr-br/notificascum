import { envChannelIds, getDb } from "./db";

// A Discord server: its kill-feed channel, the short name shown in WhatsApp, the clan members as
// that server's kill feed writes them (each server has its own names) and names that look like a
// member but are not.
export type DiscordServer = {
  channelId: string;
  name: string;
  members: string[];
  excluded: string[];
  /** Channel where the bot lists the active bunkers (optional). */
  bunkerChannelId?: string;
  /** DM channel or channel where GUARDIAN sends lockpick/raid alerts (optional). */
  raidChannelId?: string;
};

export type Settings = {
  /** Kill-feed channels read every minute, in this order. */
  servers: DiscordServer[];
  notifyEnabled: boolean;
  chatId: string;
  /** Notify when a clan member is the killer. */
  notifyKills: boolean;
  /** Notify when a clan member is the victim. */
  notifyDeaths: boolean;
  /** Only notify when the weapon matches one of `trapKeywords`. */
  trapsOnly: boolean;
  /** Send the day's kills, deaths and KD every hour, when they changed. */
  reportEnabled: boolean;
  /** Answer !rank, !stats, !vs and !ajuda in the notification chat. */
  commandsEnabled: boolean;
  /** Also count names close to a member's (tag dropped, a letter changed) as clan members. */
  approximateNames: boolean;
  trapKeywords: string[];
};

// GARRA roster from the in-game clan screen (14/15 members).
const DEFAULT_CLAN_MEMBERS = [
  "GARRA PredadoR",
  "GARRA KarrasKooh",
  "GARRA GUSTAVO",
  "GARRA RoooX",
  "GARRA Bordim",
  "GARRA TKSMANO",
  "GARRA paxz",
  "GARRA VALENTIN",
  "Garra jotinha",
  "GARRA pombo",
  "Tiiujunk",
  "DGэямAИØ",
  "GARRA TioUltado",
  "MTF Solo",
];

const DEFAULT_TRAP_KEYWORDS = ["Mine", "Claymore", "Trap", "Tripwire", "Stake", "Punji", "Bomb"];

function read(key: string): string | null {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? String(row.value) : null;
}

function write(key: string, value: string): void {
  getDb()
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

// Before each server had its own roster there was a single list ("clan_members"). It belonged to
// the first server (Hell Island); other servers start empty.
function readServers(): DiscordServer[] {
  const stored = read("discord_servers");
  const list: Partial<DiscordServer>[] = stored
    ? JSON.parse(stored)
    : envChannelIds().map((channelId, i) => ({ channelId, name: `Servidor ${i + 1}` }));
  const legacy = () => {
    const members = read("clan_members");
    return members ? (JSON.parse(members) as string[]) : DEFAULT_CLAN_MEMBERS;
  };
  return list.map((server, i) => ({
    channelId: String(server.channelId),
    name: String(server.name),
    members: server.members ?? (i === 0 ? legacy() : []),
    excluded: server.excluded ?? [],
    ...(server.bunkerChannelId ? { bunkerChannelId: String(server.bunkerChannelId) } : {}),
    ...(server.raidChannelId ? { raidChannelId: String(server.raidChannelId) } : {}),
  }));
}

export function getSettings(): Settings {
  const keywords = read("trap_keywords");
  return {
    servers: readServers(),
    notifyEnabled: read("notify_enabled") !== "0",
    chatId: read("whatsapp_chat_id") ?? "",
    notifyKills: read("notify_kills") !== "0",
    notifyDeaths: read("notify_deaths") === "1",
    trapsOnly: read("traps_only") !== "0",
    reportEnabled: read("report_enabled") !== "0",
    commandsEnabled: read("commands_enabled") !== "0",
    approximateNames: read("approximate_names") !== "0",
    trapKeywords: keywords ? (JSON.parse(keywords) as string[]) : DEFAULT_TRAP_KEYWORDS,
  };
}

export function saveSettings(settings: Settings): void {
  const db = getDb();
  db.exec("BEGIN");
  try {
    write("discord_servers", JSON.stringify(settings.servers));
    write("notify_enabled", settings.notifyEnabled ? "1" : "0");
    write("whatsapp_chat_id", settings.chatId);
    write("notify_kills", settings.notifyKills ? "1" : "0");
    write("notify_deaths", settings.notifyDeaths ? "1" : "0");
    write("traps_only", settings.trapsOnly ? "1" : "0");
    write("report_enabled", settings.reportEnabled ? "1" : "0");
    write("commands_enabled", settings.commandsEnabled ? "1" : "0");
    write("approximate_names", settings.approximateNames ? "1" : "0");
    write("trap_keywords", JSON.stringify(settings.trapKeywords));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Where placar and commands look: each server on its own, or every kill when none is configured.
export type ServerScope = { channelId: string | null; name: string };

export const serverScopes = (settings: Settings): ServerScope[] =>
  settings.servers.length ? settings.servers : [{ channelId: null, name: "" }];

// Server names only matter when there is more than one.
export const isMultiServer = (settings: Settings) => settings.servers.length > 1;

// Clan members of a server; kills saved without a server use every server's list.
export function clanMembersOf(settings: Settings, channelId: string | null): string[] {
  if (channelId === null) return settings.servers.flatMap((server) => server.members);
  return settings.servers.find((server) => server.channelId === channelId)?.members ?? [];
}

export function excludedOf(settings: Settings, channelId: string | null): string[] {
  if (channelId === null) return settings.servers.flatMap((server) => server.excluded);
  return settings.servers.find((server) => server.channelId === channelId)?.excluded ?? [];
}

export function serverName(channelId: string | null, settings: Settings): string {
  return settings.servers.find((server) => server.channelId === channelId)?.name ?? (channelId ? `Canal ${channelId}` : "Sem servidor");
}

export type ServerForm = {
  channelId: string;
  name: string;
  members: string;
  excluded: string;
  bunkerChannelId?: string;
  raidChannelId?: string;
};

// Server blocks from the settings form. A block without a channel ID is skipped (that is how a
// server is removed), unless it has a name or members, which means the ID was forgotten.
export function parseServerForm(blocks: ServerForm[]): { servers: DiscordServer[] } | { error: string } {
  const servers: DiscordServer[] = [];
  for (const block of blocks) {
    const channelId = block.channelId.trim();
    const name = block.name.trim().replace(/\s+/g, " ");
    const members = parseList(block.members);
    const excluded = parseList(block.excluded);
    if (!channelId) {
      if (name || members.length || excluded.length) return { error: `Informe o ID do canal do servidor ${name || "novo"}.` };
      continue;
    }
    if (!/^\d{15,22}$/.test(channelId)) return { error: `ID de canal inválido: "${channelId}". Use só os números.` };
    if (servers.some((server) => server.channelId === channelId)) return { error: `O canal ${channelId} aparece duas vezes.` };
    const bunkerChannelId = (block.bunkerChannelId ?? "").trim();
    if (bunkerChannelId && !/^\d{15,22}$/.test(bunkerChannelId)) return { error: `ID do canal de bunkers inválido: "${bunkerChannelId}". Use só os números.` };
    const raidChannelId = (block.raidChannelId ?? "").trim();
    if (raidChannelId && !/^\d{15,22}$/.test(raidChannelId)) return { error: `ID do canal de raid/alertas inválido: "${raidChannelId}". Use só os números.` };
    servers.push({
      channelId,
      name: name || `Servidor ${servers.length + 1}`,
      members,
      excluded,
      ...(bunkerChannelId ? { bunkerChannelId } : {}),
      ...(raidChannelId ? { raidChannelId } : {}),
    });
  }
  if (!servers.length) return { error: "Informe pelo menos um servidor do Discord." };
  if (!servers.some((server) => server.members.length)) return { error: "A lista de membros do clã está vazia." };
  return { servers };
}

// Splits a textarea into trimmed, non-empty, de-duplicated entries.
export function parseList(text: string, separators = /\r?\n/): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const raw of text.split(separators)) {
    const item = raw.trim().replace(/\s+/g, " ");
    if (item && !seen.has(item.toLowerCase())) {
      seen.add(item.toLowerCase());
      items.push(item);
    }
  }
  return items;
}
