export type NewKill = {
  occurredAt: string; // ISO 8601, UTC
  killer: string;
  victim: string;
  distanceM: number | null;
  weapon: string;
  weaponRaw: string;
  messageId: string | null;
  source: "discord" | "import";
  // Kill-feed channel the kill came from; null for kills saved without a server.
  channelId: string | null;
  // Map sector where the kill happened ("C2"), when the kill feed gives it (ALPHA-BOT does).
  sector?: string | null;
};

export type Kill = NewKill & { id: number };

export type PlayerStats = { player: string; kills: number; deaths: number };

export type WeaponStats = { weapon: string; kills: number; longestM: number | null };

export type Overview = {
  totalKills: number;
  players: number;
  firstAt: string | null;
  lastAt: string | null;
  longest: Kill | null;
};
