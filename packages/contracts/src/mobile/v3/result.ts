import { z } from "zod";

export const mobileErrorCodeV3Schema = z.enum([
  "invalid_input",
  "invalid_credentials",
  "invalid_invite",
  "invalid_reset_token",
  "unauthorized",
  "session_expired",
  "session_revoked",
  "forbidden",
  "not_found",
  "conflict",
  "revision_conflict",
  "operation_conflict",
  "invalid_cursor",
  "taken_down",
  "not_enrolled",
  "quote_limit_exceeded",
  "rate_limited",
  "payload_too_large",
  "unsupported_version",
  "unavailable",
  "internal_error",
]);
export type MobileErrorCodeV3 = z.infer<typeof mobileErrorCodeV3Schema>;

export const mobileErrorV3Schema = z.strictObject({
  code: mobileErrorCodeV3Schema,
  message: z.string().min(1),
  retryable: z.boolean().optional(),
  retryAfterSec: z.int().nonnegative().optional(),
  // Only explicitly publishable metadata can cross the error boundary.
  details: z
    .strictObject({
      field: z.string().optional(),
      currentRevision: z.int().nonnegative().optional(),
      limit: z.int().nonnegative().optional(),
    })
    .optional(),
});
export type MobileErrorV3 = z.infer<typeof mobileErrorV3Schema>;

export type MobileResultV3<T> =
  { version: "v3"; ok: true; data: T } | { version: "v3"; ok: false; error: MobileErrorV3 };

export const mobileFailureV3Schema = z.strictObject({
  version: z.literal("v3"),
  ok: z.literal(false),
  error: mobileErrorV3Schema,
});

export function mobileResultV3Schema<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion("ok", [
    z.strictObject({ version: z.literal("v3"), ok: z.literal(true), data }),
    mobileFailureV3Schema,
  ]);
}

export const idempotencyMetaSchema = z.strictObject({
  operationId: z.string().trim().min(1).max(128),
  expectedRevision: z.int().nonnegative().optional(),
  desiredState: z.boolean().optional(),
});
export type IdempotencyMeta = z.infer<typeof idempotencyMetaSchema>;
