/*
 * Refactoring UI Step 1-3 Constraint Brief (ReadingCalendarView):
 * - Content Ranking: Primary = Current-month 7-column dual-encoded dot calendar card (whole card >=44px entry on Profile) -> Drill-down Full-Year view with per-day >=44x44px touch cells & daily journal
 * - Encoding (`V-15 / A7`): 4 tiers (`0`, `1-19m` dashed, `20-59m` solid vermilion, `>=60m` 1.5px vermilion-ink + 3x3px top-right ink dot), zero streaks/leaderboards
 * - Responsive: `< 340px` narrow screen degrades summary card to compact 28-day strip (`>=44px` tall)
 */
import { useMemo, useState } from "react";
import { Icon } from "@/components/primitives";

export interface ReadingDayRecord {
  readonly dateKey: string; // YYYY-MM-DD (local date)
  readonly seconds: number;
  readonly books: readonly {
    readonly bookId: string;
    readonly title: string;
    readonly seconds: number;
  }[];
}

export function tierForMinutes(minutes: number): 0 | 1 | 2 | 3 {
  if (minutes >= 60) return 3;
  if (minutes >= 20) return 2;
  if (minutes >= 1) return 1;
  return 0;
}

export function formatDurationCompact(seconds: number): string {
  const mins = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function buildMonthGrid(year: number, monthIndex: number) {
  const firstDay = new Date(year, monthIndex, 1);
  // Monday-first column index (0 = Mon .. 6 = Sun)
  const leadingBlanks = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  return { leadingBlanks, daysInMonth };
}

function toDateKey(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function ReadingCalendarCard({
  records,
  referenceDate = new Date(),
  onOpenFullYear,
}: Readonly<{
  records: Readonly<Record<string, ReadingDayRecord>>;
  referenceDate?: Date;
  onOpenFullYear: () => void;
}>) {
  const year = referenceDate.getFullYear();
  const monthIndex = referenceDate.getMonth();
  const { leadingBlanks, daysInMonth } = useMemo(
    () => buildMonthGrid(year, monthIndex),
    [year, monthIndex],
  );

  const monthSeconds = useMemo(() => {
    let total = 0;
    for (let d = 1; d <= daysInMonth; d += 1) {
      total += records[toDateKey(year, monthIndex, d)]?.seconds ?? 0;
    }
    return total;
  }, [daysInMonth, monthIndex, records, year]);

  const recent28 = useMemo(() => {
    const items: { key: string; tier: 0 | 1 | 2 | 3 }[] = [];
    for (let offset = 27; offset >= 0; offset -= 1) {
      const dt = new Date(year, monthIndex, referenceDate.getDate() - offset);
      const key = toDateKey(dt.getFullYear(), dt.getMonth(), dt.getDate());
      const mins = Math.round((records[key]?.seconds ?? 0) / 60);
      items.push({ key, tier: tierForMinutes(mins) });
    }
    return items;
  }, [monthIndex, records, referenceDate, year]);

  return (
    <button
      type="button"
      onClick={onOpenFullYear}
      className="block w-full border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3.5 text-left cursor-pointer"
      style={{ boxShadow: "var(--shadow-sheet-subtle)" }}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="font-[family-name:var(--font-display-serif)] text-[15px] text-[var(--ink-primary)]">
            {year} 年 {monthIndex + 1} 月
          </span>
          <span className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">
            本月 {formatDurationCompact(monthSeconds)}
          </span>
        </div>
        <span className="inline-flex items-center gap-0.5 ps-ui-micro text-[var(--ink-secondary)]">
          <span>全年日历</span>
          <Icon name="chevron-right" size={13} />
        </span>
      </div>

      {/* Narrow `< 340px` fallback: compact 28-day micro strip */}
      <div className="grid grid-cols-14 gap-1 min-[340px]:hidden" aria-label="近 28 天阅读预览">
        {recent28.map((cell) => (
          <span key={cell.key} data-tier={cell.tier} className="ps-cal-cell h-[18px] w-full" />
        ))}
      </div>

      {/* Standard 7-column current-month dual-encoded calendar (`~200-232px` total card height) */}
      <div className="hidden grid-cols-7 gap-1 text-center min-[340px]:grid">
        {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
          <span key={d} className="ps-ui-micro pb-1 text-[11px] text-[var(--ink-muted)]">
            {d}
          </span>
        ))}
        {Array.from({ length: leadingBlanks }).map((_, idx) => (
          <span key={`blank-${idx}`} aria-hidden="true" />
        ))}
        {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
          const key = toDateKey(year, monthIndex, day);
          const mins = Math.round((records[key]?.seconds ?? 0) / 60);
          const tier = tierForMinutes(mins);
          return (
            <span
              key={key}
              data-tier={tier}
              className="ps-cal-cell ps-tabular flex h-[26px] items-center justify-center font-[family-name:var(--font-mono)] text-[11px]"
            >
              {day}
            </span>
          );
        })}
      </div>
    </button>
  );
}

/**
 * Full-Year Reading Calendar Detail (`全年日历`) with independent >= 44x44px per-day buttons
 * and daily reading journal summary (`visual-system.md §7.3`).
 */
