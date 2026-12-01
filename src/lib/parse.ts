import type { NewKill } from "./types";

// Field values arrive like "😎 PUPPY SAD", ":sob: 111" or "<:skull:123> Vex".
const LEADING_EMOJI =
  /^(?:<a?:\w+:\d+>|:[\w+-]+:|\p{Extended_Pictographic}|\p{Emoji_Modifier}|️|‍|\s)+/u;

export function cleanName(value: string): string {
  return value.replace(LEADING_EMOJI, "").replace(/\*\*|__|`/g, "").trim();
}

// "Faceroll_Smasher_C_2143164151" -> "Faceroll Smasher", "BP_Weapon_AK47_C" -> "AK47"
export function weaponLabel(raw: string): string {
  const label = raw
    .trim()
    .replace(/_C(_\d+)?$/, "")
    .replace(/^(BP_)?(Weapon_)?/, "")
    .replace(/_/g, " ")
    .trim();
  return label || raw.trim();
}

export function parseDistance(value: string): number | null {
  const match = value.replace(",", ".").match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : null;
}

type EmbedField = { name: string; value: string };
export type DiscordEmbed = { title?: string; description?: string; fields?: EmbedField[]; timestamp?: string };

function buildKill(
  fields: Partial<Record<FieldKey, string>>,
  occurredAt: Date,
  source: NewKill["source"],
  messageId: string | null,
  channelId: string | null,
): NewKill | null {
  const killer = cleanName(fields.killer ?? "");
  const victim = cleanName(fields.victim ?? "");
  // ALPHA-BOT writes the weapon in italics ("*MAC10*").
  const weaponRaw = (fields.weapon ?? "").replace(/\*|`/g, "").trim();
  if (!killer || !victim) return null;
  return {
    occurredAt: occurredAt.toISOString(),
    killer,
    victim,
    distanceM: fields.distance ? parseDistance(fields.distance) : null,
    sector: fields.sector ? cleanSector(fields.sector) : null,
    weaponRaw: weaponRaw || "?",
    weapon: weaponRaw ? weaponLabel(weaponRaw) : "?",
    messageId,
    source,
    channelId,
  };
}

