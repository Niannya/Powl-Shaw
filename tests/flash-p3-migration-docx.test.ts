import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { buildZipFixture } from "../tools/legacy-migration/src/fixtures.js";
import { convertDocx } from "../tools/legacy-migration/src/convert/docx.js";
import { convertOffice, sofficePath } from "../tools/legacy-migration/src/convert/office.js";
import { sha256Hex } from "../tools/legacy-migration/src/ids.js";

const toolRequire = createRequire(
  new URL("../tools/legacy-migration/package.json", import.meta.url),
);
const { zipSync, strToU8 } = toolRequire("fflate") as {
  zipSync(files: Readonly<Record<string, Uint8Array>>): Uint8Array;
  strToU8(value: string): Uint8Array;
};

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function makeTextReviewDocx(paragraphs: readonly string[]): Uint8Array {
  const body = paragraphs
    .map((paragraph) => {
      const escaped = paragraph
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      return `<w:p><w:r><w:t>${escaped}</w:t></w:r></w:p>`;
    })
    .join("\n");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
${body}
<w:sectPr/>
</w:body>
</w:document>`;
  return buildZipFixture({
    "[Content_Types].xml": CONTENT_TYPES,
    "_rels/.rels": ROOT_RELS,
    "word/document.xml": document,
  });
}

function makeReviewDocx(): Uint8Array {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>奇幻组第四轮评审投票理由</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>胜者组</w:t></w:r></w:p></w:tc></w:tr>
<w:tr>
<w:tc><w:p><w:r><w:t>第一组</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>春节序曲</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>故事性强；“年”的设定吸引人；结尾的讽刺略显突兀。</w:t></w:r></w:p></w:tc>
</w:tr>
<w:tr>
<w:tc><w:p><w:r><w:t/></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>B2</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>圣猫</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>描写叙事非常细腻；故事单薄；有些句子华而不实。</w:t></w:r></w:p></w:tc>
</w:tr>
<w:tr>
<w:tc><w:p><w:r><w:t>败者组</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>第二组</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>金羽毛笔传奇</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t/></w:r></w:p></w:tc>
</w:tr>
</w:tbl>
<w:sectPr/>
</w:body>
</w:document>`;
  return buildZipFixture({
    "[Content_Types].xml": CONTENT_TYPES,
    "_rels/.rels": ROOT_RELS,
    "word/document.xml": document,
  });
}

function makeImageDocx(image: Uint8Array, mimeType = "image/png", extension = "png"): Uint8Array {
  const fileName = `image1.${extension}`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="${extension}" ContentType="${mimeType}"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${fileName}"/>
</Relationships>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>带插图的作品</w:t></w:r></w:p>
<w:p><w:r><w:drawing>
<wp:inline>
<wp:extent cx="9525" cy="9525"/>
<wp:docPr id="1" name="Picture 1" descr="测试插图"/>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:pic>
<pic:nvPicPr><pic:cNvPr id="1" name="${fileName}"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
</pic:pic>
</a:graphicData></a:graphic>
</wp:inline>
</w:drawing></w:r></w:p>
<w:p><w:r><w:t>正文。</w:t></w:r></w:p>
<w:sectPr/>
</w:body>
</w:document>`;
  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(ROOT_RELS),
    "word/document.xml": strToU8(document),
    "word/_rels/document.xml.rels": strToU8(documentRels),
    [`word/media/${fileName}`]: image,
  });
}

function makeHyperlinkDocx(fieldUrl: string, fieldSuffix = '\\t "_blank"'): Uint8Array {
  const xmlUrl = fieldUrl.replace(/&/g, "&amp;");
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/normal" TargetMode="External"/>
</Relationships>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<w:body>
<w:p>
<w:r><w:fldChar w:fldCharType="begin"/></w:r>
<w:r><w:instrText xml:space="preserve"> HYPERLINK "${xmlUrl}" ${fieldSuffix} </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:t>字段链接</w:t></w:r>
<w:r><w:fldChar w:fldCharType="end"/></w:r>
</w:p>
<w:p><w:hyperlink r:id="rId1"><w:r><w:t>普通链接</w:t></w:r></w:hyperlink></w:p>
<w:sectPr/>
</w:body>
</w:document>`;
  return zipSync({
    "[Content_Types].xml": strToU8(CONTENT_TYPES),
    "_rels/.rels": strToU8(ROOT_RELS),
    "word/document.xml": strToU8(document),
    "word/_rels/document.xml.rels": strToU8(documentRels),
  });
}

