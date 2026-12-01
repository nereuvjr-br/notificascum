// Recognizes clan members by name, also when the in-game name changed a little.
import { clanMembersOf, excludedOf, type Settings } from "./settings";

// Letters and digits only: case, accents, spaces, symbols and emoji don't matter.
// "[GARRA] Bórdim" and "garra_bordim" both become "garrabordim".
export const nameKey = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const words = (name: string) =>
  name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// Letters that may differ: none for short names, one from 5 letters, two from 10.
const allowedEdits = (length: number) => (length >= 10 ? 2 : length >= 5 ? 1 : 0);

// Whether `a` turns into `b` with at most `max` inserted, removed or swapped letters.
function withinEdits(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  if (a === b) return true;
  if (max === 0) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    if (Math.min(...current) > max) return false;
    previous = current;
  }
  return previous[b.length] <= max;
}

export type ClanMatch = { member: string; exact: boolean };

export type Roster = {
  members: string[];
  // Names that look like a member but are not (false matches the user ruled out).
  excluded: string[];
  approximate: boolean;
};

// The clan tag: a word that shows up in at least 3 member names ("GARRA").
function clanTags(members: string[]): Set<string> {
  const count = new Map<string, number>();
  for (const member of members) for (const word of new Set(words(member))) count.set(word, (count.get(word) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n >= 3).map(([word]) => word));
}

// The name without the clan tag: "GARRA Bordim" -> "bordim".
const coreKey = (name: string, tags: Set<string>) => words(name).filter((word) => !tags.has(word)).join("");

export function compileRoster(roster: Roster) {
  const tags = clanTags(roster.members);
  const exact = new Map(roster.members.map((member) => [member.trim().replace(/\s+/g, " ").toLowerCase(), member]));
  const members = roster.members.map((member) => ({ member, key: nameKey(member), core: coreKey(member, tags) }));
  const excluded = new Set(roster.excluded.map(nameKey));
  const seen = new Map<string, ClanMatch | null>();

  return (name: string): ClanMatch | null => {
    if (!seen.has(name)) seen.set(name, match(name));
    return seen.get(name)!;
  };

  function match(name: string): ClanMatch | null {
    const same = exact.get(name.trim().replace(/\s+/g, " ").toLowerCase());
    if (same) return { member: same, exact: true };
    const key = nameKey(name);
    if (!roster.approximate || !key || excluded.has(key)) return null;
    const core = coreKey(name, tags);
    for (const m of members) {
      if (key === m.key) return { member: m.member, exact: false };
      if (withinEdits(key, m.key, allowedEdits(Math.min(key.length, m.key.length)))) return { member: m.member, exact: false };
      // The clan tag was dropped or changed: compare what is left, when it is long enough to be safe.
      if (core.length >= 4 && m.core.length >= 4 && withinEdits(core, m.core, allowedEdits(Math.min(core.length, m.core.length)))) {
        return { member: m.member, exact: false };
      }
    }
    return null;
  }
}

// One compiled roster per server for each settings object, so ranking thousands of kills stays fast.
const rosters = new WeakMap<Settings, Map<string, (name: string) => ClanMatch | null>>();

// Which member `name` is on that server (null: every server's list), or null when not in the clan.
export function clanMatch(name: string, settings: Settings, channelId: string | null): ClanMatch | null {
  let byServer = rosters.get(settings);
  if (!byServer) rosters.set(settings, (byServer = new Map()));
  let match = byServer.get(channelId ?? "");
  if (!match) {
    match = compileRoster({
      members: clanMembersOf(settings, channelId),
      excluded: excludedOf(settings, channelId),
      approximate: settings.approximateNames,
    });
    byServer.set(channelId ?? "", match);
  }
  return match(name);
}
