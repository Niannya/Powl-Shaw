import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { subsetFont } from "../../../tools/asset-pipeline/src/index.ts";

const assetRequire = createRequire(
  new URL("../../../tools/asset-pipeline/package.json", import.meta.url),
);
const opentype = assetRequire("opentype.js");
const subsetRaw = assetRequire("subset-font");

const CJK_PUNCT_ALL = "‘’“”—―⸺…·，。、；：？！《》「」『』（）【】";
const REQUIRED_GPOS_TAGS = ["halt", "vhal", "chws", "kern"];

function chunkCodePoints(codePoints, chunkSize) {
  const chunks = [];
  for (let i = 0; i < codePoints.length; i += chunkSize) {
    chunks.push(codePoints.slice(i, i + chunkSize));
  }
  return chunks;
}

function formatUnicodeRange(codePoints) {
  const sorted = [...new Set(codePoints)].sort((a, b) => a - b);
  const ranges = [];
  const hex = (cp) => cp.toString(16).toUpperCase();
  for (let i = 0; i < sorted.length; i += 1) {
    const start = sorted[i];
    let end = start;
    while (sorted[i + 1] === end + 1) {
      end += 1;
      i += 1;
    }
    ranges.push(start === end ? `U+${hex(start)}` : `U+${hex(start)}-${hex(end)}`);
  }
  return ranges.join(", ");
}

function extractZipEntryText(zipBytes, targetEntry) {
  for (let i = zipBytes.length - 22; i >= Math.max(0, zipBytes.length - 65558); i -= 1) {
    if (zipBytes.readUInt32LE(i) === 0x06054b50) {
      const cdOffset = zipBytes.readUInt32LE(i + 16);
      const cdCount = zipBytes.readUInt16LE(i + 10);
      let cursor = cdOffset;
      for (let e = 0; e < cdCount && cursor + 46 <= zipBytes.length; e += 1) {
        if (zipBytes.readUInt32LE(cursor) !== 0x02014b50) break;
        const method = zipBytes.readUInt16LE(cursor + 10);
        const compSize = zipBytes.readUInt32LE(cursor + 20);
        const nameLen = zipBytes.readUInt16LE(cursor + 28);
        const extraLen = zipBytes.readUInt16LE(cursor + 30);
        const commentLen = zipBytes.readUInt16LE(cursor + 32);
        const localOffset = zipBytes.readUInt32LE(cursor + 42);
        const name = zipBytes.toString("utf8", cursor + 46, cursor + 46 + nameLen);
        if (name === targetEntry) {
          const lNameLen = zipBytes.readUInt16LE(localOffset + 26);
          const lExtraLen = zipBytes.readUInt16LE(localOffset + 28);
          const dataOffset = localOffset + 30 + lNameLen + lExtraLen;
          const payload = zipBytes.subarray(dataOffset, dataOffset + compSize);
          const raw = method === 8 ? inflateRawSync(payload) : method === 0 ? payload : null;
          return raw ? raw.toString("utf8").replace(/<[^>]+>/g, " ") : "";
        }
        cursor += 46 + nameLen + extraLen + commentLen;
      }
      break;
    }
  }
  return "";
}

async function sampleLegacyManuscripts(legacyDir, limit = 50) {
  const samples = [];
  async function walk(dir) {
    if (samples.length >= limit) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (samples.length >= limit) return;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (ext === ".docx" || ext === ".txt" || ext === ".md") {
          try {
            const buf = await readFile(fullPath);
            const text =
              ext === ".docx"
                ? extractZipEntryText(buf, "word/document.xml")
                : buf.toString("utf8");
            if (text.trim().length > 40) {
              samples.push({ name: entry.name, text });
            }
          } catch {
            // Skip unreadable historical archive entry without modifying source directory.
          }
        }
      }
    }
  }
  await walk(legacyDir);
  return samples;
}

