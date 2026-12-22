import type { LibsqlClient } from "../db/index.ts";

type Executor = Pick<LibsqlClient, "execute">;

/** Blind review has been abolished sitewide; legacy blind conflict locks are inactive. */
export async function isAdminEngagedWithEvent(
  _tx: Executor,
  _eventId: string,
  _userId: string,
): Promise<boolean> {
  return false;
}

export async function isAdminEngagedWithWork(
  _tx: Executor,
  _workId: string,
  _userId: string,
): Promise<boolean> {
  return false;
}

export async function conflictedWorkIds(
  _tx: Executor,
  _workIds: readonly string[],
  _userId: string,
): Promise<Set<string>> {
  return new Set<string>();
}

export async function hasNeutralTrustee(_tx: Executor, _eventId: string): Promise<boolean> {
  return true;
}
