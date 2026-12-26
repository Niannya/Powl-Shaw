import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import type { Env, HibernatingSocket, HubState } from "../apps/revocation-hub/src/cloudflare-types";
import worker, { RevocationHub } from "../apps/revocation-hub/src/index";
import { RevocationHubCore } from "../apps/revocation-hub/src/hub";
import {
  signPush,
  signSubscription,
  verifyPush,
  verifySubscription,
  type RevocationEvent,
} from "../apps/revocation-hub/src/token";

const ticketKey = "test-ticket-key-".repeat(3);
const pushKey = "test-push-key-".repeat(3);
const now = () => Math.floor(Date.now() / 1000);
const grant = (books: string[]) => ({ sub: "account", scope: "device", books, exp: now() + 180 });
const event: RevocationEvent = { bookRef: "ref-1", revision: 8, status: "taken_down" };
const body = JSON.stringify(event);

it("rejects altered, stale, overlong and cross-purpose credentials", async () => {
  const claims = grant(["ref-1"]);
  const ticket = await signSubscription(ticketKey, claims);
  expect(await verifySubscription(ticketKey, ticket)).toEqual(claims);
  const modified = Buffer.from(JSON.stringify({ ...claims, books: ["other"] })).toString(
    "base64url",
  );
  expect(await verifySubscription(ticketKey, modified + "." + ticket.split(".")[1])).toBeNull();
  expect(await verifySubscription(ticketKey, ticket, claims.exp)).toBeNull();
  expect(await verifySubscription(pushKey, ticket)).toBeNull();
  await expect(signSubscription(ticketKey, { ...claims, exp: now() + 600 })).rejects.toThrow();
  await expect(signSubscription(ticketKey, grant(["a", "a"]))).rejects.toThrow();
  const signature = await signPush(pushKey, body);
  expect(await verifyPush(pushKey, body, signature)).toEqual(event);
  expect(await verifyPush(pushKey, body.replace("taken_down", "restored"), signature)).toBeNull();
  expect(await verifyPush(pushKey, body, signature, now() + 65)).toBeNull();
  expect(await verifyPush(pushKey, body, ticket)).toBeNull();
  for (const invalid of [
    { ...event, revision: -1 },
    { ...event, status: "deleted" },
    { ...event, sub: "private" },
  ]) {
    const forged = JSON.stringify(invalid);
    expect(await verifyPush(pushKey, forged, await signPush(pushKey, forged))).toBeNull();
  }
});

class Socket {
  received: { at: number; data: RevocationEvent }[] = [];
  attachment?: Uint8Array;
  send(message: string) {
    this.received.push({ at: performance.now(), data: JSON.parse(message) });
  }
  serializeAttachment(value: Uint8Array) {
    if (value.byteLength > 2048) throw new Error("oversized attachment");
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return this.attachment;
  }
  close() {}
}

afterEach(() => vi.unstubAllGlobals());

