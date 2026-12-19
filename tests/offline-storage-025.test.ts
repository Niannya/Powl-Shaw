import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OFFLINE_MAX_RECENT_ITEMS,
  clearOfflineReadingEntries,
  listOfflineReadingEntries,
  readOfflineReadingEntry,
  removeOfflineReadingEntry,
  upsertOfflineReadingEntry,
  type OfflineReadingEntry,
} from "../apps/web/src/lib/ui/offline-cache";

const indexPath = "offline-library/index.json";
const fs = {
  native: true,
  failure: "" as "" | "item" | "index" | "delete",
  failRead: "",
  files: new Map<string, string>(),
  async readFile({ path }: { path: string }) {
    if (path === fs.failRead) {
      fs.failRead = "";
      throw Object.assign(new Error("Transient read failure"), { code: "OS-PLUG-FILE-0013" });
    }
    const data = fs.files.get(path);
    if (data === undefined)
      throw Object.assign(new Error("Missing"), { code: "OS-PLUG-FILE-0008" });
    return { data };
  },
  async writeFile({ path, data }: { path: string; data: string }) {
    if (fs.failure === (path === indexPath ? "index" : "item")) throw new Error("Write failed");
    fs.files.set(path, data);
    return {};
  },
  async deleteFile({ path }: { path: string }) {
    if (fs.failure === "delete") throw new Error("Delete failed");
    fs.files.delete(path);
  },
};

