import type { LibsqlClient } from "../db/index.ts";
import { z, readingTimeIntervalSchema, type SyncReadingProgressInput } from "@powlshaw/contracts";

type Span = [number, number];
const DAY = 86400;

export function unionReadingSpans(spans: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
function duration(spans: Span[]) {
  return spans.reduce((sum, [start, end]) => sum + end - start, 0);
}

// Legacy beacons are still capped at 900 seconds per interval. Mobile batches
// may use the entire one-hour allowance in a single span.
const mobileInterval = z
  .object({
    startEpochSec: z.number().int().nonnegative(),
    endEpochSec: z.number().int().positive(),
  })
  .refine((span) => span.endEpochSec > span.startEpochSec);
export function parseReadingSpans(
  input: SyncReadingProgressInput["readingIntervals"],
  mobile = false,
) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 24) return null;
  const spans: Span[] = [];
  for (const raw of input) {
    const parsed = (mobile ? mobileInterval : readingTimeIntervalSchema).safeParse(raw);
    if (!parsed.success) return null;
    spans.push([parsed.data.startEpochSec, parsed.data.endEpochSec]);
  }
  return duration(spans) <= 3600 ? unionReadingSpans(spans) : null;
}

// Plan the day changes under the caller's write lock. A rejected position must
// leave both the day buckets and the enrollment aggregate untouched.
export async function planReadingTime(
  tx: Pick<LibsqlClient, "execute">,
  enrollmentId: string,
  spans: Span[],
  now: Date,
  enrolledAt: string,
  frozenThrough: number,
) {
  const upper = Math.floor(now.getTime() / 1000);
  const lower = Math.max(upper - 14 * DAY, frozenThrough, Math.ceil(Date.parse(enrolledAt) / 1000));
  const days = new Map<number, Span[]>();
  let outsideWindowSeconds = duration(spans);
  for (const [start, end] of spans) {
    let cursor = Math.max(start, lower);
    const limit = Math.min(end, upper);
    while (cursor < limit) {
      const day = Math.floor(cursor / DAY);
      const next = Math.min(limit, (day + 1) * DAY);
      const bucket = days.get(day) ?? [];
      bucket.push([cursor - day * DAY, next - day * DAY]);
      days.set(day, bucket);
      outsideWindowSeconds -= next - cursor;
      cursor = next;
    }
  }
  const writes: Array<[string, number, string, number]> = [];
  if (!days.size) return { delta: 0, outsideWindowSeconds, writes };
  const stored = await tx.execute({
    sql: `SELECT day_utc,spans_json,covered_seconds FROM reading_time_days
  WHERE enrollment_id=? AND day_utc IN (${Array.from(days, () => "?").join(",")})`,
    args: [enrollmentId, ...days.keys()],
  });
  const previous = new Map(stored.rows.map((row) => [Number(row["day_utc"]), row]));
  let delta = 0;
  for (const [day, incoming] of days) {
    const row = previous.get(day);
    const saved: Span[] = row ? JSON.parse(String(row["spans_json"])) : [];
    const merged = unionReadingSpans([...saved, ...incoming]);
    const covered = duration(merged);
    const added = covered - Number(row?.["covered_seconds"] ?? 0);
    if (added > 0) {
      writes.push([enrollmentId, day, JSON.stringify(merged), covered]);
      delta += added;
    }
  }
  return { delta, outsideWindowSeconds, writes };
}

export async function writeReadingDays(
  tx: Pick<LibsqlClient, "execute">,
  writes: Awaited<ReturnType<typeof planReadingTime>>["writes"],
) {
  if (writes.length) {
    await tx.execute({
      sql: `INSERT INTO reading_time_days(enrollment_id,day_utc,spans_json,covered_seconds)
 VALUES ${writes.map(() => "(?,?,?,?)").join(",")}
 ON CONFLICT(enrollment_id,day_utc) DO UPDATE SET spans_json=excluded.spans_json,covered_seconds=excluded.covered_seconds`,
      args: writes.flat(),
    });
  }
}
