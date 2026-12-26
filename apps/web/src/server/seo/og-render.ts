/**
 * 09 §3 R3 — OG image renderer (satori via `next/og`).
 *
 * Kept separate from `og.ts` so the request/model resolution stays pure and
 * unit-testable (and so the renderer can be exercised with a stubbed
 * `ImageResponse`). Font resolution order matches the handoff contract:
 * env override → repo-root public/fonts → app-level public/fonts.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createElement } from "react";

import { ImageResponse } from "next/og";

import { fontGlyphCoverage } from "./og-font-coverage.ts";
import { OG_HEIGHT, OG_WIDTH, type OgModel } from "./og.ts";

export const OG_FONT_FAMILY = "PowlshawOgDisplay";

const FONT_ENV = "POWLSHAW_OG_FONT_PATH";
/** Legacy BMP-only text filter. The renderer uses the actual font cmap instead. */
export function stripUnsupportedGlyphs(text: string): string {
  let result = "";
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint < 0x20) continue;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    if (codePoint >= 0x10000) continue;
    result += char;
  }
  return result;
}

let fontCache: Buffer | null | undefined;

function readFont(candidate: string): Buffer | null {
  if (!existsSync(candidate)) return null;
  try {
    return readFileSync(candidate);
  } catch {
    return null;
  }
}

/** Cached module-scope font buffer; `null` means "no readable font". */
export function loadDisplayFont(): Buffer | null {
  if (fontCache !== undefined) return fontCache;
  const candidates: string[] = [];
  const fromEnv = process.env[FONT_ENV];
  if (typeof fromEnv === "string" && fromEnv.length > 0) candidates.push(fromEnv);
  // Literal paths let Turbopack trace the font without scanning the whole tree.
  candidates.push(
    join(process.cwd(), "public/fonts/og-display-subset.ttf"),
    join(process.cwd(), "apps/web/public/fonts/og-display-subset.ttf"),
  );
  for (const candidate of candidates) {
    const buffer = readFont(candidate);
    if (buffer !== null) {
      fontCache = buffer;
      return buffer;
    }
  }
  fontCache = null;
  return null;
}

export function resetOgFontCacheForTests(): void {
  fontCache = undefined;
}

function seal(text: string, fontFamily: string): ReturnType<typeof createElement> {
  return createElement(
    "div",
    {
      style: {
        position: "absolute",
        right: 72,
        bottom: 56,
        width: 48,
        height: 48,
        borderRadius: 24,
        border: "2px solid #9E3E37",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 24,
        color: "#9E3E37",
        fontFamily,
      },
    },
    text,
  );
}

function footer(model: OgModel, fontFamily: string): ReturnType<typeof createElement> {
  return createElement(
    "div",
    {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-end",
        width: "100%",
        paddingRight: 96,
        fontSize: 20,
        letterSpacing: 2,
        color: "#5F5B55",
      },
    },
    createElement("span", { style: { fontFamily: "monospace" } }, model.footerLeft),
    createElement("span", { style: { fontFamily } }, model.footerRight),
  );
}

function body(model: OgModel, fontFamily: string): ReturnType<typeof createElement> {
  const heading =
    model.title === null
      ? createElement(
          "div",
          { style: { fontSize: 72, lineHeight: 1.2, fontFamily } },
          model.eyebrowCjk,
        )
      : createElement(
          "div",
          { style: { fontSize: 64, lineHeight: 1.22, fontFamily, letterSpacing: 1 } },
          model.quotes ? `“${model.title}”` : model.title,
        );
  const subtitle =
    model.subtitle === null || model.subtitle.length === 0
      ? null
      : createElement(
          "div",
          { style: { marginTop: 24, fontSize: 26, color: "#5F5B55", fontFamily } },
          model.subtitle,
        );
  return createElement(
    "div",
    {
      style: {
        position: "absolute",
        left: 80,
        right: 80,
        top: 150,
        bottom: 140,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      },
    },
    createElement(
      "div",
      { style: { display: "flex", flexDirection: "column" } },
      heading,
      subtitle,
    ),
    footer(model, fontFamily),
  );
}

