/** P5.4 — private bearer-token RSS; never cached and never exposes account IDs. */
import { getDatabase } from "../../../../../server/db";
import { withPrivateNoStore } from "../../../../../server/http/private-response";
import { renderInboxRss } from "../../../../../server/notifications/rss";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await context.params;
  const handle = await getDatabase();
  const xml = await renderInboxRss(handle.client, token);
  const headers = withPrivateNoStore(
    new Headers({ "content-type": "application/rss+xml; charset=utf-8" }),
  );
  if (xml === null) {
    return new Response("Not found", {
      status: 404,
      headers: withPrivateNoStore(new Headers({ "content-type": "text/plain; charset=utf-8" })),
    });
  }
  return new Response(xml, { status: 200, headers });
}
