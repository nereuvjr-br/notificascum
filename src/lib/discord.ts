import { getState, setState } from "./db";
import { updateBunkers } from "./bunkers";
import { syncGuardianAlerts } from "./guardian";
import { insertKills } from "./kills";
import { deliverPendingNotifications, queueNotifications } from "./notify";
import { killFromEmbed, type DiscordEmbed } from "./parse";
import { deliverHourlyReport, deliverWeeklyReport } from "./report";
import { getSettings, type DiscordServer } from "./settings";
import type { NewKill } from "./types";
import { sendText } from "./whatsapp";

const API = "https://discord.com/api/v10";

type DiscordMessage = { id: string; timestamp: string; embeds?: DiscordEmbed[] };

export type SyncResult = {
  fetched: number;
  inserted: number;
  duplicates: number;
  notified: number;
  at: string;
  // One entry per server that could not be read; the others are still saved.
  errors: string[];
};

export type SyncStatus = {
  configured: boolean;
  servers: DiscordServer[];
  tokenType: "user" | "bot";
  pollSeconds: number;
  lastSyncAt: string | null;
  lastResult: SyncResult | null;
  lastError: string | null;
};

function config() {
  const token = process.env.DISCORD_TOKEN?.trim() || null;
  const tokenType: "user" | "bot" = process.env.DISCORD_TOKEN_TYPE === "bot" ? "bot" : "user";
  const pollSeconds = Math.max(Number(process.env.DISCORD_POLL_SECONDS) || 60, 30);
  const offset = Number(process.env.DISCORD_POLL_OFFSET_SECONDS);
  const pollOffsetSeconds = Number.isFinite(offset) && offset >= 0 ? offset % pollSeconds : 20;
  const backfillPages = Math.max(Number(process.env.DISCORD_BACKFILL_PAGES) || 5, 1);
  return { token, tokenType, pollSeconds, pollOffsetSeconds, backfillPages };
}

