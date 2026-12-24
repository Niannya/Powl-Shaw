// Read-only V2.3 §3.1 / V-26 audit. Never run the asset builder here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../../web/", import.meta.url));
const fonts = join(web, "public/fonts");
const assetRequire = createRequire(
  new URL("../../../tools/asset-pipeline/package.json", import.meta.url),
);
const opentype = assetRequire("opentype.js");
const subsetFont = assetRequire("subset-font");

// Each face maps the published filename prefix to the source named in CREDITS.
const families = {
  "Source Han Serif SC": {
    "Body-400": "SourceHanSerifSC-Regular.ttf",
    "Body-600": "SourceHanSerifSC-SemiBold.ttf",
  },
  GenRyuMin: {
    "Display-400": "GenRyuMin-Regular.ttf",
    "Display-500": "GenRyuMin-Medium.ttf",
  },
  "Zhuque Fangsong": { "Fangsong-400": "ZhuqueFangsong-Regular.ttf" },
  "LXGW WenKai": { "Wenkai-400": "LXGWWenKai-Regular.ttf" },
  Newsreader: {
    "Newsreader-Roman": "Newsreader-Variable.ttf",
    "Newsreader-Italic": "Newsreader-Italic-Variable.ttf",
  },
  "JetBrains Mono": { JetBrainsMono: "JetBrainsMono-Variable.ttf" },
};

function parseSfnt(bytes) {
  return opentype.parse(Uint8Array.from(bytes).buffer);
}

function checkFeatures(font, file, punctuation) {
  const tags = (table) => new Set(font.tables[table]?.features.map((feature) => feature.tag));
  const gsub = tags("gsub");
  const gpos = tags("gpos");
  assert(gsub.size, `${file}: missing or empty GSUB`);
  for (const tag of punctuation ? ["chws", "halt", "vhal", "kern"] : ["kern"]) {
    assert(gpos.has(tag), `${file}: missing GPOS ${tag}`);
  }
  if (punctuation) return;
  for (const tag of ["tnum", "pnum"]) {
    assert(gsub.has(tag), `${file}: missing GSUB ${tag}`);
  }
  for (const tag of ["smcp", "c2sc", "onum"]) {
    assert(!gsub.has(tag) && !gpos.has(tag), `${file}: unexpected ${tag}, recheck V-26`);
  }
}

async function verifyMobileFonts() {
  const [credits, css, files] = await Promise.all([
    readFile(join(web, "assets/CREDITS.md"), "utf8"),
    readFile(join(web, "src/styles/generated-fonts.css"), "utf8"),
    readdir(fonts),
  ]);
  const shards = files.filter((file) => file.endsWith(".woff2"));
  const punctuation = shards.filter((file) => file.startsWith("PS-CJK-Punct-"));
  for (const [, file] of css.matchAll(/\/fonts\/(PS-CJK-Punct-[\w.-]+\.woff2)/g)) {
    assert(punctuation.includes(file), `${file}: missing declared punctuation shard`);
  }
  const ofl = /SIL Open Font License(?:, Version)? 1\.1/i;
  const rows = credits.split(/\r?\n/);
  const checked = new Set();
  let newsreader = 0;
  let embedded = 0;

  async function checkShard(file) {
    assert(css.includes(`/fonts/${file}`), `${file}: missing from generated-fonts.css`);
    const bytes = await readFile(join(fonts, file));
    assert(
      bytes.length && bytes.toString("ascii", 0, 4) === "wOF2",
      `${file}: empty or invalid WOFF2`,
    );
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    assert(file.endsWith(`.${hash}.woff2`), `${file}: content hash mismatch`);
    const isPunctuation = file.startsWith("PS-CJK-Punct-");
    if (isPunctuation || file.startsWith("Newsreader-")) {
      // Keep the entire cmap and all layout features. A sample string could
      // discard the very substitutions whose absence V-26 needs to prove.
      const sfnt = await subsetFont(bytes, null, { targetFormat: "sfnt", keepAllGlyphs: true });
      checkFeatures(parseSfnt(sfnt), file, isPunctuation);
      if (!isPunctuation) newsreader++;
    }
    checked.add(file);
  }

  for (const [family, faces] of Object.entries(families)) {
    const row = rows.find((line) => line.includes("`" + family + "`"));
    assert(row && ofl.test(row), `${family}: missing SIL OFL 1.1 entry in CREDITS.md`);
    const start = checked.size;
    for (const [stem, source] of Object.entries(faces)) {
      assert(row.includes(source), `${source}: missing from ${family} OFL entry`);
      const font = parseSfnt(await readFile(join(web, "assets/fonts-source", source)));
      const license = font.names.license?.en;
      // The bundled WenKai Lite TTF omits name ID 13. Its per-file OFL
      // declaration is in the asset ledger, required above for every face.
      if (license || family !== "LXGW WenKai") {
        assert(license && ofl.test(license), `${source}: missing or invalid embedded SIL OFL 1.1`);
        embedded++;
      }
      if (family === "Newsreader") checkFeatures(font, source, false);
      const latin = family === "Newsreader" || family === "JetBrains Mono";
      const suffixes = latin
        ? ["latin", "latin-ext"]
        : ["tier1-core", "tier2", "tier3", "tier4", "tier5"];
      if (family === "LXGW WenKai") suffixes.push("latin");
      if (!latin)
        assert(
          punctuation.some((file) => file.startsWith(`PS-CJK-Punct-${stem}.`)),
          `${stem}: missing punctuation shard`,
        );
      for (const suffix of suffixes) {
        const prefix = `${stem}-${suffix}.`;
        const matches = shards.filter((file) => file.startsWith(prefix));
        assert.equal(matches.length, 1, `Expected one ${prefix}*.woff2`);
        await checkShard(matches[0]);
      }
    }
    console.log(`[fonts] ${family}: ${checked.size - start} WOFF2, SIL OFL 1.1 (CREDITS.md)`);
  }

  // Include the web Sans and Rounded punctuation delegates as well.
  for (const file of punctuation) await checkShard(file);
  console.log(
    `[fonts] ${punctuation.length} PS-CJK-Punct shards: GSUB present, GPOS chws/halt/vhal/kern`,
  );
  console.log(
    `[fonts] Newsreader (2 TTF, ${newsreader} WOFF2): GSUB tnum/pnum, GPOS kern, smcp/c2sc/onum absent. V-26: explicit uppercase at 0.78em, weight 500, tracking 0.12em.`,
  );
  console.log(
    `[verify-mobile-fonts] ${Object.keys(families).length} families, ${checked.size} WOFF2 including punctuation, ${embedded} embedded OFL notices, 0 violations`,
  );
}

await verifyMobileFonts();
