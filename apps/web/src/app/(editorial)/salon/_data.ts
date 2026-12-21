import "server-only";

import { cookies } from "next/headers";
import {
  SALON_THREADS_SMART_FILTERS,
  type SalonNotesViewDto,
  type SalonPortalViewDto,
  type SalonThreadDetailViewDto,
  type SalonThreadsSmartFilter,
  type SalonThreadsViewDto,
} from "@powlshaw/contracts";
import { getDatabase } from "@/server/db";
import { getSessionActor, SESSION_COOKIE, type SessionActor } from "@/server/auth/session";
import {
  getSalonNotesView,
  getSalonPortalView,
  getSalonThreadsView,
  loadSalonNotesView,
  loadSalonThreadDetailView,
  loadSalonThreadsView,
} from "@/server/salon";
import { canPinSalonContent } from "@/server/salon/write";
import { loadViewerAuthors, type ViewerAuthorOption } from "@/app/(editorial)/reading/_data";
import {
  getSalonFoliosPreview,
  getSalonFoliosView,
  parseSalonFoliosQuery,
  type SalonFoliosPreview,
  type SalonFoliosQuery,
  type SalonFoliosSearchParams,
  type SalonFoliosViewDto,
} from "@/server/salon/folios";

export interface SalonViewerContext {
  readonly actor: SessionActor | null;
  readonly ownAuthors: readonly ViewerAuthorOption[];
  readonly canPin: boolean;
}

export async function loadSalonViewerContext(): Promise<SalonViewerContext> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? null;
  if (!token) {
    return { actor: null, ownAuthors: [], canPin: false };
  }
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  if (!actor) {
    return { actor: null, ownAuthors: [], canPin: false };
  }
  const [ownAuthors, canPin] = await Promise.all([
    loadViewerAuthors(actor.id),
    canPinSalonContent(handle.client, actor),
  ]);
  return { actor, ownAuthors, canPin };
}

export async function loadSalonPortalPageData(): Promise<{
  readonly view: SalonPortalViewDto;
  readonly viewer: SalonViewerContext;
  readonly folios: SalonFoliosPreview;
}> {
  const viewer = await loadSalonViewerContext();
  const [view, folios] = await Promise.all([
    getSalonPortalView(viewer.actor),
    getSalonFoliosPreview(viewer.actor),
  ]);
  return { view, viewer, folios };
}

export async function loadSalonFoliosPageData(raw: SalonFoliosSearchParams): Promise<{
  readonly view: SalonFoliosViewDto;
  readonly viewer: SalonViewerContext;
  readonly query: SalonFoliosQuery;
}> {
  const query = parseSalonFoliosQuery(raw);
  const viewer = await loadSalonViewerContext();
  const view = await getSalonFoliosView(viewer.actor, query);
  return { view, viewer, query };
}

export async function loadSalonNotesPageData(options: {
  readonly month: string | null;
  readonly cursor: string | null;
}): Promise<{
  readonly view: SalonNotesViewDto;
  readonly viewer: SalonViewerContext;
}> {
  const viewer = await loadSalonViewerContext();
  if (viewer.actor === null && !options.cursor) {
    const view = await getSalonNotesView(options.month);
    return { view, viewer };
  }
  const handle = await getDatabase();
  const view = await loadSalonNotesView(handle.client, viewer.actor, {
    month: options.month,
    cursor: options.cursor,
  });
  return { view, viewer };
}

export function parseSalonSmartFilter(raw: string | undefined): SalonThreadsSmartFilter {
  if (raw && (SALON_THREADS_SMART_FILTERS as readonly string[]).includes(raw)) {
    return raw as SalonThreadsSmartFilter;
  }
  return "all";
}

export function parseSalonSort(raw: string | undefined): "activity" | "created" {
  return raw === "created" ? "created" : "activity";
}

export async function loadSalonThreadsPageData(options: {
  readonly smartFilter: SalonThreadsSmartFilter;
  readonly sort: "activity" | "created";
  readonly cursor: string | null;
}): Promise<{
  readonly view: SalonThreadsViewDto;
  readonly viewer: SalonViewerContext;
}> {
  const viewer = await loadSalonViewerContext();
  if (viewer.actor === null && !options.cursor) {
    const view = await getSalonThreadsView(options.smartFilter, options.sort);
    return { view, viewer };
  }
  const handle = await getDatabase();
  const view = await loadSalonThreadsView(handle.client, viewer.actor, {
    smartFilter: options.smartFilter,
    sort: options.sort,
    cursor: options.cursor,
  });
  return { view, viewer };
}

export async function loadSalonThreadDetailPageData(
  threadId: string,
  onlyOp: boolean,
): Promise<{
  readonly detail: SalonThreadDetailViewDto | null;
  readonly viewer: SalonViewerContext;
}> {
  const viewer = await loadSalonViewerContext();
  const handle = await getDatabase();
  const detail = await loadSalonThreadDetailView(handle.client, viewer.actor, threadId, { onlyOp });
  return { detail, viewer };
}
