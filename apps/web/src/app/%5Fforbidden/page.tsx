import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import Forbidden from "../forbidden";

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.errors.forbiddenTitle,
    robots: { index: false, follow: false },
  };
}

/**
 * Internal render shell for `src/proxy.ts` first-byte `NextResponse.rewrite('/_forbidden', { status: 403 })`
 * (`01 §3`, `01 §4 R6`, `D26`, `D52`, `D74`).
 * Physically located at URL-encoded `app/%5Fforbidden/` to avoid Next.js private underscore folder exclusion.
 * Direct public requests without a valid HMAC signature header are blocked with `404` in `src/proxy.ts`.
 */
export default function InternalForbiddenPage() {
  return <Forbidden />;
}
