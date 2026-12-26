/**
 * 03 §4 R1 — admin invite-code issuance.
 *
 * Invite codes are the only registration gate (03 §3.1), so the generated
 * string is human-readable yet drawn from an unambiguous 32-character
 * alphabet: `PS-XXXX-XXXX-XXXX`. The row is inserted with `used_count = 0`
 * and the code column keeps its unique index; a rare collision is retried
 * instead of surfacing a database error to the operator.
 */
import { randomInt, randomUUID } from "node:crypto";
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { RESET_CODE_ALPHABET } from "./tokens";

export const INVITE_CODE_GROUPS = 3;
export const INVITE_CODE_GROUP_LENGTH = 4;
export const INVITE_CODE_MAX_ATTEMPTS = 5;
export const INVITE_LIST_DEFAULT_LIMIT = 20;
export const INVITE_LIST_MAX_LIMIT = 200;

const INVITE_CODE_PREFIX = "PS";

export interface InviteCodeRecord {
  id: string;
  code: string;
  batchLabel: string;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  createdAt: string;
}

export interface IssueInviteCodeInput {
  actorId: string;
  batchLabel: string;
  maxUses: number;
  expiresAt: string | null;
  now?: Date;
}

/** `PS-XXXX-XXXX-XXXX` from the ambiguous-glyph-free alphabet. */
export function generateInviteCode(): string {
  const groups: string[] = [];
  for (let group = 0; group < INVITE_CODE_GROUPS; group += 1) {
    let chunk = "";
    for (let index = 0; index < INVITE_CODE_GROUP_LENGTH; index += 1) {
      chunk += RESET_CODE_ALPHABET.charAt(randomInt(0, RESET_CODE_ALPHABET.length));
    }
    groups.push(chunk);
  }
  return `${INVITE_CODE_PREFIX}-${groups.join("-")}`;
}

function isCodeCollision(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed/i.test(message) && message.includes("invite_codes.code");
}

export async function issueInviteCode(
  client: LibsqlClient,
  input: IssueInviteCodeInput,
): Promise<InviteCodeRecord> {
  const now = input.now ?? new Date();
  const createdAt = now.toISOString();
  const id = randomUUID();

  for (let attempt = 0; attempt < INVITE_CODE_MAX_ATTEMPTS; attempt += 1) {
    const code = generateInviteCode();
    try {
      await client.execute({
        sql: `INSERT INTO invite_codes
                (id, code, created_by_id, batch_label, max_uses, used_count, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
        args: [
          id,
          code,
          input.actorId,
          input.batchLabel,
          input.maxUses,
          input.expiresAt,
          createdAt,
        ],
      });
      return {
        id,
        code,
        batchLabel: input.batchLabel,
        maxUses: input.maxUses,
        usedCount: 0,
        expiresAt: input.expiresAt,
        createdAt,
      };
    } catch (error) {
      if (!isCodeCollision(error)) throw error;
    }
  }
  throw new Error("invite_code_collision");
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Newest first; used by tests and future admin listings, never by public code. */
export async function listInviteCodes(
  client: LibsqlClient,
  limit: number = INVITE_LIST_DEFAULT_LIMIT,
): Promise<InviteCodeRecord[]> {
  const bounded = Math.min(Math.max(Math.trunc(limit), 1), INVITE_LIST_MAX_LIMIT);
  const result = await client.execute({
    sql: `SELECT id, code, batch_label, max_uses, used_count, expires_at, created_at
            FROM invite_codes
           ORDER BY created_at DESC, code ASC
           LIMIT ?`,
    args: [bounded],
  });
  return result.rows.map((row) => ({
    id: String(row["id"]),
    code: String(row["code"]),
    batchLabel: String(row["batch_label"]),
    maxUses: Number(row["max_uses"]),
    usedCount: Number(row["used_count"]),
    expiresAt: nullableString(row["expires_at"]),
    createdAt: String(row["created_at"]),
  }));
}
