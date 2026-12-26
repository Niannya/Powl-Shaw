import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import ExcelJS from "../tools/legacy-migration/node_modules/exceljs";
import { strToU8, zipSync } from "../tools/legacy-migration/node_modules/fflate/esm/index.mjs";
import { buildXlsxFixture, buildZipFixture } from "../tools/legacy-migration/src/fixtures.js";
import { buildBundle } from "../tools/legacy-migration/src/bundle.js";
import { scanSource } from "../tools/legacy-migration/src/scan.js";

function minimalDocx(text: string): Uint8Array {
  return minimalDocxTitled(
    text,
    "这是一段足够长的中文正文，用于测试 bundle 的 html 落盘与文学时钟合成逻辑。",
  );
}

function minimalDocxTitled(title: string, body: string): Uint8Array {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${title}</w:t></w:r></w:p>
<w:p><w:r><w:t>${body}</w:t></w:r></w:p>
<w:sectPr/></w:body></w:document>`;
  return buildZipFixture({
    "[Content_Types].xml":
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "word/document.xml": document,
  });
}

function minimalDocxBody(body: string): Uint8Array {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body><w:p><w:r><w:t>${body}</w:t></w:r></w:p>
<w:sectPr/></w:body></w:document>`;
  return buildZipFixture({
    "[Content_Types].xml":
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "word/document.xml": document,
  });
}

function minimalDocxReview(lines: readonly string[]): Uint8Array {
  const paragraphs = lines.map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${paragraphs}<w:sectPr/></w:body></w:document>`;
  return buildZipFixture({
    "[Content_Types].xml":
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "word/document.xml": document,
  });
}

function minimalDocxWithInlineImage(title: string): Uint8Array {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${title}</w:t></w:r></w:p>
<w:p><w:r><w:t>带内联图的正文。</w:t></w:r></w:p>
<w:p><w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="图片 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
<w:sectPr/></w:body></w:document>`;
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "word/document.xml": strToU8(document),
    "word/_rels/document.xml.rels": strToU8(
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>',
    ),
    "word/media/image1.png": png,
  });
}

function wordFrequencyWorkbook(): Promise<Uint8Array> {
  return buildXlsxFixture(
    [
      [
        "Noun",
        null,
        "ProperNoun",
        null,
        "Foreign",
        null,
        "Adj",
        null,
        "JJ",
        null,
        "Adv",
        null,
        "Verb",
      ],
      ["山", 5, "泰山", 2, "mountain", 3, "高的", 4, "big", 1, "很", 7, "走", 2],
    ],
    "词频",
  );
}

