import { describe, expect, it } from "vitest";
import { buildXlsxFixture, buildZipFixture } from "../tools/legacy-migration/src/fixtures.js";
import {
  decodeLegacyArchiveName,
  normalizeArchivePath,
} from "../tools/legacy-migration/src/convert/archive.js";
import { convertDocx } from "../tools/legacy-migration/src/convert/docx.js";
import { convertPdf } from "../tools/legacy-migration/src/convert/pdf.js";
import { convertTxt, decodeTextBuffer } from "../tools/legacy-migration/src/convert/txt.js";
import { convertXlsx } from "../tools/legacy-migration/src/convert/xlsx.js";
import { mineLiteraryClock } from "../tools/legacy-migration/src/literary-clock.js";
import {
  applyParagraphLanguages,
  classifyParagraphLang,
  countPii,
  redactPii,
} from "../tools/legacy-migration/src/pii.js";
import { parseWxr } from "../tools/legacy-migration/src/wxr.js";

function makeDocx(): Uint8Array {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
</Relationships>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>测试标题</w:t></w:r></w:p>
<w:p><w:r><w:t>正文第一段</w:t></w:r></w:p>
<w:p><w:r><w:t>English paragraph only</w:t></w:r></w:p>
<w:p><w:r><w:t>联系QQ：123456789，电话13800138000，邮箱foo@example.com</w:t></w:r></w:p>
<w:p><w:r><w:txbxContent><w:p><w:r><w:t>文本框内容</w:t></w:r></w:p></w:txbxContent></w:r></w:p>
<w:p><w:r><m:oMath><m:r><m:t>x+y=z</m:t></m:r></m:oMath></w:r></w:p>
<w:p><w:r><w:t>脚注标记</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>
<w:sectPr/>
</w:body>
</w:document>`;
  const footnotes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:footnote w:id="-1"><w:p><w:r><w:t>separator</w:t></w:r></w:p></w:footnote>
<w:footnote w:id="1"><w:p><w:r><w:t>脚注内容</w:t></w:r></w:p></w:footnote>
</w:footnotes>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:creator>真名张三</dc:creator>
<cp:lastModifiedBy>真名李四</cp:lastModifiedBy>
</cp:coreProperties>`;

  return buildZipFixture({
    "[Content_Types].xml": contentTypes,
    "_rels/.rels": rels,
    "word/document.xml": document,
    "word/_rels/document.xml.rels": documentRels,
    "word/footnotes.xml": footnotes,
    "docProps/core.xml": core,
  });
}

function makeWorkbook(rows: readonly (readonly (string | number | null)[])[]): Promise<Uint8Array> {
  return buildXlsxFixture(rows);
}

describe("docx conversion", () => {
  it("keeps textbox, math and footnote text but drops core.xml real names", async () => {
    const result = await convertDocx(makeDocx(), {
      sourceId: "1.第一届破晓/测试.docx",
      fallbackTitle: "测试",
    });

    expect(result.title).toBe("测试标题");
    expect(result.text).toContain("正文第一段");
    expect(result.text).toContain("文本框内容");
    expect(result.text).toContain("x+y=z");
    expect(result.text).toContain("脚注内容");
    expect(result.html).toContain("文本框内容");
    expect(result.html).toContain("x+y=z");
    expect(result.html).toContain('lang="en"');
    expect(result.html).toContain("English paragraph only");
    expect(result.html).not.toContain("真名张三");
    expect(result.html).not.toContain("真名李四");
    expect(result.text).not.toContain("真名张三");
    expect(result.text).not.toContain("123456789");
    expect(result.text).not.toContain("13800138000");
    expect(result.text).not.toContain("foo@example.com");
    expect(result.report.highRiskFindings).toBe(0);
    expect(result.report.lowRiskMasked).toBeGreaterThanOrEqual(3);
    expect(result.report.findings.some((finding) => finding.kind === "real_name")).toBe(true);
    expect(result.piiFindings.length).toBeGreaterThan(0);
  });

  it("rejects non-zip bytes as unsupported_type", async () => {
    await expect(
      convertDocx(new Uint8Array([1, 2, 3]), { sourceId: "bad.docx", fallbackTitle: "bad" }),
    ).rejects.toMatchObject({ reason: "unsupported_type" });
  });
});

