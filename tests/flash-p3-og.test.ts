import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/index.js";
import {
  OG_BACKGROUND,
  OG_CACHE_CONTROL_PUBLIC,
  OG_FALLBACK_PNG,
  OG_HEIGHT,
  OG_WIDTH,
  buildOgModel,
  ogParamsFromSearch,
  resolveOgRequest,
} from "../apps/web/src/server/seo/og";
import {
  loadDisplayFont,
  renderGenericSheet,
  renderOgPng,
  resetOgFontCacheForTests,
  stripUnsupportedGlyphs,
} from "../apps/web/src/server/seo/og-render";
import { createP2Database, seedAuthor, seedEvent, seedWork } from "./helpers/p2-db";

vi.mock("next/og", () => {
  class FakeImageResponse extends Response {
    constructor() {
      super(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
  }
  return { ImageResponse: FakeImageResponse };
});

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

describe("og — resolveOgRequest", () => {
  let handle: DatabaseHandle;

  beforeAll(async () => {
    handle = await createP2Database();
    await seedWork(handle.client, {
      slug: "og-resolve-work",
      title: "夜航星图",
      subtitleHook: "卷一",
      visibility: "published",
    });
    await seedWork(handle.client, {
      slug: "og-resolve-sealed",
      title: "封存之书",
      visibility: "submitted_sealed",
    });
    await seedWork(handle.client, {
      slug: "og-resolve-member",
      title: "会员之书",
      visibility: "members_only",
    });
    await seedWork(handle.client, {
      slug: "og-resolve-draft",
      title: "草稿之书",
      visibility: "draft",
    });
    await seedEvent(handle.client, { slug: "og-resolve-event", title: "破晓祭" });
    await seedAuthor(handle.client, {
      slug: "og-resolve-author",
      displayName: "作者甲",
      bioMarkdown: "写作者",
    });
  });

  it("classifies a published work as public with a hashed cache key", async () => {
    const resolution = await resolveOgRequest(handle.client, {
      type: "work",
      slug: "og-resolve-work",
    });
    expect(resolution.kind).toBe("public");
    expect(resolution.type).toBe("work");
    expect(resolution.title).toBe("夜航星图");
    expect(resolution.subtitle).toBe("卷一");
    expect(resolution.cacheKey).toMatch(/^[0-9a-f]{16}$/);
  });

  it("classifies sealed, members-only and draft works as private", async () => {
    for (const slug of ["og-resolve-sealed", "og-resolve-member", "og-resolve-draft"]) {
      const resolution = await resolveOgRequest(handle.client, { type: "work", slug });
      expect(resolution.kind).toBe("private");
      expect(resolution.title).toBeNull();
      expect(resolution.subtitle).toBeNull();
      expect(resolution.cacheKey).toBeNull();
    }
  });

  it("classifies a missing work as missing", async () => {
    const resolution = await resolveOgRequest(handle.client, {
      type: "work",
      slug: "og-resolve-absent",
    });
    expect(resolution.kind).toBe("missing");
    expect(resolution.cacheKey).toBeNull();
  });

  it("resolves public event and author pages", async () => {
    const event = await resolveOgRequest(handle.client, {
      type: "event",
      slug: "og-resolve-event",
    });
    expect(event).toMatchObject({ kind: "public", type: "event", title: "破晓祭", subtitle: null });

    const author = await resolveOgRequest(handle.client, {
      type: "author",
      slug: "og-resolve-author",
    });
    expect(author).toMatchObject({
      kind: "public",
      type: "author",
      title: "作者甲",
      subtitle: "写作者",
    });
  });

  it("treats an unknown type or a missing slug as missing", async () => {
    const unknown = await resolveOgRequest(handle.client, { type: "lab", slug: "whatever" });
    const noSlug = await resolveOgRequest(handle.client, { type: "work" });
    const emptySlug = await resolveOgRequest(handle.client, { type: "work", slug: "   " });
    expect(unknown.kind).toBe("missing");
    expect(unknown.type).toBeNull();
    expect(noSlug.kind).toBe("missing");
    expect(emptySlug.kind).toBe("missing");
  });

  it("accepts id as a slug fallback and parses URLSearchParams", async () => {
    const params = ogParamsFromSearch(new URLSearchParams("type=work&id=og-resolve-work&slug="));
    expect(params).toMatchObject({ type: "work", id: "og-resolve-work" });
    const resolution = await resolveOgRequest(handle.client, params);
    expect(resolution.kind).toBe("public");
    expect(resolution.title).toBe("夜航星图");
  });
});

describe("og — buildOgModel", () => {
  it("builds the public sheet model with eyebrow, seal, footer and palette", () => {
    const model = buildOgModel("public", "夜航星图", "卷一");
    expect(model.kind).toBe("public");
    expect(model.eyebrowLatin).toBe("POWLSHAW");
    expect(model.eyebrowCjk).toBe("破晓");
    expect(model.title).toBe("夜航星图");
    expect(model.subtitle).toBe("卷一");
    expect(model.quotes).toBe(true);
    expect(model.footerLeft).toBe("POWLSHAW · EST. 2017");
    expect(model.footerRight).toBe("破晓 · 文学档案");
    expect(model.sealText).toBe("破");
    expect(model.background).toBe("#F9F8F5");
    expect(model.ruleWidth).toBe(4);
    expect(model.width).toBe(1200);
    expect(model.height).toBe(630);
    expect(model.ariaLabel).toContain("夜航星图");
  });

  it("never carries a title into the private generic sheet", () => {
    for (const kind of ["private", "missing"] as const) {
      const model = buildOgModel(kind, "泄露标题", "泄露副标题");
      expect(model.kind).toBe("private");
      expect(model.title).toBeNull();
      expect(model.subtitle).toBeNull();
      expect(model.quotes).toBe(false);
      expect(model.ariaLabel).toBe("破晓 · 未公开书页");
      expect(model.background).toBe(OG_BACKGROUND);
    }
  });

  it("clips an over-long title with an ellipsis", () => {
    const model = buildOgModel("public", "字".repeat(90));
    expect(model.title).not.toBeNull();
    expect(Array.from(model.title ?? "")).toHaveLength(40);
    expect(model.title?.endsWith("…")).toBe(true);
  });
});

describe("og — renderer", () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "powlshaw-og-font-"));
  });

  afterAll(async () => {
    delete process.env["POWLSHAW_OG_FONT_PATH"];
    resetOgFontCacheForTests();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("ships a non-empty fallback PNG constant", () => {
    expect(OG_FALLBACK_PNG.byteLength).toBeGreaterThan(0);
    expect([...OG_FALLBACK_PNG.slice(0, 4)]).toEqual(PNG_MAGIC);
  });

  it("hand-writes a 1200×630 generic sheet", () => {
    const sheet = renderGenericSheet();
    expect([...sheet.slice(0, 4)]).toEqual(PNG_MAGIC);
    const header = view(sheet);
    expect(header.getUint32(16)).toBe(OG_WIDTH);
    expect(header.getUint32(20)).toBe(OG_HEIGHT);
  });

  it("renders through the injected ImageResponse", async () => {
    const png = await renderOgPng(buildOgModel("public", "夜航星图"), Buffer.from([1, 2, 3]));
    expect([...png.slice(0, 4)]).toEqual(PNG_MAGIC);
  });

  it("skips an unreadable env font and falls back to the bundled font", async () => {
    process.env["POWLSHAW_OG_FONT_PATH"] = join(tempDir, "absent.ttf");
    resetOgFontCacheForTests();
    expect(loadDisplayFont()).not.toBeNull();
    const png = await renderOgPng(buildOgModel("public", "夜航星图"), null);
    expect([...png.slice(0, 4)]).toEqual(PNG_MAGIC);
    delete process.env["POWLSHAW_OG_FONT_PATH"];
    resetOgFontCacheForTests();
  });

  it("loads and caches the font buffer from the env override", async () => {
    const fontPath = join(tempDir, "stub.ttf");
    const payload = Buffer.from([0x00, 0x01, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]);
    await writeFile(fontPath, payload);
    process.env["POWLSHAW_OG_FONT_PATH"] = fontPath;
    resetOgFontCacheForTests();
    const first = loadDisplayFont();
    const second = loadDisplayFont();
    expect(first?.equals(payload)).toBe(true);
    expect(second).toBe(first);
    delete process.env["POWLSHAW_OG_FONT_PATH"];
    resetOgFontCacheForTests();
  });

  it("finds the bundled display-subset font from the repo root", () => {
    resetOgFontCacheForTests();
    const font = loadDisplayFont();
    expect(font).not.toBeNull();
    expect(font?.byteLength ?? 0).toBeGreaterThan(1000);
  });

  it("strips control, surrogate and astral glyphs only", () => {
    expect(stripUnsupportedGlyphs("A\u0001B\u0000C")).toBe("ABC");
    expect(stripUnsupportedGlyphs("破晓😀星图")).toBe("破晓星图");
    expect(stripUnsupportedGlyphs("夜航星图")).toBe("夜航星图");
  });

  it("exposes the public OG cache control with the immutable ?v= intent", () => {
    expect(OG_CACHE_CONTROL_PUBLIC).toBe("public, s-maxage=86400, stale-while-revalidate=604800");
  });
});