async function buildMultiSheetXlsxFixture(
  sheets: Readonly<Record<string, readonly (readonly (string | number | null)[])[]>>,
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  for (const [sheetName, rows] of Object.entries(sheets)) {
    const sheet = workbook.addWorksheet(sheetName);
    for (const row of rows) sheet.addRow([...row]);
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe("bundle assembly", () => {
  let root = "";
  let outDir = "";
  let clockPath = "";
  let overridesPath = "";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "flash-p3-bundle-src-"));
    outDir = await mkdtemp(join(tmpdir(), "flash-p3-bundle-out-"));
    clockPath = join(outDir, "clock.json");
    overridesPath = join(outDir, "empty-overrides.json");
    await writeFile(overridesPath, JSON.stringify({ version: 1, works: {}, root: {} }), "utf8");
    const files: ReadonlyArray<readonly [string, Uint8Array | string]> = [
      ["1.第一届破晓/张三-《北方》.docx", minimalDocx("北方")],
      ["1.第一届破晓/图片.png", PNG_BYTES],
      ["9.第九届破晓/怪胎.xlsx", await wordFrequencyWorkbook()],
      ["10.第十届破晓/正赛/子时.txt", "子时，钟声响起。这是一段用于文学时钟取句的正文。"],
    ];
    for (const [rel, content] of files) {
      const absolute = join(root, rel);
      await mkdir(join(absolute, ".."), { recursive: true });
      if (typeof content === "string") await writeFile(absolute, content, "utf8");
      else await writeFile(absolute, content);
    }
  });

  afterAll(async () => {
    if (root.length > 0) await rm(root, { recursive: true, force: true });
    if (outDir.length > 0) await rm(outDir, { recursive: true, force: true });
  });

  it("writes manifest.html/media and reconciles skipped sheets", async () => {
    const scanned = await scanSource({ root });
    const result = await buildBundle({
      root,
      outDir,
      inventory: scanned.entries,
      clockPath,
      overridesPath,
    });
    const manifest = result.manifest;

    expect(manifest.version).toBe(1);
    // 方案 A（末端折叠）：轮次子事件已并入父事件，manifest 只保留单层届次事件。
    expect(manifest.events).toHaveLength(10);
    expect(manifest.events.every((event) => event.parentEventId === null)).toBe(true);
    expect(manifest.inventory).toHaveLength(4);
    expect(manifest.pii.highRiskFindings).toBe(0);
    expect(manifest.works).toHaveLength(3);
    expect(manifest.media).toHaveLength(1);
    expect(manifest.workAuthors.every((item) => item.isRevealed)).toBe(true);
    expect(manifest.authors.find((author) => author.displayName === "张三")?.isClaimable).toBe(
      true,
    );
    expect(
      manifest.authors
        .filter((author) => /^(?:破晓)?(?:编辑室|编辑部|官方)$/u.test(author.displayName))
        .every((author) => !author.isClaimable),
    ).toBe(true);
    expect(
      manifest.authors
        .filter((a) => ["佚名", "无名"].includes(a.displayName))
        .every((a) => a.isClaimable),
    ).toBe(true);
    expect(manifest.authors.every((author) => author.linkVisibility === "strictly_isolated")).toBe(
      true,
    );
    expect(manifest.submissions.length).toBeGreaterThanOrEqual(2);
    expect(manifest.literaryClock.length).toBeGreaterThanOrEqual(1);
    expect(manifest.literaryClock[0]?.workId).toMatch(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u);

    const tenth = manifest.works.find((work) => work.legacySourceId.includes("正赛"));
    expect(tenth?.trackId).toBe("legacy-10-literary");
    const wordFrequency = manifest.inventory.find((entry) => entry.sourceId.endsWith("怪胎.xlsx"));
    expect(wordFrequency?.skipReason).toBe("word_frequency_sheet");
    expect(result.stats.skipCounts["word_frequency_sheet"]).toBe(1);

    const htmlFiles = manifest.works.filter((work) => work.contentHtmlPath.length > 0);
    for (const work of htmlFiles) {
      const info = await stat(join(outDir, work.contentHtmlPath));
      expect(info.size).toBeGreaterThan(0);
    }
    const mediaInfo = await stat(join(outDir, manifest.media[0]?.bundlePath ?? "missing"));
    expect(mediaInfo.size).toBeGreaterThan(0);

    const reread = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8")) as {
      works: { id: string }[];
      sourceRootHash: string;
    };
    expect(reread.works.map((work) => work.id)).toEqual(manifest.works.map((work) => work.id));
    expect(reread.sourceRootHash).toBe(manifest.sourceRootHash);

    const clockJson = JSON.parse(await readFile(clockPath, "utf8")) as {
      version: number;
      entries: unknown[];
    };
    expect(clockJson.version).toBe(1);
    expect(clockJson.entries.length).toBeGreaterThanOrEqual(1);
  });

  it("applies reviewed title, subtitle and author overrides by source id", async () => {
    const scanned = await scanSource({ root });
    const overridesPath = join(outDir, "overrides.yaml");
    await writeFile(
      overridesPath,
      JSON.stringify({
        version: 1,
        works: {
          "1.第一届破晓/张三-《北方》.docx": {
            title: "校正后的标题",
            subtitleHook: "校正副题",
            authorName: "校正作者",
          },
        },
      }),
      "utf8",
    );
    const result = await buildBundle({
      root,
      outDir: join(outDir, "overridden"),
      inventory: scanned.entries,
      clockPath: join(outDir, "clock-overridden.json"),
      overridesPath,
      write: false,
    });
    const work = result.manifest.works.find((item) => item.legacySourceId.includes("《北方》"));
    expect(work?.title).toBe("校正后的标题");
    expect(work?.subtitleHook).toBe("校正副题");
    const author = result.manifest.authors.find((item) =>
      result.manifest.workAuthors.some(
        (link) => link.workId === work?.id && link.authorId === item.id,
      ),
    );
    expect(author?.displayName).toBe("校正作者");
    expect(author?.isClaimable).toBe(true);
    expect(author?.linkVisibility).toBe("strictly_isolated");
  });

  it("registers DOCX inline images as media ids instead of data or proxy URLs", async () => {
    const editionDir = join(root, "4.第四届破晓");
    await mkdir(editionDir, { recursive: true });
    await writeFile(join(editionDir, "内联图.docx"), minimalDocxWithInlineImage("内联图"));
    const scanned = await scanSource({ root });
    const result = await buildBundle({
      root,
      outDir: join(outDir, "inline-image"),
      inventory: scanned.entries,
      clockPath: join(outDir, "clock-inline-image.json"),
      overridesPath,
    });

    const work = result.manifest.works.find((item) => item.title === "内联图");
    const inlineMedia = result.manifest.media.filter((item) => item.ownerId === work?.id);
    expect(inlineMedia).toHaveLength(1);
    expect(work?.mediaSourceIds).toEqual([inlineMedia[0]?.legacySourceId]);
    const html = result.htmlByWorkId.get(work?.id ?? "") ?? "";
    expect(html).toContain(`data-media-id="${inlineMedia[0]?.id}"`);
    expect(html).not.toContain("data:image/");
    expect(html).not.toContain("/api/media/");
  });

  it("is reproducible across builds (ids, generatedAt, source hash)", async () => {
    const scanned = await scanSource({ root });
    const first = await buildBundle({
      root,
      outDir: join(outDir, "second"),
      inventory: scanned.entries,
      clockPath: join(outDir, "clock-second.json"),
      overridesPath,
      write: false,
    });
    const second = await buildBundle({
      root,
      outDir: join(outDir, "third"),
      inventory: [...scanned.entries].reverse(),
      clockPath: join(outDir, "clock-third.json"),
      overridesPath,
      write: false,
    });
    expect(first.manifest.works.map((work) => work.id)).toEqual(
      second.manifest.works.map((work) => work.id),
    );
    expect(first.manifest.generatedAt).toBe(second.manifest.generatedAt);
    expect(first.manifest.sourceRootHash).toBe(second.manifest.sourceRootHash);
    expect(first.stats.pii.highRiskFindings).toBe(0);
  });
});

