import { Suspense, type ReactNode } from "react";
import { GRANT_KEYS } from "@powlshaw/contracts";
import { getDatabase } from "@/server/db";
import { hasGrant } from "@/server/auth/management";
import { DeskGrants } from "@/components/desk/DeskAdminShell";
import { getOptionalServerActor } from "./_data";

async function GrantedDesk({ children }: { children: ReactNode }) {
  const actor = await getOptionalServerActor();
  if (!actor) return children;
  const { client } = await getDatabase();
  const flags = await Promise.all(GRANT_KEYS.map((key) => hasGrant(client, actor.id, key)));
  return <DeskGrants value={GRANT_KEYS.filter((_, i) => flags[i])}>{children}</DeskGrants>;
}
export default function DeskTemplate({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <GrantedDesk>{children}</GrantedDesk>
    </Suspense>
  );
}
