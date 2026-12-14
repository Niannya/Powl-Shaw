/** A null legacy intake is resolved once against the previous stage on edit.
 * Legacy null switches inherit their previous stage until explicitly set.
 */
export interface EventLifecycleRow {
  readonly status: string;
  readonly intake_open?: number | null;
  readonly review_open?: number | null;
  readonly taken_down_at?: string | null;
  readonly taken_down_reason?: string | null;
}

export interface EventLifecycleFlags {
  readonly intakeOpen: boolean;
  readonly reviewOpen: boolean;
  readonly takenDownAt: string | null;
  readonly takenDownReason: string | null;
}

export function isEventTakenDown(row: Pick<EventLifecycleRow, "taken_down_at">): boolean {
  return row.taken_down_at !== null && row.taken_down_at !== undefined;
}

export function readEventLifecycle(row: EventLifecycleRow): EventLifecycleFlags {
  const takenDown = isEventTakenDown(row);
  return {
    intakeOpen: !takenDown && eventAllowsIntake(row),
    reviewOpen: !takenDown && eventAllowsReview(row),
    takenDownAt: row.taken_down_at ?? null,
    takenDownReason: row.taken_down_reason ?? null,
  };
}

export function eventAllowsIntake(row: EventLifecycleRow): boolean {
  if (isEventTakenDown(row)) return false;
  if (row.intake_open !== null && row.intake_open !== undefined) return row.intake_open !== 0;
  return row.status === "writing" || row.status === "review";
}

export function eventAllowsReview(row: EventLifecycleRow): boolean {
  if (isEventTakenDown(row)) return false;
  if (row.review_open != null) return row.review_open === 1;
  return row.status === "writing" || row.status === "review" || row.status === "talk";
}
