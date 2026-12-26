import { signPush, signSubscription } from "../../../../revocation-hub/src/token";
import { revocationEventSchema, type RevocationEvent } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db";
import { after } from "next/server";

function hubUrl(path: string) {
  const url = new URL(path, process.env["REVOCATION_HUB_URL"]);
  if (url.protocol !== "https:") throw new Error("Invalid hub origin");
  return url;
}

export async function issueSubscription(sub: string, scope: string, books: string[]) {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 240;
  const url = hubUrl("/ws");
  url.protocol = "wss:";
  const ticket = await signSubscription(
    process.env["SUBSCRIPTION_SECRET"] ?? "",
    { sub, scope, books, exp },
    now,
  );
  return { url: url.href, ticket, expiresAt: new Date(exp * 1000).toISOString() };
}

// Keep only the latest committed transition per book. A stale ACK cannot
// erase a concurrent restore. Status reconciliation also retries pending events.
const prefix = "mobile.revocation.";
export async function queueRevocation(
  tx: Pick<LibsqlClient, "execute">,
  bookRef: string,
  status: RevocationEvent["status"],
) {
  const row = (
    await tx.execute({
      sql: "SELECT content_revision FROM reading_books WHERE id=?",
      args: [bookRef],
    })
  ).rows[0];
  const event = revocationEventSchema.parse({
    bookRef,
    status,
    revision: Number(row?.["content_revision"]),
  });
  await tx.execute({
    sql: `INSERT INTO site_settings(key,value_json,updated_at) VALUES(?,?,?)
 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
    args: [prefix + bookRef, JSON.stringify(event), new Date().toISOString()],
  });
  return event;
}

async function sendToHub(body: string) {
  const signature = await signPush(process.env["PUSH_SECRET"] ?? "", body);
  return fetch(hubUrl("/internal/revoke").href, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Revocation-Signature": signature },
    body,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(1800),
  });
}

type Transport = (body: string) => Promise<Response>;

async function deliverPending(
  client: LibsqlClient,
  event: RevocationEvent,
  stored: string,
  send: Transport,
) {
  try {
    const result = await send(JSON.stringify(event));
    if (!result.ok) return false;
    const ack: unknown = await result.json();
    // A duplicate revision is acknowledged with applied=false.
    if (
      !ack ||
      typeof ack !== "object" ||
      !("applied" in ack) ||
      typeof ack.applied !== "boolean" ||
      Object.keys(ack).length !== 1
    )
      return false;
    const removed = await client.execute({
      sql: "DELETE FROM site_settings WHERE key=? AND value_json=?",
      args: [prefix + event.bookRef, stored],
    });
    return removed.rowsAffected === 1;
  } catch {
    // Database authorization is authoritative even during a Hub outage.
    return false;
  }
}

export async function pushRevocation(client: LibsqlClient, event: RevocationEvent) {
  await deliverPending(client, event, JSON.stringify(event), sendToHub);
}

const retryDelayMs = 30_000;
const cursorKey = "cleanup.revocation_cursor";

async function retryOne(client: LibsqlClient, row: Record<string, unknown>, send: Transport) {
  const key = String(row["key"]);
  const value = String(row["value_json"]);
  try {
    // Cool down malformed rows too, or two bad keys can monopolize the
    // status-request retry slot indefinitely.
    const claim = await client.execute({
      sql: "UPDATE site_settings SET updated_at=? WHERE key=? AND updated_at=? AND value_json=?",
      args: [new Date().toISOString(), key, String(row["updated_at"]), value],
    });
    if (!claim.rowsAffected) return "skipped";
    const event = revocationEventSchema.safeParse(JSON.parse(value));
    if (!event.success || key !== prefix + event.data.bookRef) return "malformed";
    return (await deliverPending(client, event.data, value, send)) ? "acknowledged" : "failed";
  } catch (error) {
    return error instanceof SyntaxError ? "malformed" : "failed";
  }
}

/** Scan a bounded key range, rotating past corrupt, cooling-down and failing rows. */
export async function sweepPendingRevocations(
  client: LibsqlClient,
  budget: { limit?: number; send?: Transport } = {},
) {
  const limit = Math.max(1, Math.min(8, Math.trunc(budget.limit ?? 4) || 1));
  const stats = { scanned: 0, acknowledged: 0, malformed: 0, failed: 0, skipped: 0 };
  const cursor = (
    await client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key=?",
      args: [cursorKey],
    })
  ).rows[0]?.["value_json"];
  let start = prefix;
  if (typeof cursor === "string") {
    try {
      const saved: unknown = JSON.parse(cursor);
      if (typeof saved === "string" && saved.startsWith(prefix)) start = saved;
    } catch {
      // Resume from the first key after a damaged cursor.
    }
  }
  const pending = await client.execute({
    sql: "SELECT key,value_json,updated_at FROM site_settings WHERE key>? AND key<? ORDER BY key LIMIT ?",
    args: [start, "mobile.revocation/", limit + 1],
  });
  const page = pending.rows.slice(0, limit);
  const next = pending.rows.length > limit ? String(page.at(-1)!["key"]) : prefix;
  if (next !== start) {
    await client.execute({
      sql: `INSERT INTO site_settings(key,value_json,updated_at) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
      args: [cursorKey, JSON.stringify(next), new Date().toISOString()],
    });
  }
  const cutoff = new Date(Date.now() - retryDelayMs).toISOString();
  stats.scanned = page.length;
  for (let i = 0; i < page.length; i += 2) {
    await Promise.all(
      page.slice(i, i + 2).map(async (row) => {
        const status =
          String(row["updated_at"]) >= cutoff
            ? "skipped"
            : await retryOne(client, row, budget.send ?? sendToHub);
        stats[status]++;
      }),
    );
  }
  return stats;
}

export async function retryRevocations(client: LibsqlClient, books: string[]) {
  if (!books.length) return;
  const keys = books.slice(0, 100).map((id) => prefix + id);
  const retry = async () => {
    try {
      const pending = await client.execute({
        sql: "SELECT key,value_json,updated_at FROM site_settings WHERE key IN (SELECT value FROM json_each(?)) AND updated_at<? ORDER BY updated_at,key LIMIT 2",
        args: [JSON.stringify(keys), new Date(Date.now() - retryDelayMs).toISOString()],
      });
      await Promise.all(pending.rows.map((row) => retryOne(client, row, sendToHub)));
    } catch {
      // The scheduled sweep can retry independently of this status request.
    }
  };
  try {
    after(retry);
  } catch {
    // Standalone callers have no Next request lifecycle. The retry handles
    // its own failures and the scheduled sweep recovers interrupted sends.
    void retry();
  }
}