// "*C2* :map:" -> "C2"
function cleanSector(value: string): string | null {
  const sector = value.replace(/:[\w+-]+:|\*|`|\p{Extended_Pictographic}|️/gu, "").trim();
  return sector || null;
}

// "[Friendly Weasels] Bordim" -> "Bordim". The squad changes; the player name is what identifies them.
const withoutSquad = (name: string) => cleanName(name).replace(/^\[[^\]]*\]\s*/, "").trim();
const MEDAL = /^(?::medal:|🏅)/u;
const SKULL = /^(?::skull_crossbones:|☠)/u;

type FieldKey = "killer" | "victim" | "distance" | "weapon" | "sector";

const LABELS: Record<string, FieldKey> = {
  killer: "killer",
  assassino: "killer",
  victim: "victim",
  vitima: "victim",
  "vítima": "victim",
  distance: "distance",
  distancia: "distance",
  "distância": "distance",
  weapon: "weapon",
  arma: "weapon",
  sector: "sector",
  setor: "sector",
};

// Labels may carry emoji ("⚔️ ARMA", "🎯 **KILLER:**"), so only the letters count.
function labelKey(text: string): FieldKey | undefined {
  return LABELS[text.replace(/[^\p{L}]/gu, "").toLowerCase()];
}

// GUARDIAN writes the weapon after a blank braille char ("⠀ MK18").
const BLANKS = /^[\s⠀]+/;

// GUARDIAN puts killer and victim in the description, one per line:
// "🎯 **KILLER:** A" and "💀 **VÍTIMA:** B".
function fieldsFromDescription(description: string): Partial<Record<FieldKey, string>> {
  const found: Partial<Record<FieldKey, string>> = {};
  for (const line of description.split(/\r?\n/)) {
    const m = line.match(/^[^\p{L}]*(killer|assassino|victim|v[ií]tima)\s*:?\**\s*:?\s*(.+)$/iu);
    if (!m) continue;
    const key = labelKey(m[1]);
    if (key === "killer" || key === "victim") found[key] = m[2].replace(BLANKS, "");
  }
  return found;
}

// Reads both kill-feed bots:
// - Prisoner Bot (Hell Island): Killer, Victim, Distance and Weapon fields.
// - ALPHA-BOT: killer in the title (":medal: **[Squad] Name**"), victim in the description
//   (":skull_crossbones: **Name**"), plus Weapon, Distance and Sector fields.
export function killFromEmbed(
  embed: DiscordEmbed,
  messageTimestamp: string,
  messageId: string,
  channelId: string | null = null,
): NewKill | null {
  const fields: Partial<Record<FieldKey, string>> = {};
  for (const field of embed.fields ?? []) {
    const key = labelKey(field.name);
    if (key) fields[key] = field.value.replace(BLANKS, "");
  }
  const title = embed.title?.trim() ?? "";
  const description = embed.description?.trim() ?? "";
  if (!fields.killer && !fields.victim && fields.weapon) Object.assign(fields, fieldsFromDescription(description));
  if (!fields.killer && !fields.victim && fields.weapon && MEDAL.test(title) && SKULL.test(description)) {
    fields.killer = withoutSquad(title);
    fields.victim = withoutSquad(description);
  }
  return buildKill(fields, new Date(embed.timestamp ?? messageTimestamp), "discord", messageId, channelId);
}

const MONTHS: Record<string, number> = {
  janeiro: 1, fevereiro: 2, "março": 3, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

type DayMonthYear = { y: number; m: number; d: number };

function addDays(day: DayMonthYear, delta: number): DayMonthYear {
  const date = new Date(day.y, day.m - 1, day.d + delta);
  return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
}

function to24h(hour: number, ampm?: string): number {
  if (!ampm) return hour;
  const pm = ampm.toLowerCase() === "pm";
  return (hour % 12) + (pm ? 12 : 0);
}

// Reads the date/time markers Discord puts in copied text: tooltips like
// "quinta-feira, 29 de outubro de 2026 às 08:38", headers like "— Hoje às 08:38",
// "— 28/10/2026 21:15" or "Today at 8:38 PM", and grouped-message stamps like "[08:42]".
function readTimestamp(
  line: string,
  baseDay: DayMonthYear,
): { day?: DayMonthYear; h: number; min: number } | null {
  const lower = line.toLowerCase();
  const time = "(\\d{1,2}):(\\d{2})(?::\\d{2})?\\s*(am|pm)?";

  let m = lower.match(new RegExp(`(\\d{1,2}) de ([a-zç]+) de (\\d{4})(?: às| as|,)?\\s+${time}`));
  if (m && MONTHS[m[2]]) {
    return { day: { y: +m[3], m: MONTHS[m[2]], d: +m[1] }, h: to24h(+m[4], m[6]), min: +m[5] };
  }
  m = lower.match(new RegExp(`([a-z]+) (\\d{1,2}), (\\d{4})(?: at|,)?\\s+${time}`));
  if (m && MONTHS[m[1]]) {
    return { day: { y: +m[3], m: MONTHS[m[1]], d: +m[2] }, h: to24h(+m[4], m[6]), min: +m[5] };
  }
  m = lower.match(new RegExp(`(\\d{1,2})/(\\d{1,2})/(\\d{4}),?\\s+${time}`));
  if (m) {
    return { day: { y: +m[3], m: +m[2], d: +m[1] }, h: to24h(+m[4], m[6]), min: +m[5] };
  }
  m = lower.match(new RegExp(`(hoje|today|ontem|yesterday)(?: às| as| at)?\\s+${time}`));
  if (m) {
    const yesterday = m[1] === "ontem" || m[1] === "yesterday";
    return { day: addDays(baseDay, yesterday ? -1 : 0), h: to24h(+m[2], m[4]), min: +m[3] };
  }
  m = lower.match(new RegExp(`^(?:—\\s*)?\\[?${time}\\]?$`));
  if (m) return { h: to24h(+m[1], m[3]), min: +m[2] };
  return null;
}

export type TextParseResult = { kills: NewKill[]; skipped: number };

// Parses kill-feed messages copied from the Discord client (Ctrl+C on the messages).
// `baseDate` is "YYYY-MM-DD" and is used when the text only carries times.
export function parseCopiedText(text: string, baseDate: string): TextParseResult {
  const [by, bm, bd] = baseDate.split("-").map(Number);
  let day: DayMonthYear = { y: by, m: bm, d: bd };
  let clock: { h: number; min: number } | null = null;

  const kills: NewKill[] = [];
  let skipped = 0;
  let fields: Partial<Record<FieldKey, string>> = {};
  let awaiting: FieldKey | null = null;

  const flush = () => {
    if (!fields.killer && !fields.victim) return;
    const kill = clock
      ? buildKill(fields, new Date(day.y, day.m - 1, day.d, clock.h, clock.min), "import", null, null)
      : null;
    if (kill) kills.push(kill);
    else skipped++;
    fields = {};
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (awaiting) {
      fields[awaiting] = line;
      awaiting = null;
      continue;
    }

    // A timestamp starts the next message, so the pending kill keeps the previous clock.
    const stamp = readTimestamp(line, { y: by, m: bm, d: bd });
    if (stamp) {
      flush();
      if (stamp.day) day = stamp.day;
      // Messages are in chronological order, so a bare time going backwards crossed midnight.
      else if (clock && stamp.h * 60 + stamp.min < clock.h * 60 + clock.min) day = addDays(day, 1);
      clock = { h: stamp.h, min: stamp.min };
      continue;
    }

    const inline = line.match(/^([\p{L}]+)\s*:?\s*(.*)$/u);
    const key = inline ? labelKey(inline[1]) : undefined;
    if (key && inline) {
      if (key === "killer") flush();
      if (inline[2]) fields[key] = inline[2];
      else awaiting = key;
      continue;
    }

    if (line.startsWith("©")) flush();
  }
  flush();
  return { kills, skipped };
}
