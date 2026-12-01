"use client";

import { useActionState } from "react";
import { importText } from "../actions";

export function ImportForm({ today }: { today: string }) {
  const [state, action, pending] = useActionState(importText, null);

  return (
    <form action={action} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted">Data das mensagens (usada quando o texto só tem o horário)</span>
        <input
          type="date"
          name="date"
          defaultValue={today}
          required
          className="w-48 rounded-md border border-border bg-surface px-3 py-2"
        />
      </label>
      <textarea
        name="text"
        rows={16}
        placeholder={"Hell Island Bot — Hoje às 08:38\nKiller\n😎 PUPPY SAD\nVictim\n😭 111\nDistance\n1m\nWeapon\nFaceroll_Smasher_C_2143164151"}
        className="rounded-md border border-border bg-surface p-3 font-mono text-sm"
      />
      <div className="flex items-center gap-3">
        <button
          disabled={pending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {pending ? "Importando…" : "Importar"}
        </button>
        {state && (
          <p aria-live="polite" className={`text-sm ${state.ok ? "text-ok" : "text-accent"}`}>
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