describe("bundle deduplication and review identity", () => {
  let root = "";
  let outDir = "";
  let overridesPath = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "flash-p3-bundle-dedup-src-"));
    outDir = await mkdtemp(join(tmpdir(), "flash-p3-bundle-dedup-out-"));
    overridesPath = join(outDir, "empty-overrides.json");
    await writeFile(overridesPath, JSON.stringify({ version: 1, works: {}, root: {} }), "utf8");
  });

  afterEach(async () => {
    if (root.length > 0) await rm(root, { recursive: true, force: true });
    if (outDir.length > 0) await rm(outDir, { recursive: true, force: true });
  });

  async function put(rel: string, content: Uint8Array | string): Promise<void> {
    const absolute = join(root, rel);
    await mkdir(join(absolute, ".."), { recursive: true });
    if (typeof content === "string") await writeFile(absolute, content, "utf8");
    else await writeFile(absolute, content);
  }

  async function build(name: string, reverse = false, realOverrides = false) {
    const scanned = await scanSource({ root });
    return buildBundle({
      root,
      outDir: join(outDir, name),
      inventory: reverse ? [...scanned.entries].reverse() : scanned.entries,
      clockPath: join(outDir, `${name}-clock.json`),
      ...(realOverrides ? {} : { overridesPath }),
      write: false,
    });
  }

  it("selects the highest numbered same-event title version and records the rejection", async () => {
    await put(
      "6.第六届破晓/2023年冬季活动/归树.docx",
      minimalDocxTitled("归树", "归树修改版，正文明显更长，应当作为保留版本。".repeat(6)),
    );
    await put(
      "6.第六届破晓/2023年冬季活动/归树 (2).docx",
      minimalDocxTitled("归树", "归树修改版，正文明显更长，应当作为保留版本。".repeat(12)),
    );

    const result = await build("version-selection");
    const works = result.manifest.works.filter((work) => work.title === "归树");
    expect(works).toHaveLength(1);
    expect(works[0]?.legacySourceId).toContain("归树 (2).docx");
    expect(result.manifest.versionSelections).toEqual([
      expect.objectContaining({
        sourceId: "6.第六届破晓/2023年冬季活动/归树.docx",
        canonicalSourceId: "6.第六届破晓/2023年冬季活动/归树 (2).docx",
        reason: "older_version",
      }),
    ]);
    expect(
      result.manifest.inventory.find((entry) => entry.sourceId.endsWith("/归树.docx"))?.skipReason,
    ).toBe("duplicate_work");
  });

  it("prioritizes a final manuscript over a longer original draft", async () => {
    await put(
      "6.第六届破晓/2023年冬季活动/原稿/优先级测试.docx",
      minimalDocxTitled("优先级测试", "同一份评议正文。".repeat(80)),
    );
    await put(
      "6.第六届破晓/2023年冬季活动/终稿/优先级测试.docx",
      minimalDocxTitled("优先级测试", "同一份评议正文。".repeat(70)),
    );

    const result = await build("final-priority");
    const works = result.manifest.works.filter((work) => work.title.startsWith("优先级测试"));
    expect(works).toHaveLength(1);
    expect(works[0]?.legacySourceId).toContain("终稿/优先级测试.docx");
    expect(result.manifest.versionSelections).toEqual([
      expect.objectContaining({ reason: "older_version" }),
    ]);
  });

  it("keeps same-title works with distinct content when there is no version evidence", async () => {
    await put(
      "4.第四届破晓/合法同名.docx",
      minimalDocxTitled("合法同名", "这是甲作者独立创作的正文内容。".repeat(30)),
    );
    await put(
      "4.第四届破晓/合法同名-另一篇.docx",
      minimalDocxTitled("合法同名", "这是乙作者完全不同的另一篇正文。".repeat(30)),
    );

    const result = await build("same-title-distinct-content");
    const works = result.manifest.works.filter((work) => work.title.startsWith("合法同名"));
    expect(works).toHaveLength(2);
    expect(new Set(works.map((work) => work.title)).size).toBe(2);
    expect(result.manifest.titleDisambiguations).toEqual([
      expect.objectContaining({ originalTitle: "合法同名", reason: "same_title_distinct_content" }),
      expect.objectContaining({ originalTitle: "合法同名", reason: "same_title_distinct_content" }),
    ]);
  });

  it("uses the reviewed canonical source for the dirty 时停魔法 draft", async () => {
    await put(
      "3.第三届破晓/2020冬活/时停魔法.docx",
      minimalDocxTitled("时停魔法", "正文末尾附有作者自评与创作谈，不适合作为定稿。".repeat(20)),
    );
    await put(
      "3.第三届破晓/奇幻组预赛/时停魔法.docx",
      minimalDocxTitled("时停魔法", "干净完整的预赛正文。".repeat(30)),
    );

    const result = await build("canonical-source-override", false, true);
    expect(result.manifest.works).toHaveLength(1);
    expect(result.manifest.works[0]?.legacySourceId).toBe("3.第三届破晓/奇幻组预赛/时停魔法.docx");
    expect(result.manifest.works[0]?.title).toBe("时停魔法");
    expect(
      result.manifest.inventory.find(
        (entry) => entry.sourceId === "3.第三届破晓/2020冬活/时停魔法.docx",
      )?.skipReason,
    ).toBe("duplicate_work");
  });

  it("uses reviewed canonical sources for suffixed duplicate manuscripts", async () => {
    await put(
      "3.第三届破晓/2020冬活/墙外人.docx",
      minimalDocxTitled("墙外人", "干净正文".repeat(30)),
    );
    await put(
      "3.第三届破晓/2020冬活/墙外人（附后记版）.docx",
      minimalDocxTitled("墙外人", "干净正文".repeat(30) + "附后记"),
    );
    await put(
      "7.第七届破晓/2024冬活原稿/海米妮的生日礼物（短篇）.docx",
      minimalDocxTitled("海米妮的生日礼物", "干净短篇正文".repeat(30)),
    );
    await put(
      "7.第七届破晓/2024冬活原稿/2024冬活原稿/海米妮的生日礼物.docx",
      minimalDocxTitled("海米妮的生日礼物", "干净短篇正文".repeat(30) + "写作指令"),
    );

    const result = await build("suffixed-canonical-sources", false, true);
    expect(result.manifest.works.map((work) => work.title).sort()).toEqual([
      "墙外人",
      "海米妮的生日礼物",
    ]);
    expect(
      result.manifest.inventory
        .filter(
          (entry) =>
            entry.sourceId.includes("墙外人（附后记版）") ||
            entry.sourceId.includes("2024冬活原稿/2024冬活原稿/海米妮"),
        )
        .map((entry) => entry.skipReason),
    ).toEqual(["duplicate_work", "duplicate_work"]);
  });

  it("uses the historically reviewed Japanese title as canonical", async () => {
    await put(
      "3.第三届破晓/科幻组第二轮/いのちのシェイプ (生命的形状）.docx",
      minimalDocxTitled("いのちのシェイプ", "同一份正文".repeat(30)),
    );
    await put(
      "3.第三届破晓/科幻组第二轮/命のシェイプ (生命的形状）.docx",
      minimalDocxTitled("命のシェイプ", "同一份正文".repeat(30)),
    );

    const result = await build("japanese-title-canonical", false, true);
    expect(result.manifest.works).toHaveLength(1);
    expect(result.manifest.works[0]?.title).toBe("いのちのシェイプ (生命的形状）");
    expect(result.manifest.works[0]?.legacySourceId).toContain("いのちのシェイプ");
  });

  it("reports exact content across editions without deleting legitimate entries", async () => {
    const exactBody = "跨届精确重复的正文".repeat(20);
    await put("1.第一届破晓/甲.docx", minimalDocxTitled("甲", exactBody));
    await put("2.第二届破晓/乙.docx", minimalDocxTitled("乙", exactBody));
    await put(
      "3.第三届破晓/相似的标题.docx",
      minimalDocxTitled("相似的标题", "第三届独立正文".repeat(20)),
    );
    await put("4.第四届破晓/相似的标题.txt", "第四届独立正文，内容不同，不应自动删除。".repeat(20));

    const result = await build("hash-and-similarity");
    expect(
      result.manifest.works.filter((work) => work.title === "甲" || work.title === "乙"),
    ).toHaveLength(2);
    expect(result.manifest.contentHashSelections).toHaveLength(1);
    expect(result.manifest.works.filter((work) => work.title === "相似的标题")).toHaveLength(2);
    expect(result.manifest.similarTitleGroups).toEqual([
      expect.objectContaining({ similarity: 1 }),
    ]);
  });

  it("reports same-event exact bodies with different titles without deleting them", async () => {
    const body = "白日梦与白蚁的同一份完整正文，跨标题只报告不自动删除。".repeat(40);
    await put(
      "4.第四届破晓/2021冬活/《白日梦》-《白蚁是一种雨季》.docx",
      minimalDocxTitled("白日梦——白蚁是一种雨季", body),
    );
    await put(
      "4.第四届破晓/2021冬活/2021冬活.zip",
      zipSync({ "《白日梦》.docx": minimalDocxTitled("白日梦", body) }),
    );

    const result = await build("same-event-content-report");
    const works = result.manifest.works.filter((work) => work.title.includes("白日梦"));
    expect(works).toHaveLength(2);
    expect(result.manifest.versionSelections).toHaveLength(0);
    expect(result.manifest.contentHashSelections).toEqual([
      expect.objectContaining({ reason: "duplicate_content_hash" }),
    ]);
  });

  it("merges a high-similarity original and final manuscript into the non-archive final", async () => {
    const common = "回车键共同开头，原稿与终稿共享这一大段正文。".repeat(120);
    await put(
      "4.第四届破晓/2021冬活/《回车键》-《回车键》.docx",
      minimalDocxTitled("回车键", `${common}终稿补写了修订后的结尾。`),
    );
    await put(
      "4.第四届破晓/2021冬活/2021冬活原稿.zip",
      zipSync({
        "冬活原稿/《回车键》.docx": minimalDocxTitled("回车键", `${common}原稿在这里结束。`),
      }),
    );

    const result = await build("enter-key-version-selection");
    const works = result.manifest.works.filter((work) => work.title.startsWith("回车键"));
    expect(works).toHaveLength(1);
    expect(works[0]?.title).toBe("回车键");
    expect(works[0]?.legacySourceId).toBe("4.第四届破晓/2021冬活/《回车键》-《回车键》.docx");
    expect(result.manifest.versionSelections).toEqual([
      expect.objectContaining({ reason: "older_version" }),
    ]);
  });

  it("keeps low-similarity original and final manuscripts as distinct works", async () => {
    await put(
      "4.第四届破晓/2021冬活/原稿/低相似版本.docx",
      minimalDocxTitled("低相似版本", "这是原稿的独立故事，讲述海边灯塔与守望者。".repeat(30)),
    );
    await put(
      "4.第四届破晓/2021冬活/终稿/低相似版本.docx",
      minimalDocxTitled("低相似版本", "这是终稿的完全不同的故事，讲述沙漠列车与旅人。".repeat(30)),
    );

    const result = await build("low-similarity-versions");
    expect(
      result.manifest.works.filter((work) => work.title.startsWith("低相似版本")),
    ).toHaveLength(2);
    expect(result.manifest.versionSelections).toHaveLength(0);
  });

  it("keeps cross-edition 回车键 versions when their bodies differ", async () => {
    await put(
      "4.第四届破晓/2020夏活/回车键.docx",
      minimalDocxTitled("回车键", "2020 夏活的原稿正文，内容与 2021 冬活终稿不同。".repeat(30)),
    );
    await put(
      "4.第四届破晓/2021冬活/《回车键》-《回车键》.docx",
      minimalDocxTitled("回车键", "2021 冬活的终稿正文，已经大幅修订并扩写。".repeat(60)),
    );

    const result = await build("cross-edition-enter-key", false, true);
    expect(result.manifest.works.filter((work) => work.title === "回车键")).toHaveLength(2);
  });

  it("does not strip a body line that only shares a short title prefix", async () => {
    await put(
      "4.第四届破晓/甲/雪.docx",
      minimalDocxBody("雪落在海上\n相同的后续正文，用于验证短标题不会误剥首行。".repeat(20)),
    );
    await put(
      "4.第四届破晓/乙/雪.docx",
      minimalDocxBody("雪原上\n相同的后续正文，用于验证短标题不会误剥首行。".repeat(20)),
    );

    const result = await build("short-title-body-hash");
    expect(result.manifest.works.filter((work) => work.title.startsWith("雪"))).toHaveLength(2);
    expect(result.manifest.versionSelections).toHaveLength(0);
  });

  it("merges same-event exact bodies even when track classification differs", async () => {
    const body = "同一届同一份精确正文，不应因赛道归类不同而重复导入。".repeat(30);
    await put("6.第六届破晓/第六届破晓第一轮科幻组/同正文.docx", minimalDocxTitled("同正文", body));
    await put("6.第六届破晓/第六届破晓第一轮奇幻组/同正文.docx", minimalDocxTitled("同正文", body));

    const result = await build("same-event-cross-track-dedup");
    expect(result.manifest.works.filter((work) => work.title === "同正文")).toHaveLength(1);
    expect(result.manifest.versionSelections).toEqual([
      expect.objectContaining({ reason: "duplicate_content_hash" }),
    ]);
  });

  it("merges same-edition copies of one manuscript across activities", async () => {
    const body = "同一份稿件同时被归档到冬活原稿与预赛目录，正文完全一致。".repeat(30);
    await put(
      "4.第四届破晓/2021冬活/冬活原稿/跨活动同稿.docx",
      minimalDocxTitled("跨活动同稿", body),
    );
    await put("4.第四届破晓/第四届破晓预赛/跨活动同稿.docx", minimalDocxTitled("跨活动同稿", body));

    const result = await build("same-edition-cross-event-dedup");
    const works = result.manifest.works.filter((work) => work.title === "跨活动同稿");
    expect(works).toHaveLength(1);
    const submissions = result.manifest.submissions.filter(
      (submission) => submission.workId === works[0]?.id,
    );
    expect(submissions.length).toBeGreaterThanOrEqual(2);
    expect(result.manifest.versionSelections).toEqual([
      expect.objectContaining({ reason: "duplicate_content_hash" }),
    ]);
  });

  it("keeps same-edition manuscripts with identical titles but different bodies", async () => {
    await put(
      "4.第四届破晓/2021冬活/冬活原稿/同名异文.docx",
      minimalDocxTitled("同名异文", "冬活原稿的正文，讲述海边灯塔与守望者。".repeat(30)),
    );
    await put(
      "4.第四届破晓/第四届破晓预赛/同名异文.docx",
      minimalDocxTitled("同名异文", "预赛版本的正文，讲述沙漠列车与旅人。".repeat(30)),
    );

    const result = await build("same-edition-distinct-bodies");
    expect(result.manifest.works.filter((work) => work.title === "同名异文")).toHaveLength(2);
  });

  it("maps activity works and reviews to explicit special events", async () => {
    await put(
      "4.第四届破晓/2020夏活/活动映射测试.docx",
      minimalDocxTitled("活动映射测试", "活动映射测试".repeat(30)),
    );
    const review = await buildXlsxFixture(
      [
        ["作品", "评议人1"],
        ["《活动映射测试》", "这是一条足够长的活动评议，用于验证 submission 映射到活动赛事。"],
      ],
      "评议",
    );
    await put("4.第四届破晓/2020夏活/评议.xlsx", review);

    const result = await build("activity-event");
    const work = result.manifest.works.find((item) => item.title === "活动映射测试");
    const event = result.manifest.events.find((item) => item.id === work?.eventId);
    expect(event?.category).toBe("special_event");
    expect(event?.slug).toBe("legacy-4-summer-2020");
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]?.eventId).toBe(work?.eventId);
    expect(result.manifest.reviews?.[0]?.submissionId).toBe(
      result.manifest.submissions.find((item) => item.workId === work?.id)?.id,
    );
  });

  it("does not bind a cross-edition unique title and keeps identical reviews for different works", async () => {
    await put("2.第二届破晓/全局回退.docx", minimalDocx("全局回退"));
    await put("4.第四届破晓/甲.docx", minimalDocxTitled("甲", "甲正文".repeat(20)));
    await put("4.第四届破晓/乙.docx", minimalDocxTitled("乙", "乙正文".repeat(20)));
    const sameBody = "相同评议正文必须按作品身份保留为两条评议记录。";
    const review = await buildXlsxFixture(
      [
        ["作品", "评议人1"],
        ["《全局回退》", "这是一条跨届同名评议，必须保持未匹配而不能静默绑定异场作品。"],
        ["《甲》", sameBody],
        ["《乙》", sameBody],
      ],
      "评议",
    );
    await put("4.第四届破晓/评议.xlsx", review);

    const result = await build("review-mapping");
    const crossEditionReview = result.manifest.reviews?.find((item) =>
      item.bodyMarkdown.includes("跨届同名"),
    );
    expect(crossEditionReview?.submissionId).toBeNull();
    expect(crossEditionReview?.eventId).not.toBe(
      result.manifest.works.find((work) => work.title === "全局回退")?.eventId,
    );
    expect(result.manifest.unresolvedReviews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workTitle: "全局回退",
          reason: "unmatched_title",
          candidateCount: 1,
        }),
      ]),
    );
    expect(result.manifest.reviews?.filter((item) => item.bodyMarkdown === sameBody)).toHaveLength(
      2,
    );
  });

  it("keeps anonymous judge slots stable by label instead of encounter order", async () => {
    await put("2.第二届破晓/匿名作品.docx", minimalDocxTitled("匿名作品", "匿名作品".repeat(20)));
    const review = await buildXlsxFixture(
      [
        ["作品", "评议人2", "评议人1"],
        [
          "《匿名作品》",
          "二号评议人的完整评议正文，用于验证稳定槽位。",
          "一号评议人的完整评议正文，用于验证稳定槽位。",
        ],
      ],
      "匿名评议",
    );
    await put("2.第二届破晓/匿名评议.xlsx", review);

    const first = await build("anonymous-first");
    const second = await build("anonymous-second", true);
    expect(first.manifest.eventJudges?.map((judge) => judge.legacySourceId)).toEqual([
      "legacy-2:anon_judge:1",
      "legacy-2:anon_judge:2",
    ]);
    expect(first.manifest.eventJudges?.map((judge) => judge.legacyReviewerLabel)).toEqual([
      "评议人1",
      "评议人2",
    ]);
    expect(second.manifest.eventJudges).toEqual(first.manifest.eventJudges);
  });

  it("uses one anonymous judge slot for ten generic labels in the same sheet", async () => {
    const rows = [
      ["作品", "评议人"],
      ...Array.from({ length: 10 }, (_, index) => [
        `《泛化匿名作品${index + 1}》`,
        `第${index + 1}条独立评议正文，用于验证同一 sheet 的泛化匿名槽稳定性。`,
      ]),
    ];
    for (let index = 1; index <= 10; index += 1) {
      await put(
        `2.第二届破晓/泛化匿名作品${index}.docx`,
        minimalDocxTitled(
          `泛化匿名作品${index}`,
          `第${index}份泛化匿名作品的独立正文内容，用于避免精确正文去重干扰匿名槽测试。`.repeat(20),
        ),
      );
    }
    await put("2.第二届破晓/泛化匿名评议.xlsx", await buildXlsxFixture(rows, "匿名评议"));

    const result = await build("generic-anonymous");
    expect(result.manifest.reviews).toHaveLength(10);
    expect(result.manifest.eventJudges).toHaveLength(1);
    expect(result.manifest.eventJudges?.[0]?.judgePersonaAlias).toMatch(/^匿名校验员\d+$/u);
  });

  it("uses stable anonymous slots for generic judge labels in later editions", async () => {
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/匿名作品.docx",
      minimalDocxTitled("匿名作品", "匿名作品正文".repeat(20)),
    );
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/第六届破晓第一轮评议表.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "评议人", "评议人2"],
          ["《匿名作品》", "第一条泛称评议正文。", "第二条泛称评议正文。"],
        ],
        "科幻组",
      ),
    );

    const result = await build("later-generic-anonymous");
    expect(result.manifest.eventJudges).toHaveLength(2);
    expect(
      result.manifest.eventJudges?.every((judge) =>
        /^匿名校验员\d+$/u.test(judge.judgePersonaAlias),
      ),
    ).toBe(true);
    expect(result.manifest.reviews).toHaveLength(2);
    expect(
      result.manifest.reviews?.every(
        (review) =>
          review.judgeId !== null &&
          review.judgeDisplayName.startsWith("匿名校验员") &&
          review.reviewerUserId === null,
      ),
    ).toBe(true);
  });

  it("keeps later-edition free signatures unbound from event judges", async () => {
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/自由署名作品.docx",
      minimalDocxTitled("自由署名作品", "自由署名作品正文".repeat(20)),
    );
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/第六届破晓第一轮评议表.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "夜航船"],
          ["《自由署名作品》", "这是自由临时署名评议，不应绑定 event_judge。"],
        ],
        "科幻组",
      ),
    );

    const result = await build("later-free-signature");
    expect(result.manifest.eventJudges).toHaveLength(0);
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]).toEqual(
      expect.objectContaining({
        judgeId: null,
        judgeDisplayName: "夜航船",
        reviewerUserId: null,
      }),
    );
  });

  it("anonymizes early-edition real names without leaking legacy labels", async () => {
    await put(
      "3.第三届破晓/匿名真名作品.docx",
      minimalDocxTitled("匿名真名作品", "匿名真名作品正文".repeat(20)),
    );
    await put(
      "3.第三届破晓/第三届评议表.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "IAmOuter"],
          ["《匿名真名作品》", "这是第三届真实姓名评委的评议正文。"],
        ],
        "评议",
      ),
    );

    const result = await build("early-real-name-anonymous");
    expect(result.manifest.eventJudges).toHaveLength(1);
    expect(result.manifest.eventJudges?.[0]?.judgePersonaAlias).toMatch(/^匿名校验员\d+$/u);
    expect(result.manifest.eventJudges?.[0]?.legacyReviewerLabel).toBeUndefined();
    expect(result.manifest.reviews?.[0]?.judgeDisplayName).toBe(
      result.manifest.eventJudges?.[0]?.judgePersonaAlias,
    );
  });

  it("does not create event judges from rule acknowledgment or header labels", async () => {
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/噪声标签作品.docx",
      minimalDocxTitled("噪声标签作品", "噪声标签作品正文".repeat(20)),
    );
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/第六届破晓第一轮评议表.xlsx",
      await buildXlsxFixture(
        [
          [
            "作品",
            "总体规则：1.此次活动分为两组",
            "特别鸣谢：感谢评委",
            "第一组",
            "评委ID",
            "原作者评议",
          ],
          [
            "《噪声标签作品》",
            "规则说明正文，不应当成为评委。",
            "鸣谢正文，不应当成为评委。",
            "分组正文，不应当成为评委。",
            "这是表头误标下的真实评议正文。",
            "这是原作者对改写作品的自由署名评议。",
          ],
        ],
        "科幻组",
      ),
    );

    const result = await build("non-judge-labels");
    expect(
      result.manifest.eventJudges?.some((judge) =>
        /总体规则|特别鸣谢|第一组|评委ID|原作者评议/u.test(
          `${judge.judgePersonaAlias}\u0000${judge.legacyReviewerLabel ?? ""}`,
        ),
      ),
    ).toBe(false);
    expect(result.manifest.reviews).toHaveLength(5);
    expect(
      result.manifest.reviews?.every(
        (review) => review.judgeDisplayName.trim().length > 0 && review.reviewerUserId === null,
      ),
    ).toBe(true);
    expect(
      result.manifest.reviews?.find((review) => review.judgeDisplayName === "原作者评议")?.judgeId,
    ).toBeNull();
  });

  it("does not guess a submission when the same event has ambiguous titles without a track hint", async () => {
    await put(
      "4.第四届破晓/奇幻组/同题.docx",
      minimalDocxTitled("同题", "奇幻组独立正文。".repeat(20)),
    );
    await put(
      "4.第四届破晓/科幻组/同题.docx",
      minimalDocxTitled("同题", "科幻组独立正文。".repeat(20)),
    );
    await put(
      "4.第四届破晓/评议.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "评议人1"],
          ["《同题》", "无法唯一归属的评议正文。"],
        ],
        "评议",
      ),
    );

    const result = await build("ambiguous-title");
    expect(result.manifest.works.filter((work) => work.title.startsWith("同题"))).toHaveLength(2);
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]?.submissionId).toBeNull();
  });

  it("records an unresolved review when substring candidates tie", async () => {
    await put(
      "4.第四届破晓/substring甲.docx",
      minimalDocxTitled("同题前缀甲", "甲正文".repeat(30)),
    );
    await put(
      "4.第四届破晓/substring乙.docx",
      minimalDocxTitled("同题前缀乙", "乙正文".repeat(30)),
    );
    await put(
      "4.第四届破晓/评议.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "评议人1"],
          ["《同题前缀》", "无法唯一映射的评议正文。".repeat(10)],
        ],
        "评议",
      ),
    );

    const result = await build("substring-tie");
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]?.submissionId).toBeNull();
    expect(result.manifest.unresolvedReviews).toEqual([
      expect.objectContaining({ workTitle: "同题前缀", reason: "ambiguous_title" }),
    ]);
  });

  it("falls back to the source track when a review work is unmatched", async () => {
    await put(
      "4.第四届破晓/科幻组评议.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "评议人1"],
          ["《不存在》", "未匹配作品的科幻组评议正文。"],
        ],
        "评议",
      ),
    );

    const result = await build("review-track-fallback");
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]?.submissionId).toBeNull();
    expect(result.manifest.reviews?.[0]?.trackId).toBe("legacy-4-scifi");
  });

  it("preserves reviews of all lengths", async () => {
    const bodies = [
      "这是一条很短的评议。",
      "稍长一些的评议二。",
      "这是第三条评议，长度介于两者之间。",
      "这是本场最长的一条评议正文。",
    ];
    for (const index of bodies.keys()) {
      await put(
        `4.第四届破晓/长篇测试${index + 1}.docx`,
        minimalDocxTitled(`长篇测试${index + 1}`, `独立正文${index + 1}。`.repeat(20)),
      );
    }
    await put(
      "4.第四届破晓/长篇评议.xlsx",
      await buildXlsxFixture(
        [["作品", "评议人1"], ...bodies.map((body, index) => [`《长篇测试${index + 1}》`, body])],
        "评议",
      ),
    );

    const result = await build("review-lengths");
    expect(result.manifest.reviews).toHaveLength(4);
  });

  it("uses each review sheet track before the source folder track", async () => {
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/科幻作品.docx",
      minimalDocxTitled(
        "科幻作品",
        "这是科幻组作品的独立正文内容，用于验证跨轨评议映射。".repeat(10),
      ),
    );
    await put(
      "6.第六届破晓/第六届破晓第一轮奇幻组/奇幻作品.docx",
      minimalDocxTitled(
        "奇幻作品",
        "这是奇幻组作品的独立正文内容，用于验证跨轨评议映射。".repeat(10),
      ),
    );
    await put(
      "6.第六届破晓/第六届破晓第一轮科幻组/第六届破晓第一轮评议表.xlsx",
      await buildMultiSheetXlsxFixture({
        科幻组: [
          ["作品", "评委甲"],
          ["《科幻作品》", "这是科幻组作品的真实评议正文，应该映射到科幻组投稿。"],
        ],
        奇幻组: [
          ["作品", "评委甲"],
          ["《奇幻作品》", "这是奇幻组作品的真实评议正文，应该映射到奇幻组投稿。"],
        ],
      }),
    );

    const result = await build("sheet-track-mapping");
    const scifiWork = result.manifest.works.find((work) => work.title === "科幻作品");
    const fantasyWork = result.manifest.works.find((work) => work.title === "奇幻作品");
    const scifiReview = result.manifest.reviews?.find(
      (review) => review.trackId === "legacy-6-scifi",
    );
    const fantasyReview = result.manifest.reviews?.find(
      (review) => review.trackId === "legacy-6-fantasy",
    );

    expect(scifiReview?.submissionId).toBe(
      result.manifest.submissions.find((submission) => submission.workId === scifiWork?.id)?.id,
    );
    expect(fantasyReview?.submissionId).toBe(
      result.manifest.submissions.find((submission) => submission.workId === fantasyWork?.id)?.id,
    );
    expect(result.manifest.unresolvedReviews).toHaveLength(0);
  });

  it("keeps original-author reviews as free-signature reviews", async () => {
    await put(
      "7.第七届破晓/2024冬活改写后稿/改编甲.docx",
      minimalDocxTitled(
        "改编甲",
        "这是改编作品的独立正文内容，用于验证原作者自由署名评议。".repeat(10),
      ),
    );
    await put(
      "7.第七届破晓/2024冬活改写后稿/2024写作组冬日活动表.xlsx",
      await buildXlsxFixture(
        [
          ["编号", "改写后文章", "原文章", "原作者评议", "评委甲"],
          [
            "1",
            "《改编甲》",
            "《原作甲》",
            "这是原作者对改编作品的评议正文，应该保持自由署名评议。",
            "这是评委对改编作品的真实评议正文，应该保持为评委评议。",
          ],
        ],
        "评议",
      ),
    );

    const result = await build("author-free-signature");
    expect(result.manifest.reviews).toHaveLength(2);
    const authorReview = result.manifest.reviews?.find(
      (review) => review.judgeDisplayName === "原作者评议",
    );
    expect(authorReview?.judgeId).toBeNull();
    expect(authorReview?.submissionId).not.toBeNull();
    expect(result.manifest.reviewPostscripts).toHaveLength(0);
    expect(
      result.manifest.eventJudges?.some((judge) => judge.judgePersonaAlias === "原作者评议"),
    ).toBe(false);
  });

  it("routes only explicit author replies to work-author postscripts", async () => {
    await put(
      "7.第七届破晓/2024冬活改写后稿/改编甲.docx",
      minimalDocxTitled(
        "改编甲",
        "这是改编作品的独立正文内容，用于验证原作者明确回复附言。".repeat(10),
      ),
    );
    await put(
      "7.第七届破晓/2024冬活改写后稿/2024写作组冬日活动表.xlsx",
      await buildXlsxFixture(
        [
          ["编号", "改写后文章", "原文章", "原作者回复", "评委甲"],
          [
            "1",
            "《改编甲》",
            "《原作甲》",
            "这是原作者对改编作品的明确回复正文，应该落为作者附言。",
            "这是评委对改编作品的真实评议正文，应该保持为评议。",
          ],
        ],
        "评议",
      ),
    );

    const result = await build("author-reply-postscript");
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]?.judgeDisplayName).not.toBe("原作者回复");
    expect(result.manifest.reviewPostscripts).toHaveLength(1);
    expect(result.manifest.reviewPostscripts?.[0]).toEqual(
      expect.objectContaining({
        reviewId: result.manifest.reviews?.[0]?.id,
        displayAlias: "原作者回复",
        isWorkAuthor: 1,
        contentText: expect.stringContaining("原作者对改编作品的明确回复"),
      }),
    );
  });

  it("keeps an explicit author reply as a free-signature review when no primary review exists", async () => {
    await put(
      "7.第七届破晓/2024冬活改写后稿/改编甲.docx",
      minimalDocxTitled(
        "改编甲",
        "这是改编作品的独立正文内容，用于验证无主评时的作者回复回退。".repeat(10),
      ),
    );
    await put(
      "7.第七届破晓/2024冬活改写后稿/2024写作组冬日活动表.xlsx",
      await buildXlsxFixture(
        [
          ["编号", "改写后文章", "原文章", "原作者回复"],
          [
            "1",
            "《改编甲》",
            "《原作甲》",
            "这是原作者对改编作品的明确回复正文，但没有可锚定的主评。",
          ],
        ],
        "评议",
      ),
    );

    const result = await build("author-reply-without-primary");
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]).toEqual(
      expect.objectContaining({
        judgeId: null,
        judgeDisplayName: "原作者回复",
        submissionId: expect.not.stringMatching(/^$/u),
      }),
    );
    expect(result.manifest.reviewPostscripts).toHaveLength(0);
    expect(result.manifest.unresolvedReviews).toHaveLength(0);
  });

  it("preserves short reviews instead of dropping them by length", async () => {
    await put(
      "4.第四届破晓/短评作品.docx",
      minimalDocxTitled("短评议", "这是短评议作品的独立正文内容。".repeat(20)),
    );
    await put(
      "4.第四届破晓/短评议表.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "评议人1", "评议人2", "评议人3", "评议人4", "评议人5"],
          ["《短评议》", "呃", "有没有官功能？", "很有意思", "看球不懂。", "同上。"],
        ],
        "评议",
      ),
    );

    const result = await build("short-reviews");
    expect(result.manifest.reviews?.map((review) => review.bodyMarkdown).sort()).toEqual(
      ["呃", "有没有官功能？", "很有意思", "看球不懂。", "同上。"].sort(),
    );
    expect(result.manifest.unresolvedReviews).toHaveLength(0);
  });

  it("imports vote rationale DOCX as reviews instead of works", async () => {
    await put(
      "1.第一届破晓/春节序曲.docx",
      minimalDocxTitled("春节序曲", "春节序曲作品正文，与投票理由汇总文档无关。".repeat(20)),
    );
    await put(
      "1.第一届破晓/圣猫.docx",
      minimalDocxTitled("圣猫", "圣猫作品正文，与投票理由汇总文档无关。".repeat(20)),
    );
    const reviewSourceId = "1.第一届破晓/第一届“破晓”奇幻组第四轮投票理由汇总.docx";
    await put(
      reviewSourceId,
      minimalDocxReview([
        "《春节序曲》：故事性强，设定贴近生活，叙事宏大。",
        "《圣猫》：结构安排详略得当，历史感与画面感兼具。",
      ]),
    );

    const result = await build("vote-rationale-review-source");
    expect(result.manifest.works).toHaveLength(2);
    expect(result.manifest.reviews).toHaveLength(2);
    expect(
      result.manifest.inventory.find((entry) => entry.sourceId === reviewSourceId)?.skipReason,
    ).toBe("converted_source");
    expect(
      result.manifest.reviews?.every((review) => review.legacySourceId.startsWith(reviewSourceId)),
    ).toBe(true);
  });

  it("classifies a vote rationale DOCX without review entries as non-work", async () => {
    const reviewSourceId = "1.第一届破晓/第一届“破晓”奇幻组第四轮投票理由汇总.docx";
    await put(reviewSourceId, minimalDocxReview(["仅行政说明，没有可抽取的评议正文。"]));

    const result = await build("vote-rationale-non-work");
    expect(result.manifest.works).toHaveLength(0);
    expect(result.manifest.reviews).toHaveLength(0);
    expect(
      result.manifest.inventory.find((entry) => entry.sourceId === reviewSourceId)?.skipReason,
    ).toBe("non_work");
  });

  it("keeps only substantive unmatched reviews with an auditable body hash", async () => {
    await put(
      "4.第四届破晓/已知作品.docx",
      minimalDocxTitled(
        "已知作品",
        "这是已知作品的独立正文内容，用于验证评议噪声过滤。".repeat(10),
      ),
    );
    await put(
      "4.第四届破晓/评议.xlsx",
      await buildXlsxFixture(
        [
          ["作品", "评议人1"],
          ["《未命名稿件》", "这是一条足够长的未命名稿件说明，不应该进入评议或未匹配审计。"],
          ["《不存在》", "这是一条真实但无法匹配的评议正文，应该保留在 unresolved 审计中。"],
          ["《已知作品》", "说明：这是一条足够长的说明文字，不应该成为评议正文。"],
        ],
        "评议",
      ),
    );

    const result = await build("unresolved-audit");
    expect(result.manifest.reviews).toHaveLength(1);
    expect(result.manifest.reviews?.[0]?.submissionId).toBeNull();
    expect(result.manifest.unresolvedReviews).toHaveLength(1);
    expect(result.manifest.unresolvedReviews?.[0]).toEqual(
      expect.objectContaining({
        workTitle: "不存在",
        reason: "unmatched_title",
        candidateCount: 0,
        bodySha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
        bodyExcerpt: expect.stringContaining("真实但无法匹配"),
        detail: expect.stringContaining("event_exact=0"),
      }),
    );
  });
});
