import { createHmac, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { handleIncomingMessage } from "@/lib/commands";

type WebhookEvent = {
  event?: string;
  payload?: { id?: string; from?: string; body?: string | null; timestamp?: number };
};

// WAHA signs every webhook with an HMAC-SHA512 of the body, keyed with WAHA_API_KEY
// (WHATSAPP_HOOK_HMAC_KEY in docker-compose.yml), so nobody else on the network can fake commands.
function isSigned(body: string, signature: string | null): boolean {
  const key = process.env.WAHA_API_KEY;
  if (!key || !signature) return false;
  const expected = createHmac("sha512", key).update(body).digest();
  const given = Buffer.from(signature, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const globalForWebhook = globalThis as typeof globalThis & { __notificascumWebhookSeen?: boolean };

export async function POST(request: Request) {
  const body = await request.text();
  if (!isSigned(body, request.headers.get("x-webhook-hmac"))) {
    return new Response("assinatura inválida", { status: 401 });
  }
  let event: WebhookEvent;
  try {
    event = JSON.parse(body) as WebhookEvent;
  } catch {
    return new Response("JSON inválido", { status: 400 });
  }
  if (!globalForWebhook.__notificascumWebhookSeen) {
    globalForWebhook.__notificascumWebhookSeen = true;
    console.log("[comandos] recebendo mensagens do WhatsApp");
  }

  const { payload } = event;
  // GOWS puts the chat (the group, for group messages) in `from`, even for messages sent by us.
  if ((event.event === "message" || event.event === "message.any") && payload?.id && payload.from && payload.body) {
    const message = {
      id: payload.id,
      chatId: payload.from,
      body: payload.body,
      timestamp: payload.timestamp ?? Date.now() / 1000,
    };
    // Answer after the response so WAHA doesn't wait (and retry) while the reply is sent.
    after(() =>
      handleIncomingMessage(message)
        .then((replied) => {
          if (replied) console.log(`[comandos] respondido: ${message.body.trim().split(/\s/)[0]}`);
        })
        .catch((error: Error) => console.error(`[comandos] falha ao responder: ${error.message}`)),
    );
  }
  return new Response(null, { status: 204 });
}
