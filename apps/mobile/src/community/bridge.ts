import { defaultMobileTransport } from "../native/device-bridge";
import { EMPTY_ROOM_MAX_HASH_LENGTH, emptyRoomQuoteRefBlockSchema } from "@powlshaw/contracts";
import { SITE_ORIGIN, checked, type Transport } from "../co-reading/client";

export const COMMUNITY_USER_AGENT = "PowlShawCommunity/2";
export interface CredentialStore {
  /** Native secure storage, keyed by opaque device account scope. */
  save(accountScope: string, bearer: string): Promise<void>;
}
const used = new Map<string, number>();
export async function exchangeSessionCode(
  challenge: { code: string; expiresAt: string },
  credentials: CredentialStore,
  send: Transport = defaultMobileTransport(),
  now = Date.now(),
) {
  const { code } = challenge;
  const expiry = Date.parse(challenge.expiresAt);
  for (const [key, end] of used) if (end <= now) used.delete(key);
  if (
    typeof code !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(code) ||
    !(expiry > now && expiry <= now + 30000) ||
    used.has(code)
  )
    throw Error("Invalid or expired session code");
  used.set(code, expiry);
  const result = await checked<{
    tokenType: string;
    token: string;
    accountScope: string;
    expiresAt: string;
    ownedAuthorSlugs?: unknown;
  }>(
    await send(SITE_ORIGIN + "/api/mobile/session/exchange", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    }),
  );
  const { accountScope, expiresAt, token } = result;
  if (
    result.tokenType !== "Bearer" ||
    typeof token !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(token) ||
    typeof accountScope !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(accountScope) ||
    !(Date.parse(expiresAt) > now)
  )
    throw Error("Invalid device session");
  await credentials.save(accountScope, token);
  const ownedAuthorSlugs = Array.isArray(result.ownedAuthorSlugs)
    ? result.ownedAuthorSlugs.filter((slug): slug is string => typeof slug === "string")
    : [];
  return { accountScope, expiresAt, ownedAuthorSlugs };
}

export function isCommunityUrl(input: string) {
  try {
    const u = new URL(input);
    return (
      /^https:\/\/powlshaw\.com(?::443)?(?:[/?#]|$)/i.test(input) &&
      !input.includes("\\") &&
      u.protocol === "https:" &&
      u.origin === SITE_ORIGIN &&
      !u.username &&
      !u.password
    );
  } catch {
    return false;
  }
}
export function reviewUrl({
  roundEventSlug,
  trackSlug,
  workSlug,
}: {
  roundEventSlug: string;
  trackSlug: string;
  workSlug: string;
}) {
  if (
    ![roundEventSlug, trackSlug, workSlug].every(
      (s) => typeof s === "string" && /^[\p{L}\p{N}_-]+$/u.test(s),
    )
  )
    throw Error("Invalid review slug");
  const url = new URL("/reviews/" + encodeURIComponent(roundEventSlug), SITE_ORIGIN);
  url.searchParams.set("track", trackSlug);
  url.searchParams.set("work", workSlug);
  return url.href;
}
export interface RoomQuote {
  workSlug: string;
  chapterSlug?: string;
  refId?: string;
  paragraphIndex: number;
  offsetStart: number;
  offsetEnd: number;
  contentRevision: number;
  textVersion: 1;
}
export function emptyRoomUrl(ref: RoomQuote) {
  const { chapterSlug, contentRevision, textVersion } = ref;
  if (!Number.isSafeInteger(contentRevision) || contentRevision < 1 || textVersion !== 1)
    throw Error("Invalid quote revision");
  // Validate public identifiers before adding the resolver fields to the wire block.
  const block = emptyRoomQuoteRefBlockSchema.parse({
    id: "q",
    kind: "quote_ref",
    sourceKind: "work_quote",
    x: 500,
    y: 375,
    material: "bare",
    scale: "body",
    ink: "primary",
    orientation: "horizontal",
    rotation: 0,
    pinned: false,
    workSlug: ref.workSlug,
    refId: ref.refId,
    chapterSlug,
    paragraphIndex: ref.paragraphIndex,
    offsetStart: ref.offsetStart,
    offsetEnd: ref.offsetEnd,
  });
  const wire = {
    v: 1,
    showGrid: false,
    blocks: [{ ...block, contentRevision, textVersion }],
    links: [],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(wire));
  const hash =
    "#room=" +
    btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  if (hash.length > EMPTY_ROOM_MAX_HASH_LENGTH) throw Error("Room link too long");
  return SITE_ORIGIN + "/wander" + hash;
}
