import { z } from "zod";
import { idempotencyMetaSchema } from "./result.ts";

export const ref = z.string().trim().min(1).max(256);
export const revision = z.int().nonnegative();
export const timestamp = z.iso.datetime({ offset: true });
export const empty = z.strictObject({});
export const write = idempotencyMetaSchema.pick({ operationId: true });
export const edit = write.extend({ expectedRevision: revision });
export const reaction = write.extend({ desiredState: z.boolean() });
export const receipt = z.strictObject({ id: ref, revision });
export const reactionState = z.strictObject({ active: z.boolean(), count: z.int().nonnegative() });
export const visibility = z.enum(["public", "members_only"]);
export const imageUrl = z.union([
  z.url({ protocol: /^https$/ }),
  z.string().regex(/^\/(?![\/\\])\S+$/),
]);
