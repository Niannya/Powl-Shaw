/**
 * 01 §3 route table / 04 §3.2 — single-layer work hover preview.
 *
 * Deliberately minimal: the preview may only expose the sanitized
 * `WorkHoverPreviewDto`. Drafts, pending review, sealed works, ULID slugs and
 * unknown slugs all collapse to the same `null` result so the route can answer
 * an identical 404 body without revealing why. `members_only` works are only
 * previewable by a signed-in active member; the excerpt is always plain text
 * (never HTML) because `toWorkHoverPreviewDto` only accepts a plain-text
 * override.
 */
import { toWorkHoverPreviewDto, type WorkHoverPreviewDto } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";
import { loadWorkCredits } from "./credits.ts";
import { isPublicWorkSlug, isUlidLike } from "./ids.ts";
import {
  asPublished,
  audienceCanSee,
  isActiveViewer,
  loadWorkBySlug,
  plainText,
  safeBylines,
  type WorksViewer,
} from "./adjacent.ts";

export interface LoadWorkPreviewOptions {
  readonly slug: string;
  readonly viewer: WorksViewer | null;
}

export interface WorkPreviewResult {
  readonly preview: WorkHoverPreviewDto;
}

function excerptSource(work: {
  readonly subtitle_hook: string | null;
  readonly content_html: string;
}): string | undefined {
  const hook = work.subtitle_hook === null ? "" : plainText(work.subtitle_hook);
  if (hook.length > 0) return hook;
  const body = plainText(work.content_html);
  return body.length > 0 ? body : undefined;
}

/** Returns `null` for every audience that must not see a preview. */
export async function loadWorkPreview(
  client: LibsqlClient,
  options: LoadWorkPreviewOptions,
): Promise<WorkPreviewResult | null> {
  const { slug, viewer } = options;
  if (slug.length === 0 || isUlidLike(slug) || !isPublicWorkSlug(slug)) return null;
  const work = await loadWorkBySlug(client, slug);
  if (work === null || !audienceCanSee(work, viewer)) return null;

  const credits = await loadWorkCredits(client, work.id);
  const publicWork = asPublished(work);
  const bylines = safeBylines(publicWork, credits);
  const audience = isActiveViewer(viewer) ? "member" : "guest";
  const preview = toWorkHoverPreviewDto(publicWork, bylines, audience, excerptSource(work));
  return preview === null ? null : { preview };
}
