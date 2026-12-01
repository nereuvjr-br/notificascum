import { getDb } from "./db";
import { clanMatch } from "./clan";
import { getPlayerEventsUpTo } from "./kills";
import { getSettings, isMultiServer, serverName, type Settings } from "./settings";
import type { Kill } from "./types";
import { getSession, isWhatsAppConfigured, sendText } from "./whatsapp";

const MAX_ATTEMPTS = 3;
const RETRY_WINDOW_HOURS = 6;

const normalize = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

// Each server has its own clan list, so the same name can be a member on one and not on the other.
// Names close to a member's also count, unless that is turned off (see clan.ts).
export function isClanMember(name: string, settings: Settings, channelId: string | null): boolean {
  return clanMatch(name, settings, channelId) !== null;
}

export const isSamePlayer = (a: string, b: string) => normalize(a) === normalize(b);

// Suicides, friendly fire and trap/mine kills stay out of every kill, death and KD count.
export function countsForKd(
  kill: Pick<Kill, "killer" | "victim" | "channelId" | "weapon" | "weaponRaw">,
  settings: Settings,
): boolean {
  if (isSamePlayer(kill.killer, kill.victim)) return false;
  if (isTrapWeapon(kill, settings)) return false;
  return !(isClanMember(kill.killer, settings, kill.channelId) && isClanMember(kill.victim, settings, kill.channelId));
}

export function isTrapWeapon(kill: Pick<Kill, "weapon" | "weaponRaw">, settings: Settings): boolean {
  const haystack = `${kill.weapon} ${kill.weaponRaw}`.toLowerCase();
  return settings.trapKeywords.some((keyword) => haystack.includes(keyword.toLowerCase()));
}

// A kill is notified once, whether the clan member is the killer, the victim or both.
export function shouldNotify(kill: Kill, settings: Settings): boolean {
  if (settings.trapsOnly && !isTrapWeapon(kill, settings)) return false;
  return (
    (settings.notifyKills && isClanMember(kill.killer, settings, kill.channelId)) ||
    (settings.notifyDeaths && isClanMember(kill.victim, settings, kill.channelId))
  );
}

// AI killers: "NPC Guard Level 5 Radiation" on Hell Island, "Guard Lvl 4 (NPC)" on ALPHA.
const NPC_NAME = /^NPC\s+\S+|\(NPC\)$/i;

export const isNpc = (name: string) => NPC_NAME.test(name.trim());

const NOT_COUNTED = "Não conta no placar.";

// Title and sentence for each kind of kill. Names arrive already bolded for WhatsApp.
const MESSAGES = {
  kill: ["🟢 *KILL DO CLÃ*", (k, v) => `${k} matou ${v}.`],
  death: ["🔴 *MORTE NO CLÃ*", (k, v) => `${v} foi morto por ${k}.`],
  raid: ["🚨 *ALERTA DE RAID* 🚨", (k, v) => `${v} morreu na armadilha de ${k}.\nTem alguém de fora na base!\n${NOT_COUNTED}`],
  trapDeath: ["🔴 *MORTE POR ARMADILHA*", (k, v) => `${v} morreu na armadilha de ${k}.\n${NOT_COUNTED}`],
  npc: ["🤖 *MORTE PARA NPC*", (k, v) => `${v} foi morto por ${k}.`],
  friendly: ["🟡 *FOGO AMIGO*", (k, v) => `${k} matou ${v}.\n${NOT_COUNTED}`],
  trapFriendly: ["🟡 *FOGO AMIGO (ARMADILHA)*", (k, v) => `${v} morreu na armadilha de ${k}.\n${NOT_COUNTED}`],
  self: ["⚪ *SUICÍDIO*", (k) => `${k} se matou.\n${NOT_COUNTED}`],
  trapSelf: ["⚪ *MORREU NA PRÓPRIA ARMADILHA*", (k) => `${k} morreu na própria armadilha.\n${NOT_COUNTED}`],
} satisfies Record<string, [title: string, line: (killer: string, victim: string) => string]>;

const timeFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

const STREAK_WINDOW_MS = 12 * 60 * 60 * 1000;

// Counts consecutive valid kills by `kill.killer` in the last 12h before dying (including `kill`).
export function getKillStreak(kill: Kill, settings: Settings): number {
  if (!countsForKd(kill, settings)) return 0;
  if (!isClanMember(kill.killer, settings, kill.channelId) || isNpc(kill.victim)) return 0;

  const sinceIso = new Date(new Date(kill.occurredAt).getTime() - STREAK_WINDOW_MS).toISOString();
  const events = getPlayerEventsUpTo(kill.killer, sinceIso, kill.occurredAt, kill.id, kill.channelId);
  let streak = 0;
  for (const event of events) {
    if (isSamePlayer(event.victim, kill.killer)) break;
    if (isSamePlayer(event.killer, kill.killer) && countsForKd(event, settings) && !isNpc(event.victim)) {
      streak++;
    }
  }
  return streak;
}