// Keep Cloudflare's tags and SQLite across object re-instantiation. Only the socket
// transport and 101 response are simulated. All auth, SQL and routing run unchanged.
function fixture() {
  const db = new DatabaseSync(":memory:");
  const tags = new Map<string, HibernatingSocket[]>();
  const state: HubState = {
    storage: {
      sql: {
        exec<T>(sql: string, ...values: (number | string)[]) {
          const rows = db.prepare(sql).all(...values) as T[];
          return { toArray: () => rows };
        },
      },
    },
    acceptWebSocket(socket, labels) {
      if (labels.length > 10) throw new Error("too many tags");
      for (const label of labels) {
        if (!tags.has(label)) tags.set(label, []);
        tags.get(label)!.push(socket);
      }
    },
    getWebSockets: (tag) => tags.get(tag) ?? [],
  };
  vi.stubGlobal(
    "WebSocketPair",
    class {
      0 = new Socket();
      1 = this[0];
    },
  );
  const OriginalResponse = Response;
  vi.stubGlobal(
    "Response",
    class extends OriginalResponse {
      readonly webSocket?: Socket;
      constructor(data: BodyInit | null, init?: ResponseInit & { webSocket?: Socket }) {
        super(data, init?.status === 101 ? {} : init);
        if (init?.webSocket) {
          this.webSocket = init.webSocket;
          Object.defineProperty(this, "status", { value: 101 });
        }
      }
    },
  );
  let hub = new RevocationHub(state);
  const getByName = vi.fn(() => hub);
  const env: Env = {
    SUBSCRIPTION_SECRET: ticketKey,
    PUSH_SECRET: pushKey,
    REVOCATION_HUB: { getByName },
  };
  const call = (path: string, init?: RequestInit) =>
    worker.fetch(new Request("https://edge" + path, init), env);
  const subscribe = (ticket: string, cursors?: number[]) =>
    call("/ws", {
      headers: {
        Upgrade: "websocket",
        Authorization: "Bearer " + ticket,
        ...(cursors ? { "X-Book-Cursors": JSON.stringify(cursors) } : {}),
        "X-Hub-Books": "untrusted",
      },
    });
  async function connect(ticket: string, cursors?: number[]) {
    const reply = (await subscribe(ticket, cursors)) as Response & { webSocket: Socket };
    if (reply.status !== 101) throw new Error("Handshake failed: " + reply.status);
    return reply.webSocket;
  }
  async function push(value: RevocationEvent) {
    const raw = JSON.stringify(value);
    const reply = await call("/internal/revoke", {
      method: "POST",
      body: raw,
      headers: { "X-Revocation-Signature": await signPush(pushKey, raw) },
    });
    return ((await reply.json()) as { applied: boolean }).applied;
  }
  return {
    call,
    subscribe,
    connect,
    push,
    getByName,
    wake: () => {
      hub = new RevocationHub(state);
    },
    close: () => db.close(),
  };
}

it("keeps health checks and unauthenticated or malformed requests off the DO", async () => {
  const f = fixture();
  try {
    expect((await f.call("/health")).status).toBe(200);
    expect((await f.call("/ws")).status).toBe(426);
    expect((await f.subscribe("bad")).status).toBe(401);
    const ticket = await signSubscription(ticketKey, grant(["ref-1"]));
    expect((await f.subscribe(ticket, [-1])).status).toBe(400);
    expect((await f.subscribe(ticket, [1, 2])).status).toBe(400);
    const headers = { "X-Revocation-Signature": await signPush(ticketKey, body) };
    expect((await f.call("/internal/revoke", { method: "POST", body, headers })).status).toBe(401);
    expect(
      (await f.call("/internal/revoke", { method: "POST", body: "x".repeat(4097), headers }))
        .status,
    ).toBe(413);
    expect(f.getByName).not.toHaveBeenCalled();
  } finally {
    f.close();
  }
});

it("persists monotone revisions through hibernation and reconciles only subscribed books ahead of each cursor", async () => {
  const f = fixture();
  try {
    const books = Array.from({ length: 100 }, (_, i) => "ref-" + (100 - i));
    const ticket = await signSubscription(ticketKey, grant(books));
    const reader = await f.connect(ticket);
    f.wake();
    expect(await f.push(event)).toBe(true);
    f.wake();
    expect(await f.push({ ...event, revision: 7, status: "restored" })).toBe(false);
    expect(await f.push({ ...event, status: "restored" })).toBe(false);
    const other = { ...event, bookRef: "ref-100", revision: 3 };
    await f.push(other);
    await f.push({ ...event, bookRef: "unrelated" });
    expect(reader.received.map((m) => m.data)).toEqual([event, other]);
    f.wake();
    const cursors = books.map((ref) => (ref === other.bookRef ? 3 : 0));
    const reconnected = await f.connect(ticket, cursors);
    expect(reconnected.received.map((m) => m.data)).toEqual([event]);
    const restored: RevocationEvent = { ...event, revision: 9, status: "restored" };
    await f.push(restored);
    expect(reconnected.received.map((m) => m.data)).toEqual([event, restored]);
    f.wake();
    const small = await signSubscription(ticketKey, grant(["ref-1"]));
    expect((await f.connect(small, [8])).received.map((m) => m.data)).toEqual([restored]);
    expect((await f.connect(small, [9])).received).toEqual([]);
    expect(await f.push(event)).toBe(false);
  } finally {
    f.close();
  }
});

it("isolates a failed send without interrupting the next peer", () => {
  const core = new RevocationHubCore({ advance: () => true, current: () => [event] });
  const peer = new Socket();
  const close = vi.fn();
  core.publish(event, () => [
    {
      send: () => {
        throw new Error("closed");
      },
      close,
    },
    peer,
  ]);
  expect(close).toHaveBeenCalledOnce();
  expect(peer.received[0]?.data).toEqual(event);
});

