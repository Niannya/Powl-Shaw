import type { Env } from "./cloudflare-types";
import { encodeBooks, verifyPush, verifySubscription } from "./token";
export { RevocationHub } from "./hub";

function reject(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

async function readEvent(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const buffer = new Uint8Array(4096);
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > buffer.length) {
      await reader.cancel();
      return null;
    }
    buffer.set(value, offset);
    offset += value.length;
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    buffer.subarray(0, offset),
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const hub = () => env.REVOCATION_HUB.getByName("global-v3");
    if (pathname === "/health" && request.method === "GET") {
      return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (pathname === "/ws" && request.method === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return reject(426);
      const bearer = request.headers.get("Authorization");
      if (!bearer?.startsWith("Bearer ")) return reject(401);
      const grant = await verifySubscription(env.SUBSCRIPTION_SECRET, bearer.slice(7));
      if (!grant) return reject(401);

      // Aligned to the signed books array. Omission requests all known states.
      const raw = request.headers.get("X-Book-Cursors");
      let cursors: unknown = [];
      if (raw !== null) {
        if (raw.length > 2048) return reject(400);
        try {
          cursors = JSON.parse(raw);
        } catch {
          return reject(400);
        }
        if (
          !Array.isArray(cursors) ||
          cursors.length !== grant.books.length ||
          !cursors.every((n) => Number.isSafeInteger(n) && n >= 0)
        )
          return reject(400);
      }
      return hub().fetch(
        new Request("https://hub/ws", {
          headers: {
            Upgrade: "websocket",
            "X-Hub-Books": encodeBooks(grant.books),
            "X-Hub-Cursors": JSON.stringify(cursors),
          },
        }),
      );
    }
    if (pathname === "/internal/revoke" && request.method === "POST") {
      const signature = request.headers.get("X-Revocation-Signature");
      if (!signature) return reject(401);
      let body: string | null;
      try {
        body = await readEvent(request);
      } catch {
        return reject(400);
      }
      if (body === null) return reject(413);
      const event = await verifyPush(env.PUSH_SECRET, body, signature);
      if (!event) return reject(401);
      return hub().fetch(
        new Request("https://hub/internal/revoke", { method: "POST", body: JSON.stringify(event) }),
      );
    }
    return reject(404);
  },
};