function installBrowserDb(fault = { remove: false }) {
  const entries = new Map<string, OfflineReadingEntry>();
  const request = (result: unknown) => {
    const req = { result, onsuccess: () => {} };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  const db = {
    close() {},
    transaction() {
      const tx = {
        oncomplete: () => {},
        objectStore: () => ({
          get: (key: string) => request(entries.get(key)),
          getAll: () => request([...entries.values()]),
          put: (entry: OfflineReadingEntry) => {
            entries.set(entry.key, entry);
            queueMicrotask(() => tx.oncomplete());
          },
          delete: (key: string) => {
            if (fault.remove) throw new Error("IDB deletion failed");
            entries.delete(key);
            queueMicrotask(() => tx.oncomplete());
          },
        }),
      };
      return tx;
    },
  };
  vi.stubGlobal("indexedDB", { open: () => request(db) });
}

const work = {
  key: "work:test",
  kind: "work",
  title: "Reading",
  authorLabel: "",
  href: "/works/test",
  wordCount: 1,
  contentHtml: "<p>1</p>",
} as const;

describe("offline storage commits", () => {
  beforeEach(() => {
    fs.native = true;
    fs.failure = "";
    fs.files.clear();
    fs.failRead = "";
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        Capacitor: {
          isNativePlatform: () => fs.native,
          Plugins: { Filesystem: fs },
        },
      }),
    );
    vi.stubGlobal("indexedDB", undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["item", "index"] as const)(
    "keeps the previous native copy when %s fails and permits retry",
    async (failure) => {
      await upsertOfflineReadingEntry(work, { mode: "auto" });
      const next = { ...work, contentHtml: "<p>2</p>" };
      fs.failure = failure;
      expect(await upsertOfflineReadingEntry(next, { mode: "pin" })).toBeNull();
      expect(await readOfflineReadingEntry(work.key)).toMatchObject({
        pinned: false,
        contentHtml: work.contentHtml,
      });
      expect(await listOfflineReadingEntries()).toMatchObject([{ pinned: false }]);
      fs.failure = "";
      expect(await upsertOfflineReadingEntry(next, { mode: "pin" })).toMatchObject({
        pinned: true,
      });
      expect(await readOfflineReadingEntry(work.key)).toMatchObject({
        pinned: true,
        contentHtml: next.contentHtml,
      });
    },
  );

  it("does not leave a phantom entry when the first native index write fails", async () => {
    fs.failure = "index";
    expect(await upsertOfflineReadingEntry(work, { mode: "pin" })).toBeNull();
    expect(await readOfflineReadingEntry(work.key)).toBeNull();
    expect(fs.files.size).toBe(0);
  });

  it("serializes concurrent pins and auto refresh without losing entries or pin state", async () => {
    await Promise.all([
      upsertOfflineReadingEntry(work, { mode: "pin" }),
      upsertOfflineReadingEntry({ ...work, key: "work:second" }, { mode: "pin" }),
      upsertOfflineReadingEntry(work, { mode: "auto" }),
    ]);
    expect((await listOfflineReadingEntries())?.map((e) => e.key).sort()).toEqual([
      "work:second",
      work.key,
    ]);
    expect((await readOfflineReadingEntry(work.key))?.pinned).toBe(true);
  });

  it("limits native-only automatic copies and keeps pinned entries", async () => {
    await upsertOfflineReadingEntry(work, { mode: "pin" });
    for (let i = 0; i <= OFFLINE_MAX_RECENT_ITEMS; i++) {
      await upsertOfflineReadingEntry({ ...work, key: String(i) }, { mode: "auto" });
    }
    expect(await listOfflineReadingEntries()).toHaveLength(OFFLINE_MAX_RECENT_ITEMS + 1);
    await clearOfflineReadingEntries("recent");
    expect(await listOfflineReadingEntries()).toMatchObject([{ key: work.key, pinned: true }]);
  });

  it("does not replace a malformed native index with an empty library", async () => {
    fs.files.set(indexPath, "{");
    expect(await upsertOfflineReadingEntry(work, { mode: "pin" })).toBeNull();
    expect(fs.files.get(indexPath)).toBe("{");
  });

  it("supports a browser with IndexedDB but no native filesystem", async () => {
    installBrowserDb();
    fs.native = false;
    expect(await upsertOfflineReadingEntry(work, { mode: "pin" })).toMatchObject({ pinned: true });
    expect(await readOfflineReadingEntry(work.key)).toMatchObject({
      contentHtml: work.contentHtml,
    });
    expect(fs.files.size).toBe(0);
  });

  it("does not claim successful pinning in native mode if only the browser copy succeeded", async () => {
    installBrowserDb();
    await upsertOfflineReadingEntry(work, { mode: "auto" });
    fs.failure = "index";
    expect(await upsertOfflineReadingEntry(work, { mode: "pin" })).toBeNull();
    expect(await readOfflineReadingEntry(work.key)).toMatchObject({ pinned: false });
    vi.stubGlobal("indexedDB", undefined);
    expect(await readOfflineReadingEntry(work.key)).toMatchObject({ pinned: false });
  });

  it("does not overwrite a different entry sharing its shortened filename", async () => {
    const prefix = "x".repeat(121);
    await upsertOfflineReadingEntry({ ...work, key: prefix + "a" }, { mode: "pin" });
    expect(
      await upsertOfflineReadingEntry({ ...work, key: prefix + "b" }, { mode: "pin" }),
    ).toBeNull();
    expect(await readOfflineReadingEntry(prefix + "a")).toMatchObject({ key: prefix + "a" });
    expect(await readOfflineReadingEntry(prefix + "b")).toBeNull();
  });

  it("does not erase a native-only pin when IndexedDB becomes available", async () => {
    await upsertOfflineReadingEntry(work, { mode: "pin" });
    installBrowserDb();
    await upsertOfflineReadingEntry({ ...work, key: "new" }, { mode: "auto" });
    vi.stubGlobal("indexedDB", undefined);
    expect((await listOfflineReadingEntries())?.map((item) => item.key)).toEqual([work.key, "new"]);
  });

  it("never replaces all native pins if reading the index fails once", async () => {
    await upsertOfflineReadingEntry(work, { mode: "pin" });
    const before = new Map(fs.files);
    fs.failRead = indexPath;
    const another = { ...work, key: "new" };
    expect(await upsertOfflineReadingEntry(another, { mode: "pin" })).toBeNull();
    expect(fs.files).toEqual(before);
    expect(await upsertOfflineReadingEntry(another, { mode: "pin" })).toMatchObject({ key: "new" });
    expect(await listOfflineReadingEntries()).toHaveLength(2);
  });

  it.each(["index", "delete"] as const)(
    "keeps a retryable shelf row after failed %s removal",
    async (failure) => {
      await upsertOfflineReadingEntry(work, { mode: "pin" });
      installBrowserDb();
      expect(await listOfflineReadingEntries()).toMatchObject([{ key: work.key }]);
      await upsertOfflineReadingEntry(work, { mode: "pin" });
      fs.failure = failure;
      expect(await removeOfflineReadingEntry(work.key)).toBe(false);
      expect(await listOfflineReadingEntries()).toMatchObject([{ key: work.key }]);
      fs.failure = "";
      expect(await removeOfflineReadingEntry(work.key)).toBe(true);
      expect(await listOfflineReadingEntries()).toEqual([]);
      expect(await readOfflineReadingEntry(work.key)).toBeNull();
      expect([...fs.files.keys()]).toEqual([indexPath]);
    },
  );

  it("distinguishes first installation and bridged missing files from unreadable indexes", async () => {
    expect(await listOfflineReadingEntries()).toEqual([]);
    vi.spyOn(fs, "readFile").mockRejectedValueOnce({ error: { code: "OS-PLUG-FILE-0008" } });
    expect(await listOfflineReadingEntries()).toEqual([]);
    fs.failRead = indexPath;
    expect(await listOfflineReadingEntries()).toBeNull();
    fs.files.set(indexPath, "{");
    expect(await listOfflineReadingEntries()).toBeNull();
    vi.restoreAllMocks();
  });
  it("keeps the native index until both stores finish deletion", async () => {
    const fault = { remove: true };
    installBrowserDb(fault);
    await upsertOfflineReadingEntry(work, { mode: "pin" });
    const index = fs.files.get(indexPath);
    expect(await clearOfflineReadingEntries("all")).toBe(false);
    expect(fs.files.get(indexPath)).toBe(index);
    expect(await listOfflineReadingEntries()).toMatchObject([{ key: work.key }]);
    fault.remove = false;
    expect(await clearOfflineReadingEntries("all")).toBe(true);
    expect(await listOfflineReadingEntries()).toEqual([]);
  });

  it("ignores an orphaned file not referenced by the index", async () => {
    await upsertOfflineReadingEntry(work, { mode: "pin" });
    fs.files.set(indexPath, JSON.stringify({ items: [] }));
    expect(await readOfflineReadingEntry(work.key)).toBeNull();
  });
});
