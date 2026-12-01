import { bunkerReply } from "./bunkers";
import { getDb, getState } from "./db";
import { checkDiscordHealth, getSyncStatus } from "./discord";
import { getPlayerNames } from "./kills";
import { isSamePlayer } from "./notify";
import { formatScoreboard, getServerScores, type Period } from "./report";
import { getSettings, isMultiServer, serverScopes, type Settings } from "./settings";
import {
  findPlayer,
  formatHeadToHead,
  formatPlayerStats,
  formatRecentClanKills,
  formatRecords,
  formatWeaponRanking,
  getHeadToHead,
  getPlayerStats,
  type PlayerLookup,
} from "./stats";
import { getSession, sendText } from "./whatsapp";

export type IncomingMessage = { id: string; chatId: string; body: string; timestamp: number };

export function helpText(settings: Settings): string {
  const names = settings.servers.map((server) => `*${server.name}*`);
  const multi = names.length > 1;
  const where = multi ? ` de ${names.slice(0, -1).join(", ")} e ${names.at(-1)}` : " do Discord";
  return [
    "🤖 *COMANDOS DO BOT*",
    "",
    "*!rank* — placar do clã hoje",
    "*!rank semana* — placar da semana (desde segunda)",
    "*!rank mes* — placar do mês",
    "*!stats nome* — kills, mortes e KD de um jogador hoje, na semana e no mês",
    "   Ex.: *!stats paxz* (não precisa do nome completo)",
    "*!vs nome x nome* — quantas vezes um jogador matou o outro (hoje, semana, mês e total)",
    "   Ex.: *!vs paxz x fulano*",
    "*!recordes* — maior kill do mês/história, recorde em 1 dia e arma mais mortal",
    "*!armas* ou *!armas nome* — ranking de armas com média e distância máxima",
    "*!ultimas* (ou *!ultimas 10*) — últimas 5 a 10 kills/mortes do clã",
    "*!bunker* — bunkers ativos e quanto tempo falta para fechar",
    "*!status* — verifica conexões (Discord, WhatsApp) e saúde do sistema",
    "*!ajuda* — esta mensagem",
    "",
    "ℹ️ *Como funciona*",
    `• O bot lê o kill-feed${where} a cada minuto e avisa aqui as kills e mortes do clã.`,
    ...(multi ? ["• Cada servidor tem o seu placar. Avisos, !rank, !stats e !vs dizem de qual servidor é."] : []),
    "• 🚨 *Alerta de raid*: alguém de fora morreu numa armadilha do clã.",
    "• O placar do dia sai na virada de cada hora, só quando muda.",
    "• KD = kills ÷ mortes. Fogo amigo, suicídio e mortes por armadilhas não contam.",
  ].join("\n");
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

const PERIOD_WORDS: Record<string, Period> = {
  "": "day", hoje: "day", dia: "day",
  semana: "week", semanal: "week",
  mes: "month", mensal: "month",
};

const VS_USAGE = "Use *!vs nome x nome*. Ex.: *!vs paxz x fulano*";
const VS_SEPARATOR = /\s+(?:x|vs\.?|versus|contra)\s+|\s*,\s*/giu;

function describeMiss(query: string, found: PlayerLookup): string {
  if ("options" in found) return `Achei mais de um jogador com "${query}": ${found.options.join(", ")}. Escreva mais do nome.`;
  return `Não achei nenhum jogador com "${query}" no kill-feed.`;
}

type Lookup = (query: string) => PlayerLookup;

// Reads "a x b", "a vs b", "a contra b" or "a, b". Without a separator ("!vs paxz pombo") it tries
// every split between words and takes it when only one finds both players.
function findTwoPlayers(args: string, lookup: Lookup): { players: [string, string] } | { error: string } {
  const bySeparator = [...args.matchAll(VS_SEPARATOR)]
    .map((m): [string, string] => [args.slice(0, m.index).trim(), args.slice(m.index + m[0].length).trim()])
    .filter(([left, right]) => left && right);
  const words = args.split(/\s+/);
  const splits = bySeparator.length
    ? bySeparator
    : words.slice(1).map((_, i): [string, string] => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")]);

  const tries = splits.map((split) => ({ split, found: split.map(lookup) }));
  const pairs = new Map<string, [string, string]>();
  for (const { found } of tries) {
    if ("player" in found[0] && "player" in found[1]) {
      pairs.set(`${found[0].player}|${found[1].player}`, [found[0].player, found[1].player]);
    }
  }
  if (pairs.size === 1 || (pairs.size && bySeparator.length)) return { players: [...pairs.values()][0] };
  if (pairs.size) return { error: `Não deu pra saber onde termina um nome e começa o outro. ${VS_USAGE}` };
  if (!bySeparator.length) return { error: VS_USAGE };

  const { split, found } = tries[0];
  const misses = found.flatMap((result, i) => ("player" in result ? [] : [describeMiss(split[i], result)]));
  return { error: misses.join("\n") };
}

// Stats of the player on every server where the name is found.
function statsReply(args: string, now: Date, settings: Settings): string {
  const multi = isMultiServer(settings);
  const lookups = serverScopes(settings).map((scope) => ({ scope, found: findPlayer(args, settings, scope.channelId) }));
  const blocks = lookups.flatMap(({ scope, found }) =>
    "player" in found
      ? [formatPlayerStats(getPlayerStats(found.player, now, settings, scope.channelId), now, settings, multi ? scope.name : undefined)]
      : [],
  );
  if (blocks.length) return blocks.join("\n\n");

  const options = [...new Set(lookups.flatMap(({ found }) => ("options" in found ? found.options : [])))].slice(0, 8);
  if (options.length) return ["Achei mais de um jogador. Qual deles?", ...options.map((name) => `• !stats ${name}`)].join("\n");
  // A clan member who never showed up in any kill feed.
  const clan = findPlayer(args, settings);
  if ("player" in clan) return `*${clan.player}* ainda não aparece no kill-feed.`;
  return `Não achei nenhum jogador com "${args}" no kill-feed.`;
}

// Head-to-head on every server where both players are found. Servers where they never met are
// only shown when no server has a kill between them.
function versusReply(args: string, now: Date, settings: Settings): string {
  const multi = isMultiServer(settings);
  const matches = serverScopes(settings).flatMap((scope) => {
    const found = findTwoPlayers(args, (query) => findPlayer(query, settings, scope.channelId));
    return "players" in found && !isSamePlayer(...found.players) ? [{ scope, players: found.players }] : [];
  });

  if (!matches.length) {
    const found = findTwoPlayers(args, (query) => findPlayer(query, settings));
    if ("error" in found) return found.error;
    if (isSamePlayer(...found.players)) return "Escolha dois jogadores diferentes.";
    const names = getPlayerNames();
    const missing = found.players.find((player) => !names.some((name) => isSamePlayer(name, player)));
    if (missing) return `*${missing}* ainda não aparece no kill-feed.`;
    return `*${found.players[0]}* e *${found.players[1]}* não aparecem no mesmo servidor.`;
  }

  const results = matches.map((match) => ({ ...match, h2h: getHeadToHead(match.players, now, match.scope.channelId) }));
  const met = results.filter(({ h2h }) => h2h.score.all[0] + h2h.score.all[1] > 0);
  return (met.length ? met : results.slice(0, 1))
    .map(({ scope, h2h }) => formatHeadToHead(h2h, now, settings, multi ? scope.name : undefined))
    .join("\n\n");
}

// Checks system health: Discord API, WAHA session, DB counts and poller status.
async function statusReply(settings: Settings, now: Date): Promise<string> {
  const [discord, sessionResult] = await Promise.all([
    checkDiscordHealth().catch((err) => ({
      configured: true,
      ok: false,
      user: undefined,
      tokenType: "user" as const,
      error: err instanceof Error ? err.message : String(err),
      channels: [],
    })),
    getSession().catch((err) => ({
      status: "FAILED" as const,
      me: null,
      error: err instanceof Error ? err.message : String(err),
    })),
  ]);

  const db = getDb();
  const totalKills = (db.prepare("SELECT count(*) as count FROM kills").get() as { count: number })?.count ?? 0;
  const pendingNotifs =
    (db.prepare("SELECT count(*) as count FROM notifications WHERE status = 'pending'").get() as { count: number })
      ?.count ?? 0;
  const sentNotifs =
    (db.prepare("SELECT count(*) as count FROM notifications WHERE status = 'sent'").get() as { count: number })
      ?.count ?? 0;
  const failedNotifs =
    (db.prepare("SELECT count(*) as count FROM notifications WHERE status = 'failed'").get() as { count: number })
      ?.count ?? 0;

  const syncStatus = getSyncStatus();
  let lastSyncDesc = "Nunca";
  if (syncStatus.lastSyncAt) {
    const syncDate = new Date(syncStatus.lastSyncAt);
    const diffSec = Math.max(0, Math.round((now.getTime() - syncDate.getTime()) / 1000));
    const timeAgo =
      diffSec < 60 ? `há ${diffSec}s`
      : diffSec < 3600 ? `há ${Math.floor(diffSec / 60)}m`
      : `há ${Math.floor(diffSec / 3600)}h`;
    const formatted = syncDate.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZone: "America/Sao_Paulo",
    });
    lastSyncDesc = `${formatted} (${timeAgo})`;
  }

  const lines: string[] = ["📊 *STATUS DO SISTEMA*", ""];

  // 1. Discord
  if (!discord.configured) {
    lines.push("🤖 *Discord:* 🔴 Token não configurado");
  } else if (!discord.user) {
    lines.push(`🤖 *Discord:* 🔴 ${discord.error ?? "Erro de conexão"}`);
  } else {
    lines.push(`🤖 *Discord:* ${discord.ok ? "🟢 Conectado" : "🟡 Conectado com avisos"}`);
    lines.push(`• Conta: *${discord.user}* (${discord.tokenType === "bot" ? "Bot" : "User"})`);
    if (discord.channels.length) {
      lines.push("• Canais monitorados:");
      for (const ch of discord.channels) {
        const typeLabel = ch.type === "kill-feed" ? "Kill-feed" : ch.type === "bunker" ? "Bunkers" : "Raid/Guardian";
        const icon = ch.ok ? "🟢" : "🔴";
        const errSuffix = ch.ok ? "OK" : `Erro (${ch.error})`;
        lines.push(`  - ${ch.name} (${typeLabel}): ${icon} ${errSuffix}`);
      }
    } else {
      lines.push("• Canais: ⚠️ Nenhum canal configurado");
    }
  }

  lines.push("");

  // 2. WhatsApp (WAHA)
  const wahaOk = sessionResult.status === "WORKING";
  if (wahaOk) {
    lines.push("📱 *WhatsApp (WAHA):* 🟢 Conectado");
    const name =
      sessionResult.me?.pushName ? `${sessionResult.me.pushName} (${sessionResult.me.id})` : sessionResult.me?.id;
    if (name) lines.push(`• Sessão: *${name}*`);
  } else {
    const err = "error" in sessionResult && sessionResult.error ? ` (${sessionResult.error})` : "";
    lines.push(`📱 *WhatsApp (WAHA):* 🔴 ${sessionResult.status}${err}`);
  }
  lines.push(`• Grupo de destino: ${settings.chatId ? "🟢 Configurado" : "🔴 Não definido"}`);

  lines.push("");

  // 3. Sincronização & Poller
  const alertActive = getState("system_alert_active") === "1";
  const upSec = Math.floor(process.uptime());
  const upDays = Math.floor(upSec / 86_400);
  const upHours = Math.floor((upSec % 86_400) / 3600);
  const upMins = Math.floor((upSec % 3600) / 60);
  const uptimeStr = upDays ? `${upDays}d ${upHours}h ${upMins}m` : upHours ? `${upHours}h ${upMins}m` : `${upMins}m`;

  lines.push("🔄 *Sincronização:*");
  lines.push(`• Última leitura: ${lastSyncDesc}`);
  lines.push(`• Frequência: a cada ${syncStatus.pollSeconds}s · Uptime: ${uptimeStr}`);
  if (syncStatus.lastError) {
    lines.push(`• ⚠️ Último erro: ${syncStatus.lastError}`);
  }
  lines.push(`• Monitoramento: ${alertActive ? "🔴 Alerta ativo (parado)" : "🟢 Operando normalmente"}`);

  lines.push("");

  // 4. Banco de Dados & Notificações
  lines.push("💾 *Banco de Dados:*");
  lines.push(`• Kills registradas: *${totalKills.toLocaleString("pt-BR")}*`);
  lines.push(`• Avisos enviados: *${sentNotifs.toLocaleString("pt-BR")}*`);
  lines.push(`• Pendentes: *${pendingNotifs}* | Falhas: *${failedNotifs}*`);

  lines.push("");

  // 5. Configurações ativas
  lines.push("⚙️ *Recursos:*");
  const onOff = (val: boolean) => (val ? "✅" : "❌");
  lines.push(`• Notificar kills: ${onOff(settings.notifyKills)} | Mortes: ${onOff(settings.notifyDeaths)}`);
  lines.push(`• Apenas traps: ${onOff(settings.trapsOnly)} | Placar horário: ${onOff(settings.reportEnabled)}`);
  lines.push(`• Comandos no grupo: ${onOff(settings.commandsEnabled)}`);

  return lines.join("\n");
}