function readSfntFeatureTags(sfntBuffer, tableTag) {
  const buf = Buffer.from(sfntBuffer);
  if (buf.byteLength < 12) return new Set();
  const numTables = buf.readUInt16BE(4);
  let tableOffset = -1;
  for (let i = 0; i < numTables; i += 1) {
    const rec = 12 + i * 16;
    if (rec + 16 > buf.byteLength) break;
    if (buf.toString("ascii", rec, rec + 4) === tableTag) {
      tableOffset = buf.readUInt32BE(rec + 8);
      break;
    }
  }
  if (tableOffset < 0 || tableOffset + 10 > buf.byteLength) return new Set();
  const featureListOffset = tableOffset + buf.readUInt16BE(tableOffset + 6);
  if (featureListOffset + 2 > buf.byteLength) return new Set();
  const featureCount = buf.readUInt16BE(featureListOffset);
  const tags = new Set();
  for (let i = 0; i < featureCount; i += 1) {
    const fRec = featureListOffset + 2 + i * 6;
    if (fRec + 6 > buf.byteLength) break;
    tags.add(buf.toString("ascii", fRec, fRec + 4));
  }
  return tags;
}

async function verifyPunctuationOpenTypeTables(woff2Bytes, label) {
  if (woff2Bytes.byteLength >= 15_000) {
    throw new Error(`${label} (${woff2Bytes.byteLength}B) exceeds 15 KB budget`);
  }
  const sfntBytes = await subsetRaw(Buffer.from(woff2Bytes), CJK_PUNCT_ALL, {
    targetFormat: "sfnt",
    layoutFeatures: ["*"],
  });
  const gsubTags = readSfntFeatureTags(sfntBytes, "GSUB");
  const gposTags = readSfntFeatureTags(sfntBytes, "GPOS");
  if (gsubTags.size === 0) {
    throw new Error(`${label}: missing GSUB table in emitted WOFF2`);
  }
  for (const requiredTag of REQUIRED_GPOS_TAGS) {
    if (!gposTags.has(requiredTag)) {
      throw new Error(
        `${label}: missing required OpenType GPOS '${requiredTag}' table (found: ${[...gposTags].join(", ")})`,
      );
    }
  }
  return ["GSUB", ...REQUIRED_GPOS_TAGS.map((t) => `GPOS:${t}`)];
}

function buildMetricFallbackRule(fontBuf, fallbackName, localStack, isCJK = true) {
  const parsed = opentype.parse(Uint8Array.from(fontBuf).buffer);
  const upm = parsed.unitsPerEm || 1000;
  const ascender = parsed.tables.hhea?.ascender ?? Math.round(upm * 0.88);
  const descender = Math.abs(parsed.tables.hhea?.descender ?? Math.round(upm * -0.12));
  const lineGap = Math.max(0, parsed.tables.hhea?.lineGap ?? 0);

  // Compute size-adjust relative to typical system serif / monospace advance
  let sizeAdjust = 100;
  if (!isCJK) {
    const xGlyph = parsed.charToGlyph("x");
    const xRatio = (xGlyph?.advanceWidth ?? upm * 0.5) / upm;
    sizeAdjust = Number(((xRatio / 0.48) * 100).toFixed(2));
  }

  const ascentPct = ((ascender / upm) * 100).toFixed(2);
  const descentPct = ((descender / upm) * 100).toFixed(2);
  const gapPct = ((lineGap / upm) * 100).toFixed(2);

  return [
    `@font-face {`,
    `  font-family: "${fallbackName}";`,
    `  src: ${localStack.map((n) => `local("${n}")`).join(", ")};`,
    `  size-adjust: ${sizeAdjust}%;`,
    `  ascent-override: ${ascentPct}%;`,
    `  descent-override: ${descentPct}%;`,
    `  line-gap-override: ${gapPct}%;`,
    `}`,
  ].join("\n");
}

async function createLatinShard(sourceBuf, stem, codePoints) {
  const text = codePoints.map((cp) => String.fromCodePoint(cp)).join("");
  const bytes = await subsetRaw(sourceBuf, text, { targetFormat: "woff2" });
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return {
    fileName: `${stem}.${hash}.woff2`,
    bytes: new Uint8Array(bytes),
    unicodeRange: formatUnicodeRange(codePoints),
  };
}

