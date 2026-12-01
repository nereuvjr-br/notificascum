import { connection } from "next/server";
import { getQrPng, isWhatsAppConfigured } from "@/lib/whatsapp";

// Proxies the pairing QR so the browser never needs the WAHA API key.
export async function GET() {
  await connection();
  if (!isWhatsAppConfigured()) return new Response("WAHA não configurado", { status: 404 });
  const res = await getQrPng().catch(() => null);
  if (!res?.ok) return new Response("QR indisponível", { status: res?.status ?? 502 });
  return new Response(res.body, {
    headers: { "Content-Type": res.headers.get("Content-Type") ?? "image/png", "Cache-Control": "no-store" },
  });
}
