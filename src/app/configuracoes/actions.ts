"use server";

import { refresh } from "next/cache";
import { getAllKills } from "@/lib/kills";
import { formatKillMessage, shouldNotify } from "@/lib/notify";
import { getSettings, parseList, parseServerForm, saveSettings, type ServerForm } from "@/lib/settings";
import { isWhatsAppConfigured, logoutSession, resolvePhoneChatId, sendText, startSession } from "@/lib/whatsapp";
import type { ActionState } from "../actions";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function saveSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    const phone = String(formData.get("phone") ?? "").replace(/\D/g, "");
    let chatId = String(formData.get("group") ?? "");
    if (phone) {
      if (phone.length < 12) return { ok: false, message: "Informe o número com DDI e DDD, ex.: 5511999999999." };
      chatId = isWhatsAppConfigured() ? await resolvePhoneChatId(phone) : `${phone}@c.us`;
    }

    const notifyKills = formData.get("kills") === "on";
    const notifyDeaths = formData.get("deaths") === "on";
    const trapsOnly = formData.get("trapsOnly") === "on";
    const trapKeywords = parseList(String(formData.get("keywords") ?? ""), /[\r\n,]+/);
    const blocks: ServerForm[] = [];
    for (let i = 0; formData.has(`channel_${i}`); i++) {
      const value = (key: string) => String(formData.get(`${key}_${i}`) ?? "");
      blocks.push({
        channelId: value("channel"),
        name: value("name"),
        members: value("members"),
        excluded: value("excluded"),
        bunkerChannelId: value("bunkers"),
        raidChannelId: value("raids"),
      });
    }
    const parsedServers = parseServerForm(blocks);
    if ("error" in parsedServers) return { ok: false, message: parsedServers.error };
    if (!notifyKills && !notifyDeaths) return { ok: false, message: "Marque kills, mortes ou os dois." };
    if (trapsOnly && !trapKeywords.length) {
      return { ok: false, message: "Informe pelo menos uma palavra de armadilha." };
    }

    saveSettings({
      servers: parsedServers.servers,
      notifyEnabled: formData.get("enabled") === "on",
      chatId,
      notifyKills,
      notifyDeaths,
      trapsOnly,
      reportEnabled: formData.get("report") === "on",
      commandsEnabled: formData.get("commands") === "on",
      approximateNames: formData.get("approximate") === "on",
      trapKeywords,
    });
    refresh();
    return { ok: true, message: "Configurações salvas." };
  } catch (error) {
    return { ok: false, message: message(error) };
  }
}

export async function sendTestAction(): Promise<ActionState> {
  const settings = getSettings();
  if (!settings.chatId) return { ok: false, message: "Escolha o destino e salve antes de testar." };
  try {
    // The latest kill of each server that would be notified, sent as a real alert would look.
    const kills = getAllKills().filter((kill) => shouldNotify(kill, settings));
    const examples = settings.servers.length
      ? settings.servers.flatMap((server) => kills.find((kill) => kill.channelId === server.channelId) ?? [])
      : kills.slice(0, 1);
    if (!examples.length) {
      await sendText(settings.chatId, "✅ Teste do Notifica SCUM: nenhuma kill do histórico bate com as regras atuais ainda.");
      return { ok: true, message: "Mensagem de teste enviada (sem kill de exemplo)." };
    }
    for (const kill of examples) {
      await sendText(settings.chatId, `${formatKillMessage(kill, settings)}\n\n_🧪 Teste: é assim que os avisos vão chegar._`);
    }
    return { ok: true, message: `${examples.length} mensagem(ns) de teste enviada(s), uma por servidor com kill de exemplo.` };
  } catch (error) {
    return { ok: false, message: message(error) };
  }
}

export async function connectWhatsAppAction(): Promise<ActionState> {
  try {
    await startSession();
    refresh();
    return { ok: true, message: "Sessão iniciada. Aguarde o QR code." };
  } catch (error) {
    return { ok: false, message: message(error) };
  }
}

export async function logoutWhatsAppAction(): Promise<ActionState> {
  try {
    await logoutSession();
    refresh();
    return { ok: true, message: "WhatsApp desconectado." };
  } catch (error) {
    return { ok: false, message: message(error) };
  }
}
