import { connection } from "next/server";
import { getSession, isWhatsAppConfigured } from "@/lib/whatsapp";

export async function GET() {
  await connection();
  if (!isWhatsAppConfigured()) return Response.json({ status: "NOT_CONFIGURED", me: null });
  try {
    return Response.json(await getSession());
  } catch (error) {
    return Response.json({ status: "UNREACHABLE", me: null, error: String(error) }, { status: 502 });
  }
}