describe("docx review extraction", () => {
  it("extracts review table rows as stable reviewEntries", async () => {
    const result = await convertDocx(makeReviewDocx(), {
      sourceId: "1.第一届破晓/第一届“破晓”奇幻组第四轮投票理由汇总.docx",
      fallbackTitle: "投票理由",
    });

    expect(result.reviewEntries).toHaveLength(2);
    expect(result.reviewEntries?.map((entry) => entry.workTitle)).toEqual(["春节序曲", "圣猫"]);
    expect(result.reviewEntries?.[0]?.text).toContain("故事性强");
    expect(result.reviewEntries?.[1]?.text).toContain("故事单薄");
    expect(result.reviewEntries?.[0]?.cellKey).toContain("table:0:row:1");
    expect(result.reviewEntries?.every((entry) => entry.sheetName === "DOCX评议")).toBe(true);
  });

  it("extracts non-table text reviews and redacts contact PII", async () => {
    const result = await convertDocx(
      makeTextReviewDocx([
        "第一届“破晓”决赛评议表",
        "《红楼梦》：",
        "1. 人物关系梳理很细，联系方式 QQ：123456789。",
      ]),
      {
        sourceId: "1.第一届破晓/第一届“破晓”决赛评议表.docx",
        fallbackTitle: "第一届“破晓”决赛评议表",
      },
    );

    expect(result.reviewEntries).toHaveLength(1);
    expect(result.reviewEntries?.[0]).toMatchObject({
      workTitle: "红楼梦",
      reviewerLabel: "DOCX评议",
      sheetName: "DOCX评议",
    });
    expect(result.reviewEntries?.[0]?.text).toContain("〔已隐去〕");
    expect(result.reviewEntries?.[0]?.text).not.toContain("123456789");
  });

  it("does not treat ordinary work tables as reviewEntries", async () => {
    const result = await convertDocx(makeReviewDocx(), {
      sourceId: "1.第一届破晓/普通作品.docx",
      fallbackTitle: "普通作品",
    });

    expect(result.reviewEntries).toEqual([]);
  });
});

describe("docx inline images", () => {
  it("preserves inline image bytes and registrable metadata", async () => {
    const png = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const result = await convertDocx(makeImageDocx(png), {
      sourceId: "1.第一届破晓/带插图的作品.docx",
      fallbackTitle: "带插图的作品",
    });

    expect(result.inlineImages).toHaveLength(1);
    const image = result.inlineImages?.[0];
    expect(image?.mimeType).toBe("image/png");
    expect(image?.byteSize).toBe(png.byteLength);
    expect(image?.sha256).toBe(sha256Hex(png));
    expect(image?.fileName).toMatch(/\.png$/u);
    expect(Buffer.from(image?.data ?? new Uint8Array()).equals(Buffer.from(png))).toBe(true);
  });

  it("does not extract SVG inline images", async () => {
    const svg = new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const result = await convertDocx(makeImageDocx(svg, "image/svg+xml", "svg"), {
      sourceId: "1.第一届破晓/带SVG的作品.docx",
      fallbackTitle: "带SVG的作品",
    });

    expect(result.html).toContain("data:image/svg+xml");
    expect(result.inlineImages).toEqual([]);
  });
});

describe("docx conversion residue hygiene", () => {
  it("removes private-use and replacement characters from text and HTML", async () => {
    const result = await convertDocx(makeTextReviewDocx(["前\uE000文\uFFFD", "后段"]), {
      sourceId: "1.第一届破晓/残留字符.docx",
      fallbackTitle: "残留字符",
    });

    expect(result.text).toContain("前文");
    expect(result.text).toContain("后段");
    expect(result.text).not.toMatch(/[\uE000-\uF8FF\uFFFD]/u);
    expect(result.html).not.toMatch(/[\uE000-\uF8FF\uFFFD]/u);
  });
});

