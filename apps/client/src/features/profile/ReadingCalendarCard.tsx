import { useId, useMemo, useState } from "react";
import { Icon, PaperCard } from "@/components/primitives";
import { isTauriRuntime } from "@/ports/client-port";
import type { ProfileDashboardViewProps } from "./ProfileDashboardView";
import { ProfileRow, SectionHeading } from "./ProfileShared";
import {
  ReadingReportModal,
  ArchiveControls,
  ArchiveSummary,
  ArchiveBreakdown,
} from "./ReadingReportModal";
import {
  booksForDay,
  buildArchive,
  localMonth,
  type ArchivePeriod,
  type ReadingArchive,
} from "./readingArchive";

type Props = Pick<ProfileDashboardViewProps, "stats" | "books" | "marks" | "onNotify"> & {
  onNotes: () => void;
  savePng: ProfileDashboardViewProps["onSavePng"];
};

type CalendarData = Pick<Props, "stats" | "books">;
const previewCount = 3;

function DayCover({ src }: { src: string }) {
  const [failed, setFailed] = useState<string>();
  if (failed === src) return null;
  return <img src={src} alt="" width={32} height={48} onError={() => setFailed(src)} />;
}

function DayBooks({ stats, books, date }: CalendarData & { date: string }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const entries = useMemo(
    () => booksForDay(stats, books, date, isTauriRuntime() ? "id" : "title"),
    [stats, books, date],
  );
  const remaining = entries.length - previewCount;
  return (
    <>
      <ul className="profile-day-books" id={listId}>
        {(expanded ? entries : entries.slice(0, previewCount)).map((entry) => (
          <li key={entry.key}>
            {entry.coverUrl && <DayCover src={entry.coverUrl} />}
            <div className="min-w-0">
              {entry.title}
              {(entry.author || entry.isFinished) && (
                <div className="profile-hint flex flex-wrap items-center gap-x-2 gap-y-1">
                  {entry.author && <span>{entry.author}</span>}
                  {entry.isFinished && <span className="profile-day-finished">已读完</span>}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
      {remaining > 0 && (
        <button
          type="button"
          className="profile-link"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : `另有 ${remaining} 本`}
        </button>
      )}
    </>
  );
}

function MonthGrid({ archive, stats, books }: CalendarData & { archive: ReadingArchive }) {
  const [selected, setSelected] = useState<number | null>(null);
  const today = new Date();
  const detail = selected ? archive.cells[selected - 1] : undefined;
  return (
    <>
      <div className="profile-calendar" role="group" aria-label={archive.title + "阅读日历"}>
        {["一", "二", "三", "四", "五", "六", "日"].map((day) => (
          <span key={day} aria-hidden>
            {day}
          </span>
        ))}
        {archive.cells.map((cell) => {
          const isToday =
            archive.period.year === today.getFullYear() &&
            archive.period.month === today.getMonth() + 1 &&
            cell.day === today.getDate();
          return (
            <button
              type="button"
              key={cell.date}
              style={cell.day === 1 ? { gridColumnStart: archive.firstWeekday + 1 } : undefined}
              aria-label={`${archive.title} ${cell.day} 日，阅读 ${cell.minutes} 分钟`}
              aria-current={isToday ? "date" : undefined}
              aria-expanded={selected === cell.day}
              onClick={() => setSelected(selected === cell.day ? null : cell.day)}
            >
              <span data-tier={cell.tier}>
                {cell.day}
                {cell.tier >= 2 && <i aria-hidden />}
              </span>
            </button>
          );
        })}
      </div>
      {detail && (
        <div className="profile-day-detail">
          <div className="flex flex-wrap justify-between gap-1" role="status">
            <time dateTime={detail.date}>
              {archive.period.month} 月 {detail.day} 日
            </time>
            <span>
              阅读 {detail.minutes} 分钟 · {detail.books.length} 本
            </span>
          </div>
          {detail.books.length ? (
            <DayBooks key={detail.date} date={detail.date} stats={stats} books={books} />
          ) : (
            <p className="profile-hint mt-1" role="status">
              {detail.minutes ? "当天没有记录书名" : "这一天还没有阅读记录"}
            </p>
          )}
        </div>
      )}
    </>
  );
}

export function ReadingCalendarCard({ stats, books, marks, onNotes, savePng, onNotify }: Props) {
  const [period, setPeriod] = useState<ArchivePeriod>(() => localMonth());
  const [report, setReport] = useState(false);
  const archive = useMemo(() => buildArchive(stats, books, period), [books, stats, period]);
  const controls = { archive, onPeriod: setPeriod };
  return (
    <>
      <PaperCard className="profile-section profile-archive">
        <SectionHeading
          eyebrow={`READING ARCHIVE · ${archive.key.replace("-", ".") || "ALL"}`}
          title="阅读记录"
          action={
            <button className="profile-link" onClick={() => setReport(true)}>
              统计与报告 <Icon name="chevron-right" size={14} />
            </button>
          }
        />
        <ArchiveControls {...controls} />
        <ArchiveSummary archive={archive} />
        {period.scope === "month" ? (
          <MonthGrid archive={archive} key={archive.key} stats={stats} books={books} />
        ) : (
          <ArchiveBreakdown {...controls} />
        )}
        <div className="profile-hint mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1">
          <span>累计读完 {stats.finishedCount} 本</span>
          <span>全部笔记 {stats.notesCount} 条</span>
        </div>
        <div className="mt-3 border-t border-[var(--border-hair)]">
          <ProfileRow
            title="全部笔记与书摘"
            hint={marks[0]?.note || marks[0]?.exact || "在正文中长按选字，留下划线和想法"}
            onClick={onNotes}
          />
        </div>
      </PaperCard>
      {report && (
        <ReadingReportModal
          {...controls}
          savePng={savePng}
          onNotify={onNotify}
          onClose={() => setReport(false)}
        />
      )}
    </>
  );
}
