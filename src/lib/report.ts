import { getState, setState } from "./db";
import { getKillsBetween } from "./kills";
import { countsForKd, isClanMember } from "./notify";
import { getSettings, serverScopes, type ServerScope, type Settings } from "./settings";
import type { Kill } from "./types";
import { getSession, isWhatsAppConfigured, sendText } from "./whatsapp";

const HOUR_MS = 60 * 60 * 1000;

export type PlayerScore = { name: string; kills: number; deaths: number };
export type Period = "day" | "week" | "month";

// KD is kills divided by deaths; with no deaths it is the kills.
export const kd = ({ kills, deaths }: Pick<PlayerScore, "kills" | "deaths">) => (deaths ? kills / deaths : kills);
export const formatKd = (value: number) =>
  value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = (n: number, one: string, many: string) => `${n} ${Math.abs(n) === 1 ? one : many}`;
const signed = (n: number, one: string, many: string) => `${n < 0 ? "" : "+"}${count(n, one, many)}`;

// "7 kills · 1 morte · KD 7,00"
export const formatScore = (score: Pick<PlayerScore, "kills" | "deaths">) =>
  `${count(score.kills, "kill", "kills")} · ${count(score.deaths, "morte", "mortes")} · KD ${formatKd(kd(score))}`;

export const dayMonth = (date: Date) => date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
export const hourMinute = (date: Date) => date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
export const monthName = (date: Date) => date.toLocaleDateString("pt-BR", { month: "long" });

