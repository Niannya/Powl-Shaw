import { describe, expect, it } from "vitest";
import { cacheLifeForTag, cacheTag, isCacheTag, publishWorkInputSchema } from "@powlshaw/contracts";

const work = {
  title: "冬夜钟声",
  contentDocJson: null,
  contentHtml: "<p>雪落在窗台上。</p>",
  typographyConfig: {},
  visibility: "published",
  authorSlugs: [],
};

describe("publication choices", () => {
  it("accepts a display name without a pre-existing slug or event", () => {
    expect(
      publishWorkInputSchema.parse({ ...work, newPenName: "  山间  ", eventSlug: null }),
    ).toMatchObject({ newPenName: "山间", authorSlugs: [], eventSlug: null });
  });
  it("keeps the exhibition choice independent of event submission", () => {
    expect(
      publishWorkInputSchema.parse({
        ...work,
        authorSlugs: ["author-a"],
        eventSlug: "spring",
        folioListed: false,
        folioStatus: "serializing",
      }),
    ).toMatchObject({ eventSlug: "spring", folioListed: false, folioStatus: "serializing" });
  });
  it("requires a byline and counts the new name toward the twelve-credit limit", () => {
    expect(publishWorkInputSchema.safeParse(work).success).toBe(false);
    expect(publishWorkInputSchema.safeParse({ ...work, newPenName: "  " }).success).toBe(false);
    expect(
      publishWorkInputSchema.safeParse({
        ...work,
        authorSlugs: Array.from({ length: 12 }, (_, i) => `author-${i}`),
        newPenName: "山间",
      }).success,
    ).toBe(false);
  });
  it("accepts unsigned drafts, checks pen lengths and retains explicit event changes", () => {
    expect(publishWorkInputSchema.safeParse({ ...work, visibility: "draft" }).success).toBe(true);
    const bylines = Array.from({ length: 12 }, (_, i) => ({
      penName: String(i).padStart(24, "甲"),
    }));
    const submissions = [{ eventSlug: "beta", trackSlug: "normal" }];
    const withdrawEventSlugs = ["alpha"];
    expect(
      publishWorkInputSchema.parse({ ...work, bylines, submissions, withdrawEventSlugs }),
    ).toMatchObject({ bylines, submissions, withdrawEventSlugs });
    expect(
      publishWorkInputSchema.safeParse({ ...work, bylines: [{ penName: "字".repeat(25) }] })
        .success,
    ).toBe(false);
  });

  it("registers the FOLIOS cache channel for exhibition changes", () => {
    expect(isCacheTag("salon:folios")).toBe(true);
    expect(cacheLifeForTag(cacheTag.salon("folios"))).toBe("minutes");
  });
});
