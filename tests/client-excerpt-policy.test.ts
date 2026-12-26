import { describe, expect, it, vi } from "vitest";

// Exercise only the shared policy, without a renderer, native bridge or canvas.
vi.mock("@/components/primitives", () => ({}));
vi.mock("@/ports/client-port", () => ({}));

// Vitest loads the client TSX module. The root test project has no JSX transform.
const excerptModule = "../apps/client/src/reader/ExcerptAndLightbox.tsx";
const { formatExcerptAttribution, resolvePngSave, validateExcerptSource, wrapKinsokuLines } =
  await import(excerptModule);

const source = { quote: "一行引文", visibility: "public", available: true } as const;

describe("excerpt source policy", () => {
  it("requires a visible quote and a known sharing scope", () => {
    expect(validateExcerptSource(source)).toBeNull();
    expect(validateExcerptSource({ ...source, visibility: "circle" })).toBeNull();
    for (const quote of ["", " \n\t　"]) {
      expect(validateExcerptSource({ ...source, quote })).toBe("请选择引文");
    }
    for (const visibility of ["private", "private_self", "members_only", "unknown"] as const) {
      expect(validateExcerptSource({ ...source, visibility })).not.toBeNull();
    }
  });

  it("rejects a previously allowed preview once its source disappears or is revoked", () => {
    expect(validateExcerptSource(source)).toBeNull();
    expect(validateExcerptSource({ ...source, available: false })).not.toBeNull();
    expect(validateExcerptSource({ ...source, revoked: true })).not.toBeNull();
  });

  it("keeps locked or unparsed spoilers off the card", () => {
    expect(validateExcerptSource({ ...source, heimuLocked: true })).not.toBeNull();
    for (const quote of ["[黑幕]内容[/黑幕]", "句子[黑幕]未展开", "<span data-heimu>内容</span>"]) {
      expect(validateExcerptSource({ ...source, quote })).not.toBeNull();
    }
  });

  it("counts complete characters and refuses oversized cards instead of truncating", () => {
    const quote = "𠮷".repeat(520);
    expect(validateExcerptSource({ ...source, quote })).toBeNull();
    expect(validateExcerptSource({ ...source, quote: quote + "字" })).toBe("请缩短引文");
    expect(validateExcerptSource({ ...source, quote: "字\n".repeat(80) })).toBe("请缩短引文");
  });

  it("leaves hidden metadata blank without adding empty brackets or separators", () => {
    expect(formatExcerptAttribution("", " ")).toEqual({ title: "", byline: "" });
    expect(formatExcerptAttribution("书名")).toEqual({ title: "《书名》", byline: "" });
    expect(formatExcerptAttribution("书名", "", "第一章").byline).toBe("第一章");
    expect(formatExcerptAttribution("书名", "作者", "第一章").byline).toBe("作者 · 第一章");
  });

  it("keeps quotation marks with the quoted words across lines", () => {
    expect(wrapKinsokuLines("甲乙“丙丁戊”\r\n\r\n末", (line: string) => line.length, 3)).toEqual([
      "甲乙",
      "“丙丁",
      "戊”",
      "",
      "末",
    ]);
  });
});

describe("excerpt PNG save destination", () => {
  it("never requests another download after the user cancels", () => {
    expect(resolvePngSave({ cancelled: true }, true)).toBe("cancelled");
    expect(resolvePngSave({ saved: false, cancelled: true }, false)).toBe("cancelled");
    expect(resolvePngSave({ saved: false }, true)).toBe("unsaved");
  });

  it("handles legacy saves and only downloads in a browser", () => {
    expect(resolvePngSave(true, true)).toBe("saved");
    expect(resolvePngSave({ saved: true }, false)).toBe("saved");
    expect(resolvePngSave(false, true)).toBe("unsaved");
    expect(resolvePngSave(undefined, true)).toBe("unsaved");
    expect(resolvePngSave(undefined, false)).toBe("download");
    expect(resolvePngSave({ saved: false }, false)).toBe("download");
  });
});
