import { getAuthorFeedCached, rssResponse } from "../../../../../server/seo/feed.ts";

const SAFE_SLUG = /^[a-z0-9_-]{2,120}$/;

/** `/authors/:slug/feed.xml` rewrite target; unknown or malformed slug → 404. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const xml = SAFE_SLUG.test(slug) ? await getAuthorFeedCached(slug) : null;
  if (xml === null) {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return rssResponse(xml);
}