describe("docx hyperlink field repair", () => {
  it("keeps only the first field URL and adds safe blank-target attributes", async () => {
    const result = await convertDocx(makeHyperlinkDocx("https://example.com/field?x=1&y=2"), {
      sourceId: "1.第一届破晓/字段链接.docx",
      fallbackTitle: "字段链接",
    });

    expect(result.html).toContain(
      'href="https://example.com/field?x=1&amp;y=2" target="_blank" rel="noopener noreferrer nofollow"',
    );
    expect(result.html).not.toContain("&quot;_blank");
  });

  it("repairs field links polluted by a second quoted target URL", async () => {
    const result = await convertDocx(
      makeHyperlinkDocx("https://example.com/first", '\\t "https://example.com/second/_blank"'),
      { sourceId: "1.第一届破晓/第二字段链接.docx", fallbackTitle: "第二字段链接" },
    );

    expect(result.html).toContain(
      'href="https://example.com/first" target="_blank" rel="noopener noreferrer nofollow"',
    );
    expect(result.html).not.toContain("second/_blank");
  });

  it("does not rewrite ordinary relationship hyperlinks", async () => {
    const result = await convertDocx(makeHyperlinkDocx("https://example.com/field?x=1&y=2"), {
      sourceId: "1.第一届破晓/字段链接.docx",
      fallbackTitle: "字段链接",
    });

    expect(result.html).toContain('href="https://example.com/normal">普通链接</a>');
    expect(result.html).not.toContain('href="https://example.com/normal" target=');
  });

  it("does not turn a polluted javascript field into an unsafe link", async () => {
    const result = await convertDocx(makeHyperlinkDocx("javascript:alert(1)"), {
      sourceId: "1.第一届破晓/危险字段链接.docx",
      fallbackTitle: "危险字段链接",
    });

    expect(result.html).not.toContain("javascript:");
    expect(result.html).not.toContain('target="_blank"');
  });
});

const legacySourceRoot = process.env.LEGACY_SOURCE_ROOT ?? "";
const describeRealFixtures = legacySourceRoot ? describe : describe.skip;
const describeRealOfficeFixtures =
  legacySourceRoot && existsSync(sofficePath()) ? describe : describe.skip;

function collectDocxFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const filePath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectDocxFiles(filePath));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".docx")) files.push(filePath);
  }
  return files;
}

describeRealFixtures("real legacy DOCX hyperlink fields", () => {
  it("repairs the fifth-five tower field hyperlink", async () => {
    const relativePath =
      "1.第一届破晓/奇幻组/第一届破晓·半决赛（第五轮）/第一组/奇幻组半决赛第一组B2《五十五号海上塔》.docx";
    const filePath = join(legacySourceRoot, relativePath);
    expect(existsSync(filePath)).toBe(true);

    const result = await convertDocx(new Uint8Array(readFileSync(filePath)), {
      sourceId: relativePath,
      fallbackTitle: "五十五号海上塔",
    });

    expect(result.html).toContain(
      'href="https://zhuanlan.zhihu.com/p/35408569" target="_blank" rel="noopener noreferrer nofollow"',
    );
    expect(result.html).not.toContain("&quot;_blank");
  });

  it("leaves no polluted field hrefs across the real DOCX corpus", async () => {
    const files = collectDocxFiles(legacySourceRoot);
    expect(files.length).toBeGreaterThan(0);
    const failures: string[] = [];
    let converted = 0;

    for (const filePath of files) {
      const bytes = readFileSync(filePath);
      if (bytes.subarray(0, 2).toString("ascii") !== "PK") continue;
      const sourceId = relative(legacySourceRoot, filePath).replaceAll("\\", "/");
      const result = await convertDocx(new Uint8Array(bytes), {
        sourceId,
        fallbackTitle: sourceId,
      });
      converted += 1;
      const pollutedHref = result.html.match(/<a\b[^>]*href="[^"]*_blank[^"]*"/iu)?.[0];
      if (pollutedHref !== undefined) failures.push(`${sourceId}: ${pollutedHref}`);
    }

    expect(converted).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  }, 60_000);
});