export function formatKillMessage(kill: Kill, settings: Settings, streak = 0): string {
  const distance = kill.distanceM ? ` · ${kill.distanceM.toLocaleString("pt-BR")} m` : "";
  const selfKill = isSamePlayer(kill.killer, kill.victim);
  const clanKiller = isClanMember(kill.killer, settings, kill.channelId);
  const clanVictim = isClanMember(kill.victim, settings, kill.channelId);
  const npc = clanVictim && isNpc(kill.killer);
  const trap = !npc && isTrapWeapon(kill, settings);

  // An outsider dying to a clan trap means someone is at the base, so that one is a raid alert.
  const kind: keyof typeof MESSAGES =
    npc ? "npc"
    : selfKill ? (trap ? "trapSelf" : "self")
    : clanKiller && clanVictim ? (trap ? "trapFriendly" : "friendly")
    : clanKiller ? (trap ? "raid" : "kill")
    : trap ? "trapDeath"
    : "death";
  const [title, line] = MESSAGES[kind];
  const streakLine =
    streak >= 5 ? [`🔥🔥 *MONSTRO! ${streak} kills seguidas!*`]
    : streak >= 3 ? [`🔥 *SEQUÊNCIA: ${streak} kills seguidas!*`]
    : [];

  // With more than one server, the server comes first, so it shows in the phone notification.
  return [
    ...(isMultiServer(settings) ? [`🖥️ *${serverName(kill.channelId, settings).toUpperCase()}*`] : []),
    title,
    line(`*${kill.killer}*`, `*${kill.victim}*`),
    ...streakLine,
    `${trap ? "🪤 Armadilha" : "🔫 Arma"}: ${kill.weapon}${distance}`,
    ...(kill.sector ? [`📍 Setor: ${kill.sector}`] : []),
    `🕒 ${timeFormat.format(new Date(kill.occurredAt))}`,
  ].join("\n");
}

export function queueNotifications(kills: Kill[]): number {
  const settings = getSettings();
  if (!settings.notifyEnabled || !settings.chatId) return 0;
  const insert = getDb().prepare(
    "INSERT OR IGNORE INTO notifications (kill_id, chat_id, text) VALUES (?, ?, ?)",
  );
  let queued = 0;
  for (const kill of kills) {
    if (!shouldNotify(kill, settings)) continue;
    const streak = getKillStreak(kill, settings);
    queued += Number(insert.run(kill.id, settings.chatId, formatKillMessage(kill, settings, streak)).changes);
  }
  return queued;
}

// Sends queued notifications. While WhatsApp is disconnected they stay queued (for up to
// RETRY_WINDOW_HOURS); a send that fails on a connected session is retried MAX_ATTEMPTS times.
export async function deliverPendingNotifications(): Promise<{ sent: number; failed: number }> {
  if (!isWhatsAppConfigured()) return { sent: 0, failed: 0 };
  const session = await getSession().catch(() => null);
  if (session?.status !== "WORKING") return { sent: 0, failed: 0 };
  const db = getDb();
  const pending = db
    .prepare(`
      SELECT id, chat_id, text FROM notifications
      WHERE status IN ('pending', 'failed') AND attempts < ?
        AND created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
      ORDER BY id
    `)
    .all(MAX_ATTEMPTS, `-${RETRY_WINDOW_HOURS} hours`);

  let sent = 0;
  let failed = 0;
  for (const row of pending) {
    try {
      await sendText(String(row.chat_id), String(row.text));
      db.prepare(
        "UPDATE notifications SET status = 'sent', attempts = attempts + 1, error = NULL, sent_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
      ).run(row.id);
      sent++;
    } catch (error) {
      db.prepare("UPDATE notifications SET status = 'failed', attempts = attempts + 1, error = ? WHERE id = ?").run(
        error instanceof Error ? error.message : String(error),
        row.id,
      );
      failed++;
    }
  }
  return { sent, failed };
}

export type NotificationRow = {
  id: number;
  status: string;
  attempts: number;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  killer: string;
  victim: string;
  weapon: string;
  occurredAt: string;
};

export function getRecentNotifications(limit = 20): NotificationRow[] {
  return getDb()
    .prepare(`
      SELECT n.id, n.status, n.attempts, n.error, n.created_at, n.sent_at,
             k.killer, k.victim, k.weapon, k.occurred_at
      FROM notifications n JOIN kills k ON k.id = n.kill_id
      ORDER BY n.id DESC LIMIT ?
    `)
    .all(limit)
    .map((r) => ({
      id: Number(r.id),
      status: String(r.status),
      attempts: Number(r.attempts),
      error: r.error == null ? null : String(r.error),
      createdAt: String(r.created_at),
      sentAt: r.sent_at == null ? null : String(r.sent_at),
      killer: String(r.killer),
      victim: String(r.victim),
      weapon: String(r.weapon),
      occurredAt: String(r.occurred_at),
    }));
}
