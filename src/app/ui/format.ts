const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

export function formatDateTime(iso: string | null): string {
  return iso ? dateTime.format(new Date(iso)) : "—";
}

export function formatDistance(meters: number | null): string {
  return meters == null ? "—" : `${meters.toLocaleString("pt-BR")} m`;
}

export function formatKd(kills: number, deaths: number): string {
  return (deaths ? kills / deaths : kills).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Links on the panel keep the server filter.
export function playerHref(player: string, server?: string) {
  return { pathname: "/", query: server ? { jogador: player, servidor: server } : { jogador: player } } as const;
}
