import { z } from "zod";
import { penNameSchema, updateProfileInputSchema } from "../../dto/actions.ts";
import { edit, empty, imageUrl, revision } from "./shared.ts";

const fields = {
  nickname: updateProfileInputSchema.shape.nickname,
  bio: updateProfileInputSchema.shape.bioMarkdown.unwrap(),
  primaryPenName: penNameSchema.nullable(),
};
export const profileGetInput = empty;
export const profileOutput = z.strictObject({
  ...fields,
  username: z.string().min(1).optional(),
  role: z.enum(["member", "curator", "admin"]).optional(),
  authorSlug: z.string().nullable().optional(),
  avatarUrl: imageUrl.nullable(),
  revision,
});
export type MobileProfileV3 = z.infer<typeof profileOutput>;
export const profileUpdateInput = edit
  .extend(z.strictObject(fields).partial().shape)
  .refine((p) => p.nickname !== undefined || p.bio !== undefined || p.primaryPenName !== undefined);
// The native transport supplies the multipart file as bytes, never a client-chosen object key.
export const profileAvatarInput = edit.extend({
  contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  bytes: z
    .instanceof(Uint8Array)
    .refine((b) => b.byteLength > 0 && b.byteLength <= 5 * 1024 * 1024),
});
