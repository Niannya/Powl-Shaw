import type { BoxDelivery, BoxGroup, BoxPage, BoxQuery, BoxSignature } from "@powlshaw/contracts";
import { loadPublicAccountBadges } from "../auth/public-badges";
import type { LibsqlClient } from "../db/index.ts";
import {
  account,
  eventTarget,
  listAskboxPens,
  listAskboxPeople,
  listAskboxWorkCatalog,
  listAskboxWorksByScope,
  offset,
  pens,
  PER_PAGE,
  searchPeople,
  works,
} from "./targets";
import {
  FIELDS,
  FROM_ITEMS,
  operations,
  pendingCount,
  published,
  readable,
  recipient,
  UNMUTED,
  VIEWER,
  VIEWER_CTE,
  type DeliveryRow,
  type Reader,
} from "./policy";

async function letters(db: Reader, actor: string | null, input: BoxQuery, owner?: string) {
  const received = input.tab === "received",
    sent = input.tab === "sent";
  const conditions: string[] = [],
    args: (string | number | null)[] = [actor];
  if (sent || received) {
    if (!actor) return { groups: [], more: false };
    conditions.push(readable(true), "i.status NOT IN ('archived_hidden','reported')");
    if (received) {
      conditions.push(recipient(VIEWER), UNMUTED, "i.status<>'withdrawn'");
      if (!input.item && input.filter !== "all") {
        if (input.filter === "archived") conditions.push("i.archived_at IS NOT NULL");
        else
          conditions.push(
            "i.archived_at IS NULL",
            input.filter === "answered"
              ? "i.status<>'pending_private'"
              : "i.status='pending_private'",
          );
      }
    } else conditions.push("i.group_ref IS NOT NULL AND i.sender_user_id=" + VIEWER);
    if (input.item) {
      conditions.push("i.id=?");
      args.push(input.item);
    }
  } else {
    conditions.push(published(actor !== null));
    if (input.ref) {
      conditions.push("COALESCE(i.group_ref,i.id)=?");
      args.push(input.ref);
    } else if (!owner && !input.work && !input.event) conditions.push("i.is_listed=1");
    if (owner) {
      conditions.push("i.recipient_user_id=?");
      args.push(owner);
    }
    if (input.work) {
      conditions.push("w.slug=?");
      args.push(input.work);
    }
    if (input.event) {
      conditions.push("e.slug=?");
      args.push(input.event);
    }
  }
  // Page by question, but only hydrate the deliveries admitted by the same visibility predicate.
  const result = await db.execute({
    sql: `WITH ${VIEWER_CTE}, eligible AS (
 SELECT i.id,COALESCE(i.group_ref,i.id) AS ref,${sent || received ? "i.created_at" : "COALESCE(i.answered_at,i.created_at)"} AS at
 ${FROM_ITEMS} WHERE ${conditions.join(" AND ")}),
 page AS (SELECT ref,MAX(at) AS stamp FROM eligible GROUP BY ref ORDER BY stamp DESC,ref DESC LIMIT ? OFFSET ?)
 SELECT ${FIELDS} ${FROM_ITEMS} JOIN eligible x ON x.id=i.id JOIN page p ON p.ref=x.ref
 ORDER BY p.stamp DESC,p.ref DESC,i.answered_at,i.id`,
    args: [...args, PER_PAGE + 1, offset(input.page)],
  });
  const rows = result.rows as unknown as DeliveryRow[];
  // Large coauthor groups must not exhaust SQLite's variable limit when resolving badges.
  const ids = rows.flatMap((r) => [
    r.is_anonymous ? null : r.sender_user_id,
    r.recipient_user_id ?? null,
    r.answered_by_id,
  ]);
  const distinct = [...new Set(ids)];
  const badges = await loadPublicAccountBadges(db, distinct.slice(0, 400));
  for (let start = 400; start < distinct.length; start += 400) {
    for (const [id, badge] of await loadPublicAccountBadges(db, distinct.slice(start, start + 400)))
      badges.set(id, badge);
  }
  const signature = (id: string | null | undefined, name?: string | null): BoxSignature => {
    const profile = id ? badges.get(id) : undefined;
    return { name: name || profile?.nickname || "站内成员", profile };
  };
  const workIds = [
    ...new Set(rows.flatMap((r) => (received && r.target_work_id ? [r.target_work_id] : []))),
  ];
  const answerPens = new Map<string, BoxDelivery["answerPens"]>();
  if (actor && workIds.length) {
    const credits = await db.execute({
      sql: `SELECT wa.work_id,a.slug,a.display_name FROM work_authors wa JOIN authors a ON a.id=wa.author_id
 WHERE a.claimed_by_user_id=? AND wa.is_revealed=1 AND wa.work_id IN (${workIds.map(() => "?").join(",")}) ORDER BY wa.sort_order,wa.id`,
      args: [actor, ...workIds],
    });
    for (const r of credits.rows) {
      const id = String(r["work_id"]);
      const list = answerPens.get(id) ?? [];
      list.push({ slug: String(r["slug"]), name: String(r["display_name"]) });
      answerPens.set(id, list);
    }
  }
  const groups = new Map<string, BoxGroup>();
  for (const row of rows) {
    const ref = row.group_ref ?? row.id;
    let group = groups.get(ref);
    if (!group) {
      group = {
        ref,
        question: row.question_text,
        createdAt: row.created_at,
        legacy: !row.group_ref,
        sender: row.is_anonymous
          ? { name: "匿名读者" }
          : signature(
              row.sender_user_id,
              row.sender_author_id || !badges.has(row.sender_user_id)
                ? row.sender_display_name
                : null,
            ),
        work: row.work_slug
          ? {
              slug: row.work_slug,
              title: row.work_title ?? "",
              membersOnly: row.work_visibility === "members_only",
            }
          : null,
        event: row.event_slug ? { slug: row.event_slug, title: row.event_title ?? "" } : null,
        allowPublic: row.allow_public === 1,
        deliveries: [],
      };
      groups.set(ref, group);
    }
    const status =
      row.status === "answered_public"
        ? "public"
        : row.status === "answered_private"
          ? "private"
          : row.status === "answered_held"
            ? "held"
            : row.status === "withdrawn"
              ? "withdrawn"
              : "pending";
    const capabilities = received || sent ? operations(row, actor) : [];
    group.deliveries.push({
      ref: row.id,
      version: sent || received ? row.version : 0,
      recipient: row.is_team ? null : signature(row.recipient_user_id ?? row.answered_by_id),
      status,
      answer: row.answer_html
        ? {
            author: signature(row.answered_by_id, row.answer_byline),
            html: row.answer_html,
            markdown:
              received && capabilities.includes("reply")
                ? (row.answer_markdown ?? undefined)
                : undefined,
            at: row.answered_at ?? row.created_at,
            edited: !!row.edited_at,
          }
        : null,
      archived: received && !!row.archived_at,
      requested: (received || sent) && row.request_version === row.version,
      listed: !!row.is_listed,
      canPublish: received && !!row.allow_public && status === "pending",
      answerPens: answerPens.get(row.target_work_id ?? "") ?? [],
      capabilities,
    });
  }
  return { groups: [...groups.values()].slice(0, PER_PAGE), more: groups.size > PER_PAGE };
}

