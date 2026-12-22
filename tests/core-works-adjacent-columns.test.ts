/**
 * Core audit fix P2-1 — the neighbour scan must not read work bodies.
 *
 * `loadAudienceWorks`/`loadEventWorks` used `SELECT *` (or `w.*`) although the
 * prev/next projection reads only `id`, `slug`, `title` and `visibility`. The
 * narrowed SELECT must produce byte-identical neighbours: same slug ordering
 * (with a prefix-extended slug, not prefix grouping), same visibility filtering
 * for guests vs members, and stable order across event phases.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/client";
import { computeAdjacentNavigation, loadWorkBySlug } from "../apps/web/src/server/works/adjacent";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedEvent,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

let handle: DatabaseHandle;
let authorId: string;

const GLOBAL_SLUGS = ["ac-alpha", "ac-beta", "ac-beta-0", "ac-beta-5", "ac-gamma"] as const;
const EVENT_SLUGS = ["ev-a", "ev-b", "ev-c", "ev-m"] as const;

interface SeededWork {
  id: string;
  slug: string;
}

let globalWorks: Map<string, SeededWork>;
let eventWorks: Map<string, SeededWork>;
let eventId: string;

async function seedCatalogueWork(slug: string, visibility: "published" | "members_only") {
  const id = await seedWork(handle.client, {
    slug,
    title: `标题 ${slug}`,
    visibility,
    initialPublishedAt: visibility === "published" ? isoAt(0) : null,
  });
  await seedWorkAuthor(handle.client, { workId: id, authorId, isRevealed: 1 });
  return { id, slug };
}

beforeEach(async () => {
  handle = await createP2Database();
  const userId = await seedUser(handle.client, { username: "adjacent-owner" });
  authorId = await seedAuthor(handle.client, {
    slug: "adjacent-pen",
    displayName: "执笔人",
    claimedByUserId: userId,
  });

  globalWorks = new Map();
  for (const slug of GLOBAL_SLUGS) {
    globalWorks.set(
      slug,
      await seedCatalogueWork(slug, slug === "ac-beta-5" ? "members_only" : "published"),
    );
  }

  eventWorks = new Map();
  for (const slug of EVENT_SLUGS) {
    eventWorks.set(
      slug,
      await seedCatalogueWork(slug, slug === "ev-m" ? "members_only" : "published"),
    );
  }

  eventId = await seedEvent(handle.client, {
    slug: "adjacent-blind-event",
    status: "review",
    blindReleaseMode: "at_deadline",
    // regardless of when the suite runs.
    reviewDeadlineAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  });
  const trackId = await seedTrack(handle.client, { eventId, slug: "blind-track" });
  for (const work of eventWorks.values()) {
    await seedSubmission(handle.client, { eventId, trackId, workId: work.id });
  }
});

afterEach(async () => {
  await handle.client.close();
});

async function navigate(slug: string, viewerMember: { id: string; status: "active" } | null) {
  const work = await loadWorkBySlug(handle.client, slug);
  if (work === null) throw new Error(`missing seeded work ${slug}`);
  return computeAdjacentNavigation(handle.client, { work, viewerMember });
}

describe("global catalogue neighbours (no event submission)", () => {
  it("guest order is slug-ascending and skips members-only works", async () => {
    const nav = await navigate("ac-beta-0", null);
    expect(nav.prevWork?.slug).toBe("ac-beta");
    expect(nav.nextWork?.slug).toBe("ac-gamma");
  });

  it("member order includes a members-only work in its slug position", async () => {
    const nav = await navigate("ac-beta-0", { id: "member-viewer", status: "active" });
    expect(nav.prevWork?.slug).toBe("ac-beta");
    expect(nav.nextWork?.slug).toBe("ac-beta-5");
  });

  it("orders by the full slug, not by shared prefix", async () => {
    const nav = await navigate("ac-beta", null);
    expect(nav.nextWork?.slug).toBe("ac-beta-0");
  });

  it("still fills title and signed byline from the narrowed row", async () => {
    const nav = await navigate("ac-beta", null);
    expect(nav.prevWork).toMatchObject({
      slug: "ac-alpha",
      title: "标题 ac-alpha",
      bylineLabel: "执笔人",
      href: "/works/ac-alpha",
    });
    expect(nav.nextWork?.title).toBe("标题 ac-beta-0");
  });
});

describe("neighbour scan statement shape", () => {
  /**
   * The libSQL `Client` instance does not expose a spyable `execute` (the method
   * is resolved off the prototype), so record through a duck-typed executor.
   * Only `execute` is ever touched on this path.
   */
  function recordingClient(sink: string[]): DatabaseHandle["client"] {
    const execute = (statement: string | { sql: string }): Promise<unknown> => {
      sink.push(typeof statement === "string" ? statement : statement.sql);
      // `Client.execute` is overloaded; the domain layer passes both forms.
      return handle.client.execute(statement as never);
    };
    return { execute } as unknown as DatabaseHandle["client"];
  }

  it("never selects a work body for the global scan", async () => {
    const work = await loadWorkBySlug(handle.client, "ac-beta");
    if (work === null) throw new Error("missing seeded work");
    const statements: string[] = [];
    await computeAdjacentNavigation(recordingClient(statements), {
      work,
      viewerMember: null,
    });
    const workStatements = statements.filter((sql) => /FROM works|JOIN works/.test(sql));
    expect(workStatements.length, statements.join("\n---\n")).toBeGreaterThan(0);
    for (const sql of workStatements) {
      expect(sql).not.toContain("content_html");
      expect(sql).not.toMatch(/SELECT\s+\*/i);
      expect(sql).not.toMatch(/SELECT\s+w\.\*/i);
    }
  });

  it("never selects a work body for the event scan", async () => {
    const work = await loadWorkBySlug(handle.client, "ev-a");
    if (work === null) throw new Error("missing seeded work");
    const statements: string[] = [];
    await computeAdjacentNavigation(recordingClient(statements), {
      work,
      viewerMember: null,
    });
    const workStatements = statements.filter((sql) => /FROM works|JOIN works/.test(sql));
    expect(workStatements.length, statements.join("\n---\n")).toBeGreaterThan(0);
    for (const sql of workStatements) {
      expect(sql).not.toContain("content_html");
      expect(sql).not.toMatch(/SELECT\s+w\.\*/i);
    }
  });
});

