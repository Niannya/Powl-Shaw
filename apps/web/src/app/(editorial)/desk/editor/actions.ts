"use server";

import { cookies } from "next/headers";
import type { CssSandboxWarningDto } from "@powlshaw/contracts";
import { historicalPenMatches } from "@/server/works/bylines";
import { getDatabase } from "@/server/db";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import { scopeWorkskinCss } from "@/lib/server/workskin-sandbox";
import { importDocxToHtml } from "@/lib/server/docx-importer";
import { assertZipSafe, inspectZip } from "@/server/uploads/validation";

export interface PreviewWorkskinResult {
  readonly ok: true;
  readonly compiledCss: string;
  readonly warnings: readonly CssSandboxWarningDto[];
}

export async function previewWorkskinCssAction(input: {
  readonly rawCss: string;
  readonly workId: string;
  readonly workSlug: string;
  readonly colorSchemePolicy: "follow_site" | "light_only" | "custom_only";
}): Promise<PreviewWorkskinResult | { readonly ok: false; readonly error: string }> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? null;
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  if (!actor) return { ok: false, error: "unauthorized" };

  const compiled = scopeWorkskinCss(input.rawCss, {
    workId: input.workId || "preview-draft",
    workSlug: input.workSlug || "preview-draft",
    colorSchemePolicy: input.colorSchemePolicy,
  });

  return {
    ok: true,
    compiledCss: compiled.css,
    warnings: compiled.warnings,
  };
}

export async function importDocxAction(
  formData: FormData,
): Promise<
  | { readonly ok: true; readonly html: string; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly error: string }
> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? null;
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  if (!actor) return { ok: false, error: "unauthorized" };

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return { ok: false, error: "missing_file" };
  }
  if (file.size > 15 * 1024 * 1024) {
    return { ok: false, error: "file_too_large" };
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    assertZipSafe(inspectZip(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)));
    const result = await importDocxToHtml(buffer);
    return {
      ok: true,
      html: result.html,
      warnings: result.warnings.map((w) => w.message),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "docx_import_failed",
    };
  }
}

export async function findHistoricalPenNamesAction(names: readonly string[]): Promise<string[]> {
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.length > 12 ||
    names.some((name) => typeof name !== "string" || name.length > 24)
  )
    return [];
  const handle = await getDatabase();
  const actor = await getSessionActor(
    handle.client,
    (await cookies()).get(SESSION_COOKIE)?.value ?? null,
  );
  if (!actor) return [];
  return historicalPenMatches(handle.client, names);
}
