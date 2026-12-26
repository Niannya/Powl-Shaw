import { POST as progress } from "../apps/web/src/app/api/reading/[slug]/progress/route";
import { GET as matrixRoute } from "../apps/web/src/app/api/reading/[slug]/matrix/route";
import { hashSessionToken, opaqueAccountScope } from "../apps/web/src/server/auth/session";
import {
  startReadingTimeTracker,
  sendReadingProgressBeacon,
  flushPendingReadingProgress,
} from "../apps/web/src/lib/ui/reading-progress-beacon";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createP2Database, seedSession, seedUser, seedReadingBook } from "./helpers/p2-db";
import { enrollReadingBook, syncReadingProgress } from "../apps/web/src/server/reading/enroll";
import { loadReadingProgressMatrixView } from "../apps/web/src/server/reading/queries";
import { unionReadingSpans } from "../apps/web/src/server/reading/reading-time";
import { loadReadingWorkbench } from "../apps/web/src/server/reading/workbench";

vi.mock("../apps/web/src/server/db", () => ({ getDatabase: async () => ({ client }) }));
let client: Awaited<ReturnType<typeof createP2Database>>["client"];
let actor: string;
const now = new Date("2026-12-22T10:00:00Z");
const t = now.getTime() / 1000;
const position = {
  bookSlug: "novel",
  lastChapterIndex: 1,
  lastScrollParagraph: 7,
  currentScrollRatio: 0.5,
  completedChapterIndices: [1],
};
function interval(start: number, end: number) {
  return { startEpochSec: t + start, endEpochSec: t + end };
}
beforeEach(async () => {
  client = (await createP2Database()).client;
  actor = await seedUser(client);
  const id = await seedReadingBook(client, {
    uploadedById: actor,
    slug: "novel",
    accessMode: "enrolled_only",
  });
  await client.execute({
    sql: "INSERT INTO reading_chapters (id,book_id,chapter_index,title,sanitized_html,word_count) VALUES ('c',?,1,'one','<p>one</p>',1)",
    args: [id],
  });
  await enrollReadingBook(
    client,
    actor,
    { bookSlug: "novel", authorSlug: null },
    new Date(t * 1000 - 10000000),
  );
});
afterEach(() => client.close());

it("merges unordered overlaps and gaps including late batches without changing the resume state", async () => {
  const batch = {
    ...position,
    readingIntervals: [
      interval(-60, -20),
      interval(-180, -110),
      interval(-120, -100),
      interval(-60, -20),
    ],
  };
  for (const payload of [batch, batch, { ...batch, readingIntervals: [interval(-200, -190)] }]) {
    expect(await syncReadingProgress(client, actor, payload, now)).toMatchObject({
      ok: true,
      readingSeconds: payload === batch ? 120 : 130,
    });
  }
  const before = (await client.execute("SELECT * FROM reading_enrollments")).rows[0]!;
  const result = await syncReadingProgress(
    client,
    actor,
    {
      ...position,
      timeOnly: true,
      replaceCompleted: true,
      lastChapterIndex: 9,
      currentChapterIndex: 9,
      completedChapterIndices: [],
      spoilerLockEnabled: false,
      readingIntervals: [interval(-30, -5)],
    },
    new Date(now.getTime() + 1000),
  );
  expect(result).toMatchObject({ ok: true, readingSeconds: 145 });
  expect((await client.execute("SELECT * FROM reading_enrollments")).rows[0]).toEqual({
    ...before,
    reading_seconds: 145,
  });
});

it("matches a per-second reference across 32,000 out-of-order batches", () => {
  let seed = 18;
  function next(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * limit);
  }
  let checked = 0;
  for (let day = 0; day < 320; day++) {
    const seconds = new Set<number>();
    let spans: [number, number][] = [];
    for (let i = 0; i < 100; i++) {
      const start = next(1200),
        end = start + 1 + next(90);
      for (let s = start; s < end; s++) seconds.add(s);
      spans = unionReadingSpans([...spans, [start, end]]);
      if (spans.reduce((total, [a, b]) => total + b - a, 0) !== seconds.size)
        throw Error("Mismatch at batch " + checked);
      checked++;
    }
  }
  expect(checked).toBe(32000);
});

