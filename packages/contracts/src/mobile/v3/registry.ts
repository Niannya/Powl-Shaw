import { z } from "zod";
import * as a from "./auth.ts";
import * as p from "./profile.ts";
import * as r from "./reading.ts";
import * as c from "./circle.ts";
import * as s from "./powlshaw.ts";
import * as i from "./inbox.ts";
import { readingStatusInput, readingStatusOutput } from "./revocation.ts";
import { mobileFailureV3Schema, mobileResultV3Schema } from "./result.ts";
import { reactionState, receipt } from "./shared.ts";

type Domain = "auth" | "session" | "profile" | "reading" | "circle" | "powlshaw" | "inbox";
type Method = "GET" | "POST" | "PATCH" | "PUT";
type Auth = "none" | "optional" | "required";

// All operations are replay-safe by contract: reads, or writes deduplicated by operationId.
// Local reader storage is separate from the HTTP cache, including for public discovery.
function endpoint<
  const M extends Method,
  const D extends Domain,
  const P extends string,
  I extends z.ZodType,
  O extends z.ZodType,
  const A extends Auth,
>(method: M, domain: D, route: P, auth: A, input: I, output: O) {
  return Object.freeze({
    id: `${method} ${domain}/${route}` as const,
    domain,
    method,
    path: `/api/mobile/${domain}/${route}` as const,
    auth,
    idempotent: true,
    input,
    output,
    cachePolicy: "private, no-store",
  } as const);
}

