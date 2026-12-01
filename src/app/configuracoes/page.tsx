import { io } from "next/cache";
import { Suspense } from "react";
import { clanMatch } from "@/lib/clan";
import { getAllKills, getPlayerNames } from "@/lib/kills";
import { getRecentNotifications, shouldNotify } from "@/lib/notify";
import { getSettings } from "@/lib/settings";
import { getSession, isWhatsAppConfigured, listGroups } from "@/lib/whatsapp";
import { formatDateTime, formatDistance } from "../ui/format";
import { SettingsForm } from "../ui/settings-form";
import { WhatsAppConnect } from "../ui/whatsapp-connect";

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4">
      <header className="flex flex-col gap-0.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted">{description}</p>}
      </header>
      {children}
    </section>
  );
}

const placeholder = <div className="h-24 animate-pulse rounded-lg border border-border bg-surface" />;

async function WhatsAppSection() {
  await io();
  if (!isWhatsAppConfigured()) {
    return (
      <p className="text-sm text-muted">
        WAHA não configurado neste ambiente (<code className="font-mono">WAHA_URL</code>). No Docker ele já vem ligado.
      </p>
    );
  }
  const session = await getSession().catch(() => ({ status: "UNREACHABLE" as const, me: null }));
  return <WhatsAppConnect key={session.status} initial={session} />;
}

async function SettingsSection() {
  await io();
  const settings = getSettings();
  let groups = null;
  if (isWhatsAppConfigured()) {
    const session = await getSession().catch(() => null);
    if (session?.status === "WORKING") groups = await listGroups().catch(() => null);
  }
  // Names in each kill feed counted as clan members only because they look like one.
  const approximate = Object.fromEntries(
    settings.servers.map((server) => [
      server.channelId,
      getPlayerNames(server.channelId).flatMap((name) => {
        const match = clanMatch(name, settings, server.channelId);
        return match && !match.exact ? [{ name, member: match.member }] : [];
      }),
    ]),
  );
  return <SettingsForm settings={settings} groups={groups} approximate={approximate} />;
}

async function PreviewSection() {
  await io();
  const settings = getSettings();
  const matches = getAllKills().filter((kill) => shouldNotify(kill, settings));
  if (!matches.length) {
    return <p className="text-sm text-muted">Nenhuma kill do histórico bate com as regras atuais.</p>;
  }
  return (
    <>
      <p className="text-sm text-muted">
        {matches.length} kill(s) do histórico batem com as regras atuais. Daqui para frente, cada uma nova vira um aviso.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <tbody>
            {matches.slice(0, 15).map((k) => (
              <tr key={k.id} className="border-t border-border">
                <td className="whitespace-nowrap py-1.5 pr-4 text-muted tabular-nums">{formatDateTime(k.occurredAt)}</td>
                <td className="py-1.5 pr-4">
                  {k.killer} → {k.victim}
                </td>
                <td className="py-1.5 pr-4">{k.weapon}</td>
                <td className="py-1.5 text-right text-muted tabular-nums">{formatDistance(k.distanceM)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const STATUS_LABEL: Record<string, string> = { sent: "enviado", pending: "na fila", failed: "falhou" };

async function NotificationLogSection() {
  await io();
  const rows = getRecentNotifications();
  if (!rows.length) return <p className="text-sm text-muted">Nenhum aviso ainda.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <tbody>
          {rows.map((n) => (
            <tr key={n.id} className="border-t border-border align-top">
              <td className="whitespace-nowrap py-1.5 pr-4 text-muted tabular-nums">{formatDateTime(n.occurredAt)}</td>
              <td className="py-1.5 pr-4">
                {n.killer} → {n.victim} <span className="text-muted">({n.weapon})</span>
              </td>
              <td className={`py-1.5 ${n.status === "sent" ? "text-ok" : n.status === "failed" ? "text-accent" : "text-muted"}`}>
                {STATUS_LABEL[n.status] ?? n.status}
                {n.error && <span className="block text-xs text-muted">{n.error}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">Configurações</h1>
        <p className="text-sm text-muted">
          Quando uma kill ou morte do clã bater com as regras abaixo, o app manda um aviso no WhatsApp pelo WAHA.
        </p>
      </div>
      <Section title="WhatsApp">
        <Suspense fallback={placeholder}>
          <WhatsAppSection />
        </Suspense>
      </Section>
      <Section title="Avisos no WhatsApp">
        <Suspense fallback={placeholder}>
          <SettingsSection />
        </Suspense>
      </Section>
      <Section title="Prévia" description="Kills já salvas que gerariam aviso com as regras acima.">
        <Suspense fallback={placeholder}>
          <PreviewSection />
        </Suspense>
      </Section>
      <Section title="Últimos avisos">
        <Suspense fallback={placeholder}>
          <NotificationLogSection />
        </Suspense>
      </Section>
    </div>
  );
}
