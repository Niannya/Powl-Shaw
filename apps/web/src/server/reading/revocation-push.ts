import { signPush, signSubscription } from "../../../../revocation-hub/src/token";
import { revocationEventSchema, type RevocationEvent } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db";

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

export async function pushRevocation(client: LibsqlClient, event: RevocationEvent) {
  const body = JSON.stringify(event);
  try {
    const signature = await signPush(process.env["PUSH_SECRET"] ?? "", body);
    const result = await fetch(hubUrl("/internal/revoke").href, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Revocation-Signature": signature },
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(1800),
    });
    if (!result.ok) return;
    await client.execute({
      sql: "DELETE FROM site_settings WHERE key=? AND value_json=?",
      args: [prefix + event.bookRef, body],
    });
  } catch {
    // Database authorization is authoritative even during a Hub outage.
  }
}

export async function retryRevocations(client: LibsqlClient, books: string[]) {
  const pending = await client.execute({
    sql: "SELECT key,value_json,updated_at FROM site_settings WHERE key IN (SELECT value FROM json_each(?)) AND updated_at<? ORDER BY updated_at LIMIT 2",
    args: [
      JSON.stringify(books.map((id) => prefix + id)),
      new Date(Date.now() - 30000).toISOString(),
    ],
  });
  await Promise.all(
    pending.rows.map(async (row) => {
      const event = revocationEventSchema.safeParse(JSON.parse(String(row["value_json"])));
      if (!event.success) return;
      const claim = await client.execute({
        sql: "UPDATE site_settings SET updated_at=? WHERE key=? AND updated_at=? AND value_json=?",
        args: [new Date().toISOString(), row["key"]!, row["updated_at"]!, row["value_json"]!],
      });
      if (claim.rowsAffected) await pushRevocation(client, event.data);
    }),
  );
}
