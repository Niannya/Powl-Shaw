import { connection } from "next/server";
import { getSalonFeedCached, rssResponse } from "../../../../server/seo/feed.ts";

/** `/salon/feed.xml` rewrite target. */
export async function GET(): Promise<Response> {
  try {
    await connection();
  } catch (error) {
    if (!(error instanceof Error && error.message.includes("outside a request scope"))) {
      throw error;
    }
  }
  return rssResponse(await getSalonFeedCached());
}
