// Minimal client for WAHA (WhatsApp HTTP API), reached on the compose network.

export type SessionStatus =
  | "STOPPED" | "STARTING" | "SCAN_QR_CODE" | "WORKING" | "FAILED"
  | "PASSKEY_REQUIRED" | "PASSKEY_CONFIRMATION_REQUIRED" | "NOT_FOUND";

export type WhatsAppSession = {
  status: SessionStatus;
  me: { id: string; pushName?: string } | null;
};

export type WhatsAppGroup = { id: string; name: string };

function config() {
  return {
    url: (process.env.WAHA_URL ?? "http://localhost:3000").replace(/\/$/, ""),
    apiKey: process.env.WAHA_API_KEY ?? "",
    session: process.env.WAHA_SESSION ?? "default",
  };
}

export function isWhatsAppConfigured(): boolean {
  return Boolean(process.env.WAHA_URL);
}

async function waha(path: string, init: RequestInit = {}): Promise<Response> {
  const { url, apiKey } = config();
  const res = await fetch(`${url}${path}`, {
    ...init,
    headers: { "X-Api-Key": apiKey, "Content-Type": "application/json", ...init.headers },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  return res;
}

async function wahaJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await waha(path, init);
  if (!res.ok) throw new Error(`WAHA respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export async function getSession(): Promise<WhatsAppSession> {
  const { session } = config();
  const res = await waha(`/api/sessions/${session}`);
  if (res.status === 404) return { status: "NOT_FOUND", me: null };
  if (!res.ok) throw new Error(`WAHA respondeu ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { status: SessionStatus; me?: WhatsAppSession["me"] };
  return { status: body.status, me: body.me ?? null };
}

// Creates the session on first use, otherwise (re)starts it so a fresh QR code is issued.
export async function startSession(): Promise<void> {
  const { session } = config();
  const current = await getSession();
  if (current.status === "NOT_FOUND") {
    // Creating does not start the session on this WAHA version, so start it right after.
    await wahaJson("/api/sessions", { method: "POST", body: JSON.stringify({ name: session }) });
    await wahaJson(`/api/sessions/${session}/start`, { method: "POST" });
  } else if (current.status === "FAILED") {
    await wahaJson(`/api/sessions/${session}/restart`, { method: "POST" });
  } else if (current.status === "STOPPED") {
    await wahaJson(`/api/sessions/${session}/start`, { method: "POST" });
  }
}

export async function logoutSession(): Promise<void> {
  const { session } = config();
  await wahaJson(`/api/sessions/${session}/logout`, { method: "POST" });
}

export async function getQrPng(): Promise<Response> {
  const { session } = config();
  return waha(`/api/${session}/auth/qr?format=image`, { headers: { Accept: "image/png" } });
}

type RawGroup = {
  id?: string | { _serialized?: string };
  JID?: string;
  subject?: string;
  name?: string;
  Name?: string;
};

async function fetchGroups(session: string): Promise<RawGroup[]> {
  const raw = await wahaJson<RawGroup[] | Record<string, RawGroup>>(
    `/api/${session}/groups?exclude=participants&sortBy=subject&sortOrder=asc`,
  );
  return Array.isArray(raw) ? raw : Object.values(raw);
}

export async function listGroups(): Promise<WhatsAppGroup[]> {
  const { session } = config();
  let items = await fetchGroups(session);
  // A freshly paired GOWS session has no groups cached until they are refreshed.
  if (!items.length) {
    await wahaJson(`/api/${session}/groups/refresh`, { method: "POST" });
    items = await fetchGroups(session);
  }
  // The item shape depends on the WAHA engine (GOWS returns JID/Name), so accept the known variants.
  return items
    .map((g) => ({
      id: (typeof g.id === "string" ? g.id : g.id?._serialized) ?? g.JID ?? "",
      name: g.subject ?? g.name ?? g.Name ?? "",
    }))
    .filter((g) => g.id.endsWith("@g.us"))
    .map((g) => ({ ...g, name: g.name || g.id }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

// Brazilian numbers may or may not carry the extra 9; WAHA knows the real chat id.
export async function resolvePhoneChatId(phone: string): Promise<string> {
  const { session } = config();
  const digits = phone.replace(/\D/g, "");
  try {
    const body = await wahaJson<{ numberExists: boolean; chatId?: string }>(
      `/api/contacts/check-exists?phone=${digits}&session=${session}`,
    );
    if (!body.numberExists) throw new Error(`O número ${digits} não tem WhatsApp`);
    return body.chatId ?? `${digits}@c.us`;
  } catch (error) {
    if (error instanceof Error && error.message.includes("não tem WhatsApp")) throw error;
    return `${digits}@c.us`;
  }
}

// `replyTo` quotes that message, so a command's answer shows which command it answers.
export async function sendText(chatId: string, text: string, replyTo?: string): Promise<void> {
  const { session } = config();
  await wahaJson("/api/sendText", {
    method: "POST",
    body: JSON.stringify({ session, chatId, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
}

export async function sendImage(chatId: string, dataUrl: string, caption?: string): Promise<void> {
  const { session } = config();
  const mimeMatch = /^data:([^;]+);base64,/i.exec(dataUrl);
  const mimetype = mimeMatch?.[1] || "image/webp";
  const ext = mimetype.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "webp";
  await wahaJson("/api/sendImage", {
    method: "POST",
    body: JSON.stringify({
      session,
      chatId,
      file: {
        url: dataUrl,
        mimetype,
        filename: `raid_location.${ext}`,
      },
      caption,
    }),
  });
}