describe("PII redaction", () => {
  it("removes QQ, phone and email and masks findings", () => {
    const result = redactPii(
      "QQ：123456789 手机 13800138000 邮箱 writer@example.com",
      "fixture.txt",
    );
    expect(result.report.highRiskFindings).toBe(0);
    expect(result.report.lowRiskMasked).toBe(3);
    expect(countPii(result.text)).toEqual({ qq: 0, phone: 0, email: 0 });
    expect(result.text).toContain("〔已隐去〕");
    expect(result.report.findings.map((finding) => finding.kind)).toEqual(["qq", "phone", "email"]);
    expect(result.report.findings[0]?.masked).toBe("qq:***6789");
    expect(result.report.findings[2]?.masked).toBe("email:w***@example.com");
  });

  it("classifies English, undetermined and Chinese paragraphs", () => {
    expect(classifyParagraphLang("This is an English paragraph.")).toBe("en");
    expect(classifyParagraphLang("Привет мир, это текст")).toBe("und");
    expect(classifyParagraphLang("这是一个中文段落")).toBeNull();
    expect(applyParagraphLanguages("<p>Hello world</p><p>中文</p>")).toContain('<p lang="en">');
  });
});

describe("xlsx classification", () => {
  it("skips word-frequency workbooks", async () => {
    const buffer = await makeWorkbook([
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
    ]);
    const sheet = await convertXlsx(buffer, {
      sourceId: "9.第九届破晓/怪胎.xlsx",
      fileName: "怪胎.xlsx",
      fallbackTitle: "怪胎",
    });
    expect(sheet.kind).toBe("word_frequency");
    expect(sheet.html).toBe("");
    expect(sheet.workTitles).toEqual([]);
  });

  it("extracts transposed review titles and comments without importing reviews", async () => {
    const buffer = await makeWorkbook([
      ["作品", "评论人①", "评论人②"],
      ["北方", "结构完整，语言克制，结尾有余味。", "人物动机略薄，但整体成立。"],
      ["南方", "意象漂亮，节奏稍慢，仍然值得一读。", "叙述视角切换自然，完成度很高。"],
      ["西方", "对话生动，结尾略仓促，期待修改。", "世界观有趣，细节可以再扎实。"],
    ]);
    const sheet = await convertXlsx(buffer, {
      sourceId: "10.第十届破晓/评议表.xlsx",
      fileName: "第十届破晓新月一轮评议表.xlsx",
      fallbackTitle: "评议表",
    });
    expect(sheet.kind).toBe("review");
    expect(sheet.workTitles).toEqual(expect.arrayContaining(["北方", "南方", "西方"]));
    expect(sheet.comments.length).toBeGreaterThanOrEqual(6);
    expect(sheet.comments[0]?.text).not.toContain("评论人");
  });

  it("skips D73 rule sheets only for spreadsheets", async () => {
    const buffer = await makeWorkbook([
      ["分组", "作品"],
      ["A", "猜作者活动"],
    ]);
    const sheet = await convertXlsx(buffer, {
      sourceId: "8.第八届破晓/2025冬活！猜作者表.xlsx",
      fileName: "2025冬活！猜作者表.xlsx",
      fallbackTitle: "猜作者表",
    });
    expect(sheet.kind).toBe("rule_sheet");
  });
});

describe("archive and text helpers", () => {
  it("decodes legacy archive names and normalizes traversal", () => {
    const utf8Bytes = new TextEncoder().encode("第四届破晓/奇幻组/测试.docx");
    const mojibake = String.fromCharCode(...utf8Bytes);
    expect(decodeLegacyArchiveName(mojibake)).toBe("第四届破晓/奇幻组/测试.docx");
    expect(normalizeArchivePath("a\\b\\..\\c\\d.docx")).toBe("a/c/d.docx");
  });

  it("decodes GB18030 text when UTF-8 is invalid", () => {
    const decoded = decodeTextBuffer(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]));
    expect(decoded).toEqual({ text: "中文", encoding: "gb18030" });
  });

  it("converts txt and redacts PII", () => {
    const result = convertTxt(new TextEncoder().encode("第一段。\n\n第二段，QQ：123456789。"), {
      sourceId: "5.第五届破晓/番外.txt",
      fallbackTitle: "番外",
    });
    expect(result.html).toContain("<p>第一段。</p>");
    expect(result.html).not.toContain("123456789");
    expect(result.report.highRiskFindings).toBe(0);
  });
});

