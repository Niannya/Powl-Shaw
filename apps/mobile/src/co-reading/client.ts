import type { SyncReadingProgressInput } from "@powlshaw/contracts";
import { defaultMobileTransport } from "../native/device-bridge";
import { context, type StoragePartition } from "../storage/repository";

export const SITE_ORIGIN = "https://powlshaw.com";
export type Transport = (url: string, init: RequestInit) => Promise<Response>;
type Endpoint =
  | "reading/sync"
  | "reading/time"
  | "reading/book"
  | "anthology/pack"
  | "anthology/validate"
  | "salon/notes"
  | "circle/validate";
export function createMobileClient(token: string, send: Transport = defaultMobileTransport()) {
  if (typeof token !== "string" || !/^[a-zA-Z0-9_-]+$/.test(token))
    throw Error("Invalid device token");
  function request(path: string, body?: unknown) {
    return send(SITE_ORIGIN + "/api/mobile/" + path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      headers: {
        authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  return {
    post: (endpoint: Endpoint, body: unknown) => request(endpoint, body),
    feed: (cursor?: number) =>
      request(
        "circle/feed" + (cursor === undefined ? "" : "?cursor=" + encodeURIComponent(cursor)),
      ),
  };
}
export type MobileClient = ReturnType<typeof createMobileClient>;
export function account(store: StoragePartition) {
  const ctx = context(store);
  if (ctx.scope === "device" || ctx.location.partition !== "account")
    throw Error("Account partition required");
  return ctx;
}
export async function checked<T>(response: Response): Promise<T> {
  if (!response.ok) throw Error("Mobile request failed (" + response.status + ")");
  return response.json();
}

export type ReadingTimePayload = { bookSlug: string; operationId: string } & (
  | { spans: { startSec: number; endSec: number }[] }
  | { timeOnly: true; readingIntervals: NonNullable<SyncReadingProgressInput["readingIntervals"]> }
);

export function syncReadingTime(client: MobileClient, payload: ReadingTimePayload) {
  return client.post("reading/time", payload);
}

export function syncReadingProgress(
  client: MobileClient,
  payload: SyncReadingProgressInput & { operationId: string },
) {
  return client.post("reading/sync", payload);
}