function sheet(model: OgModel, fontFamily: string): ReturnType<typeof createElement> {
  return createElement(
    "div",
    {
      style: {
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        position: "relative",
        backgroundColor: model.background,
        color: model.ink,
      },
    },
    createElement("div", {
      style: {
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: model.ruleWidth,
        backgroundColor: model.ink,
      },
    }),
    createElement(
      "div",
      {
        style: {
          position: "absolute",
          left: 80,
          top: 80,
          display: "flex",
          alignItems: "baseline",
          letterSpacing: 6,
          fontSize: 24,
          color: "#5F5B55",
        },
      },
      createElement("span", { style: { fontFamily: "monospace" } }, model.eyebrowLatin),
      createElement("span", { style: { marginLeft: 16, fontFamily } }, model.eyebrowCjk),
    ),
    body(model, fontFamily),
    seal(model.sealText, fontFamily),
  );
}

async function toPng(
  element: ReturnType<typeof createElement>,
  fontData: Buffer,
): Promise<Uint8Array> {
  const response = new ImageResponse(element, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: [
      {
        name: OG_FONT_FAMILY,
        data: fontData,
        weight: 400,
        style: "normal",
      },
    ],
  });
  return new Uint8Array(await response.arrayBuffer());
}

// Format controls and variation selectors are not standalone glyphs. Avoid
// requesting emoji/IVS variants from the renderer's external fallback loader.
const NON_RENDERING_CODE_POINT = /[\p{Cc}\p{Cf}\p{Cs}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;

/** Keep covered rare characters and replace unsupported ones before ImageResponse. */
export async function renderOgPng(model: OgModel, fontData: Buffer | null): Promise<Uint8Array> {
  const font = fontData ?? loadDisplayFont();
  const hasGlyph = font === null ? null : fontGlyphCoverage(font);
  if (font === null || hasGlyph === null) return renderGenericSheet(model.background, model.ink);

  const replacement = ["□", "�", "?"].find((char) => hasGlyph(char.codePointAt(0)!)) ?? "";
  const prepareText = (text: string): string => {
    let result = "";
    for (const char of text.normalize("NFC")) {
      if (NON_RENDERING_CODE_POINT.test(char)) continue;
      result += hasGlyph(char.codePointAt(0)!) ? char : replacement;
    }
    return result;
  };
  const renderableModel: OgModel = {
    ...model,
    eyebrowLatin: prepareText(model.eyebrowLatin),
    eyebrowCjk: prepareText(model.eyebrowCjk),
    title: model.title === null ? null : prepareText(model.title) || null,
    subtitle: model.subtitle === null ? null : prepareText(model.subtitle) || null,
    footerLeft: prepareText(model.footerLeft),
    footerRight: prepareText(model.footerRight),
    sealText: prepareText(model.sealText),
    quotes: model.quotes && hasGlyph(0x201c) && hasGlyph(0x201d),
  };
  try {
    return await toPng(sheet(renderableModel, OG_FONT_FAMILY), font);
  } catch {
    return renderGenericSheet(model.background, model.ink);
  }
}

/**
 * Font-less generic sheet: a hand-written solid-colour PNG (no compression
 * dependency). Deliberately tiny — it is a last-resort placeholder, never 500.
 */
export function renderGenericSheet(background = "#F9F8F5", ink = "#22201D"): Uint8Array {
  const width = 1200;
  const height = 630;
  const rgb = (hex: string): [number, number, number] => {
    const clean = hex.replace("#", "");
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  };
  const [br, bg, bb] = rgb(background);
  const [ir, ig, ib] = rgb(ink);

  const raw = Buffer.alloc(height * (1 + width * 3), 0);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0;
    offset += 1;
    for (let x = 0; x < width; x += 1) {
      const isRule = y < 4;
      raw[offset] = isRule ? ir : br;
      raw[offset + 1] = isRule ? ig : bg;
      raw[offset + 2] = isRule ? ib : bb;
      offset += 3;
    }
  }

  const chunks: Buffer[] = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  chunks.push(pngChunk("IHDR", ihdr));
  chunks.push(pngChunk("IDAT", zlibDeflate(raw)));
  chunks.push(pngChunk("IEND", Buffer.alloc(0)));
  return new Uint8Array(Buffer.concat(chunks));
}

function zlibDeflate(data: Buffer): Buffer {
  return deflateSync(data);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])) >>> 0, 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let k = 0; k < 8; k += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
