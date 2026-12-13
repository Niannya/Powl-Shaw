import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildCatalog,
  buildOfficialAuthor,
  buildOwnerAuthor,
  extractWorkTitle,
  guessAuthorName,
  LEGACY_EDITORIAL_NAME,
} from "../tools/legacy-migration/src/catalog.js";
import {
  computeSourceRootHash,
  parseEdition,
  parseRoundCode,
  parseTrackHint,
  scanSource,
} from "../tools/legacy-migration/src/scan.js";
import {
  CROCKFORD_BASE32,
  deterministicId,
  isDeterministicId,
  shortHash8,
} from "../tools/legacy-migration/src/ids.js";

describe("deterministic ids", () => {
  it("is stable, 26 chars, Crockford Base32 and starts with 0-7", () => {
    const first = deterministicId("work", "1.第一届破晓/a.docx");
    const second = deterministicId("work", "1.第一届破晓/a.docx");
    expect(first).toBe(second);
    expect(first).toHaveLength(26);
    expect(first).toMatch(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u);
    for (const char of first) expect(CROCKFORD_BASE32).toContain(char);
    expect(isDeterministicId(first)).toBe(true);
  });

  it("separates entity types and source ids", () => {
    const work = deterministicId("work", "same");
    const author = deterministicId("author", "same");
    const other = deterministicId("work", "other");
    expect(work).not.toBe(author);
    expect(work).not.toBe(other);
    expect(shortHash8("same")).toMatch(/^[0-9a-hjkmnp-tv-z]{8}$/u);
  });
});

describe("scan path semantics", () => {
  it("parses edition, round and track hints", () => {
    expect(parseEdition("10.第十届破晓")).toBe(10);
    expect(parseEdition("9．第九届破晓")).toBe(9);
    expect(parseEdition("notes")).toBeNull();
    expect(parseRoundCode("9.第九届破晓/九届破晓一轮科幻/a.docx")).toBe("第1轮");
    expect(parseRoundCode("4.第四届破晓/第四届破晓决赛/奇幻组/x.docx")).toBe("决赛");
    expect(parseRoundCode("4.第四届破晓/终极对决/x.docx")).toBe("终极对决");
    expect(parseRoundCode("10.第十届破晓/正赛/x.docx")).toBe("正赛");
    expect(parseTrackHint("1.第一届破晓/奇幻组/x.docx")).toBe("奇幻组");
    expect(parseTrackHint("4.第四届破晓/外场/x.docx")).toBe("外场");
    expect(parseTrackHint("1.第一届破晓/a.docx")).toBeNull();
  });
});

