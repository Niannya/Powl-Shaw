/**
 * Idempotent transactional repair script for accounts affected by the historical
 * `registerWithInvite` bug that left `users.profile_nickname` at its default placeholder
 * (`破晓读者·*` or empty string).
 *
 * For each active account whose `profile_nickname` matches `^破晓读者·[0-9a-f]{4,}$` (or is empty),
 * finds that account's earliest claimed non-empty pen name (`authors.display_name`, 1–24 chars)
 * and updates `users.profile_nickname` inside a single write transaction.
 *
 * Usage:
 *   node --import ./scripts/ts-run.mjs scripts/repair-default-nicknames.ts --db file:.local-data/local.db
 *   node --import ./scripts/ts-run.mjs scripts/repair-default-nicknames.ts --db file:.local-data/local.db --apply
 */
import path from "node:path";
import { createRequire } from "node:module";

const reqDb = createRequire(path.resolve("packages/db/package.json"));
const { createClient } = reqDb("@libsql/client") as typeof import("@libsql/client");

const PLACEHOLDER_RE = /^破晓读者·[0-9a-f]{4,}$/iu;

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? (process.argv[idx + 1] ?? null) : null;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const dbUrl = parseArg("--db") ?? process.env["DATABASE_URL"];
  const authToken = parseArg("--token") ?? process.env["DATABASE_AUTH_TOKEN"];
  if (!dbUrl) throw new Error("Missing --db <url> or DATABASE_URL");

  const client = authToken ? createClient({ url: dbUrl, authToken }) : createClient({ url: dbUrl });
  try {
    const candidates = await client.execute({
      sql: `SELECT u.id, u.username, u.profile_nickname,
                   (SELECT a.display_name
                      FROM authors a
                     WHERE a.claimed_by_user_id = u.id
                       AND trim(a.display_name) <> ''
                     ORDER BY a.created_at ASC, a.id ASC
                     LIMIT 1) AS first_pen_name
              FROM users u
             WHERE u.status = 'active' AND u.is_active = 1
             ORDER BY u.created_at ASC, u.id ASC`,
      args: [],
    });

    const updates: Array<{
      readonly id: string;
      readonly username: string;
      readonly oldNickname: string;
      readonly newNickname: string;
    }> = [];

    for (const row of candidates.rows) {
      const id = String(row["id"]);
      const username = String(row["username"]);
      const current = String(row["profile_nickname"] ?? "").trim();
      const isPlaceholder = current.length === 0 || PLACEHOLDER_RE.test(current);
      if (!isPlaceholder) continue;
      const penName = String(row["first_pen_name"] ?? "").trim();
      const penLen = Array.from(penName).length;
      if (penLen < 1 || penLen > 24 || /[\u0000-\u001f\u007f]/u.test(penName)) {
        console.log(`[skip] ${username}: placeholder="${current}" but no valid claimed pen name`);
        continue;
      }
      updates.push({ id, username, oldNickname: current, newNickname: penName });
    }

    console.log(`[repair-nicknames] Mode=${apply ? "APPLY" : "DRY-RUN"} Matched=${updates.length}`);
    for (const item of updates) {
      console.log(`  - ${item.username}: "${item.oldNickname}" -> "${item.newNickname}"`);
    }

    if (apply && updates.length > 0) {
      const tx = await client.transaction("write");
      try {
        for (const item of updates) {
          await tx.execute({
            sql: `UPDATE users
                     SET profile_nickname = ?, profile_version = profile_version + 1
                   WHERE id = ? AND (trim(profile_nickname) = '' OR profile_nickname = ?)`,
            args: [item.newNickname, item.id, item.oldNickname],
          });
        }
        await tx.commit();
        console.log(`[repair-nicknames] Committed ${updates.length} nickname repair(s).`);
      } catch (error) {
        await tx.rollback();
        throw error;
      }
    }
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