export function FullYearCalendarSheet({
  records,
  initialDate = new Date(),
  onClose,
}: Readonly<{
  records: Readonly<Record<string, ReadingDayRecord>>;
  initialDate?: Date;
  onClose: () => void;
}>) {
  const [year, setYear] = useState(initialDate.getFullYear());
  const [monthIndex, setMonthIndex] = useState(initialDate.getMonth());
  const [selectedKey, setSelectedKey] = useState(() =>
    toDateKey(initialDate.getFullYear(), initialDate.getMonth(), initialDate.getDate()),
  );

  const { leadingBlanks, daysInMonth } = useMemo(
    () => buildMonthGrid(year, monthIndex),
    [year, monthIndex],
  );

  const yearStats = useMemo(() => {
    let totalSec = 0;
    let activeDays = 0;
    const prefix = `${year}-`;
    for (const [k, rec] of Object.entries(records)) {
      if (k.startsWith(prefix) && rec.seconds > 0) {
        totalSec += rec.seconds;
        activeDays += 1;
      }
    }
    return { totalSec, activeDays };
  }, [records, year]);

  const selectedRecord = records[selectedKey];

  const shiftMonth = (delta: -1 | 1) => {
    const dt = new Date(year, monthIndex + delta, 1);
    setYear(dt.getFullYear());
    setMonthIndex(dt.getMonth());
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[760px] flex-col bg-[var(--bg-page)] px-[18px] pt-2 pb-8 sm:px-7">
      <header className="flex h-[48px] items-center justify-between border-b border-[var(--border-hair)]">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-[44px] items-center gap-1 border-0 bg-transparent px-0 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
        >
          <Icon name="arrow-left" size={16} />
          <span>返回我的</span>
        </button>
        <h1 className="ps-display-title m-0 text-[18px] font-normal text-[var(--ink-primary)]">
          全年日历
        </h1>
        <span className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">
          {year} 年 · {yearStats.activeDays} 天
        </span>
      </header>

      {/* Year & Month Switcher */}
      <div className="mt-4 flex items-center justify-between">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="上一个月"
            onClick={() => shiftMonth(-1)}
            className="inline-flex h-[44px] w-[44px] items-center justify-center border border-[var(--border-control)] bg-transparent text-[var(--ink-primary)] cursor-pointer"
          >
            <Icon name="chevron-left" size={16} />
          </button>
          <span className="px-3 font-[family-name:var(--font-display-serif)] text-[17px] text-[var(--ink-primary)]">
            {year} 年 {monthIndex + 1} 月
          </span>
          <button
            type="button"
            aria-label="下一个月"
            onClick={() => shiftMonth(1)}
            className="inline-flex h-[44px] w-[44px] items-center justify-center border border-[var(--border-control)] bg-transparent text-[var(--ink-primary)] cursor-pointer"
          >
            <Icon name="chevron-right" size={16} />
          </button>
        </div>
        <span className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">
          全年累计 {formatDurationCompact(yearStats.totalSec)}
        </span>
      </div>

      {/* Per-day independent >= 44x44px grid */}
      <div className="mt-4 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3">
        <div className="grid grid-cols-7 gap-1 text-center">
          {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
            <span key={d} className="ps-ui-micro pb-1.5 text-[11px] text-[var(--ink-muted)]">
              {d}
            </span>
          ))}
          {Array.from({ length: leadingBlanks }).map((_, idx) => (
            <span key={`b-${idx}`} aria-hidden="true" />
          ))}
          {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
            const key = toDateKey(year, monthIndex, day);
            const mins = Math.round((records[key]?.seconds ?? 0) / 60);
            const tier = tierForMinutes(mins);
            const isSelected = selectedKey === key;
            return (
              <button
                key={key}
                type="button"
                data-tier={tier}
                aria-pressed={isSelected}
                aria-label={`${key}，阅读 ${mins} 分钟`}
                onClick={() => setSelectedKey(key)}
                className="ps-cal-cell ps-tabular flex min-h-[44px] w-full flex-col items-center justify-center font-[family-name:var(--font-mono)] text-[12px] cursor-pointer"
                style={{
                  outline: isSelected ? "2px solid var(--ink-primary)" : undefined,
                  outlineOffset: isSelected ? "-2px" : undefined,
                }}
              >
                <span>{day}</span>
                {mins > 0 ? (
                  <span className="text-[9.5px] leading-none text-[var(--ink-muted)]">{mins}m</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Day Reading Journal Detail */}
      <section className="mt-5 border-t border-[var(--ink-primary)] pt-3">
        <div className="flex items-baseline justify-between">
          <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[16px] font-normal text-[var(--ink-primary)]">
            {selectedKey} 阅读手账
          </h2>
          <span className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">
            {selectedRecord && selectedRecord.seconds > 0
              ? `共 ${formatDurationCompact(selectedRecord.seconds)}`
              : "当日暂无记录"}
          </span>
        </div>
        {selectedRecord && selectedRecord.books.length > 0 ? (
          <div className="mt-3 flex flex-col divide-y divide-[var(--row-rule-l3)]">
            {selectedRecord.books.map((b) => (
              <div
                key={b.bookId}
                className="flex min-h-[44px] items-center justify-between gap-3 py-2"
              >
                <span className="truncate font-[family-name:var(--font-body-serif)] text-[14.5px] text-[var(--ink-primary)]">
                  {b.title}
                </span>
                <span className="ps-tabular shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                  {formatDurationCompact(b.seconds)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="ps-ui-micro mt-2 text-[var(--ink-muted)]">
            静候下一次翻页；所有阅读时长仅作个人备忘，不设排名与连击。
          </p>
        )}
      </section>
    </div>
  );
}
