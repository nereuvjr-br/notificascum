"use client";

import { useActionState } from "react";
import { saveSettingsAction, sendTestAction } from "../configuracoes/actions";
import type { Settings } from "@/lib/settings";
import type { WhatsAppGroup } from "@/lib/whatsapp";

const field = "rounded-md border border-border bg-background px-3 py-2 text-sm";
const label = "flex flex-col gap-1.5 text-sm";
const hint = "text-xs text-muted";

export type ApproximateNames = Record<string, { name: string; member: string }[]>;

export function SettingsForm({
  settings,
  groups,
  approximate,
}: {
  settings: Settings;
  groups: WhatsAppGroup[] | null;
  approximate: ApproximateNames;
}) {
  const [saveState, save, saving] = useActionState(saveSettingsAction, null);
  const [testState, test, testing] = useActionState(sendTestAction, null);

  const isGroup = settings.chatId.endsWith("@g.us");
  const knownGroup = groups?.some((g) => g.id === settings.chatId);
  const currentPhone = settings.chatId.endsWith("@c.us") ? settings.chatId.replace(/@.*/, "") : "";

  return (
    <div className="flex flex-col gap-4">
      <form action={save} className="flex flex-col gap-5">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="enabled" defaultChecked={settings.notifyEnabled} className="size-4" />
          Enviar avisos no WhatsApp
        </label>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1.5 text-sm">Destino</legend>
          <label className={label}>
            <span className={hint}>Grupo</span>
            <select name="group" defaultValue={isGroup ? settings.chatId : ""} className={field}>
              <option value="">{groups ? "— escolha um grupo —" : "— conecte o WhatsApp para listar os grupos —"}</option>
              {isGroup && !knownGroup && <option value={settings.chatId}>{settings.chatId} (atual)</option>}
              {groups?.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            <span className={hint}>ou um número (DDI + DDD + número). Se preencher, ele tem prioridade sobre o grupo.</span>
            <input name="phone" defaultValue={currentPhone} placeholder="5511999999999" inputMode="tel" className={`${field} w-60`} />
          </label>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm">O que avisar</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="kills" defaultChecked={settings.notifyKills} className="size-4" />
            Kills feitas por membros do clã
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="deaths" defaultChecked={settings.notifyDeaths} className="size-4" />
            Mortes de membros do clã
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="trapsOnly" defaultChecked={settings.trapsOnly} className="size-4" />
            Só quando a arma for armadilha
          </label>
          <span className={hint}>
            Ex.: só kills por armadilha = 1ª e 3ª marcadas. Tudo do clã = 1ª e 2ª. Fogo amigo e morte na própria
            armadilha geram um aviso só. Morte de membro do clã para NPC sai como 🤖 Morte para NPC.
          </span>
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm">Placar e comandos</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="report" defaultChecked={settings.reportEnabled} className="size-4" />
            Placar do dia a cada hora
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="commands" defaultChecked={settings.commandsEnabled} className="size-4" />
            Responder comandos no destino (!rank, !stats, !vs, !ajuda)
          </label>
          <span className={hint}>
            O placar sai na virada de cada hora, só se mudou desde o último. Kill entre membros do clã e suicídio
            não contam nem como kill nem como morte.
          </span>
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1.5 text-sm">Servidores do Discord e membros do clã</legend>
          <span className={hint}>
            Cada servidor tem o seu kill-feed, a sua lista de membros e o seu placar. Os membros vão um por linha,
            exatamente como aparecem no kill-feed daquele servidor (maiúsculas e minúsculas não importam; no ALPHA o
            nome vem sem o esquadrão entre colchetes). Para adicionar um servidor, preencha o bloco vazio; para tirar,
            apague o ID do canal. Um servidor novo começa lendo o histórico, sem avisar as kills antigas.
          </span>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="approximate" defaultChecked={settings.approximateNames} className="size-4" />
            Reconhecer nomes parecidos com os da lista
          </label>
          <span className={hint}>
            Conta como membro quem tem o nome quase igual: sem o GARRA, com símbolos ou emojis, ou com uma letra
            diferente (duas em nomes longos). Serve para quando alguém muda o nome no jogo. Nomes com até 4 letras
            precisam ser iguais.
          </span>
          {[...settings.servers, null].map((server, i) => (
            <div key={server?.channelId ?? "new"} className="flex flex-col gap-3 rounded-md border border-border p-3">
              <div className="flex flex-wrap gap-3">
                <label className={label}>
                  <span className={hint}>{server ? "ID do canal de kill-feed" : "Novo servidor: ID do canal de kill-feed"}</span>
                  <input
                    name={`channel_${i}`}
                    defaultValue={server?.channelId ?? ""}
                    inputMode="numeric"
                    placeholder="1512059250099359764"
                    className={`${field} w-60 font-mono`}
                  />
                </label>
                <label className={label}>
                  <span className={hint}>Nome nos avisos</span>
                  <input name={`name_${i}`} defaultValue={server?.name ?? ""} placeholder="Hell Island" className={`${field} w-48`} />
                </label>
              </div>
              <div className="flex flex-wrap gap-4">
                <label className={label}>
                  <span className={hint}>Canal de bunkers ativos (opcional, !bunker)</span>
                  <input
                    name={`bunkers_${i}`}
                    defaultValue={server?.bunkerChannelId ?? ""}
                    inputMode="numeric"
                    placeholder="1545977090384334979"
                    className={`${field} w-60 font-mono`}
                  />
                </label>
                <label className={label}>
                  <span className={hint}>Canal de alertas de raid / DM do GUARDIAN (opcional)</span>
                  <input
                    name={`raids_${i}`}
                    defaultValue={server?.raidChannelId ?? ""}
                    inputMode="numeric"
                    placeholder="1513035158263959594"
                    className={`${field} w-60 font-mono`}
                  />
                </label>
              </div>
              <label className={label}>
                <span className={hint}>Membros do clã neste servidor</span>
                <textarea
                  name={`members_${i}`}
                  rows={server ? Math.min(Math.max(server.members.length + 1, 4), 16) : 3}
                  defaultValue={server?.members.join("\n") ?? ""}
                  className={`${field} font-mono`}
                />
              </label>
              {server && approximate[server.channelId]?.length ? (
                <p className={hint}>
                  Contando como membro por nome parecido:{" "}
                  {approximate[server.channelId].map((m) => `${m.name} (${m.member})`).join(", ")}. Se algum não for do
                  clã, coloque o nome abaixo.
                </p>
              ) : null}
              <label className={label}>
                <span className={hint}>Não são do clã (nomes parecidos com os de cima que não são membros), um por linha</span>
                <textarea
                  name={`excluded_${i}`}
                  rows={2}
                  defaultValue={server?.excluded.join("\n") ?? ""}
                  className={`${field} font-mono`}
                />
              </label>
            </div>
          ))}
        </fieldset>

        <label className={label}>
          Palavras que indicam armadilha
          <span className={hint}>
            Separadas por vírgula. Basta a arma conter uma delas (ex.: Mine pega Improvised Mine). Quem morre numa
            armadilha do clã gera um 🚨 ALERTA DE RAID.
          </span>
          <input name="keywords" defaultValue={settings.trapKeywords.join(", ")} className={field} />
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button
            disabled={saving}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {saving ? "Salvando…" : "Salvar"}
          </button>
          {saveState && (
            <p aria-live="polite" className={`text-sm ${saveState.ok ? "text-ok" : "text-accent"}`}>
              {saveState.message}
            </p>
          )}
        </div>
      </form>

      <form action={test} className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <button
          disabled={testing || !settings.chatId}
          className="rounded-md border border-border px-4 py-2 text-sm text-muted transition-colors hover:text-foreground disabled:opacity-40"
        >
          {testing ? "Enviando…" : "Enviar mensagem de teste"}
        </button>
        <span className={hint}>{settings.chatId ? `Vai para ${settings.chatId}` : "Salve um destino primeiro."}</span>
        {testState && (
          <p aria-live="polite" className={`text-sm ${testState.ok ? "text-ok" : "text-accent"}`}>
            {testState.message}
          </p>
        )}
      </form>
    </div>
  );
}
