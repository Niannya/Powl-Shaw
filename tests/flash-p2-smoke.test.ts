import { describe, expect, it } from "vitest";
import {
  changePassword,
  issuePasswordResetCode,
  login,
  registerWithInvite,
  resetPassword,
  updateUserStatus,
} from "../apps/web/src/server/auth/identity";
import { hashPassword } from "../apps/web/src/server/auth/password";
import { createP2Database, isoAt, seedInviteCode, seedSession, seedUser } from "./helpers/p2-db";

const IP_HASH = "a".repeat(64);

describe("p2 smoke", () => {
  it("registers once under concurrency", async () => {
    const { client } = await createP2Database();
    const admin = await seedUser(client, {
      username: "admin",
      passwordHash: await hashPassword("admin-pass"),
    });
    await seedInviteCode(client, { code: "INVITE-ONE", createdById: admin, maxUses: 1 });
    const input = {
      inviteCode: "INVITE-ONE",
      username: "newbie",
      password: "password-1",
      initialDisplayName: "新人",
      initialAuthorSlug: "newbie",
    };
    const results = await Promise.all([
      registerWithInvite(client, input, { ipHash: IP_HASH }),
      registerWithInvite(client, input, { ipHash: IP_HASH }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).map((result) => result.code)).toEqual([
      "invite_invalid",
    ]);
    const sessions = await client.execute("SELECT COUNT(*) AS count FROM sessions");
    expect(Number(sessions.rows[0]?.["count"])).toBe(1);
  });

  it("logs in, changes password and revokes other sessions", async () => {
    const { client } = await createP2Database();
    const user = await seedUser(client, {
      username: "member",
      passwordHash: await hashPassword("old-password"),
    });
    const other = await seedSession(client, {
      userId: user,
      tokenHash: "f".repeat(64),
      createdAt: isoAt(-60_000),
    });
    expect(other.length).toBeGreaterThan(0);
    const result = await login(
      client,
      { username: "member", password: "old-password" },
      { ipHash: IP_HASH },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const changed = await changePassword(
      client,
      { currentPassword: "old-password", newPassword: "new-password" },
      {
        userId: user,
        currentToken: result.session.token,
        currentPassword: "old-password",
        newPassword: "new-password",
        ipHash: IP_HASH,
      },
    );
    expect(changed.ok).toBe(true);
    const sessions = await client.execute("SELECT COUNT(*) AS count FROM sessions");
    expect(Number(sessions.rows[0]?.["count"])).toBe(1);
  });

  it("issues and redeems a 15m reset code once", async () => {
    const { client } = await createP2Database();
    const user = await seedUser(client, {
      username: "forgetful",
      passwordHash: await hashPassword("forgotten"),
    });
    await seedSession(client, { userId: user, tokenHash: "e".repeat(64) });
    const issued = await issuePasswordResetCode(client, "forgetful");
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(issued.code).toHaveLength(12);
    const reset = await resetPassword(
      client,
      { username: "forgetful", resetToken: issued.code, newPassword: "brand-new-pass" },
      { ipHash: IP_HASH },
    );
    expect(reset.ok).toBe(true);
    const sessions = await client.execute("SELECT COUNT(*) AS count FROM sessions");
    expect(Number(sessions.rows[0]?.["count"])).toBe(0);
    const rows = await client.execute({
      sql: "SELECT reset_token_hash FROM users WHERE id = ?",
      args: [user],
    });
    expect(rows.rows[0]?.["reset_token_hash"]).toBeNull();
  });

  it("deactivation clears sessions and claims in one transaction", async () => {
    const { client } = await createP2Database();
    const admin = await seedUser(client, { username: "admin", role: "admin" });
    const user = await seedUser(client, {
      username: "leaving",
      inboxRssTokenHash: "token",
      resetTokenHash: "reset",
      resetExpiresAt: isoAt(60_000),
    });
    await seedSession(client, { userId: user, tokenHash: "d".repeat(64) });
    const result = await updateUserStatus(client, {
      targetUserId: user,
      status: "deactivated",
      actorId: admin,
    });
    expect(result.ok).toBe(true);
    const sessions = await client.execute("SELECT COUNT(*) AS count FROM sessions");
    expect(Number(sessions.rows[0]?.["count"])).toBe(0);
    const rows = await client.execute({
      sql: "SELECT inbox_rss_token_hash, reset_token_hash FROM users WHERE id = ?",
      args: [user],
    });
    expect(rows.rows[0]?.["inbox_rss_token_hash"]).toBeNull();
    expect(rows.rows[0]?.["reset_token_hash"]).toBeNull();
  });
});
