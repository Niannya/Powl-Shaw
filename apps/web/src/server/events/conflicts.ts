import type { LibsqlClient } from "../db/index.ts";

type Executor = Pick<LibsqlClient, "execute">;

/** Blind review has been abolished sitewide; legacy blind conflict locks are inactive. */
export async function isAdminEngagedWithEvent(
  tx: Executor,
  eventId: string,
  userId: string,
): Promise<boolean> {
  void tx;
  void eventId;
  void userId;
  return false;
}

export async function isAdminEngagedWithWork(
  tx: Executor,
  workId: string,
  userId: string,
): Promise<boolean> {
  void tx;
  void workId;
  void userId;
  return false;
}

export async function conflictedWorkIds(
  tx: Executor,
  workIds: readonly string[],
  userId: string,
): Promise<Set<string>> {
  void tx;
  void workIds;
  void userId;
  return new Set<string>();
}

export async function hasNeutralTrustee(tx: Executor, eventId: string): Promise<boolean> {
  void tx;
  void eventId;
  return true;
}