describeRealFixtures("real legacy DOCX conversion residue hygiene", () => {
  it.each([
    "8.第八届破晓/第八届破晓第一轮/八届破晓一轮科幻/（新稿）勇者的第三十九次屠龙.docx",
    "9.第九届破晓/第九届破晓第一轮/九届破晓一轮科幻/SFA-749.docx",
  ])("removes private-use and replacement characters from %s", async (relativePath) => {
    const filePath = join(legacySourceRoot, relativePath);
    expect(existsSync(filePath)).toBe(true);

    const result = await convertDocx(new Uint8Array(readFileSync(filePath)), {
      sourceId: relativePath,
      fallbackTitle: relativePath,
    });

    expect(result.text.length).toBeGreaterThan(0);
    expect(result.text).not.toMatch(/[\uE000-\uF8FF\uFFFD]/u);
    expect(result.html).not.toMatch(/[\uE000-\uF8FF\uFFFD]/u);
  });
});

describeRealFixtures("real legacy DOCX text reviews", () => {
  it("extracts named final reviewers without biographies, ratings or vote results", async () => {
    const relativePath = "1.第一届破晓/评议表（暂不处理）/第一届“破晓”决赛特邀评委评议表.docx";
    const result = await convertDocx(
      new Uint8Array(readFileSync(join(legacySourceRoot, relativePath))),
      {
        sourceId: relativePath,
        fallbackTitle: "第一届“破晓”决赛特邀评委评议表",
      },
    );

    expect(result.reviewEntries).toHaveLength(14);
    expect(new Set(result.reviewEntries?.map((entry) => entry.reviewerLabel))).toEqual(
      new Set(["阿缺", "李雷", "钟天心", "张羿"]),
    );
    const text = result.reviewEntries?.map((entry) => entry.text).join("\n") ?? "";
    expect(text).not.toContain("特邀评委：");
    expect(text).not.toContain("投票结果：");
    expect(text).not.toMatch(/(?:^|\s)[一二三四五六七八九十]\s*星/u);
  });

  it("extracts plain-title final reviews with numbered comments", async () => {
    const relativePath = "1.第一届破晓/评议表（暂不处理）/第一届“破晓”决赛评议表.docx";
    const result = await convertDocx(
      new Uint8Array(readFileSync(join(legacySourceRoot, relativePath))),
      {
        sourceId: relativePath,
        fallbackTitle: "第一届“破晓”决赛评议表",
      },
    );

    expect(result.reviewEntries).toHaveLength(4);
    expect(result.reviewEntries?.map((entry) => entry.workTitle)).toEqual(
      expect.arrayContaining(["红楼梦", "猫", "陨星骑士", "推荐死法"]),
    );
    expect(result.reviewEntries?.[0]?.text).toMatch(/1\./u);
    expect(result.reviewEntries?.[0]?.text).toMatch(/4\./u);
  });

  it("extracts second-round A/B works and numbered evaluations", async () => {
    const relativePath = "2.第二届破晓/评议表及其他（暂不处理）/第二届“破晓”奇幻组决赛评议表.docx";
    const result = await convertDocx(
      new Uint8Array(readFileSync(join(legacySourceRoot, relativePath))),
      {
        sourceId: relativePath,
        fallbackTitle: "第二届“破晓”奇幻组决赛评议表",
      },
    );

    expect(result.reviewEntries).toHaveLength(5);
    expect(result.reviewEntries?.map((entry) => entry.workTitle)).toEqual(
      expect.arrayContaining(["开裂", "世界上最后一场雨"]),
    );
    expect(result.reviewEntries?.map((entry) => entry.reviewerLabel)).toEqual(
      expect.arrayContaining(["评价1", "评价2", "评价3"]),
    );
    expect(result.reviewEntries?.map((entry) => entry.text).join("\n")).not.toContain("评审：");
  });

  it("extracts second-round fourth-round A/B/C/D works and evaluations", async () => {
    const relativePath =
      "2.第二届破晓/评议表及其他（暂不处理）/第二届“破晓”奇幻组第四轮评议表.docx";
    const result = await convertDocx(
      new Uint8Array(readFileSync(join(legacySourceRoot, relativePath))),
      {
        sourceId: relativePath,
        fallbackTitle: "第二届“破晓”奇幻组第四轮评议表",
      },
    );

    expect(result.reviewEntries).toHaveLength(10);
    expect(result.reviewEntries?.map((entry) => entry.workTitle)).toEqual(
      expect.arrayContaining(["罪人", "普通的勇者故事", "预言家", "巨大的沉默"]),
    );
    expect(result.reviewEntries?.map((entry) => entry.text).join("\n")).not.toContain("总分：");
  });

  it("extracts SFW editor bracket comments", async () => {
    const relativePath = "3.第三届破晓/评议表（暂不处理）/第三届“破晓”SFW编辑评议意见.docx";
    const result = await convertDocx(
      new Uint8Array(readFileSync(join(legacySourceRoot, relativePath))),
      {
        sourceId: relativePath,
        fallbackTitle: "第三届“破晓”SFW编辑评议意见",
      },
    );

    expect(result.reviewEntries).toHaveLength(8);
    expect(new Set(result.reviewEntries?.map((entry) => entry.reviewerLabel))).toEqual(
      new Set(["阿吾", "迟卉"]),
    );
    expect(result.reviewEntries?.map((entry) => entry.workTitle)).toEqual(
      expect.arrayContaining(["伞下的马基雅维利", "七日", "坠入天堂", "西比拉"]),
    );
    expect(result.reviewEntries?.every((entry) => !entry.text.includes("】"))).toBe(true);
  });
});

