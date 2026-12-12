import type { ReactNode } from "react";
import { GRANT_KEYS } from "@powlshaw/contracts";
import { getDatabase } from "@/server/db";
import { DeskGrants } from "@/components/desk/DeskAdminShell";

// Each page has already resolved an authenticated actor at the request boundary.
export async function DeskNavigation({
  actor,
  children,
}: {
  actor: { id: string; role: string };
  children: ReactNode;
}) {
  if (actor.role === "admin") return <DeskGrants value={GRANT_KEYS}>{children}</DeskGrants>;
  const { client } = await getDatabase();
  const rows = await client.execute({
    sql: "SELECT grant_key FROM user_grants WHERE user_id=?",
    args: [actor.id],
  });
  const grants = GRANT_KEYS.filter((key) => rows.rows.some((row) => row["grant_key"] === key));
  return <DeskGrants value={grants}>{children}</DeskGrants>;
}
