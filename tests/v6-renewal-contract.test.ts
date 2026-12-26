import { expect, it } from "vitest";
import {
  TABLE_NAMES,
  grantInputSchema,
  upsertEventInputSchema,
  publishWorkInputSchema,
  cacheTag,
} from "@powlshaw/contracts";
it("registers the admin renewal contract and rejects implicit grants", () => {
  expect(TABLE_NAMES).toContain("user_grants");
  expect(grantInputSchema.safeParse({ userId: "a", key: "events", enabled: true }).success).toBe(
    true,
  );
  expect(grantInputSchema.safeParse({ userId: "a", key: "admin", enabled: true }).success).toBe(
    false,
  );
  expect(cacheTag.salon("folios")).toBe("salon:folios");
  expect(upsertEventInputSchema.shape.status.safeParse("talk").success).toBe(true);
  expect(publishWorkInputSchema.shape.bylines.safeParse([{ penName: "林深" }]).success).toBe(true);
});