export async function loadAskboxPage(
  client: LibsqlClient,
  actorId: string | null,
  input: BoxQuery,
): Promise<BoxPage> {
  const self = actorId ? await account(client, actorId) : null;
  const actor = self?.id ?? null;
  const onFinderScreen =
    !input.work &&
    !input.profile &&
    !input.ref &&
    input.tab !== "received" &&
    input.tab !== "sent";
  const loadPeopleDropdown = onFinderScreen && input.mode === "person" && !input.event;
  const loadWorkCatalog = onFinderScreen && input.mode !== "person";
  const [profile, event, pending, bylines, peopleDirectory, penDirectory, rawWorkCatalog] =
    await Promise.all([
      input.profile ? account(client, actor, input.profile) : null,
      input.event ? eventTarget(client, input.event) : null,
      actor ? pendingCount(client, actor) : 0,
      actor ? pens(client, actor) : [],
      loadPeopleDropdown ? listAskboxPeople(client, actor) : undefined,
      loadPeopleDropdown ? listAskboxPens(client, actor) : undefined,
      loadWorkCatalog ? listAskboxWorkCatalog(client, actor) : undefined,
    ]);
  const preloadedWorks =
    loadWorkCatalog && event
      ? await listAskboxWorksByScope(client, actor, { kind: "event", eventSlug: event.slug })
      : undefined;
  const workCatalog = rawWorkCatalog
    ? {
        ...rawWorkCatalog,
        ...(event ? { preloadedEventSlug: event.slug, preloadedWorks: preloadedWorks ?? [] } : {}),
      }
    : undefined;
  const page: BoxPage = {
    viewer: self
      ? {
          person: self.person,
          pens: bylines.map(({ slug, name }) => ({ slug, name })),
          version: self.version,
          pending,
        }
      : null,
    event: event ? { slug: event.slug, title: event.title } : null,
    person: profile?.person ?? null,
    work: null,
    search: null,
    ...(peopleDirectory !== undefined ? { peopleDirectory } : {}),
    ...(penDirectory !== undefined ? { penDirectory } : {}),
    ...(workCatalog !== undefined ? { workCatalog } : {}),
    groups: [],
    more: false,
    missing: false,
  };
  if ((input.profile && !profile) || (input.event && !event)) return { ...page, missing: true };
  if (input.work) {
    page.work = (await works(client, actor, { work: input.work }, event?.id))[0]?.work ?? null;
    if (!page.work) return { ...page, missing: true };
  } else if (input.q !== undefined || event) {
    const people =
      input.mode === "person"
        ? await searchPeople(client, actor, input.q ?? "", input.searchPage)
        : [];
    const results = input.mode === "person" ? [] : await works(client, actor, input, event?.id);
    page.search = {
      works: results.slice(0, PER_PAGE).map((r) => r.work),
      people: people.slice(0, PER_PAGE),
      more: Math.max(results.length, people.length) > PER_PAGE,
    };
  }
  const data = await letters(client, actor, input, profile?.id);
  return { ...page, ...data, missing: !!(input.ref || input.item) && !data.groups.length };
}
