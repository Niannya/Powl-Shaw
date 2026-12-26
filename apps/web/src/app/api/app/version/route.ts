import { connection, NextResponse } from "next/server";
import { fetchLatestAppRelease, type AppVersionPayload } from "../../../../lib/server/app-release";

export type { AppVersionPayload };

export async function GET(request?: Request): Promise<Response> {
  await connection();
  let fresh = false;
  if (request?.url) {
    try {
      const searchParams = new URL(request.url).searchParams;
      fresh = searchParams.get("refresh") === "1" || searchParams.get("fresh") === "1";
    } catch {
      fresh = false;
    }
  }
  const payload = await fetchLatestAppRelease(fresh, { publicRefresh: fresh });
  return new NextResponse(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control":
        fresh || payload.source === "fallback"
          ? "no-store, max-age=0"
          : "public, max-age=30, s-maxage=60, stale-while-revalidate=300",
    },
  });
}