it("clips future time without blocking chapter advancement", async () => {
  const fast = {
    ...position,
    lastChapterIndex: 2,
    currentChapterIndex: 2,
    clientRecordedAt: new Date(now.getTime() + 3600000).toISOString(),
    spoilerLockEnabled: true,
    readingIntervals: [interval(3570, 3600)],
  };
  expect(await syncReadingProgress(client, actor, fast, now)).toMatchObject({
    ok: true,
    lastChapterIndex: 2,
    currentChapterIndex: 2,
    spoilerLockEnabled: false,
    readingSeconds: 0,
  });
  expect(
    (await client.execute("SELECT reading_time_through FROM reading_enrollments")).rows[0]?.[
      "reading_time_through"
    ],
  ).toBe(0);
  const overlap = { ...fast, readingIntervals: [interval(-10, 16)] };
  for (let i = 0; i < 2; i++) {
    expect(await syncReadingProgress(client, actor, overlap, now)).toMatchObject({
      ok: true,
      readingSeconds: 10,
    });
  }
  expect(
    (await client.execute("SELECT reading_time_through FROM reading_enrollments")).rows[0]?.[
      "reading_time_through"
    ],
  ).toBe(0);
});

it("splits UTC days and replays receipts without crediting frozen or future seconds", async () => {
  const midnight = t - 36000;
  await client.execute({
    sql: "UPDATE reading_enrollments SET enrolled_at=?, reading_time_through=?",
    args: [new Date((midnight - 200) * 1000).toISOString(), midnight - 20],
  });
  const batch = {
    ...position,
    timeOnly: true,
    operationId: "late",
    readingIntervals: [interval(-36030, -35990), interval(-5, 5)],
  };
  const first = await syncReadingProgress(client, actor, batch, now);
  expect(first).toMatchObject({ ok: true, readingSeconds: 35, outsideWindowSeconds: 15 });
  expect(await syncReadingProgress(client, actor, batch, new Date(now.getTime() + 10000))).toEqual(
    first,
  );
  expect(
    await syncReadingProgress(
      client,
      actor,
      { ...batch, readingIntervals: [interval(-7, 0)] },
      now,
    ),
  ).toMatchObject({ ok: false, status: 409 });
  expect(
    (
      await client.execute("SELECT covered_seconds FROM reading_time_days ORDER BY day_utc")
    ).rows.map((row) => row["covered_seconds"]),
  ).toEqual([20, 15]);
  expect((await client.execute("SELECT * FROM mobile_mutation_receipts")).rows).toHaveLength(1);
});

it("clips to enrollment and the rolling fourteen day window", async () => {
  const payload = { ...position, timeOnly: true, readingIntervals: [interval(-10020, -9990)] };
  expect(await syncReadingProgress(client, actor, payload, now)).toMatchObject({
    readingSeconds: 10,
    outsideWindowSeconds: 20,
  });
  await client.execute("UPDATE reading_enrollments SET enrolled_at='2025-01-01T00:00:00Z'");
  const cutoff = -14 * 86400;
  expect(
    await syncReadingProgress(
      client,
      actor,
      { ...payload, readingIntervals: [interval(cutoff - 1, cutoff + 1)] },
      now,
    ),
  ).toMatchObject({ readingSeconds: 11, outsideWindowSeconds: 1 });
});

it("rejects malformed and excessive intervals without partial writes", async () => {
  for (const readingIntervals of [
    [interval(-901, 0)],
    [interval(-2, -3)],
    [interval(-1.1, 0)],
    Array.from({ length: 5 }, (_, i) => interval(-900 * (i + 1), -900 * i)),
  ]) {
    expect(
      await syncReadingProgress(client, actor, { ...position, readingIntervals }, now),
    ).toMatchObject({ ok: false, code: "invalid_input" });
  }
  expect(
    (
      await client.execute(
        "SELECT reading_seconds,reading_time_through,last_scroll_paragraph FROM reading_enrollments",
      )
    ).rows[0],
  ).toEqual({ reading_seconds: 0, reading_time_through: 0, last_scroll_paragraph: 0 });
});

