import { describe, expect, it } from "vitest";
import { buildPaperGrain, checkContrast, subsetFont } from "@powlshaw/asset-pipeline";

// Original synthetic fixture: minimal TrueType, triangle glyphs, cmap for AB/破曉 and the R3
// punctuation set, and a GSUB liga record for two U+2014 glyphs → the U+2E3A glyph.
const fixtureFont = Buffer.from(
  "AAEAAAALAIAAAwAwR1NVQrEPtAsAAAC8AAAAUE9TLzJZD1hZAAABDAAAAE5jbWFwtAQYiQAAAVwAAAEUZ2x5ZjBGWo4A" +
    "AAJwAAAC6GhlYWRgo0M9AAAFWAAAADZoaGVhBLICeAAABZAAAAAkaG10eEioAAAAAAW0AAAAfGxvY2ELQAwAAAAGMAAA" +
    "AEBtYXhwACEABAAABnAAAAAgbmFtZQ8WJj0AAAaQAAAA2nBvc3QAAwAAAAAHbAAAACAAAQAAAAoAHgAsAAFERkxUAAgA" +
    "BAAAAAD//wABAAAAAWxpZ2EACAAAAAEAAAABAAQABAAAAAEACAABABIAAQAIAAEABAALAAIABAABAAEABAAAAlgBkAAF" +
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABURVNUAEAAQf8fAyD/OAAAAyAA" +
    "yAAAAAAAAQADAAEAAAAMAAQBCAAAAD4AIAAEAB4AQQBCALcgFCAVIBggGSAcIB0gJi46MAEwAjAKMAswDDANMA4wDzAQ" +
    "MBFmyXg0/wH/CP8J/wz/Gv8b/x///wAAAEEAQgC3IBQgFSAYIBkgHCAdICYuOjABMAIwCjALMAwwDTAOMA8wEDARZsl4" +
    "NP8B/wj/Cf8M/xr/G/8f////wP/A/0zf8N/w3+7f7t/s3+zf5NHR0AvQC9AE0ATQBNAE0ATQBNAE0ASZTYfjARcBEQER" +
    "AQ8BAgECAP8AAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
    "AAAAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEB" +
    "kP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAx" +
    "IQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAAC" +
    "AAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZAC" +
    "WAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAA" +
    "AZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEA" +
    "AAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgA" +
    "AAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84" +
    "AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEB" +
    "kP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAx" +
    "IQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAAAAZACWAACAAAxIQEBkP84AlgAAAEAAAABAADwgjFh" +
    "Xw889QAAA+gAAAAAAAAAAAAAAAAAAAAAAAAAAAGQAlgAAAAIAAIAAAAAAAAAAQAAAyD/OAAAAlgAAADIAZAAAQAAAAAA" +
    "AAAAAAAAAAAAAB8CWAAAAlgAAAJYAAACWAAAAlgAAAJYAAACWAAAAlgAAAJYAAACWAAAAlgAAAJYAAACWAAAAlgAAAJY" +
    "AAACWAAAAlgAAAJYAAACWAAAAlgAAAJYAAACWAAAAlgAAAJYAAACWAAAAlgAAAJYAAACWAAAAlgAAAJYAAACWAAAAAAA" +
    "DAAYACQAMAA8AEgAVABgAGwAeACEAJAAnACoALQAwADMANgA5ADwAPwBCAEUASABLAE4AUQBUAFcAWgBdAABAAAAHwAD" +
    "AAEAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAABgBOAAMAAQQJAAEADgAAAAMAAQQJAAIADgAOAAMAAQQJAAMAHgAcAAMA" +
    "AQQJAAQAHgA6AAMAAQQJAAUAFgBYAAMAAQQJAAYAHgBuAEYAaQB4AHQAdQByAGUAUgBlAGcAdQBsAGEAcgBGAGkAeAB0" +
    "AHUAcgBlACAAUgBlAGcAdQBsAGEAcgBGAGkAeAB0AHUAcgBlACAAUgBlAGcAdQBsAGEAcgBWAGUAcgBzAGkAbwBuACAA" +
    "MQAuADAARgBpAHgAdAB1AHIAZQAtAFIAZQBnAHUAbABhAHIAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "base64",
);

