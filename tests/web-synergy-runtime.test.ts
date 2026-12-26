import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as cleanup } from "../apps/web/src/app/api/internal/cleanup-expired/route";
import { GET as tick } from "../apps/web/src/app/api/internal/cron/events-tick/route";
import { POST as sync } from "../apps/web/src/app/api/mobile/reading/sync/route";
import { POST as time } from "../apps/web/src/app/api/mobile/reading/time/route";
import { updateOwnerAccountProfile } from "../apps/web/src/server/auth/account-profile";
import { withScopedWrite } from "../apps/web/src/server/auth/identity";
import { invalidatePublicProfiles } from "../apps/web/src/server/auth/profile-shared";
import { schedulePendingTagDrain } from "../apps/web/src/server/cache/drain";
import { sweepPendingRevocations } from "../apps/web/src/server/reading/revocation-push";
import { getDatabase } from "../packages/db/src/client";
import { createP2Database, seedUser } from "./helpers/p2-db";

vi.mock("server-only", () => ({}));
vi.mock("../packages/db/src/client", async (original) => ({
  ...(await original<typeof import("../packages/db/src/client")>()),
  getDatabase: vi.fn().mockRejectedValue(new Error("database detail")),
}));
vi.mock("../apps/web/src/server/auth/profile-shared", async (original) => ({
  ...(await original<typeof import("../apps/web/src/server/auth/profile-shared")>()),
  invalidatePublicProfiles: vi.fn(),
}));
vi.mock("../apps/web/src/server/backup/cleanup", () => ({ cleanupEnabled: () => true }));
vi.mock("../apps/web/src/server/storage", () => ({
  getStorageProvider: () => ({}),
  getBackupReadProvider: () => ({}),
}));
vi.mock("../apps/web/src/server/events/cron", () => ({
  runEventsTick: async () => ({ ok: true }),
}));
vi.mock("../apps/web/src/server/cache/drain", () => ({ schedulePendingTagDrain: vi.fn() }));
vi.mock("../apps/web/src/server/reading/revocation-push", () => ({
  sweepPendingRevocations: vi.fn().mockRejectedValue(new Error("hub unavailable")),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function localRequest(method = "POST") {
  // Give the handlers a synthetic environment without consulting host credentials.
  vi.stubGlobal(
    "process",
    Object.create(process, {
      env: { value: { CLEANUP_SECRET: "fixture", CRON_SECRET: "fixture" } },
    }),
  );
  return new Request("https://local.invalid/", {
    method,
    headers: { authorization: "Bearer fixture" },
  });
}

describe("private API failures and write ownership", () => {
  it.each([
    ["cleanup", cleanup],
    ["sync", sync],
    ["time", time],
  ] as const)("%s contains an unexpected database error", async (_, post) => {
    const response = await post(localRequest());
    expect(getDatabase).toHaveBeenCalledOnce();
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toContain("private, no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      ...(post === cleanup ? { ok: false } : {}),
      error: "internal_error",
    });
  });

  it("keeps device authentication failures distinct from database failures", async () => {
    const response = await sync(new Request("https://local.invalid/", { method: "POST" }));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toContain("private, no-store");
    expect(getDatabase).not.toHaveBeenCalled();
  });

  it("keeps the successful tick and tag drain when the bounded sweep fails", async () => {
    const db = await createP2Database();
    try {
      vi.mocked(getDatabase).mockResolvedValueOnce(db);
      const response = await tick(localRequest("GET"));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(schedulePendingTagDrain).toHaveBeenCalledOnce();
      expect(sweepPendingRevocations).toHaveBeenCalledWith(db.client, { limit: 4 });
    } finally {
      db.client.close();
    }
  });

  it("invalidates only after the outer profile transaction commits", async () => {
    const { client } = await createP2Database();
    try {
      const id = await seedUser(client);
      const write = async (scoped: typeof client) => {
        const result = await updateOwnerAccountProfile(scoped, id, {
          nickname: "Reader",
          signature: "",
          expectedVersion: 0,
        });
        expect(result.ok).toBe(true);
        expect(invalidatePublicProfiles).not.toHaveBeenCalled();
      };
      await expect(
        withScopedWrite(client, async (scoped) => {
          await write(scoped);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(invalidatePublicProfiles).not.toHaveBeenCalled();
      await withScopedWrite(client, write);
      expect(invalidatePublicProfiles).toHaveBeenCalledExactlyOnceWith(id);
    } finally {
      client.close();
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function worker(hit = false) {
  const origin = "https://local.invalid";
  const handlers = new Map<string, (event: unknown) => void>();
  const cache = {
    match: vi.fn(async () => (hit ? new Response("cached") : undefined)),
    put: vi.fn(async () => {}),
    keys: vi.fn(async () => []),
  };
  const caches = {
    open: vi.fn(async () => cache),
    keys: async () => ["other-app", "powlshaw-static-v4", "powlshaw-static-v5", "powlshaw-offline"],
    delete: vi.fn(async () => true),
  };
  const fetch = vi.fn(async () =>
    Object.defineProperty(new Response("network"), "type", { value: "basic" }),
  );
  runInNewContext(readFileSync("apps/web/public/sw.js", "utf8"), {
    URL,
    Response,
    caches,
    fetch,
    self: {
      location: { origin },
      clients: { claim: vi.fn() },
      addEventListener: handlers.set.bind(handlers),
    },
  });
  function dispatch(type: string, headers?: HeadersInit) {
    const waitUntil = vi.fn<(work: Promise<unknown>) => void>();
    const respondWith = vi.fn<(response: Promise<Response>) => void>();
    const request = new Request(origin + "/brand/icon.svg", { headers: new Headers(headers) });
    handlers.get(type)!({ request, waitUntil, respondWith });
    // Snapshot registrations synchronously, before the first microtask.
    return { work: waitUntil.mock.calls[0]?.[0], response: respondWith.mock.calls[0]?.[0] };
  }
  return { dispatch, fetch, cache, caches };
}

describe("static service worker v5", () => {
  it("deletes only stale PowlShaw static caches", async () => {
    const { dispatch, caches } = worker();
    await dispatch("activate").work;
    expect(caches.delete).toHaveBeenCalledExactlyOnceWith("powlshaw-static-v4");
  });

  it("leaves Range requests to the browser", () => {
    const { dispatch, caches, fetch } = worker(true);
    expect(dispatch("fetch", { Range: "bytes=2-5" }).response).toBeUndefined();
    expect(caches.open).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([true, false])("extends lifetime through cache.put and trim (hit=%s)", async (hit) => {
    const { dispatch, cache } = worker(hit);
    const pending = deferred<void>();
    cache.put.mockReturnValue(pending.promise);
    const { response, work } = dispatch("fetch");
    expect(work).toBeDefined();
    const done = vi.fn();
    void work!.then(done);
    expect(await (await response)!.text()).toBe(hit ? "cached" : "network");
    expect(cache.put).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    pending.resolve();
    await work;
    expect(cache.keys).toHaveBeenCalledOnce();
  });

  it.each(["open", "match", "put"] as const)(
    "serves one network response when %s fails",
    async (op) => {
      const { dispatch, caches, cache, fetch } = worker();
      const operation = op === "open" ? caches.open : cache[op];
      operation.mockRejectedValueOnce(new Error("quota"));
      const { response, work } = dispatch("fetch");
      expect(await (await response)!.text()).toBe("network");
      await work;
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
});

// Execute the production helpers in memory without importing Next's UI tree into Node.
const reader = readFileSync("apps/web/src/components/reading/ReadingRoomClient.tsx", "utf8");
function compileComponent(source: string) {
  return ts.transpileModule(source, {
    fileName: "component.tsx",
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
const readerJs = compileComponent(reader);
function readerTools(window = {}, fetch = vi.fn()) {
  return runInNewContext(
    readerJs +
      "\n({ createBubblePreference, createLatestGet, createScrollFrame, positionAtProbe })",
    {
      require: () => ({}),
      exports: {},
      window,
      fetch,
      AbortController,
    },
  ) as {
    createBubblePreference: (slug: string) => {
      getSnapshot(): boolean;
      getServerSnapshot(): boolean;
      subscribe(notify: () => void): () => void;
      toggle(): void;
    };
    createLatestGet: (
      url: string,
      apply: (data: string) => void,
    ) => {
      connect(): () => void;
      refresh(): Promise<void>;
    };
    createScrollFrame: (measure: () => void) => { schedule(): void; finish(): void };
    positionAtProbe: (
      blocks: unknown[],
      last: number,
      probe: number,
    ) => { paragraph: number; ratio: number };
  };
}

describe("reading room", () => {
  it("hydrates visible, then reads the book preference without overwriting it", () => {
    const values = new Map([["ps-hide-bubbles:one", "1"]]);
    const storage = {
      getItem: vi.fn(values.get.bind(values)),
      setItem: values.set.bind(values),
      removeItem: values.delete.bind(values),
    };
    const { createBubblePreference } = readerTools({
      localStorage: storage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const store = createBubblePreference("one");
    expect(reader).toMatch(
      /useSyncExternalStore\(\s*bubblePreference.subscribe,\s*bubblePreference.getSnapshot,\s*bubblePreference.getServerSnapshot/,
    );
    expect(store.getServerSnapshot()).toBe(false);
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(true);
    expect(createBubblePreference("two").getSnapshot()).toBe(false);
    const notify = vi.fn();
    const unsubscribe = store.subscribe(notify);
    store.toggle();
    expect(notify).toHaveBeenCalledOnce();
    expect(createBubblePreference("one").getSnapshot()).toBe(false);
    unsubscribe();
  });

  it("rejects stale JSON even if the transport ignores cancellation and isolates resources", async () => {
    const first = deferred<string>();
    const parsing = deferred<void>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => {
          parsing.resolve();
          return first.promise;
        },
      })
      .mockImplementation(async (url: string) => Response.json(url));
    const { createLatestGet } = readerTools({}, fetch);
    const apply = vi.fn();
    const bookmarks = createLatestGet("bookmarks", apply);
    const workbench = createLatestGet("workbench", apply);
    const dispose = bookmarks.connect();
    const disconnect = workbench.connect();
    const stale = bookmarks.refresh();
    await parsing.promise;
    const other = workbench.refresh();
    await bookmarks.refresh();
    first.resolve("stale");
    await Promise.all([other, stale]);
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(fetch.mock.calls[1]![1].signal.aborted).toBe(false);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledWith("bookmarks");
    expect(apply).toHaveBeenCalledWith("workbench");
    dispose();
    disconnect();
    await bookmarks.refresh();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("coalesces scroll events and drains a pending frame exactly once on exit", () => {
    const requestAnimationFrame = vi
      .fn<(callback: () => void) => number>()
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1);
    const cancelAnimationFrame = vi.fn();
    const { createScrollFrame } = readerTools({ requestAnimationFrame, cancelAnimationFrame });
    const measure = vi.fn();
    const frame = createScrollFrame(measure);
    frame.schedule();
    frame.schedule();
    expect(requestAnimationFrame).toHaveBeenCalledOnce();
    expect(measure).not.toHaveBeenCalled();
    requestAnimationFrame.mock.calls[0]![0]();
    expect(measure).toHaveBeenCalledOnce();
    frame.schedule();
    frame.finish();
    frame.finish();
    expect(cancelAnimationFrame).toHaveBeenCalledExactlyOnceWith(1);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it("finds the same probe position for nearby paragraphs and large jumps", () => {
    const { positionAtProbe } = readerTools();
    let reads = 0;
    const blocks = Array.from({ length: 4096 }, (_, i) => ({
      getBoundingClientRect() {
        reads++;
        return { top: i * 100, height: 80 };
      },
    }));
    expect(positionAtProbe(blocks, 3000, 300040)).toEqual({ paragraph: 3000, ratio: 0.5 });
    expect(reads).toBe(2);
    expect(positionAtProbe(blocks, 3000, 220)).toEqual({ paragraph: 2, ratio: 0.25 });
    expect(positionAtProbe(blocks, 2, 409599)).toEqual({ paragraph: 4095, ratio: 1 });
    expect(reads).toBeLessThan(40);
    expect(positionAtProbe(blocks, 1, -10)).toEqual({ paragraph: 0, ratio: 0 });
  });
});

// Run a single mount of each production hook, with explicit cleanup and no browser/network.
function bookModule(file: string, entry: string) {
  const source = readFileSync(`apps/web/src/components/book/${file}.tsx`, "utf8");
  return compileComponent(source) + "\n" + entry;
}
const shellJs = bookModule("BookShellFrame", "useBookScroll");
const workJs = bookModule("WorkReadingClient", "useWorkViewerState");
const barJs = bookModule("WorkBacklinksBar", "WorkBacklinksBar");

function mountBook(code: string, globals: Record<string, unknown>) {
  const cleanups: (() => void)[] = [];
  const update = vi.fn();
  const buttons: (() => void)[] = [];
  const effect = (setup: () => void | (() => void)) => {
    const cleanup = setup();
    if (cleanup) cleanups.push(cleanup);
  };
  const jsx = (tag: string, props: Record<string, unknown>) => {
    if (tag === "button" && "aria-pressed" in props && "disabled" in props) {
      buttons.push(props.onClick as () => void);
    }
  };
  const hooks = {
    useState: (value: unknown) => [value, update],
    useRef: (current: unknown) => ({ current }),
    useMemo: (create: () => unknown) => create(),
    useCallback: (callback: unknown) => callback,
    useEffectEvent: (callback: unknown) => callback,
    useLayoutEffect: effect,
    useEffect: effect,
    useSiteCopy: () => ({ pages: { work: {} } }),
    useExtraCopy: () => ({ work: { markLoginHint: "login" }, auth: {} }),
    useBinderyBasket: () => ({ has: () => false }),
    boxHref: () => "/",
    jsx,
    jsxs: jsx,
  };
  const run = runInNewContext(code, {
    ...globals,
    AbortController,
    exports: {},
    require: () => hooks,
  });
  return { run, update, buttons, unmount: () => cleanups.forEach((cleanup) => cleanup()) };
}

describe("book shell and work navigation", () => {
  it("reads layout once per frame and preserves the 4px down and 48px up thresholds", () => {
    const frame = vi.fn<(callback: () => void) => number>().mockReturnValue(0);
    const cancel = vi.fn();
    const scrollHeight = vi.fn(() => 2400);
    const querySelector = vi.fn(() => null);
    let scroll!: () => void;
    const window = {
      scrollY: 0,
      innerHeight: 800,
      requestAnimationFrame: frame,
      cancelAnimationFrame: cancel,
      addEventListener: (_: string, listener: () => void) => {
        scroll = listener;
      },
      removeEventListener: vi.fn(),
    };
    const document = {
      documentElement: {
        get scrollHeight() {
          return scrollHeight();
        },
      },
      querySelector,
    };
    const shell = mountBook(shellJs, { window, document });
    shell.run(false, false);
    scroll();
    window.scrollY = 800;
    scroll();
    expect(frame).toHaveBeenCalledOnce();
    expect(scrollHeight).not.toHaveBeenCalled();
    expect(querySelector).not.toHaveBeenCalled();
    frame.mock.calls[0]![0]();
    expect(scrollHeight).toHaveBeenCalledOnce();
    expect(querySelector).toHaveBeenCalledOnce();
    expect(shell.update).toHaveBeenCalledWith(0.5);
    const move = (y: number) => {
      shell.update.mockClear();
      window.scrollY = y;
      scroll();
      frame.mock.calls.at(-1)![0]();
    };
    move(804);
    expect(shell.update).not.toHaveBeenCalledWith(true);
    move(1000);
    expect(shell.update).toHaveBeenCalledWith(true);
    move(953);
    expect(shell.update).not.toHaveBeenCalledWith(false);
    move(952);
    expect(shell.update).toHaveBeenCalledWith(false);
    scroll();
    shell.unmount();
    expect(cancel).toHaveBeenCalledExactlyOnceWith(0);
    expect(window.removeEventListener).toHaveBeenCalledWith("scroll", scroll);
  });

  it("isolates initial viewer loads, chapter refreshes and callbacks retained after navigation", async () => {
    const body = deferred<unknown>();
    const parsing = deferred<void>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => {
          parsing.resolve();
          return body.promise;
        },
      })
      .mockResolvedValueOnce(Response.json({ chapter: "new" }));
    const work = mountBook(workJs, { fetch });
    const chapter = work.run("book", "one", "scope", true);
    await parsing.promise;
    await chapter.refreshWorkViewerState();
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true);
    body.resolve({ chapter: "old" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(work.update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ data: { chapter: "new" } }),
    );
    const pending = deferred<Response>();
    fetch.mockReturnValueOnce(pending.promise);
    const late = chapter.refreshWorkViewerState();
    work.unmount();
    expect(fetch.mock.calls[2]![1].signal.aborted).toBe(true);
    pending.resolve(Response.json({ chapter: "old" }));
    await late;
    await chapter.refreshWorkViewerState();
    expect(work.update).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(3);
    const next = mountBook(workJs, { fetch: vi.fn().mockResolvedValue(Response.json({})) });
    expect(next.run("book", "two", "scope", true).viewerKey).not.toBe(chapter.viewerKey);
    next.unmount();
  });

  const barProps = {
    workSlug: "book",
    viewerState: null,
    markSummary: { likesCount: 0, topTags: [] },
    backlinks: { salonEchoes: [] },
    adjacentNavigation: {},
  };

  it("discards stale mark and preference responses even if fetch ignores abort", async () => {
    const prefs = deferred<unknown>();
    const parsing = deferred<void>();
    const mark = deferred<Response>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => {
          parsing.resolve();
          return prefs.promise;
        },
      })
      .mockReturnValueOnce(mark.promise);
    const bar = mountBook(barJs, { fetch });
    bar.run({ ...barProps, isLoggedIn: true });
    await parsing.promise;
    bar.buttons[0]!();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/profile?preferences",
      "/api/works/book/mark",
    ]);
    bar.update.mockClear();
    bar.unmount();
    for (const [, options] of fetch.mock.calls) expect(options.signal.aborted).toBe(true);
    prefs.resolve({ defaultMarkPublic: true });
    mark.resolve(Response.json({ ok: true }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(bar.update).not.toHaveBeenCalled();
  });

  it("keeps a newer mark pending when an older error body arrives late", async () => {
    const errorBody = deferred<unknown>();
    const parsing = deferred<void>();
    const current = deferred<Response>();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: () => {
          parsing.resolve();
          return errorBody.promise;
        },
      })
      .mockReturnValueOnce(current.promise);
    const bar = mountBook(barJs, { fetch });
    bar.run({
      ...barProps,
      isLoggedIn: true,
      viewerState: { myMark: { tags: [], isPublic: false }, ownAuthors: [] },
    });
    expect(fetch).not.toHaveBeenCalled();
    bar.buttons[0]!();
    await parsing.promise;
    bar.buttons[1]!();
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(fetch.mock.calls[1]![1].signal.aborted).toBe(false);
    bar.update.mockClear();
    errorBody.resolve({ error: "conflict" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(bar.update).not.toHaveBeenCalled();
    current.resolve(Response.json({ ok: true }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(bar.update).toHaveBeenCalledWith("wish");
    expect(bar.update).toHaveBeenLastCalledWith(false);
    bar.unmount();
  });

  it("makes no private requests for guests and keeps the mark login hint", async () => {
    const fetch = vi.fn();
    const work = mountBook(workJs, { fetch });
    await work.run("book", null, null, false).refreshWorkViewerState();
    const bar = mountBook(barJs, { fetch });
    bar.run({ ...barProps, isLoggedIn: false });
    bar.buttons[0]!();
    expect(bar.update).toHaveBeenCalledWith({ variant: "info", text: "login" });
    expect(fetch).not.toHaveBeenCalled();
    work.unmount();
    bar.unmount();
  });
});

it("keeps the contrast and static audit at zero violations", () => {
  const report = execFileSync(process.execPath, ["apps/web/scripts/verify-tokens-contrast.mjs"], {
    encoding: "utf8",
  });
  const marker = " 0 violations:";
  expect(report).toContain(marker);
  const summary = JSON.parse(report.slice(report.lastIndexOf(marker) + marker.length));
  expect(summary.legacyAssertions).toBeGreaterThanOrEqual(2924);
  expect(summary.v3.assertions).toBeGreaterThanOrEqual(928);
  expect(summary.totalAssertions).toBe(summary.legacyAssertions + summary.v3.assertions);
}, 20_000);