export function getSyncStatus(): SyncStatus {
  const { token, tokenType, pollSeconds } = config();
  const { servers } = getSettings();
  const lastResult = getState("last_sync_result");
  return {
    configured: Boolean(token && servers.length),
    servers,
    tokenType,
    pollSeconds,
    lastSyncAt: getState("last_sync_at"),
    lastResult: lastResult ? (JSON.parse(lastResult) as SyncResult) : null,
    lastError: getState("last_sync_error") || null,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function summarizeDiscordError(status: number, body: string): string {
  if (status === 401) return "token inválido ou expirado";
  if (status === 403) return "sem acesso a esse canal";
  if (status === 404) return "canal não encontrado";
  const trimmed = body.trim();
  if (status >= 500 || trimmed.startsWith("<")) return `erro temporário do servidor Discord (HTTP ${status})`;
  return trimmed.slice(0, 200) || `HTTP ${status}`;
}

export async function fetchMessages(channelId: string, query: string): Promise<DiscordMessage[]> {
  const { token, tokenType } = config();
  let lastError: Error = new Error("Falha ao consultar o Discord");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${API}/channels/${channelId}/messages?${query}`, {
        headers: { Authorization: tokenType === "bot" ? `Bot ${token}` : token! },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 429) {
        const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
        await sleep(Math.ceil((body.retry_after ?? 2) * 1000));
        lastError = new Error("Discord continuou limitando as requisições (429)");
        continue;
      }
      if (res.status >= 500) {
        const body = await res.text().catch(() => "");
        lastError = new Error(`Discord respondeu ${res.status}: ${summarizeDiscordError(res.status, body)}`);
        if (attempt < 2) await sleep(1000 * (attempt + 1));
        continue;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`Discord respondeu ${res.status}: ${summarizeDiscordError(res.status, body)}`);
      }
      return (await res.json()) as DiscordMessage[];
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Discord respondeu ")) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt < 2) await sleep(1000 * (attempt + 1));
    }
  }
  throw lastError;
}

const byId = (a: DiscordMessage, b: DiscordMessage) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

// First run walks back `backfillPages` pages of history; later runs only ask for
// messages after the newest one already seen.
async function collectNewMessages(channelId: string, lastId: string | null, backfillPages: number) {
  const messages: DiscordMessage[] = [];
  if (lastId) {
    let after = lastId;
    for (;;) {
      const batch = (await fetchMessages(channelId, `limit=100&after=${after}`)).sort(byId);
      messages.push(...batch);
      if (batch.length < 100) break;
      after = batch[batch.length - 1].id;
    }
  } else {
    let before: string | null = null;
    for (let page = 0; page < backfillPages; page++) {
      const batch = (await fetchMessages(channelId, `limit=100${before ? `&before=${before}` : ""}`)).sort(byId);
      messages.push(...batch);
      if (batch.length < 100) break;
      before = batch[0].id;
    }
  }
  return messages.sort(byId);
}

async function syncServer(server: DiscordServer, backfillPages: number) {
  const stateKey = `last_message_id:${server.channelId}`;
  const lastId = getState(stateKey);
  const messages = await collectNewMessages(server.channelId, lastId, backfillPages);

  const kills: NewKill[] = [];
  for (const message of messages) {
    for (const embed of message.embeds ?? []) {
      const kill = killFromEmbed(embed, message.timestamp, message.id, server.channelId);
      if (kill) kills.push(kill);
    }
  }
  const { inserted, duplicates, newKills } = insertKills(kills);
  if (messages.length) setState(stateKey, messages[messages.length - 1].id);

  // A server's first run only backfills history; notifying old kills would flood the chat.
  if (lastId) queueNotifications(newKills);
  return { fetched: messages.length, inserted, duplicates };
}

async function runSync(): Promise<SyncResult> {
  const { token, backfillPages } = config();
  const { servers } = getSettings();
  if (!token) throw new Error("Defina DISCORD_TOKEN no .env.local");
  if (!servers.length) throw new Error("Nenhum servidor do Discord em Configurações");

  const totals = { fetched: 0, inserted: 0, duplicates: 0 };
  const errors: string[] = [];
  for (const server of servers) {
    try {
      const r = await syncServer(server, backfillPages);
      totals.fetched += r.fetched;
      totals.inserted += r.inserted;
      totals.duplicates += r.duplicates;
    } catch (error) {
      errors.push(`${server.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (errors.length === servers.length) throw new Error(errors.join(" · "));

  // The bunker board is one edited message; a failure here never stops the kill feed.
  for (const server of servers) {
    if (!server.bunkerChannelId) continue;
    try {
      const messages = await fetchMessages(server.bunkerChannelId, "limit=10");
      updateBunkers(server, messages);
    } catch (error) {
      const msg = `${server.name} (bunkers): ${error instanceof Error ? error.message : String(error)}`;
      console.error(`[bunkers] falha ao ler ${msg}`);
      errors.push(msg);
    }
  }

  // Guardian / Raid alerts from DM or dedicated channels
  for (const server of servers) {
    if (!server.raidChannelId) continue;
    try {
      const alerted = await syncGuardianAlerts(server);
      if (alerted) console.log(`[guardian] ${alerted} alerta(s) de raid de ${server.name} enviado(s) no WhatsApp`);
    } catch (error) {
      const msg = `${server.name} (alertas de raid): ${error instanceof Error ? error.message : String(error)}`;
      console.error(`[guardian] falha ao ler ${msg}`);
      errors.push(msg);
    }
  }

  const { sent } = await deliverPendingNotifications();
  await deliverHourlyReport()
    .then((reported) => {
      if (reported) console.log("[kill-feed] placar do dia enviado no WhatsApp");
    })
    .catch((error: Error) => console.error(`[kill-feed] falha ao enviar o placar do dia: ${error.message}`));
  await deliverWeeklyReport()
    .then((reported) => {
      if (reported) console.log("[kill-feed] fechamento semanal enviado no WhatsApp");
    })
    .catch((error: Error) => console.error(`[kill-feed] falha ao enviar o fechamento semanal: ${error.message}`));
  return { ...totals, notified: sent, at: new Date().toISOString(), errors };
}

const ALERT_COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 horas antes de reenviar lembrete

const isAuthError = (text: string) => /401|token|expirado/i.test(text);
const isAccessError = (text: string) => /403|404|sem acesso|não encontrado/i.test(text);

function formatFailureAlert(errors: string[], isReminder = false): string {
  const isToken = errors.some(isAuthError);
  const title = isReminder
    ? "🚨 *LEMBRETE: O MONITORAMENTO CONTINUA PARADO* 🚨"
    : "🚨 *ALERTA DO SISTEMA - MONITORAMENTO PAROU* 🚨";

  const lines: string[] = [
    title,
    "",
    "O bot detectou uma falha e não está conseguindo ler os dados do Discord:",
    "",
    ...errors.map((e) => `• 🔴 ${e}`),
    "",
  ];

  if (isToken) {
    lines.push(
      "🔑 *Causa provável:* O token do Discord expirou ou foi invalidado (401).",
      "⚠️ Nenhuma kill, bunker ou alerta de raid está sendo lido.",
      "👉 É necessário atualizar o `DISCORD_TOKEN` no servidor.",
    );
  } else {
    lines.push(
      "⚠️ Os canais acima estão com erro e os eventos não estão sendo entregues.",
      "👉 Verifique as permissões dos canais no Discord ou as configurações.",
    );
  }

  lines.push("", "Envie *!status* no grupo para testar as conexões.");
  return lines.join("\n");
}

function formatRecoveryAlert(): string {
  return [
    "✅ *SISTEMA RESTABELECIDO* ✅",
    "",
    "A conexão com o Discord e os canais monitorados voltou a funcionar normalmente.",
    "🟢 Todos os serviços voltaram a operar sem erros.",
    "",
    "Envie *!status* para ver o relatório completo.",
  ].join("\n");
}

// Envia alerta no WhatsApp quando algo no Discord/canais falha repetidamente,
// e avisa quando o sistema se restabelece. Não avisa se a falha for no próprio WhatsApp
// (já que seria impossível enviar mensagem nesse caso).
async function checkHealthAndAlert(errors: string[]): Promise<void> {
  const settings = getSettings();
  if (!settings.chatId) return;

  const now = Date.now();
  const alertActive = getState("system_alert_active") === "1";
  const lastSentAt = Number(getState("system_alert_sent_at") || 0);
  const failCount = Number(getState("system_alert_fail_count") || 0);

  if (errors.length === 0) {
    if (failCount > 0) {
      setState("system_alert_fail_count", "0");
    }
    if (alertActive) {
      setState("system_alert_active", "0");
      setState("system_alert_last_error", "");
      try {
        await sendText(settings.chatId, formatRecoveryAlert());
        console.log("[system-alert] aviso de recuperação enviado no WhatsApp");
      } catch (err) {
        console.error(
          "[system-alert] falha ao enviar aviso de recuperação:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    return;
  }

  const newFailCount = failCount + 1;
  setState("system_alert_fail_count", String(newFailCount));

  const hasAuthError = errors.some(isAuthError);
  const hasAccessError = errors.some(isAccessError);
  const threshold = hasAuthError ? 1 : hasAccessError ? 2 : 3;

  if (newFailCount < threshold) return;

  const errorSummary = errors.join(" · ");
  const lastError = getState("system_alert_last_error") || "";
  const errorChanged = errorSummary !== lastError;
  const isCooldownOver = now - lastSentAt > ALERT_COOLDOWN_MS;

  if (!alertActive || errorChanged || isCooldownOver) {
    setState("system_alert_active", "1");
    setState("system_alert_sent_at", String(now));
    setState("system_alert_last_error", errorSummary);

    const message = formatFailureAlert(errors, alertActive && !errorChanged);
    try {
      await sendText(settings.chatId, message);
      console.log("[system-alert] aviso de falha do sistema enviado no WhatsApp");
    } catch (err) {
      console.error(
        "[system-alert] falha ao enviar aviso no WhatsApp (WhatsApp pode estar offline):",
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

// The poller and the "Sincronizar" button share one in-flight sync.
const globalForSync = globalThis as typeof globalThis & { __notificascumSync?: Promise<SyncResult> };

export function syncChannel(): Promise<SyncResult> {
  globalForSync.__notificascumSync ??= runSync()
    .then((result) => {
      setState("last_sync_at", result.at);
      setState("last_sync_result", JSON.stringify(result));
      setState("last_sync_error", result.errors.join(" · "));
      void checkHealthAndAlert(result.errors);
      return result;
    })
    .catch((error: unknown) => {
      const errMessage = error instanceof Error ? error.message : String(error);
      setState("last_sync_at", new Date().toISOString());
      setState("last_sync_error", errMessage);
      void checkHealthAndAlert([errMessage]);
      throw error;
    })
    .finally(() => {
      globalForSync.__notificascumSync = undefined;
    });
  return globalForSync.__notificascumSync;
}

// Next wall-clock instant whose epoch time is `offsetMs` past a multiple of `periodMs`.
// The epoch starts on a whole minute, so a 60s period with a 20s offset lands on hh:mm:20.
function nextAlignedDelay(periodMs: number, offsetMs: number, now = Date.now()): number {
  const next = Math.floor((now - offsetMs) / periodMs + 1) * periodMs + offsetMs;
  return next - now;
}

export function startPoller(): void {
  const { token, pollSeconds, pollOffsetSeconds } = config();
  const globalForPoller = globalThis as typeof globalThis & { __notificascumPoller?: NodeJS.Timeout };
  if (!token || globalForPoller.__notificascumPoller) return;

  const tick = () =>
    syncChannel()
      .then((r) => {
        if (r.inserted) console.log(`[kill-feed] ${r.inserted} kill(s) nova(s)`);
        if (r.notified) console.log(`[kill-feed] ${r.notified} aviso(s) enviado(s) no WhatsApp`);
        for (const error of r.errors) console.error(`[kill-feed] falha ao ler ${error}`);
      })
      .catch((error: Error) => console.error(`[kill-feed] falha ao sincronizar: ${error.message}`));

  // The Prisoner Bot posts each minute's kills between hh:mm:00 and hh:mm:19, so reading
  // at a fixed second just after that picks them up as soon as they are out.
  const schedule = () => {
    const delay = nextAlignedDelay(pollSeconds * 1000, pollOffsetSeconds * 1000);
    globalForPoller.__notificascumPoller = setTimeout(() => {
      void tick();
      schedule();
    }, delay);
  };

  const names = getSettings().servers.map((server) => server.name).join(", ") || "nenhum servidor";
  console.log(`[kill-feed] lendo ${names} a cada ${pollSeconds}s, no segundo ${pollOffsetSeconds}`);
  void tick();
  schedule();
}

export type ChannelHealth = {
  name: string;
  type: "kill-feed" | "bunker" | "raid";
  channelId: string;
  ok: boolean;
  error?: string;
};

export type DiscordHealth = {
  configured: boolean;
  ok: boolean;
  user?: string;
  tokenType: "user" | "bot";
  error?: string;
  channels: ChannelHealth[];
};

export async function checkDiscordHealth(): Promise<DiscordHealth> {
  const { token, tokenType } = config();
  const { servers } = getSettings();
  if (!token) {
    return {
      configured: false,
      ok: false,
      tokenType,
      error: "DISCORD_TOKEN não configurado",
      channels: [],
    };
  }

  let user: string | undefined;
  try {
    const res = await fetch(`${API}/users/@me`, {
      headers: { Authorization: tokenType === "bot" ? `Bot ${token}` : token },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401) {
      return {
        configured: true,
        ok: false,
        tokenType,
        error: "Token expirado ou inválido (401)",
        channels: [],
      };
    }
    if (!res.ok) {
      return {
        configured: true,
        ok: false,
        tokenType,
        error: `Discord HTTP ${res.status}: ${res.statusText}`,
        channels: [],
      };
    }
    const data = (await res.json()) as { username: string; global_name?: string };
    user = data.global_name ? `${data.global_name} (@${data.username})` : `@${data.username}`;
  } catch (err) {
    return {
      configured: true,
      ok: false,
      tokenType,
      error: err instanceof Error ? err.message : String(err),
      channels: [],
    };
  }

  const targets: Array<{ name: string; type: ChannelHealth["type"]; channelId: string }> = [];
  for (const server of servers) {
    targets.push({ name: server.name, type: "kill-feed", channelId: server.channelId });
    if (server.bunkerChannelId) targets.push({ name: server.name, type: "bunker", channelId: server.bunkerChannelId });
    if (server.raidChannelId) targets.push({ name: server.name, type: "raid", channelId: server.raidChannelId });
  }

  const channels: ChannelHealth[] = await Promise.all(
    targets.map(async (target) => {
      try {
        await fetchMessages(target.channelId, "limit=1");
        return { ...target, ok: true };
      } catch (err) {
        return { ...target, ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );

  const ok = channels.length > 0 ? channels.every((c) => c.ok) : true;
  return {
    configured: true,
    ok,
    user,
    tokenType,
    channels,
  };
}