it("returns elapsed time only in enrolled projections and never returns the watermark", async () => {
  const other = await seedUser(client);
  const payload = { ...position, readingIntervals: [interval(-15, 0)] };
  expect(await syncReadingProgress(client, other, payload, now)).toMatchObject({
    ok: false,
    code: "not_enrolled",
  });
  const sync = await syncReadingProgress(client, actor, payload, now);
  const matrix = await loadReadingProgressMatrixView(client, actor, "novel");
  const room = await loadReadingWorkbench(client, actor, "novel", 1);
  expect(matrix).toMatchObject({
    kind: "enrolled",
    matrix: { myEnrollment: { readingSeconds: 15 }, memberProgressRows: [{ readingSeconds: 15 }] },
  });
  expect(room).toMatchObject({ ok: true, workbench: { viewerEnrollment: { readingSeconds: 15 } } });
  expect(JSON.stringify([sync, matrix, room])).not.toMatch(
    /reading_time_through|readingTimeThrough/,
  );
  const redacted = await loadReadingProgressMatrixView(client, other, "novel");
  expect(redacted?.kind).toBe("aggregate");
  expect(JSON.stringify(redacted)).not.toMatch(/readingSeconds|memberProgressRows/);
});

function browser() {
  const store = new Map<string, string>();
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    hasFocus: (): boolean => true,
  });
  const win = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
  vi.useFakeTimers({ now, toFake: ["setInterval", "clearInterval", "Date", "performance"] });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", {});
  return { doc, win };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("batches five foreground minutes, drops suspended ticks and sends once on repeated exit", () => {
  const { doc, win } = browser();
  const flush = vi.fn();
  const tracker = startReadingTimeTracker("account", "novel", flush);
  for (let i = 0; i < 3; i++) {
    win.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(99000);
  }
  vi.advanceTimersByTime(2000);
  expect(flush).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  expect(flush).toHaveBeenCalledWith([interval(0, 300)], false);
  vi.setSystemTime(now.getTime() + 500000);
  vi.advanceTimersByTime(15000);
  win.dispatchEvent(new Event("keydown"));
  vi.advanceTimersByTime(16000);
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(60000);
  win.dispatchEvent(new Event("pagehide"));
  tracker.stop();
  expect(flush).toHaveBeenCalledTimes(2);
  expect(flush).toHaveBeenLastCalledWith([interval(515, 531)], true);
});
it("retains short hops for the same account and book, excluding a second tab and inactive time", () => {
  const { doc } = browser();
  const flush = vi.fn();
  const a = startReadingTimeTracker("a", "book", flush);
  const b = startReadingTimeTracker("a", "book", flush);
  window.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(8000);
  expect(b.take()).toEqual([]);
  a.stop();
  b.stop();
  expect(flush.mock.calls.every(([spans]) => spans.length === 0)).toBe(true);
  const other = startReadingTimeTracker("b", "book", flush);
  expect(other.take()).toEqual([]);
  other.stop();
  vi.advanceTimersByTime(10000);
  const c = startReadingTimeTracker("a", "book", flush);
  window.dispatchEvent(new Event("keydown"));
  vi.advanceTimersByTime(9000);
  expect(c.take()).toEqual([interval(0, 8), interval(18, 27)]);
  doc.hasFocus = () => false;
  window.dispatchEvent(new Event("blur"));
  vi.advanceTimersByTime(150000);
  expect(c.take()).toEqual([]);
  window.dispatchEvent(new Event("scroll"));
  vi.advanceTimersByTime(150000);
  expect(c.take()).toEqual([]);
  doc.hasFocus = () => true;
  window.dispatchEvent(new Event("focus"));
  vi.advanceTimersByTime(15000);
  expect(c.take()).toEqual([]);
  window.dispatchEvent(new Event("scroll"));
  vi.advanceTimersByTime(150000);
  expect(c.take()).toEqual([interval(342, 462)]);
  c.stop();
});

