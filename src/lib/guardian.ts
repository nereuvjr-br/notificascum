import { getState, setState } from "./db";
import { fetchMessages } from "./discord";
import { getSettings, type DiscordServer } from "./settings";
import { getSession, isWhatsAppConfigured, sendImage, sendText } from "./whatsapp";

export const GUARDIAN_BOT_ID = "1486144598030942228";

export type GuardianField = {
  name: string;
  value: string;
  inline?: boolean;
};

export type GuardianEmbed = {
  type?: string;
  title?: string;
  description?: string;
  color?: number;
  timestamp?: string;
  fields?: GuardianField[];
  image?: {
    url: string;
    proxy_url?: string;
    width?: number;
    height?: number;
  };
  footer?: {
    text?: string;
  };
};

export type GuardianMessage = {
  id: string;
  timestamp: string;
  author?: {
    id: string;
    username: string;
    bot?: boolean;
  };
  content?: string;
  embeds?: GuardianEmbed[];
};

const timeFormat = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});

function formatField(name: string, value: string): string {
  const n = name.trim().toLowerCase();
  if (n === "lock") return `🔒 *Lock*: ${value}`;
  if (n === "resultado") {
    const isSuccess = value.toLowerCase().includes("sucesso");
    return `🎯 *Resultado*: ${isSuccess ? "⚠️ *SUCESSO (Aberto!)*" : value}`;
  }
  if (n === "tentativas") return `🔄 *Tentativas*: ${value}`;
  if (n === "falhas") return `❌ *Falhas*: ${value}`;
  return `• *${name}*: ${value}`;
}

export function formatGuardianAlert(server: DiscordServer, embed: GuardianEmbed, messageTimestamp: string): string {
  const title = (embed.title ?? "Alerta de Raid").trim();
  const lowerTitle = title.toLowerCase();

  let banner = "🛡️ *ALERTA GUARDIAN*";
  if (lowerTitle.includes("objeto aberto") || lowerTitle.includes("veículo aberto") || lowerTitle.includes("veiculo aberto")) {
    banner = "🚨 *ALERTA DE RAID: OBJETO ABERTO!* 🚨";
  } else if (lowerTitle.includes("roubado")) {
    banner = "🚨 *VEÍCULO DO SQUAD ROUBADO!* 🚨";
  } else if (lowerTitle.includes("tentativa de raid") || lowerTitle.includes("tentativas adicionais")) {
    banner = "⚠️ *TENTATIVA DE RAID DETECTADA* ⚠️";
  } else if (lowerTitle.includes("tentativa de roubo")) {
    banner = "⚠️ *TENTATIVA DE ROUBO EM VEÍCULO* ⚠️";
  } else if (lowerTitle.includes("perdido")) {
    banner = "🛑 *VEÍCULO DO SQUAD PERDIDO* 🛑";
  } else if (lowerTitle.includes("rastreio")) {
    banner = "📡 *RASTREIO DE VEÍCULO* 📡";
  }

  const lines = [
    `🖥️ *${server.name.toUpperCase()}*`,
    banner,
  ];

  if (embed.description) {
    lines.push("", embed.description.trim());
  }

  if (embed.fields && embed.fields.length > 0) {
    lines.push("");
    for (const f of embed.fields) {
      lines.push(formatField(f.name, f.value));
    }
  }

  const stamp = embed.timestamp || messageTimestamp;
  if (stamp) {
    try {
      lines.push("", `🕒 ${timeFormat.format(new Date(stamp))}`);
    } catch {
      // ignore
    }
  }

  return lines.join("\n");
}

export async function deliverAlert(chatId: string, text: string, imageUrl?: string | null): Promise<void> {
  if (imageUrl) {
    try {
      const res = await fetch(imageUrl, { signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const contentType = res.headers.get("content-type") || "image/webp";
        const buf = Buffer.from(await res.arrayBuffer());
        const dataUrl = `data:${contentType};base64,${buf.toString("base64")}`;
        await sendImage(chatId, dataUrl, text);
        return;
      }
    } catch (e) {
      console.error("[guardian] falha ao baixar/enviar imagem, enviando como texto:", e instanceof Error ? e.message : String(e));
    }
  }
  await sendText(chatId, text);
}

const lastIdKey = (channelId: string) => `guardian_last_id:${channelId}`;

export async function syncGuardianAlerts(server: DiscordServer): Promise<number> {
  const channelId = server.raidChannelId;
  if (!channelId) return 0;

  const settings = getSettings();
  if (!settings.notifyEnabled || !settings.chatId || !isWhatsAppConfigured()) return 0;

  // Keep Guardian alerts queued in Discord while WhatsApp is disconnected so none are lost.
  const session = await getSession().catch(() => null);
  if (session?.status !== "WORKING") return 0;

  const key = lastIdKey(channelId);
  const lastId = getState(key);

  let messages: GuardianMessage[];
  try {
    if (lastId) {
      messages = (await fetchMessages(channelId, `limit=20&after=${lastId}`)) as GuardianMessage[];
    } else {
      // First run: find the latest message ID to bookmark it, without spamming past notifications
      const initial = (await fetchMessages(channelId, "limit=5")) as GuardianMessage[];
      if (initial.length) {
        const latest = initial.reduce((max, m) => (BigInt(m.id) > BigInt(max.id) ? m : max), initial[0]);
        setState(key, latest.id);
      }
      return 0;
    }
  } catch (error) {
    throw error;
  }

  if (!messages.length) return 0;

  // Sort messages oldest first
  messages.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));

  let sentCount = 0;

  for (const msg of messages) {
    if (msg.embeds && msg.embeds.length > 0) {
      for (const embed of msg.embeds) {
        const text = formatGuardianAlert(server, embed, msg.timestamp);
        const imageUrl = embed.image?.url ?? null;
        await deliverAlert(settings.chatId, text, imageUrl);
        sentCount++;
      }
    } else if (msg.content) {
      const text = [
        `🖥️ *${server.name.toUpperCase()}*`,
        "🛡️ *ALERTA GUARDIAN*",
        "",
        msg.content,
        "",
        `🕒 ${timeFormat.format(new Date(msg.timestamp))}`,
      ].join("\n");
      await deliverAlert(settings.chatId, text, null);
      sentCount++;
    }
    // Persist cursor per message so partial batch failures never duplicate earlier alerts.
    setState(key, msg.id);
  }

  return sentCount;
}

export async function sendGuardianSample(server: DiscordServer, chatId: string): Promise<boolean> {
  const channelId = server.raidChannelId;
  if (!channelId) return false;

  const messages = (await fetchMessages(channelId, "limit=5")) as GuardianMessage[];
  if (!messages.length) return false;

  const msg = messages.find((m) => m.embeds && m.embeds.length > 0) ?? messages[0];
  if (msg.embeds && msg.embeds.length > 0) {
    const embed = msg.embeds[0];
    const text = `${formatGuardianAlert(server, embed, msg.timestamp)}\n\n_🧪 Exemplo: é assim que os alertas do GUARDIAN vão chegar no grupo._`;
    await deliverAlert(chatId, text, embed.image?.url ?? null);
    return true;
  } else if (msg.content) {
    const text = [
      `🖥️ *${server.name.toUpperCase()}*`,
      "🛡️ *ALERTA GUARDIAN*",
      "",
      msg.content,
      "",
      `🕒 ${timeFormat.format(new Date(msg.timestamp))}`,
      "",
      "_🧪 Exemplo: é assim que os alertas do GUARDIAN vão chegar no grupo._",
    ].join("\n");
    await deliverAlert(chatId, text, null);
    return true;
  }
  return false;
}
