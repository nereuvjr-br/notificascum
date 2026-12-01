import { io } from "next/cache";
import { getDb } from "./db";
import { countsForKd } from "./notify";
import { getSettings } from "./settings";
import type { Kill, NewKill, Overview, PlayerStats, WeaponStats } from "./types";

// Every query takes an optional kill-feed channel; without one it covers all servers.
type Channel = string | null | undefined;

// "AND channel_id = ?" and its parameter, or nothing when there is no channel.
function byChannel(channelId: Channel, prefix = "AND"): { sql: string; params: string[] } {
  return channelId ? { sql: ` ${prefix} channel_id = ?`, params: [channelId] } : { sql: "", params: [] };
}

// Same kill copied by hand and fetched from Discord must collapse into one row,
// so the key uses minute precision and ignores the source.
function dedupeKey(kill: NewKill): string {
  const key = [kill.occurredAt.slice(0, 16), kill.killer, kill.victim, kill.weaponRaw].join("|");
  return kill.channelId ? `${kill.channelId}|${key}` : key;
}

export function insertKills(kills: NewKill[]): { inserted: number; duplicates: number; newKills: Kill[] } {
  const db = getDb();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO kills
      (dedupe_key, occurred_at, killer, victim, distance_m, weapon, weapon_raw, message_id, source, channel_id, sector)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const newKills: Kill[] = [];
  db.exec("BEGIN");
  try {
    for (const k of kills) {
      const kill = { ...k, channelId: k.channelId ?? null, sector: k.sector ?? null };
      const result = insert.run(
        dedupeKey(kill), kill.occurredAt, kill.killer, kill.victim, kill.distanceM,
        kill.weapon, kill.weaponRaw, kill.messageId, kill.source, kill.channelId, kill.sector,
      );
      if (result.changes) newKills.push({ ...kill, id: Number(result.lastInsertRowid) });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { inserted: newKills.length, duplicates: kills.length - newKills.length, newKills };
}

export function getAllKills(): Kill[] {
  return getDb().prepare("SELECT * FROM kills ORDER BY occurred_at DESC, id DESC").all().map(toKill);
}

export function getKillsForChannel(channelId?: Channel, limit?: number): Kill[] {
  const channel = byChannel(channelId, "WHERE");
  const limitSql = limit ? " LIMIT ?" : "";
  const params = limit ? [...channel.params, limit] : channel.params;
  return getDb()
    .prepare(`SELECT * FROM kills${channel.sql} ORDER BY occurred_at DESC, id DESC${limitSql}`)
    .all(...params)
    .map(toKill);
}

export function getKillsBetween(fromIso: string, toIso: string, channelId?: Channel): Kill[] {
  const channel = byChannel(channelId);
  return getDb()
    .prepare(`SELECT * FROM kills WHERE occurred_at >= ? AND occurred_at < ?${channel.sql} ORDER BY occurred_at, id`)
    .all(fromIso, toIso, ...channel.params)
    .map(toKill);
}

// Recent kills/deaths involving `player` up to `(untilIso, untilId)` in reverse chronological order.
export function getPlayerEventsUpTo(
  player: string,
  sinceIso: string,
  untilIso: string,
  untilId: number,
  channelId?: Channel,
  limit = 40,
): Kill[] {
  const channel = byChannel(channelId);
  return getDb()
    .prepare(`
      SELECT * FROM kills
      WHERE occurred_at >= ?
        AND (occurred_at < ? OR (occurred_at = ? AND id <= ?))
        AND (LOWER(TRIM(killer)) = LOWER(TRIM(?)) OR LOWER(TRIM(victim)) = LOWER(TRIM(?)))${channel.sql}
      ORDER BY occurred_at DESC, id DESC
      LIMIT ?
    `)
    .all(sinceIso, untilIso, untilIso, untilId, player, player, ...channel.params, limit)
    .map(toKill);
}

// Kills where someone in one list of names killed someone in the other, oldest first.
export function getKillsBetweenNames(a: string[], b: string[], channelId?: Channel): Kill[] {
  if (!a.length || !b.length) return [];
  const list = (names: string[]) => names.map(() => "?").join(", ");
  const channel = byChannel(channelId);
  return getDb()
    .prepare(
      `SELECT * FROM kills
       WHERE ((killer IN (${list(a)}) AND victim IN (${list(b)})) OR (killer IN (${list(b)}) AND victim IN (${list(a)})))
       ${channel.sql}
       ORDER BY occurred_at, id`,
    )
    .all(...a, ...b, ...b, ...a, ...channel.params)
    .map(toKill);
}

// Every killer and victim name, as the kill feed writes them.
export function getPlayerNames(channelId?: Channel): string[] {
  const channel = byChannel(channelId, "WHERE");
  return getDb()
    .prepare(`SELECT killer AS name FROM kills${channel.sql} UNION SELECT victim FROM kills${channel.sql}`)
    .all(...channel.params, ...channel.params)
    .map((row) => String(row.name));
}

export function getFirstKillAt(channelId?: Channel): string | null {
  const channel = byChannel(channelId, "WHERE");
  const row = getDb().prepare(`SELECT MIN(occurred_at) AS first FROM kills${channel.sql}`).get(...channel.params);
  return row?.first == null ? null : String(row.first);
}

type Row = Record<string, unknown>;

function toKill(row: Row): Kill {
  return {
    id: Number(row.id),
    occurredAt: String(row.occurred_at),
    killer: String(row.killer),
    victim: String(row.victim),
    distanceM: row.distance_m == null ? null : Number(row.distance_m),
    weapon: String(row.weapon),
    weaponRaw: String(row.weapon_raw),
    messageId: row.message_id == null ? null : String(row.message_id),
    source: row.source === "discord" ? "discord" : "import",
    channelId: row.channel_id == null ? null : String(row.channel_id),
    sector: row.sector == null ? null : String(row.sector),
  };
}

export async function getRecentKills(
  options: { player?: string; limit?: number; channelId?: Channel } = {},
): Promise<Kill[]> {
  await io();
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 5000);
  const channel = byChannel(options.channelId);
  const player = options.player ? { sql: " AND (killer = ? OR victim = ?)", params: [options.player, options.player] } : { sql: "", params: [] };
  return getDb()
    .prepare(`SELECT * FROM kills WHERE 1 = 1${player.sql}${channel.sql} ORDER BY occurred_at DESC, id DESC LIMIT ?`)
    .all(...player.params, ...channel.params, limit)
    .map(toKill);
}

export async function getOverview(channelId?: Channel): Promise<Overview> {
  await io();
  const db = getDb();
  const where = byChannel(channelId, "WHERE");
  const and = byChannel(channelId);
  const totals = db
    .prepare(`
      SELECT COUNT(*) AS total, MIN(occurred_at) AS first_at, MAX(occurred_at) AS last_at,
        (SELECT COUNT(*) FROM (SELECT killer AS p FROM kills${where.sql} UNION SELECT victim FROM kills${where.sql})) AS players
      FROM kills${where.sql}
    `)
    .get(...where.params, ...where.params, ...where.params) as Row;
  const longest = db
    .prepare(`SELECT * FROM kills WHERE distance_m IS NOT NULL${and.sql} ORDER BY distance_m DESC, occurred_at LIMIT 1`)
    .get(...and.params) as Row | undefined;
  return {
    totalKills: Number(totals.total),
    players: Number(totals.players),
    firstAt: totals.first_at == null ? null : String(totals.first_at),
    lastAt: totals.last_at == null ? null : String(totals.last_at),
    longest: longest ? toKill(longest) : null,
  };
}

// Suicides, friendly fire and trap/mine kills stay out of the ranking, same as the daily report.
export async function getLeaderboard(limit = 20, channelId?: Channel): Promise<PlayerStats[]> {
  await io();
  const settings = getSettings();
  const channel = byChannel(channelId, "WHERE");
  const rows = getDb()
    .prepare(
      `SELECT killer, victim, weapon, weapon_raw, channel_id, COUNT(*) AS total
       FROM kills${channel.sql}
       GROUP BY killer, victim, weapon, weapon_raw, channel_id`,
    )
    .all(...channel.params);
  const stats = new Map<string, PlayerStats>();
  const statsOf = (player: string) => {
    const entry = stats.get(player) ?? { player, kills: 0, deaths: 0 };
    stats.set(player, entry);
    return entry;
  };
  for (const row of rows) {
    const killer = String(row.killer);
    const victim = String(row.victim);
    const kill = {
      killer,
      victim,
      weapon: String(row.weapon),
      weaponRaw: String(row.weapon_raw),
      channelId: row.channel_id == null ? null : String(row.channel_id),
    };
    if (!countsForKd(kill, settings)) continue;
    statsOf(killer).kills += Number(row.total);
    statsOf(victim).deaths += Number(row.total);
  }
  return [...stats.values()]
    .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.player.localeCompare(b.player))
    .slice(0, limit);
}

export async function getWeaponStats(limit = 15, channelId?: Channel): Promise<WeaponStats[]> {
  await io();
  const channel = byChannel(channelId, "WHERE");
  const rows = getDb()
    .prepare(`
      SELECT weapon, COUNT(*) AS kills, MAX(distance_m) AS longest
      FROM kills${channel.sql} GROUP BY weapon ORDER BY kills DESC, weapon LIMIT ?
    `)
    .all(...channel.params, limit);
  return rows.map((r) => ({
    weapon: String(r.weapon),
    kills: Number(r.kills),
    longestM: r.longest == null ? null : Number(r.longest),
  }));
}