it("accepts a minimal time-only beacon only within the enrolled account and keeps the initial resume timestamp stable", async () => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  const context = { params: Promise.resolve({ slug: "novel" }) };
  const url = "http://localhost/api/reading/novel";
  expect((await matrixRoute(new Request(url + "/matrix"), context)).status).toBe(401);
  await seedSession(client, {
    userId: actor,
    tokenHash: hashSessionToken("token"),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  });
  const send = (accountScope: string) =>
    progress(
      new Request(url + "/progress", {
        method: "POST",
        headers: { cookie: "ps_session=token" },
        body: JSON.stringify({
          accountScope,
          timeOnly: true,
          readingIntervals: [interval(-20, 0)],
        }),
      }),
      context,
    );
  expect((await send("wrong")).status).toBe(409);
  const before = await loadReadingProgressMatrixView(client, actor, "novel");
  const res = await send(opaqueAccountScope(actor));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, readingSeconds: 20 });
  const after = await loadReadingProgressMatrixView(client, actor, "novel");
  if (before?.kind !== "enrolled" || after?.kind !== "enrolled") throw Error("expected enrollment");
  expect(after.matrix.myEnrollment?.lastReadAt).toBe(before.matrix.myEnrollment?.lastReadAt);
});
it("replays offline batches in order only for the owning account", async () => {
  browser();
  const network = { onLine: false };
  vi.stubGlobal("navigator", network);
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
    Response.json({ ok: true }),
  );
  vi.stubGlobal("fetch", fetch);
  for (const end of [20, 40])
    sendReadingProgressBeacon({
      ...position,
      accountScope: "a",
      timeOnly: true,
      clientRecordedAt: new Date(now.getTime() + 1000 * end).toISOString(),
      readingIntervals: [interval(end - 20, end)],
    });
  network.onLine = true;
  await flushPendingReadingProgress("b");
  expect(fetch).not.toHaveBeenCalled();
  await flushPendingReadingProgress("a");
  await flushPendingReadingProgress("a");
  expect(
    fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).readingIntervals),
  ).toEqual([[interval(0, 20)], [interval(20, 40)]]);
});
it("keeps a failing book in order without starving later books", async () => {
  browser();
  const network = { onLine: false };
  vi.stubGlobal("navigator", network);
  const fetch = vi.fn(async (url: string) =>
    url.includes("/gone/") ? new Response(null, { status: 404 }) : Response.json({ ok: true }),
  );
  vi.stubGlobal("fetch", fetch);
  for (const [bookSlug, end] of [
    ["gone", 20],
    ["gone", 40],
    ["novel", 60],
  ] as const) {
    sendReadingProgressBeacon({
      ...position,
      bookSlug,
      accountScope: "a",
      timeOnly: true,
      clientRecordedAt: new Date(now.getTime() + end * 1000).toISOString(),
      readingIntervals: [interval(end - 20, end)],
    });
  }
  network.onLine = true;
  await flushPendingReadingProgress("a");
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/reading/gone/progress",
    "/api/reading/novel/progress",
  ]);
  await flushPendingReadingProgress("a");
  expect(fetch.mock.calls.filter(([url]) => url.includes("/novel/"))).toHaveLength(1);
});

it("releases Web Locks on hide and reacquires without charging the background gap", async () => {
  const { doc } = browser();
  const flush = vi.fn();
  let busy = false;
  vi.stubGlobal("navigator", {
    locks: {
      request: async (
        _key: string,
        _options: unknown,
        callback: (lock: object | null) => Promise<void>,
      ) => {
        if (busy) return callback(null);
        busy = true;
        await callback({});
        busy = false;
      },
    },
  });
  const a = startReadingTimeTracker("a", "book", flush);
  const b = startReadingTimeTracker("a", "book", flush);
  window.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(20000);
  expect(b.take()).toEqual([]);
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  expect(busy).toBe(false);
  vi.advanceTimersByTime(30000);
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(20000);
  a.stop();
  b.stop();
  expect(flush.mock.calls.flatMap(([spans]) => spans)).toEqual([interval(0, 20), interval(50, 70)]);
});
