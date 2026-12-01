"use server";

import { refresh } from "next/cache";
import { syncChannel } from "@/lib/discord";
import { insertKills } from "@/lib/kills";
import { parseCopiedText } from "@/lib/parse";
import { getSettings } from "@/lib/settings";

export type ActionState = { ok: boolean; message: string } | null;

export async function syncNow(): Promise<ActionState> {
  try {
    const r = await syncChannel();
    const failed = r.errors.length ? ` Falhou: ${r.errors.join(" · ")}` : "";
    return {
      ok: !r.errors.length,
      message: `${r.fetched} mensagem(ns) lida(s), ${r.inserted} kill(s) nova(s), ${r.duplicates} já salva(s).${failed}`,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  } finally {
    // The sync panel shows the stored status, including the error.
    refresh();
  }
}

export async function importText(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const text = String(formData.get("text") ?? "");
  const baseDate = String(formData.get("date") ?? "");
  if (!text.trim()) return { ok: false, message: "Cole as mensagens do kill-feed no campo de texto." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(baseDate)) return { ok: false, message: "Informe a data das mensagens." };

  const { kills, skipped } = parseCopiedText(text, baseDate);
  if (!kills.length) {
    return { ok: false, message: "Nenhuma kill encontrada. Copie as mensagens com Killer, Victim e Weapon." };
  }
  // Copied text is in the Prisoner Bot format, so it belongs to the first server.
  const channelId = getSettings().servers[0]?.channelId ?? null;
  const { inserted, duplicates } = insertKills(kills.map((kill) => ({ ...kill, channelId })));
  refresh();
  const extra = skipped ? `, ${skipped} ignorada(s) sem horário` : "";
  return { ok: true, message: `${inserted} kill(s) importada(s), ${duplicates} já existia(m)${extra}.` };
}