describe("event neighbours", () => {
  async function expectedOrder(viewer: { id: string; status: "active" } | null) {
    const candidates = [...eventWorks.values()].filter(
      (work) => viewer !== null || work.slug !== "ev-m",
    );
    return candidates.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  it("guest prev/next follow slug order over visible works", async () => {
    const ordered = await expectedOrder(null);
    expect(ordered).toHaveLength(3);
    for (let index = 0; index < ordered.length; index += 1) {
      const nav = await navigate(ordered[index]!.slug, null);
      expect(nav.prevWork?.slug ?? null).toBe(ordered[index - 1]?.slug ?? null);
      expect(nav.nextWork?.slug ?? null).toBe(ordered[index + 1]?.slug ?? null);
    }
  });

  it("member prev/next add the members-only work at its slug position", async () => {
    const ordered = await expectedOrder({ id: "member-viewer", status: "active" });
    expect(ordered).toHaveLength(4);
    expect(ordered.some((work) => work.slug === "ev-m")).toBe(true);
    for (let index = 0; index < ordered.length; index += 1) {
      const nav = await navigate(ordered[index]!.slug, { id: "member-viewer", status: "active" });
      expect(nav.prevWork?.slug ?? null).toBe(ordered[index - 1]?.slug ?? null);
      expect(nav.nextWork?.slug ?? null).toBe(ordered[index + 1]?.slug ?? null);
    }
  });
});