function readWoff2TableTags(input: Uint8Array): Set<string> {
  const bytes = Buffer.from(input);
  const tags = new Set<string>();
  let cursor = 48;
  const readLength = () => {
    for (;;) {
      const byte = bytes.readUInt8(cursor++);
      if ((byte & 0x80) === 0) return;
    }
  };
  for (let index = 0; index < bytes.readUInt16BE(12); index += 1) {
    const flags = bytes.readUInt8(cursor++);
    const tagIndex = flags & 0x3f;
    const transform = flags >> 6;
    if (tagIndex === 63) {
      tags.add(bytes.toString("ascii", cursor, cursor + 4));
      cursor += 4;
    } else if (tagIndex === 28) {
      tags.add("GSUB");
    }
    readLength();
    if (tagIndex === 10 || tagIndex === 11 ? transform !== 3 : transform !== 0) readLength();
  }
  return tags;
}

const fontOptions = {
  source: fixtureFont,
  family: "Fixture",
  subsets: [{ name: "base", text: "A破" }],
  ogText: "B曉界",
} as const;

describe("subsetFont (02 R3)", () => {
  it("emits real WOFF2 shards, a miniature punctuation font, and a TrueType OG font", async () => {
    const { subsets, og, coverage } = await subsetFont(fontOptions);
    const shard = subsets.find(({ fileName }) => fileName.includes("base"));
    const punctuation = subsets.find(({ fileName }) => fileName.startsWith("PS-CJK-Punct-"));
    expect(shard?.fileName).toMatch(/\.[a-f0-9]{6,64}\.woff2$/i);
    expect(shard?.unicodeRange).toMatch(/U\+0*41\b/i);
    expect(shard?.unicodeRange).toMatch(/U\+7834\b/i);
    expect(Buffer.from(shard?.bytes ?? []).toString("ascii", 0, 4)).toBe("wOF2");
    expect(punctuation?.fileName).toMatch(/\.[a-f0-9]{6,64}\.woff2$/i);
    expect(punctuation?.unicodeRange).toMatch(/U\+2E3A\b/i);
    expect(punctuation?.bytes.length).toBeLessThan(15_000);
    expect(Buffer.from(punctuation?.bytes ?? []).toString("ascii", 0, 4)).toBe("wOF2");
    expect(readWoff2TableTags(punctuation?.bytes ?? new Uint8Array())).toContain("GSUB");
    expect(og.fileName).toBe("og-display-subset.ttf");
    expect(Buffer.from(og.bytes).readUInt32BE(0)).toBe(0x00010000);
    expect(coverage.missingCodePoints).toContain(0x754c); // absent 界
    expect(coverage.missingCodePoints).not.toContain(0x66c9); // present 曉
  });

  it("reuses fingerprints for identical output and changes the shard fingerprint with glyphs", async () => {
    const select = (assets: Awaited<ReturnType<typeof subsetFont>>) =>
      assets.subsets.find(({ fileName }) => fileName.includes("base"));
    const baseline = select(await subsetFont(fontOptions));
    expect(baseline).toBeDefined();
    expect(select(await subsetFont(fontOptions))).toEqual(baseline);
    const changed = select(
      await subsetFont({ ...fontOptions, subsets: [{ name: "base", text: "AB破" }] }),
    );
    expect(changed).toBeDefined();
    expect(changed?.fileName).not.toBe(baseline?.fileName);
  });

  it("rejects invalid or empty font bytes", async () => {
    await expect(subsetFont({ ...fontOptions, source: new Uint8Array() })).rejects.toThrow();
    await expect(
      subsetFont({ ...fontOptions, source: Buffer.from("not a font") }),
    ).rejects.toThrow();
  });
});