describe("literary clock", () => {
  it("mines time phrases with contexts and maps them to HH:mm", () => {
    const entries = mineLiteraryClock(
      [
        {
          id: "work-1",
          slug: "legacy-1-x",
          title: "测试作品",
          authorDisplayText: "佚名",
          text: "子时，灯还亮着。凌晨三点，他醒来。正午的钟声落下。18:45 我们出发。",
        },
      ],
      { minEntries: 1, perWorkLimit: 10 },
    );
    expect(entries).toHaveLength(4);
    const byPhrase = new Map(entries.map((entry) => [entry.matchedTimePhrase, entry]));
    expect(byPhrase.get("子时")?.time).toBe("00:00");
    expect(byPhrase.get("凌晨三点")?.time).toBe("03:00");
    expect(byPhrase.get("正午")?.time).toBe("12:00");
    expect(byPhrase.get("18:45")?.time).toBe("18:45");
    expect(byPhrase.get("子时")?.quoteAfter).toContain("灯还亮着");
    expect(entries.every((entry) => entry.workId === "work-1")).toBe(true);
  });

  it("synthesizes deterministic fallback entries when no time phrase exists", () => {
    const works = [
      {
        id: "work-2",
        slug: "legacy-2-y",
        title: "无时刻作品",
        authorDisplayText: null,
        text: "这是一段没有任何时间短语的普通叙述。它应该被合成一条兜底条目。",
      },
    ];
    const first = mineLiteraryClock(works, { minEntries: 2, perWorkLimit: 10 });
    const second = mineLiteraryClock(works, { minEntries: 2, perWorkLimit: 10 });
    expect(first).toHaveLength(2);
    expect(first).toEqual(second);
    expect(first[0]?.matchedTimePhrase).toBe("（时刻佚失）");
    expect(first[0]?.time).toMatch(/^\d{2}:\d{2}$/u);
    // 契约要求未知时刻按 (index * 37) % 24:00 整点铺开。
    expect(first[0]?.time.endsWith(":00")).toBe(true);
  });

  it("preserves playful shichen puns, mines diurnal period imagery, parses 晚间 PM times, and caps bare 一点", () => {
    const works = [
      {
        id: "w-pun",
        slug: "pun-work",
        title: "镜中人",
        authorDisplayText: "甲",
        text: "正要离开镜子时，她忽然听见晚间五点十七分的钟声。破晓之前，风吹过长廊。",
      },
      {
        id: "w-log",
        slug: "log-work",
        title: "无正文日志",
        authorDisplayText: "乙",
        text: "[2052年11月25日 10:44]\n2024/1/19 22:35 晴",
      },
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `w-yd-${idx}`,
        slug: `yd-${idx}`,
        title: `一点测试${idx}`,
        authorDisplayText: "丙",
        text: `他沉默片刻，觉得自己还是冷静一点更好，第${idx}次抬头看窗外。`,
      })),
    ];
    const entries = mineLiteraryClock(works, {
      minEntries: 1,
      perWorkLimit: 10,
      maxPerBarePhrase: 3,
    });
    const mirror = entries.find((e) => e.workSlug === "pun-work" && e.matchedTimePhrase === "子时");
    expect(mirror?.precision).toBe("shichen");
    expect(mirror?.time).toBe("00:00");
    const eveningPm = entries.find((e) => e.matchedTimePhrase === "晚间五点十七分");
    expect(eveningPm?.time).toBe("17:17");
    expect(eveningPm?.twelveHour).toBeUndefined();
    const dawn = entries.find((e) => e.matchedTimePhrase === "破晓");
    expect(dawn?.precision).toBe("period");
    expect(dawn?.period).toBe("dawn");
    expect(entries.some((e) => e.workSlug === "log-work")).toBe(false);
    const yidianEntries = entries.filter((e) => e.matchedTimePhrase === "一点");
    expect(yidianEntries).toHaveLength(3);
    expect(yidianEntries.every((e) => e.time === "01:00" && e.twelveHour === true)).toBe(true);
  });
});

