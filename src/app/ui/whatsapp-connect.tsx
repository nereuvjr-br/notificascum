"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { connectWhatsAppAction, logoutWhatsAppAction } from "../configuracoes/actions";
import type { SessionStatus, WhatsAppSession } from "@/lib/whatsapp";

type Status = SessionStatus | "UNREACHABLE";

const LABELS: Record<Status, string> = {
  WORKING: "Conectado",
  SCAN_QR_CODE: "Aguardando leitura do QR code",
  STARTING: "Iniciando…",
  STOPPED: "Parado",
  FAILED: "Falhou — clique em Conectar de novo",
  NOT_FOUND: "Ainda não conectado",
  PASSKEY_REQUIRED: "WhatsApp pediu passkey no celular",
  PASSKEY_CONFIRMATION_REQUIRED: "Confirme a passkey no celular",
  UNREACHABLE: "WAHA fora do ar",
};

const button =
  "rounded-md px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40";

export function WhatsAppConnect({ initial }: { initial: WhatsAppSession | { status: "UNREACHABLE"; me: null } }) {
  const router = useRouter();
  const [session, setSession] = useState<{ status: Status; me: WhatsAppSession["me"] }>(initial);
  const [tick, setTick] = useState(0);
  const [connectState, connect, connecting] = useActionState(connectWhatsAppAction, null);
  const [logoutState, logout, loggingOut] = useActionState(logoutWhatsAppAction, null);

  // Poll fast while pairing (WAHA rotates the QR code every ~20s), slowly once connected.
  useEffect(() => {
    const id = setInterval(async () => {
      const res = await fetch("/api/whatsapp/status", { cache: "no-store" }).catch(() => null);
      const body = res ? ((await res.json().catch(() => null)) as { status: Status; me: WhatsAppSession["me"] } | null) : null;
      const next = body ?? { status: "UNREACHABLE" as const, me: null };
      setSession(next);
      setTick((t) => t + 1);
      // Re-render the server sections so the group list shows up right after pairing.
      if (next.status !== session.status) router.refresh();
    }, session.status === "WORKING" ? 30_000 : 4_000);
    return () => clearInterval(id);
  }, [session.status, router]);

  const state = logoutState ?? connectState;
  const working = session.status === "WORKING";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5 text-sm">
          <span>
            <span
              className={`mr-2 inline-block size-2 rounded-full align-middle ${working ? "bg-ok" : "bg-muted"}`}
            />
            {LABELS[session.status] ?? session.status}
          </span>
          {session.me && (
            <span className="text-muted">
              {session.me.pushName ?? "Conta"} · {session.me.id.replace(/@.*/, "")}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          {working ? (
            <form action={logout}>
              <button disabled={loggingOut} className={`${button} border border-border text-muted`}>
                {loggingOut ? "Desconectando…" : "Desconectar"}
              </button>
            </form>
          ) : (
            <form action={connect}>
              <button disabled={connecting} className={`${button} bg-accent text-white`}>
                {connecting ? "Iniciando…" : "Conectar"}
              </button>
            </form>
          )}
        </div>
      </div>
      {state && (
        <p aria-live="polite" className={`text-sm ${state.ok ? "text-ok" : "text-accent"}`}>
          {state.message}
        </p>
      )}
      {session.status === "SCAN_QR_CODE" && (
        <div className="flex flex-wrap items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element -- live PNG from the WAHA proxy */}
          <img
            src={`/api/whatsapp/qr?t=${tick}`}
            alt="QR code para conectar o WhatsApp"
            width={256}
            height={256}
            className="rounded-md bg-white p-2"
          />
          <p className="max-w-xs text-sm text-muted">
            No celular: WhatsApp → Configurações → Aparelhos conectados → Conectar um aparelho, e aponte para o
            QR code. Ele troca sozinho a cada poucos segundos.
          </p>
        </div>
      )}
    </div>
  );
}
