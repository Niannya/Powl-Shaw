import { expect, it } from "vitest";
import { createP2Database, seedUser } from "./helpers/p2-db";
import { setGrant, hasGrant, canManageMember } from "../apps/web/src/server/auth/management";
import { updateUserStatus } from "../apps/web/src/server/auth/identity";
it("all admins are permanent, grants take effect and can be revoked even for an existing curator", async () => {
  const db = await createP2Database();
  const c = db.client;
  try {
    const admin = await seedUser(c, { role: "admin" }),
      other = await seedUser(c, { role: "admin" }),
      planner = await seedUser(c, { role: "curator" }),
      member = await seedUser(c);
    expect(await hasGrant(c, planner, "events")).toBe(true);
    expect(await setGrant(c, admin, { userId: planner, key: "events", enabled: false })).toBe(true);
    expect(await hasGrant(c, planner, "events")).toBe(false);
    expect(await setGrant(c, member, { userId: planner, key: "members", enabled: true })).toBe(
      false,
    );
    expect(await setGrant(c, other, { userId: planner, key: "members", enabled: true })).toBe(true);
    expect(await canManageMember(c, planner, member)).toBe(true);
    expect(await canManageMember(c, planner, admin)).toBe(false);
    expect(await setGrant(c, other, { userId: admin, key: "content", enabled: false })).toBe(false);
    expect(
      (
        await updateUserStatus(c, {
          targetUserId: other,
          actorId: admin,
          status: "active",
          role: "member",
        })
      ).ok,
    ).toBe(false);
  } finally {
    c.close();
  }
});
