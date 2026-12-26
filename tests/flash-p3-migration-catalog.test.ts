import { describe, expect, it } from "vitest";
import {
  buildCatalog,
  resolveEventForSource,
  resolveTrackForSource,
} from "../tools/legacy-migration/src/catalog.js";
import type { InventoryEntry } from "../tools/legacy-migration/src/types.js";

function entry(sourceId: string, edition: number): InventoryEntry {
  return {
    sourceId,
    edition,
    roundCode: null,
    trackHint: null,
    extension: sourceId.split(".").at(-1) ?? "",
    byteSize: 1,
    sha256: null,
    skipReason: null,
  };
}

describe("legacy catalog activity events", () => {
  it("splits seasonal and friendship works from the edition main event", () => {
    const catalog = buildCatalog([
      entry("4.第四届破晓/2020夏活/卡西尼.docx", 4),
      entry("4.第四届破晓/2021冬活/回车键.docx", 4),
      entry("4.第四届破晓/友谊赛/友谊稿.docx", 4),
      entry("4.第四届破晓/外场/外场稿.docx", 4),
    ]);

    const summer = resolveEventForSource(catalog, 4, "4.第四届破晓/2020夏活/卡西尼.docx");
    const winter = resolveEventForSource(catalog, 4, "4.第四届破晓/2021冬活/回车键.docx");
    const friendship = resolveEventForSource(catalog, 4, "4.第四届破晓/友谊赛/友谊稿.docx");
    const main = resolveEventForSource(catalog, 4, "4.第四届破晓/外场/外场稿.docx");

    expect(summer?.category).toBe("special_event");
    expect(summer?.slug).toBe("legacy-4-summer-2020");
    expect(winter?.slug).toBe("legacy-4-winter-2021");
    expect(friendship?.slug).toBe("legacy-4-friendship");
    expect(main?.slug).toBe("legacy-4");
    expect(
      resolveTrackForSource(catalog, 4, "4.第四届破晓/2020夏活/卡西尼.docx", null)?.trackVariant,
    ).toBe("special");
    expect(
      resolveTrackForSource(catalog, 4, "4.第四届破晓/外场/外场稿.docx", null)?.trackVariant,
    ).toBe("out_of_comp");
  });

  it("keeps activity event ids deterministic across inventory order", () => {
    const inventory = [
      entry("5.第五届破晓/2022年冬季活动/泡沫公主.docx", 5),
      entry("5.第五届破晓/2022写作组冬活原稿/泡沫公主原稿.docx", 5),
    ];
    const first = buildCatalog(inventory);
    const second = buildCatalog([...inventory].reverse());

    expect(first.events).toEqual(second.events);
    expect(resolveEventForSource(first, 5, inventory[0]?.sourceId ?? "")?.slug).toBe(
      "legacy-5-winter-2022",
    );
  });
});
