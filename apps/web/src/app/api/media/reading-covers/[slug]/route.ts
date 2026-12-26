import { getDatabase, type LibsqlClient } from "../../../../../server/db";
import { privateJson, withPrivateNoStore } from "../../../../../server/http/private-response";
import { parseReadingCoverMetadata } from "../../../../../server/reading/covers";
import { readingPublicSql } from "../../../../../server/reading/permissions";
import { getStorageProvider } from "../../../../../server/storage";

async function publicCover(client: LibsqlClient, slug: string) {
  const { rows } = await client.execute({
    sql: `SELECT b.id, s.value_json
            FROM reading_books b
            JOIN site_settings s ON s.key = 'reading.cover.' || b.id
           WHERE b.slug = ? AND ${readingPublicSql()} LIMIT 1`,
    args: [slug],
  });
  const row = rows[0];
  if (!row) return null;
  const bookId = String(row["id"]);
  const metadata = parseReadingCoverMetadata(row["value_json"], bookId);
  return metadata ? { bookId, ...metadata } : null;
}

function notFound() {
  return privateJson({ error: "not_found" }, 404, { "X-Content-Type-Options": "nosniff" });
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const { client } = await getDatabase();
  const cover = await publicCover(client, slug);
  if (!cover) return notFound();
  const bytes = await getStorageProvider().getObject("media", cover.storageKey);
  if (!bytes) return notFound();

  // Storage I/O can outlive both public visibility and this particular cover.
  const current = await publicCover(client, slug);
  if (
    !current ||
    current.bookId !== cover.bookId ||
    current.storageKey !== cover.storageKey ||
    current.mimeType !== cover.mimeType ||
    current.sha256 !== cover.sha256
  ) {
    return notFound();
  }
  const headers = withPrivateNoStore();
  headers.set("Content-Type", cover.mimeType);
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(new Uint8Array(bytes), { headers });
}