describe("buildPaperGrain (02 §3.1)", () => {
  it("produces a deterministic fingerprinted 256×256 AVIF within the 6 KB budget", async () => {
    const seed = "fixture-paper";
    const first = await buildPaperGrain(seed);
    const repeat = await buildPaperGrain(seed);
    const other = await buildPaperGrain("second-paper");
    const bytes = Buffer.from(first.bytes);
    expect(first.fileName).toMatch(/^washi-grain\.[a-f0-9]{6,64}\.avif$/i);
    expect(bytes.toString("ascii", 4, 12)).toBe("ftypavif");
    expect(bytes.length).toBeLessThanOrEqual(6 * 1024);
    const imageSpatialExtents = bytes.indexOf("ispe");
    expect(imageSpatialExtents).toBeGreaterThanOrEqual(0);
    expect(bytes.readUInt32BE(imageSpatialExtents + 8)).toBe(256);
    expect(bytes.readUInt32BE(imageSpatialExtents + 12)).toBe(256);
    expect(repeat.fileName).toBe(first.fileName);
    expect(Buffer.from(repeat.bytes)).toEqual(bytes);
    expect(other.fileName).not.toBe(first.fileName);
    expect(Buffer.from(other.bytes)).not.toEqual(bytes);
  });
});

const highContrast = { foreground: "#000000", background: "#ffffff" };
const palette = {
  washi: { frame: "#ffffff", page: "#dddddd", grainDarkest: 0, opacity: 0, blend: "multiply" },
  borderControl: highContrast,
  eventAccentInk: highContrast,
  nightVermilion: highContrast,
  factions: ["#3B6649", "#6A3858"],
  tracks: ["#B8332A", "#264663"],
} satisfies Parameters<typeof checkContrast>[0];

function expectFailedGate(input: Parameters<typeof checkContrast>[0], minimum: number) {
  const report = checkContrast(input);
  expect(report.ok).toBe(false);
  const failure = report.violations.find((violation) => violation.minimum === minimum);
  expect(failure).toBeDefined();
  expect(failure?.actual).toBeLessThan(minimum);
}

describe("checkContrast (02 R1)", () => {
  it("accepts accessible tokens and the registered faction pair against the two solid tracks", () => {
    expect(checkContrast(palette)).toMatchObject({ ok: true, violations: [] });
  });

  it.each([{ tracks: [] }, { tracks: ["#264663"] }])(
    "rejects omitted solid track colors: $tracks",
    ({ tracks }) => {
      expect(() => Reflect.apply(checkContrast, undefined, [{ ...palette, tracks }])).toThrow(
        /two solid track colors/i,
      );
    },
  );

  it("recomputes wash-to-book contrast after the paper-grain blend", () => {
    expectFailedGate({ ...palette, washi: { ...palette.washi, opacity: 0.12 } }, 1.2);
  });

  it.each([
    ["borderControl", "#949494", 3.1], // 3.033:1 on white passes WCAG 3:1, not our floor
    ["eventAccentInk", "#707070", 5.5], // 4.952:1
    ["nightVermilion", "#707070", 5.0], // 4.952:1
  ] as const)("requires the project-specific %s floor", (key, foreground, minimum) => {
    expectFailedGate({ ...palette, [key]: { ...highContrast, foreground } }, minimum);
  });

  it("rejects a faction collision against a solid track separately from contrast", () => {
    expectFailedGate({ ...palette, tracks: [palette.factions[0], palette.tracks[1]] }, 0.07);
  });

  it("rejects an indistinguishable faction pair in normal color vision", () => {
    expectFailedGate({ ...palette, factions: ["#3B6649", "#3B6649"] }, 0.14);
  });

  it.each([
    { vision: "Protan", factions: ["#006000", "#E02000"] },
    { vision: "Deutan", factions: ["#00A000", "#E00020"] },
  ] as const)(
    "rejects a normally distinct faction pair under $vision simulation",
    ({ factions }) => {
      const report = checkContrast({ ...palette, tracks: ["#264663", "#142a47"], factions });
      expect(report.ok).toBe(false);
      expect(report.violations).toHaveLength(1);
      expect(report.violations[0]).toMatchObject({ minimum: 0.06 });
      expect(report.violations[0]?.actual).toBeLessThan(0.06);
    },
  );
});
