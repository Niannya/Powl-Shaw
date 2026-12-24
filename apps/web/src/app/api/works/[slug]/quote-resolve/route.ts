import { resolveWanderQuote } from "@powlshaw/contracts";
import { getDatabase } from "../../../../../server/db";
import { isPublicWorkSlug } from "../../../../../server/works/ids";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const query = new URL(request.url).searchParams;
  const headers = { "Cache-Control": "no-store" };
  const unavailable = () => Response.json({ status: "unavailable" }, { headers });
  const chapter = query.get("ch");
  const integer = (key: string) => {
    const values = query.getAll(key);
    const raw = values[0] ?? "";
    return values.length === 1 && /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
  };
  const ref = {
    textVersion: integer("tv"),
    paragraphIndex: integer("p"),
    offsetStart: integer("s"),
    offsetEnd: integer("e"),
  };
  const version = integer("rev");
  if (
    !isPublicWorkSlug(slug) ||
    query.getAll("ch").length > 1 ||
    (chapter !== null && !/^[a-z0-9-]{1,80}$/.test(chapter)) ||
    !Number.isSafeInteger(version) ||
    ref.textVersion !== 1 ||
    !Object.values(ref).every(Number.isSafeInteger)
  )
    return unavailable();
  const { client } = await getDatabase();
  const { rows } = await client.execute(
    chapter === null
      ? {
          sql: "SELECT content_html FROM works WHERE slug=? AND visibility='published' AND version=?",
          args: [slug, version],
        }
      : {
          sql: "SELECT c.content_html FROM works w JOIN work_chapters c ON c.work_id=w.id WHERE w.slug=? AND w.visibility='published' AND c.slug=? AND c.visibility='published' AND c.version=?",
          args: [slug, chapter, version],
        },
  );
  const html = rows[0]?.["content_html"];
  const quoteText = typeof html === "string" ? resolveWanderQuote(html, ref) : null;
  return quoteText === null
    ? unavailable()
    : Response.json({ status: "ok", quoteText }, { headers });
}