describeRealOfficeFixtures("real legacy DOC text reviews", () => {
  it("extracts the third-round DOC lettered works and numbered evaluations", async () => {
    const relativePath = "2.第二届破晓/评议表及其他（暂不处理）/第二届“破晓”奇幻组第三轮评议表.doc";
    const filePath = join(legacySourceRoot, relativePath);
    expect(existsSync(filePath)).toBe(true);

    const result = await convertOffice(new Uint8Array(readFileSync(filePath)), {
      sourceId: relativePath,
      fileName: relativePath,
      fallbackTitle: "第二届“破晓”奇幻组第三轮评议表",
    });

    expect(result.reviewEntries).toHaveLength(9);
    expect(result.reviewEntries?.map((entry) => entry.workTitle)).toEqual(
      expect.arrayContaining(["金星古菌", "宇宙最后的餐馆", "镜中见", "弗纳的瘢痕", "月"]),
    );
    expect(result.reviewEntries?.filter((entry) => entry.workTitle === "弗纳的瘢痕")).toHaveLength(
      1,
    );
    expect(result.reviewEntries?.map((entry) => entry.text).join("\n")).not.toContain("总分：");
  }, 30_000);
});

it("rejects malformed UTF-8 bytes in word/document.xml before residue cleanup", async () => {
  const documentXml = new Uint8Array([
    ...strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        "<w:body><w:p><w:r><w:t>before",
    ),
    0xff,
    0xfe,
    0x80,
    ...strToU8("after</w:t></w:r></w:p></w:body></w:document>"),
  ]);
  const docx = zipSync({
    "[Content_Types].xml": strToU8(CONTENT_TYPES),
    "_rels/.rels": strToU8(ROOT_RELS),
    "word/document.xml": documentXml,
  });

  await expect(
    convertDocx(docx, { sourceId: "malformed.docx", fallbackTitle: "Malformed" }),
  ).rejects.toMatchObject({
    name: "ConversionError",
    reason: "unsupported_type",
    message: expect.stringMatching(/word\/document\.xml.*UTF-8/),
  });
});
