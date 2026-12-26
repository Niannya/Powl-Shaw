import { connection } from "next/server";
import { getWorksFeedCached, rssResponse } from "../../../../server/seo/feed.ts";

/** `/feed.xml` rewrite target. Public, cacheable for 10 minutes at the edge. */
export async function GET(): Promise<Response> {
  try {
    await connection();
  } catch (error) {
    if (!(error instanceof Error && error.message.includes("outside a request scope"))) {
      throw error;
    }
  }
  return rssResponse(await getWorksFeedCached());
}