it.each([100, 500, 1000])(
  "locally delivers to %i concurrent subscribers without leakage or loss",
  async (n) => {
    const f = fixture();
    try {
      const ticket = await signSubscription(ticketKey, grant([event.bookRef]));
      const batch = await signSubscription(
        ticketKey,
        grant([...Array.from({ length: 99 }, (_, i) => "batch-" + i), event.bookRef]),
      );
      const readers = await Promise.all(
        Array.from({ length: n }, (_, i) => f.connect(i % 10 === 0 ? batch : ticket)),
      );
      const unrelated = await f.connect(await signSubscription(ticketKey, grant(["other"])));
      const elapsed: number[] = [];
      const events: RevocationEvent[] = [];
      for (let round = 0; round < 10; round++) {
        if (round % 2 === 0) f.wake();
        const update: RevocationEvent = {
          bookRef: event.bookRef,
          revision: round + 1,
          status: round % 2 === 0 ? "taken_down" : "restored",
        };
        events.push(update);
        const start = performance.now();
        expect(await f.push(update)).toBe(true);
        for (const reader of readers) {
          const delivery = reader.received[round];
          if (delivery?.data.revision === update.revision) elapsed.push(delivery.at - start);
        }
      }
      elapsed.sort((a, b) => a - b);
      const loss = 1 - elapsed.length / (n * events.length);
      const percentile = (p: number) => elapsed[Math.ceil(elapsed.length * p) - 1]!;
      const p95 = percentile(0.95),
        p99 = percentile(0.99);
      console.info({ n, p95, p99, loss });
      expect(loss).toBe(0);
      expect(unrelated.received).toHaveLength(0);
      for (const reader of readers) expect(reader.received.map((m) => m.data)).toEqual(events);
      expect(p95).toBeLessThanOrEqual(500);
      expect(p99).toBeLessThanOrEqual(1000);
    } finally {
      f.close();
    }
  },
  15000,
);

// 31 identical peak days. Model this workload only, leaving capacity for other traffic.
// Limits: turso.tech/pricing, vercel.com/docs/plans/hobby,
// developers.cloudflare.com/{workers/platform/limits,durable-objects/platform/pricing}.
it("fits a 31-day workload in monthly quotas and each Cloudflare daily reset", () => {
  const days = 31,
    dailyReaders = 1000,
    books = 100,
    events = 20;
  const checks = dailyReaders * 4; // start, foreground, reconnect, open
  const syncs = dailyReaders * Math.ceil(30 / 5); // minutes read / merged sync interval
  const reads = days * (checks * (books * 4 + 4) + syncs * 20 + events * 20);
  const writes = days * (dailyReaders + syncs * 10 + events * 10); // last_seen once/day
  expect(reads).toBeLessThanOrEqual(350_000_000);
  expect(writes).toBeLessThanOrEqual(7_000_000);
  const calls = days * (checks + syncs + events);
  expect(calls).toBeLessThan(1_000_000); // Vercel functions and CDN requests
  expect((calls * 0.02) / 3600).toBeLessThan(4); // 20 ms active CPU
  expect((calls * 2 * 0.5) / 3600).toBeLessThan(360); // 2 GB for 500 ms
  expect(calls * 25000).toBeLessThan(10e9); // 25 kB origin transfer, also below 100 GB edge
  const upgrades = checks,
    workerRequests = upgrades + events + 1440; // health once/minute
  const doRequests = upgrades + events + Math.ceil(upgrades / 20); // one inbound message allowance per socket
  const dailyUsage: [number, number][] = [
    [workerRequests, 100_000],
    [doRequests, 100_000],
    [doRequests * 0.5 * 0.125, 13_000], // 500ms active per request at 128 MiB, idle sockets hibernate
    [upgrades * books + events * 2, 5_000_000],
    [events * 2, 100_000],
  ];
  for (const [used, limit] of dailyUsage) {
    expect(used).toBeLessThan(limit);
    expect(used * days).toBeLessThan(limit * days);
  }
  expect(days * events * 4096).toBeLessThan(1e9); // one new book per event, 1 GB per object
});
