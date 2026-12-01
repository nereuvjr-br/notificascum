import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DB_PATH = process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "notificascum.db");

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS kills (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    dedupe_key  TEXT NOT NULL UNIQUE,
    occurred_at TEXT NOT NULL,
    killer      TEXT NOT NULL,
    victim      TEXT NOT NULL,
    distance_m  REAL,
    weapon      TEXT NOT NULL,
    weapon_raw  TEXT NOT NULL,
    message_id  TEXT,
    source      TEXT NOT NULL,
    channel_id  TEXT,
    sector      TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX IF NOT EXISTS kills_occurred_at ON kills (occurred_at);
  CREATE INDEX IF NOT EXISTS kills_killer ON kills (killer);
  CREATE INDEX IF NOT EXISTS kills_victim ON kills (victim);

  CREATE TABLE IF NOT EXISTS sync_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kill_id    INTEGER NOT NULL UNIQUE REFERENCES kills (id),
    chat_id    TEXT NOT NULL,
    text       TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending',
    attempts   INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    sent_at    TEXT
  );
`;

// Kill-feed channels from the environment: DISCORD_CHANNEL_ID="id" or "id1,id2".
export const envChannelIds = () => (process.env.DISCORD_CHANNEL_ID ?? "").split(/[\s,]+/).filter(Boolean);

// Kills saved before the app read more than one server came from the first channel. The dedupe
// key gets the channel in front, like the keys of new kills.
function migrate(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(kills)").all().map((column) => String(column.name));
  if (!columns.includes("channel_id")) {
    const first = envChannelIds()[0];
    db.exec("BEGIN");
    try {
      db.exec("ALTER TABLE kills ADD COLUMN channel_id TEXT");
      if (first) db.prepare("UPDATE kills SET channel_id = ?, dedupe_key = ? || '|' || dedupe_key").run(first, first);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  db.exec("CREATE INDEX IF NOT EXISTS kills_channel ON kills (channel_id, occurred_at)");
  // Map sector ("C2") from ALPHA-BOT; older kills and Prisoner Bot kills have none.
  if (!columns.includes("sector")) db.exec("ALTER TABLE kills ADD COLUMN sector TEXT");
}

// One connection per server process; the global survives dev hot reloads.
const globalForDb = globalThis as typeof globalThis & { __notificascumDb?: DatabaseSync };

export function getDb(): DatabaseSync {
  if (!globalForDb.__notificascumDb) {
    mkdirSync(path.dirname(DB_PATH), { recursive: true });
    const db = new DatabaseSync(DB_PATH);
    db.exec(SCHEMA);
    migrate(db);
    globalForDb.__notificascumDb = db;
  }
  return globalForDb.__notificascumDb;
}

export function getState(key: string): string | null {
  const row = getDb().prepare("SELECT value FROM sync_state WHERE key = ?").get(key);
  return row ? String(row.value) : null;
}

export function setState(key: string, value: string): void {
  getDb()
    .prepare(
      "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    )
    .run(key, value);
}
