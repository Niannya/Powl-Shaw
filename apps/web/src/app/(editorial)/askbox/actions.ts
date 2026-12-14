"use server";

import { refresh } from "next/cache";
import { cookies } from "next/headers";
import type { BoxResult } from "@powlshaw/contracts";
import { runAskboxAction } from "@/server/askbox/actions";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import { getDatabase } from "@/server/db";

export async function submitAskboxAction(
  input: unknown,
  expectedProfileSlug: string,
): Promise<BoxResult> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? null;
  const { client } = await getDatabase();
  const actor = await getSessionActor(client, token);
  if (!actor || typeof expectedProfileSlug !== "string" || !expectedProfileSlug)
    return { ok: false, code: "unauthorized" };
  const result = await runAskboxAction(client, actor.id, input, expectedProfileSlug);
  if (result.ok) refresh();
  return result;
}
