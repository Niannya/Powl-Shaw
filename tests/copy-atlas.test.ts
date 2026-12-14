import { describe, expect, it } from "vitest";
import { COPY_OVERRIDE_KEYS } from "@powlshaw/contracts";
import {
  ALL_COPY_ATLAS_ENTRIES,
  COPY_PAGE_SPECS,
  EXTENDED_COPY_KEYS,
  isAnyCopyAtlasKey,
  isExtendedCopyKey,
  resolveExtraCopy,
} from "../apps/web/src/config/copy-atlas";

describe("Full-Site Copy Atlas", () => {
  it("covers 100% of core COPY_OVERRIDE_KEYS plus all extended dictionaries with valid page and region mappings", () => {
    const pageById = new Map(COPY_PAGE_SPECS.map((p) => [p.id, p]));
    const coreEntries = ALL_COPY_ATLAS_ENTRIES.filter((e) => e.source === "core");
    const extEntries = ALL_COPY_ATLAS_ENTRIES.filter((e) => e.source === "extended");

    expect(coreEntries).toHaveLength(COPY_OVERRIDE_KEYS.length);
    expect(extEntries).toHaveLength(EXTENDED_COPY_KEYS.length);
    expect(EXTENDED_COPY_KEYS.length).toBeGreaterThan(400);

    for (const entry of ALL_COPY_ATLAS_ENTRIES) {
      expect(isAnyCopyAtlasKey(entry.key)).toBe(true);
      const page = pageById.get(entry.pageId);
      expect(page, `unknown pageId ${entry.pageId} for ${entry.key}`).toBeDefined();
      const regionIds = new Set(page!.wireframe.flat().map((r) => r.id));
      expect(
        regionIds.has(entry.sectionId),
        `unknown sectionId ${entry.sectionId} on page ${entry.pageId} for ${entry.key}`,
      ).toBe(true);
      expect(entry.label.trim().length, `empty label for ${entry.key}`).toBeGreaterThan(0);
    }
  });

  it("resolves extended copy overrides cleanly without mutating defaults", () => {
    expect(isExtendedCopyKey("folios.viewStream")).toBe(true);
    expect(isExtendedCopyKey("collections.allHeading")).toBe(true);
    expect(isExtendedCopyKey("nonexistent.key")).toBe(false);

    const resolved = resolveExtraCopy({ "folios.viewStream": "精选摘要" }, "folios");
    expect(resolved.viewStream).toBe("精选摘要");
    expect(resolved.viewCatalog).toBe("目录");
  });
});