describe("wxr normalization", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:wp="http://wordpress.org/export/1.2/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
<item>
<title>甲作品</title>
<link>https://old.example.com/?p=12</link>
<wp:post_id>12</wp:post_id>
<wp:post_type>post</wp:post_type>
<dc:creator>作者甲</dc:creator>
<wp:post_date>2020-01-02 03:04:05</wp:post_date>
<wp:comment><wp:comment_id>1</wp:comment_id><wp:comment_parent>0</wp:comment_parent><wp:comment_author>读者A</wp:comment_author><wp:comment_content>写得很好</wp:comment_content><wp:comment_date>2020-01-03 00:00:00</wp:comment_date><wp:comment_approved>1</wp:comment_approved></wp:comment>
<wp:comment><wp:comment_id>2</wp:comment_id><wp:comment_parent>1</wp:comment_parent><wp:comment_author>读者B</wp:comment_author><wp:comment_content>同意楼上</wp:comment_content><wp:comment_date>2020-01-04 00:00:00</wp:comment_date><wp:comment_approved>1</wp:comment_approved></wp:comment>
</item>
<item>
<title>独存公告</title>
<link>https://old.example.com/index.php/2021/01/01/notice/</link>
<wp:post_id>99</wp:post_id>
<wp:post_type>post</wp:post_type>
<dc:creator>破晓编辑室</dc:creator>
<content:encoded><![CDATA[<p>公告正文</p>]]></content:encoded>
</item>
</channel>
</rss>`;

  it("flattens nested comments and normalizes ?p= links", () => {
    const result = parseWxr(xml, [{ id: "work-1", slug: "legacy-1-abcdefgh", title: "甲作品" }]);
    expect(result.comments).toHaveLength(2);
    expect(result.comments[1]?.contentHtml).toContain("@读者A");
    expect(result.comments[0]?.workId).toBe("work-1");
    expect(result.salonPosts).toHaveLength(1);
    expect(result.salonPosts[0]?.channel).toBe("threads");
    expect(result.salonPosts[0]?.referencedWorkIdsJson).toBe("[]");
    const redirect = result.redirects.find((item) => item.oldPath === "/p/12");
    expect(redirect?.newPath).toBe("/works/legacy-1-abcdefgh");
    expect(redirect?.statusCode).toBe(301);
    expect(result.redirects.some((item) => item.oldPath === "/2021/01/01/notice")).toBe(true);
  });

  it("returns empty arrays when the WXR file is absent", () => {
    expect(parseWxr("", [])).toEqual({ comments: [], salonPosts: [], redirects: [] });
  });
});

describe("P3 hardening — WXR redaction and PDF text", () => {
  it("redacts high-risk contact details in WXR titles, authors and comment names", () => {
    const piiXml = `<rss><channel>
<item>
<title>甲作品</title>
<link>https://old.example.com/?p=1</link>
<wp:post_id>1</wp:post_id>
<wp:post_type>post</wp:post_type>
<dc:creator>作者甲</dc:creator>
<wp:comment><wp:comment_id>1</wp:comment_id><wp:comment_parent>0</wp:comment_parent><wp:comment_author>读者 QQ 123456789</wp:comment_author><wp:comment_content>联系我 QQ 987654321</wp:comment_content><wp:comment_date>2020-01-03 00:00:00</wp:comment_date><wp:comment_approved>1</wp:comment_approved></wp:comment>
</item>
<item>
<title>公告 QQ 111222333</title>
<link>https://old.example.com/notice/</link>
<wp:post_id>2</wp:post_id>
<wp:post_type>post</wp:post_type>
<dc:creator>编辑 QQ 444555666</dc:creator>
<content:encoded><![CDATA[<p>正文</p>]]></content:encoded>
</item>
</channel></rss>`;
    const result = parseWxr(piiXml, [{ id: "work-1", slug: "legacy-1-abcdefgh", title: "甲作品" }]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("123456789");
    expect(serialized).not.toContain("987654321");
    expect(serialized).not.toContain("111222333");
    expect(serialized).not.toContain("444555666");
    expect(result.comments).toHaveLength(1);
    expect(result.salonPosts).toHaveLength(1);
  });

  it("keeps PDF text as the FTS source while rendering no HTML body", async () => {
    const document = await convertPdf(
      new Uint8Array([1, 2, 3]),
      {
        sourceId: "2.第二届破晓/Amplification.pdf",
        fallbackTitle: "Amplification",
      },
      () => "第一行 正文 第二行 正文",
    );
    expect(document.html).toBe("");
    expect(document.layoutPreset).toBe("pdf_spread");
    expect(document.text).toContain("第一行");
    expect(document.wordCount).toBeGreaterThan(0);
  });
});