describe("scanSource over a synthetic tree", () => {
  let root = "";
  let outOfCatalog: Awaited<ReturnType<typeof scanSource>>;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "flash-p3-scan-"));
    const files: ReadonlyArray<readonly [string, string]> = [
      ["1.第一届破晓/a.docx", "not-a-real-docx"],
      ["9.第九届破晓/怪胎.xlsx", "fake-xlsx"],
      ["9.第九届破晓/~$lock.xlsx", "lock"],
      ["9.第九届破晓/九届破晓一轮科幻/有贝壳的沙滩.docx", "fake-docx-2"],
      ["10.第十届破晓/正赛/x.docx", "fake-docx-3"],
      ["10.第十届破晓/外场/y.docx", "fake-docx-4"],
      ["4.第四届破晓/第四届破晓.rar.hxd", "encrypted"],
      ["4.第四届破晓/第四届破晓.rar", "fake-rar"],
      ["notes/ignored.txt", "outside-edition"],
    ];
    for (const [rel, content] of files) {
      const absolute = join(root, rel);
      await mkdir(join(absolute, ".."), { recursive: true });
      await writeFile(absolute, content, "utf8");
    }
    outOfCatalog = await scanSource({ root });
  });

  afterAll(async () => {
    if (root.length > 0) await rm(root, { recursive: true, force: true });
  });

  it("walks every file, keeps POSIX sourceIds and hash/skip metadata", () => {
    const inventory = outOfCatalog.entries;
    expect(inventory).toHaveLength(9);
    expect(outOfCatalog.stats.totalFiles).toBe(9);
    expect(outOfCatalog.stats.editionCounts["10"]).toBe(2);
    expect(outOfCatalog.stats.editionCounts["9"]).toBe(3);
    expect(outOfCatalog.stats.extensionCounts["docx"]).toBe(4);
    expect(outOfCatalog.stats.skipCounts["lock_file"]).toBe(1);
    expect(outOfCatalog.stats.skipCounts["encrypted_archive"]).toBe(1);

    const lock = inventory.find((entry) => entry.sourceId.endsWith("~$lock.xlsx"));
    expect(lock).toMatchObject({ skipReason: "lock_file", sha256: null, edition: 9 });
    const hxd = inventory.find((entry) => entry.sourceId.endsWith(".rar.hxd"));
    expect(hxd?.skipReason).toBe("encrypted_archive");
    const tenth = inventory.find((entry) => entry.sourceId.includes("正赛/x.docx"));
    expect(tenth).toMatchObject({ edition: 10, roundCode: "正赛", trackHint: null });
    const firstRound = inventory.find((entry) => entry.sourceId.includes("有贝壳的沙滩"));
    expect(firstRound).toMatchObject({ edition: 9, roundCode: "第1轮", trackHint: "科幻组" });
  });

  it("computes a stable source root hash regardless of input order", () => {
    const hash = computeSourceRootHash(outOfCatalog.entries);
    const reversed = computeSourceRootHash([...outOfCatalog.entries].reverse());
    expect(hash).toBe(reversed);
    expect(hash).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe("catalog synthesis", () => {
  const inventory = [
    {
      sourceId: "10.第十届破晓/正赛/小说.txt",
      edition: 10,
      roundCode: "正赛",
      trackHint: null,
      extension: "txt",
      byteSize: 10,
      sha256: "a".repeat(64),
      skipReason: null,
    },
    {
      sourceId: "10.第十届破晓/外场/随笔.txt",
      edition: 10,
      roundCode: null,
      trackHint: "外场",
      extension: "txt",
      byteSize: 10,
      sha256: "b".repeat(64),
      skipReason: null,
    },
    {
      sourceId: "1.第一届破晓/奇幻组/a.docx",
      edition: 1,
      roundCode: null,
      trackHint: "奇幻组",
      extension: "docx",
      byteSize: 10,
      sha256: "c".repeat(64),
      skipReason: null,
    },
  ] as const;

  it("builds ten archived events with deterministic tracks and the 10th literary track", () => {
    const catalog = buildCatalog(inventory);
    expect(catalog.events).toHaveLength(11);
    expect(catalog.events[0]?.slug).toBe("legacy-1");
    expect(catalog.events[0]?.title).toBe("第1届破晓");
    expect(catalog.events[0]?.status).toBe("archived");
    expect(catalog.events[0]?.roundCode).toBe("main");
    expect(catalog.events[0]?.parentEventId).toBeNull();
    expect(catalog.events[9]?.tracks.map((track) => track.trackVariant)).toEqual(
      expect.arrayContaining(["literary", "out_of_comp"]),
    );
    const literary = catalog.events[9]?.tracks.find((track) => track.trackVariant === "literary");
    expect(literary?.slug).toBe("legacy-10-literary");
    expect(catalog.trackById.get(literary?.slug ?? "")?.name).toContain("文学");
    expect(catalog.events[0]?.id).toBe(deterministicId("event", "legacy-1"));
    const tenthRound = catalog.events.find((event) => event.roundCode === "正赛");
    expect(tenthRound?.parentEventId).toBe(catalog.eventByEdition.get(10)?.id);
    expect(tenthRound?.tracks.every((track) => track.id !== literary?.id)).toBe(true);
  });

  it("extracts titles and authors from legacy filenames", () => {
    expect(extractWorkTitle("张三-《北方》.docx")).toBe("北方");
    expect(extractWorkTitle("第1轮奇幻组-李四-远方的海.docx")).toContain("远方的海");
    expect(guessAuthorName("张三-《北方》.docx")).toBe("张三");
    expect(guessAuthorName("李四-远方的海.docx")).toBe("李四");
    expect(guessAuthorName("无名作品.docx")).toBeNull();
  });

  it("creates claimable named owner authors and one editorial author per edition", () => {
    const owner = buildOwnerAuthor("1.第一届破晓/奇幻组/a.docx", "张三");
    expect(owner.isClaimable).toBe(true);
    expect(owner.linkVisibility).toBe("strictly_isolated");
    expect(owner.slug).toMatch(/^legacy-a-[0-9a-hjkmnp-tv-z]{8}$/u);
    expect(owner.id).toBe(deterministicId("author", "owner:1.第一届破晓/奇幻组/a.docx"));
    const official = buildOfficialAuthor(10);
    expect(official.displayName).toBe(LEGACY_EDITORIAL_NAME);
    expect(official.legacySourceId).toBe("official:10");
    expect(official.isClaimable).toBe(false);
  });

  it.each(["佚名", "无名"])("accepts applications for an unsigned historical piece %j", (name) => {
    expect(buildOwnerAuthor("legacy-story", name).isClaimable).toBe(true);
  });
  it.each(["破晓编辑室", "编辑部", "官方", ""])(
    "keeps official or empty owner author %j unclaimable",
    (displayName) => {
      const owner = buildOwnerAuthor("1.第一届破晓/奇幻组/a.docx", displayName);
      expect(owner.isClaimable).toBe(false);
      expect(owner.linkVisibility).toBe("strictly_isolated");
    },
  );
});
