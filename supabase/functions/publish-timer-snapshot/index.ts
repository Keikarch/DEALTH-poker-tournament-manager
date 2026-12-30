const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const MAX_REQUEST_BYTES = 20000;
const MAX_SNAPSHOT_MESSAGE_CHARS = 12000;
const MAX_CIPHERTEXT_BYTES = 8192;
const MAX_AGE_MS = 60_000;
const MAX_FUTURE_MS = 10_000;
const MIN_PUBLISH_INTERVAL_MS = 500;
const lastPublishedAt = new Map<string, number>();

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Cache-Control": "no-store" },
  });
}

async function readLimitedBody(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.length;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
}

function decodeBase64Url(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    let encoded = value.replace(/-/g, "+").replace(/_/g, "/");
    while (encoded.length % 4) encoded += "=";
    const binary = atob(encoded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/g,
    "",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function signingBytes(envelope: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode([
    "DEALTH-sync-v3",
    envelope.room,
    String(envelope.v),
    envelope.messageId,
    String(envelope.sequence),
    String(envelope.generatedAt),
    envelope.iv,
    envelope.ciphertext,
    envelope.compression,
  ].join("\n"));
}

function hasExactEnvelopeKeys(envelope: Record<string, unknown>): boolean {
  const expected = [
    "v",
    "room",
    "messageId",
    "sequence",
    "generatedAt",
    "iv",
    "ciphertext",
    "compression",
    "signature",
  ];
  const keys = Object.keys(envelope);
  return keys.length === expected.length &&
    expected.every((key) => Object.hasOwn(envelope, key));
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  try {
    const requestText = await readLimitedBody(request, MAX_REQUEST_BYTES);
    if (requestText === null) {
      return jsonResponse(413, { error: "Request is too large" });
    }
    if (!requestText) {
      return jsonResponse(400, { error: "Missing sync request" });
    }
    const input: unknown = JSON.parse(requestText);
    if (
      !isRecord(input) || typeof input.room !== "string" ||
      typeof input.pk !== "string" ||
      !isRecord(input.envelope)
    ) {
      return jsonResponse(400, { error: "Invalid sync request" });
    }

    const roomBytes = decodeBase64Url(input.room);
    const publicKeyBytes = decodeBase64Url(input.pk);
    if (
      !roomBytes || roomBytes.length !== 16 || !publicKeyBytes ||
      publicKeyBytes.length > 512
    ) {
      return jsonResponse(400, { error: "Invalid room or public key" });
    }

    const publicData: unknown = JSON.parse(
      new TextDecoder().decode(publicKeyBytes),
    );
    if (
      !isRecord(publicData) || typeof publicData.x !== "string" ||
      typeof publicData.y !== "string"
    ) {
      return jsonResponse(400, { error: "Invalid public key" });
    }
    const xBytes = decodeBase64Url(publicData.x);
    const yBytes = decodeBase64Url(publicData.y);
    if (!xBytes || xBytes.length !== 32 || !yBytes || yBytes.length !== 32) {
      return jsonResponse(400, { error: "Invalid public key" });
    }

    const fingerprintBytes = new Uint8Array(
      await crypto.subtle.digest("SHA-256", asArrayBuffer(publicKeyBytes)),
    ).slice(0, 16);
    const topic = `poker-timer-${input.room}-${
      encodeBase64Url(fingerprintBytes)
    }`;
    const envelope = input.envelope;
    if (!hasExactEnvelopeKeys(envelope)) {
      return jsonResponse(400, { error: "Invalid encrypted snapshot shape" });
    }
    const iv = decodeBase64Url(envelope.iv);
    const messageId = decodeBase64Url(envelope.messageId);
    const ciphertext = decodeBase64Url(envelope.ciphertext);
    const signature = decodeBase64Url(envelope.signature);
    const generatedAt = envelope.generatedAt;
    if (
      envelope.v !== 3 || envelope.room !== input.room ||
      envelope.compression !== "gzip" ||
      typeof envelope.sequence !== "number" ||
      !Number.isSafeInteger(envelope.sequence) || envelope.sequence <= 0 ||
      typeof generatedAt !== "number" || !Number.isSafeInteger(generatedAt) ||
      generatedAt > Date.now() + MAX_FUTURE_MS ||
      Date.now() - generatedAt > MAX_AGE_MS ||
      !messageId || messageId.length !== 16 ||
      !iv || iv.length !== 12 || !ciphertext || ciphertext.length < 16 ||
      ciphertext.length > MAX_CIPHERTEXT_BYTES || !signature ||
      signature.length !== 64
    ) {
      return jsonResponse(400, {
        error: "Invalid or stale encrypted snapshot",
      });
    }

    const forwardedMessage = JSON.stringify(envelope);
    if (forwardedMessage.length > MAX_SNAPSHOT_MESSAGE_CHARS) {
      return jsonResponse(413, {
        error: "Encrypted snapshot exceeds the relay message limit",
      });
    }
    const now = Date.now();
    const previous = lastPublishedAt.get(topic) || 0;
    if (now - previous < MIN_PUBLISH_INTERVAL_MS) {
      return jsonResponse(429, {
        error: "Please wait before publishing another snapshot",
      });
    }

    const verifyKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: publicData.x, y: publicData.y, ext: true },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const validSignature = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifyKey,
      asArrayBuffer(signature),
      asArrayBuffer(signingBytes(envelope)),
    );
    if (!validSignature) {
      return jsonResponse(401, { error: "Invalid snapshot signature" });
    }
    lastPublishedAt.set(topic, now);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!supabaseUrl || !supabaseAnonKey) {
      return jsonResponse(500, { error: "Relay server configuration missing" });
    }
    const broadcastHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      apikey: supabaseAnonKey,
    };
    if (supabaseAnonKey.startsWith("eyJ")) {
      broadcastHeaders.Authorization = `Bearer ${supabaseAnonKey}`;
    }
    const broadcastUrl = `${supabaseUrl.replace(/\/+$/, "")}/realtime/v1/api/broadcast`;
    const response = await fetch(broadcastUrl, {
      method: "POST",
      headers: broadcastHeaders,
      body: JSON.stringify({
        messages: [
          {
            topic,
            event: "snapshot",
            payload: envelope,
            private: false,
          },
        ],
      }),
      redirect: "error",
    });
    if (!response.ok) {
      console.error(
        "[DEALTH timer sync] Supabase Realtime broadcast failed",
        response.status,
      );
      return jsonResponse(502, {
        error: "Supabase Realtime rejected the snapshot",
      });
    }
    if (lastPublishedAt.size > 10000) lastPublishedAt.clear();
    return jsonResponse(200, { published: true });
  } catch (error) {
    console.error("[DEALTH timer sync] Relay request failed", error);
    return jsonResponse(500, { error: "Unable to publish encrypted snapshot" });
  }
});