// Reply for a "!command", or null when the text is not a known command.
export async function runCommand(text: string, now: Date, settings: Settings): Promise<string | null> {
  const match = /^!(\p{L}+)\s*([\s\S]*)$/u.exec(text.trim());
  if (!match) return null;
  const args = match[2].trim();

  switch (fold(match[1])) {
    case "rank":
    case "ranking":
    case "placar": {
      const period = PERIOD_WORDS[fold(args)];
      if (!period) return "Use *!rank*, *!rank semana* ou *!rank mes*.";
      return formatScoreboard(getServerScores(period, now, settings), period, now);
    }
    case "stats":
    case "stat":
      return args ? statsReply(args, now, settings) : "Use *!stats nome do jogador*. Ex.: *!stats paxz*";
    case "vs":
    case "versus":
    case "confronto":
      return args ? versusReply(args, now, settings) : VS_USAGE;
    case "recordes":
    case "recorde":
    case "top":
      return formatRecords(now, settings);
    case "armas":
    case "arma":
      return formatWeaponRanking(args, settings);
    case "ultimas":
    case "ultima":
    case "feed": {
      const parsed = args ? Number.parseInt(args, 10) : 5;
      const count = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 10) : 5;
      return formatRecentClanKills(count, settings);
    }
    case "bunker":
    case "bunkers":
      return bunkerReply(settings, now.getTime());
    case "status":
    case "health":
    case "sistema":
    case "sistemas":
    case "ping":
      return await statusReply(settings, now);
    case "ajuda":
    case "help":
    case "comandos":
      return helpText(settings);
    default:
      return null;
  }
}