// Start of the day, the week (Monday) or the month that contains `date`, in local time.
export function periodStart(period: Period, date: Date): Date {
  const start = new Date(date.getFullYear(), date.getMonth(), period === "month" ? 1 : date.getDate());
  if (period === "week") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

export function scoreClan(kills: Kill[], settings: Settings): PlayerScore[] {
  const scores = new Map<string, PlayerScore>();
  const scoreOf = (name: string) => {
    const key = name.toLowerCase();
    const score = scores.get(key) ?? { name, kills: 0, deaths: 0 };
    scores.set(key, score);
    return score;
  };
  for (const kill of kills) {
    if (!countsForKd(kill, settings)) continue;
    if (isClanMember(kill.killer, settings, kill.channelId)) scoreOf(kill.killer).kills++;
    if (isClanMember(kill.victim, settings, kill.channelId)) scoreOf(kill.victim).deaths++;
  }
  return [...scores.values()].sort(
    (a, b) => b.kills - a.kills || kd(b) - kd(a) || a.deaths - b.deaths || a.name.localeCompare(b.name),
  );
}

// Clan scores from the start of the period that contains `until` up to `until`, on one server
// or on all of them.
export function getClanScores(
  period: Period,
  until: Date,
  settings = getSettings(),
  channelId: string | null = null,
): PlayerScore[] {
  const from = periodStart(period, new Date(until.getTime() - 1));
  return scoreClan(getKillsBetween(from.toISOString(), until.toISOString(), channelId), settings);
}

export type ServerScores = ServerScope & { scores: PlayerScore[] };

// Clan scores of each server, in the configured order.
export function getServerScores(period: Period, until: Date, settings = getSettings()): ServerScores[] {
  return serverScopes(settings).map((scope) => ({
    ...scope,
    scores: getClanScores(period, until, settings, scope.channelId),
  }));
}

const scopeKey = (channelId: string | null) => channelId ?? "";

const TITLES: Record<Period, string> = { day: "PLACAR DO DIA", week: "PLACAR DA SEMANA", month: "PLACAR DO MÊS" };

// Scores of the last report, by server.
export type PreviousReport = { servers: Record<string, PlayerScore[]>; at: Date | null };

const total = (list: PlayerScore[]) => ({
  kills: list.reduce((sum, s) => sum + s.kills, 0),
  deaths: list.reduce((sum, s) => sum + s.deaths, 0),
});

// Clan total, what changed since the last report, and the players of one server.
function scoreLines(scores: PlayerScore[], previous: PlayerScore[] | undefined, at: Date | null): string[] {
  const clan = total(scores);
  const lines = [`*Clã:* ${formatScore(clan)}`];
  if (previous) {
    const before = total(previous);
    const since = at ? ` (${hourMinute(at)})` : "";
    const changes = [
      ...(clan.kills !== before.kills ? [signed(clan.kills - before.kills, "kill", "kills")] : []),
      ...(clan.deaths !== before.deaths ? [signed(clan.deaths - before.deaths, "morte", "mortes")] : []),
    ];
    if (changes.length) lines.push(`_Desde o último placar${since}: ${changes.join(" · ")}_`);
  }
  // Plain "1." "2." ... for every position: WhatsApp shows them as one aligned numbered list.
  lines.push("", ...scores.map((s, i) => `${i + 1}. *${s.name}*: ${formatScore(s)}`));
  return lines;
}

// One message for every server; with more than one, each server gets its own section.
export function formatScoreboard(
  servers: ServerScores[],
  period: Period,
  until: Date,
  previous?: PreviousReport,
): string {
  const last = new Date(until.getTime() - 1);
  const start = periodStart(period, last);
  // A daily report cut at midnight is the day's final one.
  const final = period === "day" && until.getTime() === periodStart("day", until).getTime();
  const range =
    period === "day" ? dayMonth(last)
    : period === "week" ? `${dayMonth(start)} a ${dayMonth(last)}`
    : monthName(last).replace(/^./, (c) => c.toUpperCase());

  const lines = [
    final ? "📕 *PLACAR FINAL DO DIA*" : `📊 *${TITLES[period]}*`,
    final ? `${range} · fechamento` : `${range} · até ${hourMinute(until)}`,
  ];
  const active = servers.filter((server) => server.scores.length);
  if (!active.length) {
    lines.push("", "Nenhuma kill ou morte do clã neste período.");
    return lines.join("\n");
  }
  for (const server of active) {
    lines.push("");
    if (servers.length > 1) lines.push(`🖥️ *${server.name.toUpperCase()}*`);
    lines.push(...scoreLines(server.scores, previous?.servers[scopeKey(server.channelId)], previous?.at ?? null));
  }
  return lines.join("\n");
}

type Signature = { day: string; servers: Record<string, PlayerScore[]> };

// Servers without kills are left out, so adding a quiet server does not count as a change.
const signatureOf = (day: Date, servers: ServerScores[]): string =>
  JSON.stringify({
    day: day.toISOString(),
    servers: Object.fromEntries(
      servers
        .filter((server) => server.scores.length)
        .map((server) => [scopeKey(server.channelId), server.scores] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  } satisfies Signature);

// Reports from before there were several servers stored { day, scores } for the first server.
function readSignature(stored: string | null, settings: Settings): Signature | null {
  if (!stored) return null;
  const parsed = JSON.parse(stored) as Partial<Signature> & { scores?: PlayerScore[] };
  if (parsed.servers) return parsed as Signature;
  const first = scopeKey(serverScopes(settings)[0].channelId);
  return { day: parsed.day ?? "", servers: parsed.scores?.length ? { [first]: parsed.scores } : {} };
}

// The scores of the last report, when it was sent on the same day.
function previousReport(last: Signature | null, dayStart: Date): PreviousReport | undefined {
  if (!last || last.day !== dayStart.toISOString()) return undefined;
  const sentAt = getState("report_sent_at");
  const at = sentAt && new Date(sentAt) >= dayStart ? new Date(sentAt) : null;
  return { servers: last.servers, at };
}

// Runs on every sync but acts once per clock hour. It reports the day of the hour that just
// ended, so the 00:00 run still closes the previous day. The hour is only marked as done when
// nothing is left to send, so a disconnected WhatsApp makes the next sync try again.
export async function deliverHourlyReport(now = new Date()): Promise<boolean> {
  const hour = Math.floor(now.getTime() / HOUR_MS);
  const lastHour = getState("report_hour");
  const markDone = () => setState("report_hour", String(hour));
  if (lastHour === String(hour)) return false;
  if (lastHour === null) {
    markDone();
    return false;
  }

  const settings = getSettings();
  if (!settings.notifyEnabled || !settings.reportEnabled || !settings.chatId) {
    markDone();
    return false;
  }

  const cutoff = new Date(hour * HOUR_MS);
  const dayStart = periodStart("day", new Date(cutoff.getTime() - 1));
  const servers = getServerScores("day", cutoff, settings);
  const signature = signatureOf(dayStart, servers);
  const last = readSignature(getState("report_signature"), settings);
  const unchanged = last && signature === JSON.stringify({ day: last.day, servers: last.servers });
  if (!servers.some((server) => server.scores.length) || unchanged) {
    markDone();
    return false;
  }

  if (!isWhatsAppConfigured()) return false;
  const session = await getSession().catch(() => null);
  if (session?.status !== "WORKING") return false;
  await sendText(settings.chatId, formatScoreboard(servers, "day", cutoff, previousReport(last, dayStart)));
  setState("report_signature", signature);
  setState("report_sent_at", cutoff.toISOString());
  markDone();
  return true;
}

const WEEKLY_SEND_HOUR = 8; // Monday 08:00 local time, after the full Mon-Sun week closes.

function longestClanKill(kills: Kill[], settings: Settings): Kill | null {
  let best: Kill | null = null;
  for (const kill of kills) {
    if (!countsForKd(kill, settings) || !isClanMember(kill.killer, settings, kill.channelId)) continue;
    if (kill.distanceM != null && kill.distanceM > (best?.distanceM ?? 0)) best = kill;
  }
  return best;
}

export function formatWeeklyReport(prevWeekStart: Date, thisWeekStart: Date, settings: Settings): string | null {
  const endDisplay = new Date(thisWeekStart.getTime() - 1);
  const sections: string[] = [];

  for (const scope of serverScopes(settings)) {
    const kills = getKillsBetween(prevWeekStart.toISOString(), thisWeekStart.toISOString(), scope.channelId);
    const scores = scoreClan(kills, settings);
    if (!scores.length) continue;

    const clan = total(scores);
    const mvp = scores[0];
    const longest = longestClanKill(kills, settings);
    const block: string[] = [];
    if (settings.servers.length > 1) block.push(`🖥️ *${scope.name.toUpperCase()}*`);
    block.push(`*Clã (KD geral):* ${formatScore(clan)}`);
    block.push(`🥇 *MVP da semana:* *${mvp.name}* (${formatScore(mvp)})`);
    if (longest?.distanceM != null) {
      block.push(
        `📏 *Maior kill:* *${longest.killer}* em *${longest.victim}* (${longest.distanceM.toLocaleString("pt-BR")} m · ${longest.weapon})`,
      );
    }
    block.push("", ...scores.map((s, i) => `${i + 1}. *${s.name}*: ${formatScore(s)}`));
    sections.push(block.join("\n"));
  }

  if (!sections.length) return null;
  return [
    "🏆 *FECHAMENTO DA SEMANA*",
    `📆 ${dayMonth(prevWeekStart)} a ${dayMonth(endDisplay)}`,
    "",
    sections.join("\n\n"),
  ].join("\n");
}

// Sends the previous week's summary (Mon-Sun) once on Monday morning at 08:00+.
export async function deliverWeeklyReport(now = new Date()): Promise<boolean> {
  const thisWeekStart = periodStart("week", now);
  if (now.getTime() < thisWeekStart.getTime() + WEEKLY_SEND_HOUR * HOUR_MS) return false;

  const prevWeekStart = new Date(thisWeekStart.getFullYear(), thisWeekStart.getMonth(), thisWeekStart.getDate() - 7);
  const weekKey = prevWeekStart.toISOString().slice(0, 10);
  const lastWeek = getState("weekly_report_week");
  const markDone = () => setState("weekly_report_week", weekKey);

  if (lastWeek === weekKey) return false;
  if (lastWeek === null) {
    markDone();
    return false;
  }

  const settings = getSettings();
  if (!settings.notifyEnabled || !settings.reportEnabled || !settings.chatId) {
    markDone();
    return false;
  }

  const message = formatWeeklyReport(prevWeekStart, thisWeekStart, settings);
  if (!message) {
    markDone();
    return false;
  }

  if (!isWhatsAppConfigured()) return false;
  const session = await getSession().catch(() => null);
  if (session?.status !== "WORKING") return false;
  await sendText(settings.chatId, message);
  markDone();
  return true;
}
