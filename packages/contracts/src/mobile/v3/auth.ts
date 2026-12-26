import { z } from "zod";
import {
  changePasswordInputSchema,
  loginInputSchema,
  registerWithInviteInputSchema,
  resetPasswordInputSchema,
} from "../../dto/actions.ts";
import { cursorPageRequestSchema, cursorPageResponseSchema } from "./pagination.ts";
import { profileOutput } from "./profile.ts";
import { empty, ref, timestamp, write } from "./shared.ts";

export const deviceMetadataSchema = z.strictObject({
  deviceLabel: z.string().trim().min(1).max(128),
  devicePlatform: z.enum(["android", "ios", "windows", "macos", "linux"]),
  appVersion: z.string().trim().min(1).max(64),
});
export const opaqueAccountScopeSchema = z.string().regex(/^[0-9a-f]{16}$/);
const issue = write.extend(deviceMetadataSchema.shape);
export const authLoginInput = issue.extend(loginInputSchema.omit({ nextPath: true }).shape);
export const authRegisterInput = issue.extend(registerWithInviteInputSchema.shape);
export const authChangePasswordInput = issue.extend(changePasswordInputSchema.shape);
export const authResetPasswordInput = issue.extend(resetPasswordInputSchema.shape);
export const sessionMeInput = empty;
const session = deviceMetadataSchema.extend({
  kind: z.literal("device"),
  sessionRef: ref,
  opaqueAccountScope: opaqueAccountScopeSchema,
  expiresAt: timestamp,
});
export const sessionMeOutput = session.extend(profileOutput.partial().shape);
export const deviceGrantSchema = session.extend({
  tokenType: z.literal("Bearer"),
  token: z.string().min(1),
});
export type DeviceGrantV3 = z.infer<typeof deviceGrantSchema>;
export const sessionDevicesInput = cursorPageRequestSchema;
export const sessionDevicesOutput = cursorPageResponseSchema(
  deviceMetadataSchema.extend({
    sessionRef: ref,
    isCurrent: z.boolean(),
    lastSeenAt: timestamp.nullable(),
    expiresAt: timestamp,
  }),
);
export const sessionRenewInput = issue;
export const sessionRevokeInput = write.extend({ sessionRef: ref });
export const sessionLogoutInput = write;
export const sessionEndOutput = z.strictObject({ revoked: z.literal(true) });