// Old messages can be replayed when WhatsApp reconnects; those are not answered.
const MAX_AGE_MS = 2 * 60_000;
// Keeps a flood of commands from making the account send dozens of messages.
const MAX_REPLIES_PER_MINUTE = 6;

const globalForCommands = globalThis as typeof globalThis & {
  __notificascumCommands?: { handled: Map<string, number>; replies: number[] };
};
const state = (globalForCommands.__notificascumCommands ??= { handled: new Map(), replies: [] });

// Answers commands sent in the chat that receives the notifications. Returns whether it replied.
export async function handleIncomingMessage(message: IncomingMessage, now = Date.now()): Promise<boolean> {
  if (!message.body.trimStart().startsWith("!")) return false;
  const settings = getSettings();
  if (!settings.commandsEnabled || !settings.chatId || message.chatId !== settings.chatId) return false;
  if (message.timestamp * 1000 < now - MAX_AGE_MS) return false;

  // WAHA may deliver the same message more than once.
  for (const [id, at] of state.handled) if (at < now - 10 * 60_000) state.handled.delete(id);
  if (state.handled.has(message.id)) return false;
  state.handled.set(message.id, now);

  const reply = await runCommand(message.body, new Date(now), settings);
  if (!reply) return false;
  state.replies = state.replies.filter((at) => at > now - 60_000);
  if (state.replies.length >= MAX_REPLIES_PER_MINUTE) return false;
  state.replies.push(now);
  await sendText(settings.chatId, reply, message.id);
  return true;
}
