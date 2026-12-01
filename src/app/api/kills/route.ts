import type { NextRequest } from "next/server";
import { getRecentKills } from "@/lib/kills";

const CSV_COLUMNS = ["occurredAt", "killer", "victim", "distanceM", "weapon", "weaponRaw", "source", "channelId", "sector"] as const;

function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// GET /api/kills?jogador=Nome&servidor=<canal>&limit=500&format=csv
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const kills = await getRecentKills({
    player: params.get("jogador") ?? undefined,
    limit: Number(params.get("limit")) || 500,
    channelId: params.get("servidor") || undefined,
  });

  if (params.get("format") === "csv") {
    const lines = [CSV_COLUMNS.join(","), ...kills.map((k) => CSV_COLUMNS.map((c) => csvCell(k[c])).join(","))];
    return new Response(lines.join("\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="kills.csv"',
      },
    });
  }
  return Response.json(kills);
}
