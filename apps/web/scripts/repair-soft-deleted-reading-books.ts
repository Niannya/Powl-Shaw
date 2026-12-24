// Step 3, after old instances drain and caches are flushed. Run with
// node --import ./scripts/ts-run.mjs apps/web/scripts/repair-soft-deleted-reading-books.ts [--apply]
import { pathToFileURL } from "node:url";
import { createDatabase, type LibsqlClient } from "../../../packages/db/src/client.ts";

const legacy = `status='taken_down' AND deleted_at IS NOT NULL AND taken_down_at IS NULL
 AND deleted_from_status IN ('recruiting','active','concluded')`;

export async function repairSoftDeletedReadingBooks(
  client: Pick<LibsqlClient, "execute">,
  apply = false,
) {
  if (!apply)
    return Number(
      (await client.execute(`SELECT COUNT(*) AS count FROM reading_books WHERE ${legacy}`))
        .rows[0]?.["count"],
    );
  // Keep the deletion marker. Step 4 rebuilds indexes and shared bubble counts.
  return (
    await client.execute(`UPDATE reading_books SET status=deleted_from_status WHERE ${legacy}`)
  ).rowsAffected;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const apply = process.argv.includes("--apply");
  const { client } = await createDatabase();
  try {
    console.log(
      JSON.stringify({ apply, count: await repairSoftDeletedReadingBooks(client, apply) }),
    );
  } finally {
    client.close();
  }
}
