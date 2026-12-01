"use client";

import { useActionState } from "react";
import { syncNow } from "../actions";

export function SyncButton({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState(syncNow, null);

  return (
    <form action={action} className="flex items-center gap-3">
      {state?.ok && (
        <p aria-live="polite" className="text-sm text-ok">
          {state.message}
        </p>
      )}
      <button
        disabled={disabled || pending}
        className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {pending ? "Sincronizando…" : "Sincronizar agora"}
      </button>
    </form>
  );
}