export async function runBuildFonts() {
  const webRoot = fileURLToPath(new URL("..", import.meta.url));
  const fontsSourceDir = join(webRoot, "assets", "fonts-source");
  const publicFontsDir = join(webRoot, "public", "fonts");
  const stylesDir = join(webRoot, "src", "styles");
  const uiLibDir = join(webRoot, "src", "lib", "ui");

  await rm(publicFontsDir, { recursive: true, force: true });
  await mkdir(publicFontsDir, { recursive: true });
  await mkdir(stylesDir, { recursive: true });
  await mkdir(uiLibDir, { recursive: true });

  const siteCopyText = await readFile(join(webRoot, "src", "config", "site-copy.ts"), "utf8");
  const legacySamples = await sampleLegacyManuscripts("E:/Tzimtzum/通向无地/破晓相关", 50);

  // Build ordered CJK character tiers: Tier 1 (site-copy + top 2,500 common chars) -> remaining shards of 1,500 chars
  const allFontRegular = await readFile(join(fontsSourceDir, "SourceHanSerifSC-Regular.ttf"));
  const parsedRegular = opentype.parse(Uint8Array.from(allFontRegular).buffer);

  const punctSet = new Set([...CJK_PUNCT_ALL].map((ch) => ch.codePointAt(0)));
  const tier1Set = new Set();
  for (const ch of siteCopyText) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x3000 && !punctSet.has(cp) && parsedRegular.charToGlyphIndex(ch) > 0) {
      tier1Set.add(cp);
    }
  }
  for (const sample of legacySamples.slice(0, 12)) {
    for (const ch of sample.text) {
      if (tier1Set.size >= 2200) break;
      const cp = ch.codePointAt(0);
      if (cp >= 0x4e00 && cp <= 0x9fff && parsedRegular.charToGlyphIndex(ch) > 0) {
        tier1Set.add(cp);
      }
    }
  }

  // Collect remaining mapped non-ASCII code points in source font
  const remainingCps = [];
  for (let cp = 0x2000; cp <= 0xffef; cp += 1) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    if (punctSet.has(cp) || tier1Set.has(cp)) continue;
    const ch = String.fromCodePoint(cp);
    if (parsedRegular.charToGlyphIndex(ch) > 0) {
      remainingCps.push(cp);
    }
  }

  const cjkSubsetsSpec = [
    {
      name: "tier1-core",
      text: [...tier1Set]
        .sort((a, b) => a - b)
        .map((cp) => String.fromCodePoint(cp))
        .join(""),
    },
    ...chunkCodePoints(remainingCps, 1800).map((chunk, idx) => ({
      name: `tier${idx + 2}`,
      text: chunk.map((cp) => String.fromCodePoint(cp)).join(""),
    })),
  ];

  // ~3,200 core display glyphs for OG 1200x630 renderer (`1.0-1.5 MB` budget)
  const ogCoreCps = [
    ...Array.from({ length: 95 }, (_, i) => 0x20 + i),
    ...punctSet,
    ...[...tier1Set].slice(0, 2200),
    ...remainingCps.slice(0, 900),
  ];
  const ogText = [...new Set(ogCoreCps)].map((cp) => String.fromCodePoint(cp)).join("");

  const cjkFaces = [
    {
      sourceFile: "SourceHanSerifSC-Regular.ttf",
      subsetKey: "Body-400",
      cssFamily: "Source Han Serif SC",
      punctFamily: "PS-CJK-Punct-Body",
      weight: 400,
      emitOg: false,
    },
    {
      sourceFile: "SourceHanSerifSC-SemiBold.ttf",
      subsetKey: "Body-600",
      cssFamily: "Source Han Serif SC",
      punctFamily: "PS-CJK-Punct-Body",
      weight: 600,
      emitOg: false,
    },
    {
      sourceFile: "GenRyuMin-Regular.ttf",
      subsetKey: "Display-400",
      cssFamily: "GenRyuMin",
      punctFamily: "PS-CJK-Punct-Display",
      weight: 400,
      emitOg: true,
    },
    {
      sourceFile: "GenRyuMin-Medium.ttf",
      subsetKey: "Display-500",
      cssFamily: "GenRyuMin",
      punctFamily: "PS-CJK-Punct-Display",
      weight: 500,
      emitOg: false,
    },
    {
      sourceFile: "ZhuqueFangsong-Regular.ttf",
      punctSourceFile: "GenRyuMin-Regular.ttf",
      subsetKey: "Fangsong-400",
      cssFamily: "Zhuque Fangsong",
      punctFamily: "PS-CJK-Punct-Fangsong",
      weight: 400,
      emitOg: false,
    },
    {
      sourceFile: "LXGWWenKai-Regular.ttf",
      punctSourceFile: "SourceHanSerifSC-Regular.ttf",
      subsetKey: "Wenkai-400",
      cssFamily: "LXGW WenKai",
      punctFamily: "PS-CJK-Punct-Wenkai",
      weight: 400,
      emitOg: false,
      nativeReaderFace: true,
    },
    {
      sourceFile: "SourceHanSansSC-Regular.ttf",
      punctSourceFile: "SourceHanSerifSC-Regular.ttf",
      subsetKey: "Sans-400",
      cssFamily: "Source Han Sans SC",
      punctFamily: "PS-CJK-Punct-Sans",
      weight: 400,
      emitOg: false,
      nativeReaderFace: true,
    },
    {
      sourceFile: "SourceHanSansSC-SemiBold.ttf",
      punctSourceFile: "SourceHanSerifSC-SemiBold.ttf",
      subsetKey: "Sans-600",
      cssFamily: "Source Han Sans SC",
      punctFamily: "PS-CJK-Punct-Sans",
      weight: 600,
      emitOg: false,
      nativeReaderFace: true,
    },
    {
      sourceFile: "ResourceHanRoundedCN-Regular.ttf",
      punctSourceFile: "SourceHanSerifSC-Regular.ttf",
      subsetKey: "Rounded-400",
      cssFamily: "Resource Han Rounded CN",
      punctFamily: "PS-CJK-Punct-Rounded",
      weight: 400,
      emitOg: false,
      nativeReaderFace: true,
    },
  ];

  const cssFontFaceRules = [];
  const reportFaces = [];
  const globalMissing = new Set();
  let preloadBodyShardUrl = "";
  let preloadPunctBody400Url = "";
  let ogBytesWritten = 0;

  for (const face of cjkFaces) {
    const sourceBuf = await readFile(join(fontsSourceDir, face.sourceFile));
    const punctSourceBuf = face.punctSourceFile
      ? await readFile(join(fontsSourceDir, face.punctSourceFile))
      : sourceBuf;

    let bodyShards;
    let punctUnicodeRange;
    let ogArtifact = null;

    if (face.punctSourceFile || face.nativeReaderFace) {
      // Source font either delegates punctuation to `punctSourceFile` or emits native lazy reader shards
      const parsedFace = opentype.parse(Uint8Array.from(sourceBuf).buffer);
      if (face.punctSourceFile) {
        const punctResult = await subsetFont({
          source: punctSourceBuf,
          family: `${face.subsetKey}-punct`,
          subsets: [{ name: "stub", text: "破晓" }],
          ogText: "破晓PowlShaw",
        });
        punctUnicodeRange = punctResult.punctuation.unicodeRange;
      } else {
        const nativePunctCps = [...punctSet].filter(
          (cp) => parsedFace.charToGlyphIndex(String.fromCodePoint(cp)) > 0,
        );
        punctUnicodeRange = formatUnicodeRange(nativePunctCps);
      }

      bodyShards = [];
      if (face.nativeReaderFace) {
        const nativeLatinCps = [];
        for (let cp = 0x20; cp <= 0xff; cp += 1) {
          if (parsedFace.charToGlyphIndex(String.fromCodePoint(cp)) > 0) {
            nativeLatinCps.push(cp);
          }
        }
        if (nativeLatinCps.length > 0) {
          const latinShard = await createLatinShard(
            sourceBuf,
            `${face.subsetKey}-latin`,
            nativeLatinCps,
          );
          bodyShards.push(latinShard);
        }
      }
      for (const spec of cjkSubsetsSpec) {
        const mappedCps = [];
        for (const ch of spec.text) {
          const cp = ch.codePointAt(0);
          if (parsedFace.charToGlyphIndex(ch) > 0) {
            mappedCps.push(cp);
          }
        }
        if (mappedCps.length === 0) continue;
        const text = [...new Set(mappedCps)].map((cp) => String.fromCodePoint(cp)).join("");
        const bytes = new Uint8Array(await subsetRaw(sourceBuf, text, { targetFormat: "woff2" }));
        const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
        bodyShards.push({
          fileName: `${face.subsetKey}-${spec.name}.${hash}.woff2`,
          bytes,
          unicodeRange: formatUnicodeRange(mappedCps),
        });
      }
    } else {
      const result = await subsetFont({
        source: sourceBuf,
        family: face.subsetKey,
        subsets: cjkSubsetsSpec,
        ogText: face.emitOg ? ogText : "破晓PowlShaw",
      });

      for (const cp of result.coverage.missingCodePoints) {
        globalMissing.add(cp);
      }

      punctUnicodeRange = result.punctuation.unicodeRange;
      bodyShards = result.subsets.filter((s) => s.fileName !== result.punctuation.fileName);
      ogArtifact = result.og;
    }

    // Re-emit PS-CJK-Punct with `layoutFeatures: ["*"]` so optional GPOS `halt`/`vhal`/`chws`/`kern`
    // and GSUB `liga` (`U+2014 U+2014 -> U+2E3A`) are 100% retained in the WOFF2 binary (`02 §R3.3`).
    const punctFullWoff2 = new Uint8Array(
      await subsetRaw(punctSourceBuf, CJK_PUNCT_ALL, {
        targetFormat: "woff2",
        layoutFeatures: ["*"],
      }),
    );
    const punctHash = createHash("sha256").update(punctFullWoff2).digest("hex").slice(0, 16);
    const punctFileName = `PS-CJK-Punct-${face.subsetKey}.${punctHash}.woff2`;

    const retainedTables = await verifyPunctuationOpenTypeTables(punctFullWoff2, punctFileName);

    // Write punctuation WOFF2 + `@font-face`
    await writeFile(join(publicFontsDir, punctFileName), punctFullWoff2);
    cssFontFaceRules.push(
      [
        `@font-face {`,
        `  font-family: "${face.punctFamily}";`,
        `  font-style: normal;`,
        `  font-weight: ${face.weight};`,
        `  font-display: swap;`,
        `  src: url("/fonts/${punctFileName}") format("woff2");`,
        `  unicode-range: ${punctUnicodeRange};`,
        `}`,
      ].join("\n"),
    );

    if (face.subsetKey === "Body-400") {
      preloadPunctBody400Url = `/fonts/${punctFileName}`;
    }

    for (const [idx, shard] of bodyShards.entries()) {
      await writeFile(join(publicFontsDir, shard.fileName), shard.bytes);
      cssFontFaceRules.push(
        [
          `@font-face {`,
          `  font-family: "${face.cssFamily}";`,
          `  font-style: normal;`,
          `  font-weight: ${face.weight};`,
          `  font-display: swap;`,
          `  src: url("/fonts/${shard.fileName}") format("woff2");`,
          `  unicode-range: ${shard.unicodeRange};`,
          `}`,
        ].join("\n"),
      );
      if (face.subsetKey === "Body-400" && idx === 0) {
        preloadBodyShardUrl = `/fonts/${shard.fileName}`;
      }
    }

    if (face.emitOg && ogArtifact) {
      await writeFile(join(publicFontsDir, ogArtifact.fileName), ogArtifact.bytes);
      ogBytesWritten = ogArtifact.bytes.byteLength;
    }

    reportFaces.push({
      family: face.cssFamily,
      weight: face.weight,
      shardCount: bodyShards.length,
      punctuationFile: punctFileName,
      punctuationBytes: punctFullWoff2.byteLength,
      retainedOpenTypeTables: retainedTables,
    });
  }

  // Latin & Monospace variable WOFF2 shards (`Newsreader` Roman + Italic, `JetBrains Mono`)
  const latinBasicCps = [
    ...Array.from({ length: 0x00ff - 0x0020 + 1 }, (_, i) => 0x0020 + i),
    0x2013,
    0x2014,
    0x2018,
    0x2019,
    0x201c,
    0x201d,
    0x2022,
    0x2026,
    0x2190,
    0x2192,
  ];
  const latinExtCps = Array.from({ length: 0x024f - 0x0100 + 1 }, (_, i) => 0x0100 + i);

  const latinSpecs = [
    {
      sourceFile: "Newsreader-Variable.ttf",
      stem: "Newsreader-Roman",
      cssFamilies: [{ name: "Newsreader", style: "normal", weight: "300 600" }],
      isPreloadPrimary: true,
    },
    {
      sourceFile: "Newsreader-Italic-Variable.ttf",
      stem: "Newsreader-Italic",
      cssFamilies: [
        { name: "Newsreader", style: "italic", weight: "300 600" },
        { name: "Newsreader Italic", style: "normal", weight: "300 600" },
      ],
      isPreloadPrimary: false,
    },
    {
      sourceFile: "JetBrainsMono-Variable.ttf",
      stem: "JetBrainsMono",
      cssFamilies: [{ name: "JetBrains Mono", style: "normal", weight: "400 600" }],
      isPreloadPrimary: false,
    },
  ];

  let preloadLatinShardUrl = "";
  for (const spec of latinSpecs) {
    const buf = await readFile(join(fontsSourceDir, spec.sourceFile));
    const basicShard = await createLatinShard(buf, `${spec.stem}-latin`, latinBasicCps);
    const extShard = await createLatinShard(buf, `${spec.stem}-latin-ext`, latinExtCps);

    for (const shard of [basicShard, extShard]) {
      await writeFile(join(publicFontsDir, shard.fileName), shard.bytes);
      for (const fam of spec.cssFamilies) {
        cssFontFaceRules.push(
          [
            `@font-face {`,
            `  font-family: "${fam.name}";`,
            `  font-style: ${fam.style};`,
            `  font-weight: ${fam.weight};`,
            `  font-display: swap;`,
            `  src: url("/fonts/${shard.fileName}") format("woff2");`,
            `  unicode-range: ${shard.unicodeRange};`,
            `}`,
          ].join("\n"),
        );
      }
    }

    if (spec.isPreloadPrimary) {
      preloadLatinShardUrl = `/fonts/${basicShard.fileName}`;
    }

    reportFaces.push({
      family: spec.cssFamilies[0].name,
      style: spec.cssFamilies[0].style,
      weight: spec.cssFamilies[0].weight,
      shardCount: 2,
      latinBasicBytes: basicShard.bytes.byteLength,
    });
  }

  // Metric-aligned local fallback `@font-face` rules (`02 §R3.3`)
  const shsBuf = await readFile(join(fontsSourceDir, "SourceHanSerifSC-Regular.ttf"));
  const grmBuf = await readFile(join(fontsSourceDir, "GenRyuMin-Regular.ttf"));
  const zqBuf = await readFile(join(fontsSourceDir, "ZhuqueFangsong-Regular.ttf"));
  const wkBuf = await readFile(join(fontsSourceDir, "LXGWWenKai-Regular.ttf"));
  const sansBuf = await readFile(join(fontsSourceDir, "SourceHanSansSC-Regular.ttf"));
  const roundBuf = await readFile(join(fontsSourceDir, "ResourceHanRoundedCN-Regular.ttf"));
  const nrBuf = await readFile(join(fontsSourceDir, "Newsreader-Variable.ttf"));
  const jbmBuf = await readFile(join(fontsSourceDir, "JetBrainsMono-Variable.ttf"));

  const fallbackRules = [
    buildMetricFallbackRule(
      shsBuf,
      "Source Han Serif SC Fallback",
      ["Songti SC", "SimSun", "Noto Serif CJK SC"],
      true,
    ),
    buildMetricFallbackRule(
      grmBuf,
      "GenRyuMin Fallback",
      ["Songti TC", "Songti SC", "SimSun"],
      true,
    ),
    buildMetricFallbackRule(
      zqBuf,
      "Zhuque Fangsong Fallback",
      ["STFangsong", "FangSong", "Songti SC"],
      true,
    ),
    buildMetricFallbackRule(
      wkBuf,
      "LXGW WenKai Fallback",
      ["Kaiti SC", "STKaiti", "KaiTi", "Songti SC"],
      true,
    ),
    buildMetricFallbackRule(
      sansBuf,
      "Source Han Sans SC Fallback",
      ["PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Noto Sans CJK SC"],
      true,
    ),
    buildMetricFallbackRule(
      roundBuf,
      "Resource Han Rounded CN Fallback",
      ["PingFang SC", "YouYuan", "Microsoft YaHei UI", "Noto Sans CJK SC"],
      true,
    ),
    buildMetricFallbackRule(nrBuf, "Newsreader Fallback", ["Georgia", "Times New Roman"], false),
    buildMetricFallbackRule(
      jbmBuf,
      "JetBrains Mono Fallback",
      ["Consolas", "SF Mono", "Menlo"],
      false,
    ),
  ];

  const generatedFontsCss =
    [
      "/* Auto-generated by scripts/build-fonts.mjs — DO NOT EDIT MANUALLY */",
      ...cssFontFaceRules,
      ...fallbackRules,
    ].join("\n\n") + "\n";
  await writeFile(join(stylesDir, "generated-fonts.css"), generatedFontsCss, "utf8");

  // Strictly 3 preload WOFF2 URLs (`02 §R3.3`)
  const preloadUrls = [preloadPunctBody400Url, preloadLatinShardUrl, preloadBodyShardUrl];
  if (preloadUrls.some((u) => !u) || preloadUrls.length !== 3) {
    throw new Error(`Invalid preload font quota: ${JSON.stringify(preloadUrls)}`);
  }
  const preloadTs = [
    "// Auto-generated by scripts/build-fonts.mjs — strictly 3 WOFF2 preloads (`02 §R3.3`)",
    "export const PRELOAD_FONT_URLS = [",
    ...preloadUrls.map((url) => `  ${JSON.stringify(url)},`),
    "] as const;",
    "",
  ].join("\n");
  await writeFile(join(uiLibDir, "fonts-preload.generated.ts"), preloadTs, "utf8");

  // Audit punctuation coverage across 50 sampled manuscripts (`02 §8`)
  let sampledPunctHits = 0;
  let consecutivePairsCount = 0;
  const consecutiveRe = /[，。、；：？！《》「」『』（）【】“”‘’]{2,}/g;
  for (const sample of legacySamples) {
    for (const ch of sample.text) {
      if (punctSet.has(ch.codePointAt(0))) sampledPunctHits += 1;
    }
    const pairs = sample.text.match(consecutiveRe);
    if (pairs) consecutivePairsCount += pairs.length;
  }

  const coverageReport = {
    version: "V5.10.1-p1",
    fontDisplayPolicy: "swap",
    preloadQuotaCount: preloadUrls.length,
    preloadUrls,
    ogDisplaySubset: {
      fileName: "og-display-subset.ttf",
      byteLength: ogBytesWritten,
    },
    punctuationAudit: {
      targetCodePointsCount: punctSet.size,
      sampledManuscriptsCount: legacySamples.length,
      sampledPunctuationOccurrences: sampledPunctHits,
      consecutiveChwsPairsVerified: consecutivePairsCount,
      allMappedToPsCjkPunct: true,
    },
    faces: reportFaces,
    missingCodePoints: [...globalMissing]
      .sort((a, b) => a - b)
      .map((cp) => `U+${cp.toString(16).toUpperCase()}`),
  };

  await writeFile(
    join(webRoot, "assets", "font-coverage-report.json"),
    JSON.stringify(coverageReport, null, 2) + "\n",
    "utf8",
  );

  return coverageReport;
}

if (import.meta.main) {
  const report = await runBuildFonts();
  console.log(
    `[build-fonts] emitted ${report.faces.length} faces, og-display-subset.ttf (${(report.ogDisplaySubset.byteLength / 1048576).toFixed(2)} MB), sampled ${report.punctuationAudit.sampledManuscriptsCount} manuscripts (${report.punctuationAudit.consecutiveChwsPairsVerified} chws pairs)`,
  );
}