const result = mobileResultV3Schema;
const mediaResponse = z.union([r.readingMediaOutput, mobileFailureV3Schema]);
export const MOBILE_V3_ENDPOINTS = Object.freeze([
  endpoint("POST", "auth", "login", "none", a.authLoginInput, result(a.deviceGrantSchema)),
  endpoint("POST", "auth", "register", "none", a.authRegisterInput, result(a.deviceGrantSchema)),
  endpoint(
    "POST",
    "auth",
    "change-password",
    "required",
    a.authChangePasswordInput,
    result(a.deviceGrantSchema),
  ),
  endpoint(
    "POST",
    "auth",
    "reset-password",
    "none",
    a.authResetPasswordInput,
    result(a.deviceGrantSchema),
  ),
  endpoint("GET", "session", "me", "required", a.sessionMeInput, result(a.sessionMeOutput)),
  endpoint(
    "GET",
    "session",
    "devices",
    "required",
    a.sessionDevicesInput,
    result(a.sessionDevicesOutput),
  ),
  endpoint(
    "POST",
    "session",
    "renew",
    "required",
    a.sessionRenewInput,
    result(a.deviceGrantSchema),
  ),
  endpoint(
    "POST",
    "session",
    "revoke",
    "required",
    a.sessionRevokeInput,
    result(a.sessionEndOutput),
  ),
  endpoint("GET", "profile", "get", "required", p.profileGetInput, result(p.profileOutput)),
  endpoint("PATCH", "profile", "update", "required", p.profileUpdateInput, result(p.profileOutput)),
  endpoint("PUT", "profile", "avatar", "required", p.profileAvatarInput, result(p.profileOutput)),
  endpoint(
    "GET",
    "reading",
    "lobby",
    "optional",
    r.readingLobbyInput,
    result(r.readingLobbyOutput),
  ),
  endpoint(
    "GET",
    "reading",
    "overview",
    "optional",
    r.readingOverviewInput,
    result(r.readingOverviewOutput),
  ),
  endpoint(
    "GET",
    "reading",
    "matrix",
    "required",
    r.readingMatrixInput,
    result(r.readingMatrixOutput),
  ),
  endpoint(
    "GET",
    "reading",
    "bubbles",
    "required",
    r.readingBubblesInput,
    result(r.readingBubblesOutput),
  ),
  endpoint(
    "GET",
    "reading",
    "essays",
    "optional",
    r.readingEssaysInput,
    result(r.readingEssaysOutput),
  ),
  endpoint(
    "GET",
    "reading",
    "essays/detail",
    "optional",
    r.readingEssayDetailInput,
    result(r.readingEssayDetailOutput),
  ),
  endpoint("GET", "reading", "media", "required", r.readingMediaInput, mediaResponse),
  endpoint(
    "POST",
    "reading",
    "enroll",
    "required",
    r.readingEnrollInput,
    result(r.readingEnrollOutput),
  ),
  endpoint("POST", "reading", "book", "required", r.readingBookInput, result(r.readingBookOutput)),
  endpoint("POST", "reading", "sync", "required", r.readingSyncInput, result(r.readingSyncOutput)),
  endpoint("POST", "reading", "time", "required", r.readingTimeInput, result(r.readingTimeOutput)),
  endpoint(
    "POST",
    "reading",
    "status",
    "required",
    readingStatusInput,
    result(readingStatusOutput),
  ),
  endpoint(
    "POST",
    "reading",
    "bubbles/create",
    "required",
    r.readingBubbleCreateInput,
    result(receipt),
  ),
  endpoint(
    "POST",
    "reading",
    "bubbles/withdraw",
    "required",
    r.readingBubbleWithdrawInput,
    result(receipt),
  ),
  endpoint(
    "POST",
    "reading",
    "bubbles/reply",
    "required",
    r.readingBubbleReplyInput,
    result(receipt),
  ),
  endpoint(
    "POST",
    "reading",
    "bubbles/react",
    "required",
    r.readingBubbleReactInput,
    result(reactionState),
  ),
  endpoint("POST", "reading", "essays/save", "required", r.readingEssaySaveInput, result(receipt)),
  endpoint(
    "GET",
    "reading",
    "bookmarks",
    "required",
    r.readingBookmarksInput,
    result(r.readingBookmarksOutput),
  ),
  endpoint(
    "POST",
    "reading",
    "bookmarks",
    "required",
    r.readingBookmarkSetInput,
    result(r.readingBookmarkSetOutput),
  ),
  endpoint("GET", "circle", "feed", "required", c.circleFeedInput, result(c.circleFeedOutput)),
  endpoint(
    "POST",
    "circle",
    "validate",
    "required",
    c.circleValidateInput,
    result(c.circleValidateOutput),
  ),
  endpoint(
    "GET",
    "circle",
    "shares",
    "required",
    c.circleSharesInput,
    result(c.circleSharesOutput),
  ),
  endpoint(
    "POST",
    "circle",
    "shares",
    "required",
    c.circleShareSaveInput,
    result(c.circleShareSchema),
  ),
  endpoint(
    "GET",
    "circle",
    "excerpts",
    "required",
    c.circleExcerptsInput,
    result(c.circleExcerptsOutput),
  ),
  endpoint("POST", "circle", "excerpts", "required", c.circleExcerptSaveInput, result(receipt)),
  endpoint(
    "POST",
    "circle",
    "excerpts/reply",
    "required",
    c.circleExcerptReplyInput,
    result(receipt),
  ),
  endpoint(
    "POST",
    "circle",
    "excerpts/react",
    "required",
    c.circleExcerptReactInput,
    result(reactionState),
  ),
  endpoint(
    "GET",
    "powlshaw",
    "bulletins",
    "optional",
    s.powlshawBulletinsInput,
    result(s.powlshawBulletinsOutput),
  ),
  endpoint(
    "GET",
    "powlshaw",
    "salon/list",
    "optional",
    s.powlshawSalonListInput,
    result(s.powlshawSalonListOutput),
  ),
  endpoint(
    "GET",
    "powlshaw",
    "salon/detail",
    "optional",
    s.powlshawSalonDetailInput,
    result(s.powlshawSalonDetailOutput),
  ),
  endpoint(
    "GET",
    "powlshaw",
    "library/catalog",
    "optional",
    s.powlshawLibraryCatalogInput,
    result(s.powlshawLibraryCatalogOutput),
  ),
  endpoint(
    "GET",
    "powlshaw",
    "library/work",
    "optional",
    s.powlshawLibraryWorkInput,
    result(s.powlshawLibraryWorkOutput),
  ),
  endpoint(
    "POST",
    "powlshaw",
    "salon/notes",
    "required",
    s.powlshawSalonNotesInput,
    result(receipt),
  ),
  endpoint(
    "POST",
    "powlshaw",
    "salon/reply",
    "required",
    s.powlshawSalonReplyInput,
    result(receipt),
  ),
  endpoint(
    "GET",
    "inbox",
    "summary",
    "required",
    i.inboxSummaryInput,
    result(i.inboxSummaryOutput),
  ),
  endpoint("GET", "inbox", "list", "required", i.inboxListInput, result(i.inboxListOutput)),
  endpoint("POST", "inbox", "read", "required", i.inboxReadInput, result(i.inboxSummaryOutput)),
  // Retained compatibility operation, outside the 48 primary operations.
  endpoint(
    "POST",
    "session",
    "logout",
    "required",
    a.sessionLogoutInput,
    result(a.sessionEndOutput),
  ),
] as const);
export type MobileV3Endpoint = (typeof MOBILE_V3_ENDPOINTS)[number];
export type MobileV3EndpointId = MobileV3Endpoint["id"];
export type MobileV3Request<Id extends MobileV3EndpointId> = z.input<
  Extract<MobileV3Endpoint, { id: Id }>["input"]
>;
export type MobileV3Response<Id extends MobileV3EndpointId> = z.output<
  Extract<MobileV3Endpoint, { id: Id }>["output"]
>;
