import { getFirstKillAt, getKillsBetween, getKillsBetweenNames, getKillsForChannel, getPlayerNames } from "./kills";
import { countsForKd, isClanMember, isNpc, isSamePlayer, isTrapWeapon } from "./notify";
import { dayMonth, formatScore, hourMinute, monthName, periodStart, type Period } from "./report";
import { clanMembersOf, isMultiServer, serverName, serverScopes, type Settings } from "./settings";
import type { Kill } from "./types";

// Case, accents and extra spaces don't matter when looking a player up.
const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").trim().replace(/\s+/g, " ").toLowerCase();

export type PlayerLookup = { player: string } | { options: string[] } | { notFound: true };

// Finds a player by exact name, then by whole words ("paxz" → "GARRA paxz"), then by part of the
// name. When a step matches several players and only one of them is in the clan, that one wins.
// With a channel it only looks at the players of that server.
export function findPlayer(query: string, settings: Settings, channelId: string | null = null): PlayerLookup {
  const target = fold(query.replace(/[<>"@]/g, ""));
  if (!target) return { notFound: true };

  // Names as the kill feed writes them, plus clan members who never showed up there.
  const names = new Map<string, string>();
  for (const name of [...getPlayerNames(channelId), ...clanMembersOf(settings, channelId)]) {
    if (!names.has(fold(name))) names.set(fold(name), name);
  }

  const steps = [
    (name: string) => name === target,
    (name: string) => ` ${name} `.includes(` ${target} `),
    (name: string) => name.includes(target),
  ];
  for (const step of steps) {
    const found = [...names].filter(([folded]) => step(folded)).map(([, name]) => name);
    if (found.length === 1) return { player: found[0] };
    if (!found.length) continue;
    const clan = found.filter((name) => isClanMember(name, settings, channelId));
    if (clan.length === 1) return { player: clan[0] };
    const sorted = [...clan, ...found.filter((name) => !clan.includes(name))];
    return { options: sorted.slice(0, 8) };
  }
  return { notFound: true };
}

const PERIODS: Period[] = ["day", "week", "month"];

export type PlayerStats = {
  player: string;
  // Server the stats are from, or null for all of them.
  channelId: string | null;
  totals: Record<Period, { kills: number; deaths: number }>;
  // Over the month only.
  topWeapon: { weapon: string; kills: number } | null;
  longestM: number | null;
};

export function getPlayerStats(
  player: string,
  now: Date,
  settings: Settings,
  channelId: string | null = null,
): PlayerStats {
  const starts = Object.fromEntries(PERIODS.map((p) => [p, periodStart(p, now).getTime()])) as Record<Period, number>;
  // A week can start in the previous month.
  const from = new Date(Math.min(starts.week, starts.month));
  const totals = Object.fromEntries(PERIODS.map((p) => [p, { kills: 0, deaths: 0 }])) as PlayerStats["totals"];
  const weapons = new Map<string, number>();
  let longestM: number | null = null;

  for (const kill of getKillsBetween(from.toISOString(), now.toISOString(), channelId)) {
    if (!countsForKd(kill, settings)) continue;
    const killer = isSamePlayer(kill.killer, player);
    if (!killer && !isSamePlayer(kill.victim, player)) continue;
    const at = new Date(kill.occurredAt).getTime();
    for (const period of PERIODS) {
      if (at >= starts[period]) totals[period][killer ? "kills" : "deaths"]++;
    }
    if (killer && at >= starts.month) {
      weapons.set(kill.weapon, (weapons.get(kill.weapon) ?? 0) + 1);
      if (kill.distanceM != null && kill.distanceM > (longestM ?? 0)) longestM = kill.distanceM;
    }
  }

  const [weapon, kills] = [...weapons].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
  return { player, channelId, totals, topWeapon: weapon ? { weapon, kills: kills! } : null, longestM };
}

// `server` is the server's name, shown when there is more than one.
export function formatPlayerStats(stats: PlayerStats, now: Date, settings: Settings, server?: string): string {
  const { player, totals, topWeapon, longestM } = stats;
  const lines = [
    `📈 *STATS · ${player}*`,
    ...(server ? [`🖥️ ${server}`] : []),
    ...(isClanMember(player, settings, stats.channelId) ? ["Membro do clã"] : []),
    "",
    `📅 *Hoje* (${dayMonth(now)}): ${formatScore(totals.day)}`,
    `📆 *Semana* (${dayMonth(periodStart("week", now))} a ${dayMonth(now)}): ${formatScore(totals.week)}`,
    `🗓️ *Mês* (${monthName(now)}): ${formatScore(totals.month)}`,
  ];
  if (topWeapon || longestM) lines.push("");
  if (topWeapon) {
    lines.push(`🔫 Arma mais usada no mês: ${topWeapon.weapon} (${topWeapon.kills} ${topWeapon.kills === 1 ? "kill" : "kills"})`);
  }
  if (longestM) lines.push(`📏 Kill mais longa no mês: ${longestM.toLocaleString("pt-BR")} m`);
  return lines.join("\n");
}

type Score = [first: number, second: number];

export type HeadToHead = {
  players: [string, string];
  channelId: string | null;
  // How many times each player killed the other.
  score: Record<Period | "all", Score>;
  // Each player's weapons against the other, most used first.
  weapons: [[string, number][], [string, number][]];
  last: Kill | null;
  // When the saved kill feed starts.
  since: Date | null;
};

// Only the kills of one player on the other, up to `now`, on one server or on all of them.
export function getHeadToHead(players: [string, string], now: Date, channelId: string | null = null): HeadToHead {
  const names = getPlayerNames(channelId);
  const [a, b] = players.map((player) => names.filter((name) => isSamePlayer(name, player)));
  const starts = Object.fromEntries(PERIODS.map((p) => [p, periodStart(p, now).getTime()])) as Record<Period, number>;
  const score = Object.fromEntries([...PERIODS, "all"].map((p) => [p, [0, 0]])) as HeadToHead["score"];
  const weapons = [new Map<string, number>(), new Map<string, number>()];
  let last: Kill | null = null;

  for (const kill of getKillsBetweenNames(a, b, channelId)) {
    const at = new Date(kill.occurredAt).getTime();
    if (at > now.getTime()) continue;
    const side = isSamePlayer(kill.killer, players[0]) ? 0 : 1;
    score.all[side]++;
    for (const period of PERIODS) if (at >= starts[period]) score[period][side]++;
    weapons[side].set(kill.weapon, (weapons[side].get(kill.weapon) ?? 0) + 1);
    last = kill;
  }

  const first = getFirstKillAt(channelId);
  const ranked = (map: Map<string, number>) => [...map].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  return {
    players,
    channelId,
    score,
    weapons: [ranked(weapons[0]), ranked(weapons[1])],
    last,
    since: first ? new Date(first) : null,
  };
}

export function formatHeadToHead(h2h: HeadToHead, now: Date, settings: Settings, server?: string): string {
  const [a, b] = h2h.players;
  const since = h2h.since ? ` (desde ${dayMonth(h2h.since)})` : "";
  const lines = [`⚔️ *${a} x ${b}*`, ...(server ? [`🖥️ ${server}`] : [])];
  const [first, second] = h2h.score.all;
  if (!first && !second) {
    lines.push("", `Um nunca matou o outro no kill-feed${since}.`);
    return lines.join("\n");
  }

  const result = ([x, y]: Score) => `*${x} x ${y}*`;
  lines.push(
    "Kills de um no outro:",
    "",
    `📅 Hoje (${dayMonth(now)}): ${result(h2h.score.day)}`,
    `📆 Semana (${dayMonth(periodStart("week", now))} a ${dayMonth(now)}): ${result(h2h.score.week)}`,
    `🗓️ Mês (${monthName(now)}): ${result(h2h.score.month)}`,
    `📊 Total${since}: ${result(h2h.score.all)}`,
    "",
    first === second
      ? `⚖️ Empate: ${first} a ${second}.`
      : `🏆 *${first > second ? a : b}* está na frente: ${Math.max(first, second)} a ${Math.min(first, second)}.`,
  );
  h2h.weapons.forEach((list, i) => {
    if (!list.length) return;
    const used = list.slice(0, 3).map(([weapon, n]) => `${weapon} (${n})`).join(", ");
    lines.push(`🔫 *${h2h.players[i]}* matou com: ${used}`);
  });
  if (h2h.last) {
    const { killer, victim, weapon, distanceM } = h2h.last;
    const at = new Date(h2h.last.occurredAt);
    const how = isTrapWeapon(h2h.last, settings)
      ? `*${victim}* morreu na armadilha de *${killer}*`
      : `*${killer}* matou *${victim}*`;
    const detail = distanceM ? `${weapon} · ${distanceM.toLocaleString("pt-BR")} m` : weapon;
    lines.push(`🕒 Último: ${dayMonth(at)} às ${hourMinute(at)}, ${how} (${detail}).`);
  }
  if (isClanMember(a, settings, h2h.channelId) && isClanMember(b, settings, h2h.channelId)) {
    lines.push("", "Os dois são do clã: essas kills não contam no placar.");
  }
  return lines.join("\n");
}

type WeaponAgg = { weapon: string; kills: number; distSum: number; distCount: number; maxM: number | null };

function aggregateWeapons(kills: Kill[]): WeaponAgg[] {
  const map = new Map<string, WeaponAgg>();
  for (const k of kills) {
    const entry = map.get(k.weapon) ?? { weapon: k.weapon, kills: 0, distSum: 0, distCount: 0, maxM: null };
    entry.kills++;
    if (k.distanceM != null) {
      entry.distSum += k.distanceM;
      entry.distCount++;
      if (entry.maxM == null || k.distanceM > entry.maxM) entry.maxM = k.distanceM;
    }
    map.set(k.weapon, entry);
  }
  return [...map.values()].sort((a, b) => b.kills - a.kills || a.weapon.localeCompare(b.weapon));
}

function formatWeaponLine(w: WeaponAgg, index: number): string {
  const avg = w.distCount ? ` · média ${Math.round(w.distSum / w.distCount).toLocaleString("pt-BR")} m` : "";
  const max = w.maxM != null ? ` · máx ${w.maxM.toLocaleString("pt-BR")} m` : "";
  return `${index + 1}. *${w.weapon}*: ${w.kills} ${w.kills === 1 ? "kill" : "kills"}${avg}${max}`;
}

// "!recordes" / "!top": longest kill (month & all-time), most kills in 1 day, deadliest weapon.
export function formatRecords(now: Date, settings: Settings): string {
  const multi = isMultiServer(settings);
  const monthStartMs = periodStart("month", now).getTime();
  const sections: string[] = [];

  for (const scope of serverScopes(settings)) {
    const clanKills = getKillsForChannel(scope.channelId).filter(
      (k) => countsForKd(k, settings) && isClanMember(k.killer, settings, k.channelId) && !isNpc(k.victim),
    );
    if (!clanKills.length) continue;

    let longestMonth: Kill | null = null;
    let longestAll: Kill | null = null;
    const dayCounts = new Map<string, { player: string; date: Date; count: number }>();

    for (const k of clanKills) {
      const at = new Date(k.occurredAt);
      if (k.distanceM != null) {
        if (k.distanceM > (longestAll?.distanceM ?? 0)) longestAll = k;
        if (at.getTime() >= monthStartMs && k.distanceM > (longestMonth?.distanceM ?? 0)) longestMonth = k;
      }
      const dKey = `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}|${k.killer.toLowerCase()}`;
      const dayEntry = dayCounts.get(dKey) ?? { player: k.killer, date: at, count: 0 };
      dayEntry.count++;
      dayCounts.set(dKey, dayEntry);
    }

    const bestDay = [...dayCounts.values()].sort((a, b) => b.count - a.count || b.date.getTime() - a.date.getTime())[0];
    const topWeapon = aggregateWeapons(clanKills)[0];
    const block: string[] = [];
    if (multi) block.push(`🖥️ *${scope.name.toUpperCase()}*`);
    if (longestMonth?.distanceM != null) {
      block.push(
        `📏 *Maior kill do mês:* *${longestMonth.killer}* em *${longestMonth.victim}* (${longestMonth.distanceM.toLocaleString("pt-BR")} m · ${longestMonth.weapon} · ${dayMonth(new Date(longestMonth.occurredAt))})`,
      );
    }
    if (longestAll?.distanceM != null) {
      block.push(
        `🎯 *Maior kill histórica:* *${longestAll.killer}* em *${longestAll.victim}* (${longestAll.distanceM.toLocaleString("pt-BR")} m · ${longestAll.weapon} · ${dayMonth(new Date(longestAll.occurredAt))})`,
      );
    }
    if (bestDay) {
      block.push(`🔥 *Recorde em 1 dia:* *${bestDay.player}* (${bestDay.count} kills em ${dayMonth(bestDay.date)})`);
    }
    if (topWeapon) {
      block.push(`🔫 *Arma mais mortal:* *${topWeapon.weapon}* (${topWeapon.kills} kills)`);
    }
    sections.push(block.join("\n"));
  }

  if (!sections.length) return "Ainda não há kills do clã registradas.";
  return ["🏆 *RECORDES DO CLÃ*", "", sections.join("\n\n")].join("\n");
}

// "!armas" (clan) or "!armas nome" (player): top weapons with average and max distance.
export function formatWeaponRanking(args: string, settings: Settings): string {
  const multi = isMultiServer(settings);

  if (args) {
    const blocks: string[] = [];
    const options = new Set<string>();
    for (const scope of serverScopes(settings)) {
      const found = findPlayer(args, settings, scope.channelId);
      if ("options" in found) {
        for (const o of found.options) options.add(o);
        continue;
      }
      if (!("player" in found)) continue;
      const kills = getKillsForChannel(scope.channelId).filter(
        (k) => countsForKd(k, settings) && isSamePlayer(k.killer, found.player) && !isNpc(k.victim),
      );
      if (!kills.length) continue;
      const top = aggregateWeapons(kills).slice(0, 8);
      blocks.push([
        `🔫 *ARMAS · ${found.player}*`,
        ...(multi ? [`🖥️ ${scope.name}`] : []),
        "",
        ...top.map(formatWeaponLine),
      ].join("\n"));
    }
    if (blocks.length) return blocks.join("\n\n");
    if (options.size) {
      return ["Achei mais de um jogador. Qual deles?", ...[...options].slice(0, 8).map((n) => `• !armas ${n}`)].join("\n");
    }
    return `Não achei kills com "${args}".`;
  }

  const sections: string[] = [];
  for (const scope of serverScopes(settings)) {
    const kills = getKillsForChannel(scope.channelId).filter(
      (k) => countsForKd(k, settings) && isClanMember(k.killer, settings, k.channelId) && !isNpc(k.victim),
    );
    if (!kills.length) continue;
    const top = aggregateWeapons(kills).slice(0, 8);
    sections.push([
      ...(multi ? [`🖥️ *${scope.name.toUpperCase()}*`] : []),
      ...top.map(formatWeaponLine),
    ].join("\n"));
  }
  if (!sections.length) return "Ainda não há kills do clã registradas.";
  return ["🔫 *ARMAS MAIS USADAS PELO CLÃ*", "", sections.join("\n\n")].join("\n");
}

// "!ultimas [n]": last 5 (up to 10) clan kills/deaths across all servers.
export function formatRecentClanKills(count: number, settings: Settings): string {
  const multi = isMultiServer(settings);
  const recent = getKillsForChannel(null, 400)
    .filter((k) => isClanMember(k.killer, settings, k.channelId) || isClanMember(k.victim, settings, k.channelId))
    .slice(0, count);

  if (!recent.length) return "Ainda não há kills ou mortes do clã registradas.";

  const lines = recent.map((k) => {
    const selfKill = isSamePlayer(k.killer, k.victim);
    const clanKiller = isClanMember(k.killer, settings, k.channelId);
    const clanVictim = isClanMember(k.victim, settings, k.channelId);
    const trap = !isNpc(k.killer) && isTrapWeapon(k, settings);
    const icon =
      selfKill ? "⚪"
      : clanKiller && clanVictim ? "🟡"
      : clanKiller ? (trap ? "🚨" : "🟢")
      : "🔴";
    const dist = k.distanceM != null ? ` · ${k.distanceM.toLocaleString("pt-BR")} m` : "";
    const srv = multi ? ` · ${serverName(k.channelId, settings)}` : "";
    const at = new Date(k.occurredAt);
    const who = selfKill ? `*${k.killer}* se matou` : `*${k.killer}* ➔ *${k.victim}*`;
    return `${icon} ${who} (${k.weapon}${dist})${srv} · ${dayMonth(at)} ${hourMinute(at)}`;
  });

  return [`📜 *ÚLTIMAS ${recent.length} DO CLÃ*`, "", ...lines].join("\n");
}
