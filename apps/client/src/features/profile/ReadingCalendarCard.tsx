import { lazy, Suspense, useId, useMemo, useState } from "react";
import { Icon, PaperCard } from "@/components/primitives";
import { isTauriRuntime } from "@/ports/client-port";
import type { ProfileDashboardViewProps } from "./ProfileDashboardView";
import { Choices, ProfileRow, SectionHeading } from "./ProfileShared";
import {
  booksForDay,
  buildArchive,
  duration,
  localMonth,
  stepPeriod,
  type ArchivePeriod,
  type ReadingArchive,
} from "./readingArchive";

const ReadingReportModal = lazy(() =>
  import("./ReadingReportModal").then(({ ReadingReportModal }) => ({
    default: ReadingReportModal,
  })),
);

export interface Controls {
  archive: ReadingArchive;
  onPeriod: (next: ArchivePeriod) => void;
}

export function ArchiveControls({ archive, onPeriod }: Controls) {
  const { period } = archive;
  const unit = period.scope === "month" ? "月" : "年";
  return (
    <div className="profile-period">
      <Choices
        label="统计时段"
        options={[
          ["month", "月"],
          ["year", "年"],
          ["all", "全部"],
        ]}
        value={period.scope}
        onChange={(scope) => onPeriod({ ...period, scope })}
      />
      {period.scope === "all" ? (
        <button className="profile-link" onClick={() => onPeriod(localMonth())}>
          返回本月
        </button>
      ) : (
        <div className="flex items-center">
          <button
            type="button"
            className="profile-icon"
            aria-label={unit === "月" ? "上个月" : "上一年"}
            disabled={period.year <= 1000 && (unit === "年" || period.month === 1)}
            onClick={() => onPeriod(stepPeriod(period, -1))}
          >
            <Icon name="chevron-left" size={15} />
          </button>
          <button
            type="button"
            className="profile-current"
            aria-live="polite"
            title="返回本月"
            onClick={() => onPeriod(localMonth())}
          >
            {archive.title}
          </button>
          <button
            type="button"
            className="profile-icon"
            aria-label={unit === "月" ? "下个月" : "下一年"}
            disabled={period.year >= 9999 && (unit === "年" || period.month === 12)}
            onClick={() => onPeriod(stepPeriod(period, 1))}
          >
            <Icon name="chevron-right" size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

const metricNumberStyle = {
  fontFamily: "var(--font-ui)",
  fontVariantNumeric: "tabular-nums",
  fontFeatureSettings: '"zero" 0',
};

export function ArchiveSummary({ archive }: { archive: ReadingArchive }) {
  const { minutes, activeDays, ranking } = archive;
  const allTime = archive.period.scope === "all";
  return (
    <dl
      className="profile-metrics border-y border-[var(--border-hair)]"
      style={allTime ? { gridTemplateColumns: "repeat(3, minmax(0, 1fr))" } : undefined}
    >
      <div>
        <dt>阅读时长</dt>
        <dd style={metricNumberStyle}>
          {minutes >= 60 && (
            <span className="whitespace-nowrap">
              {Math.floor(minutes / 60)}
              <small style={{ fontFamily: "var(--font-ui)" }}>时</small>
            </span>
          )}
          <span className="whitespace-nowrap">
            {minutes % 60}
            <small style={{ fontFamily: "var(--font-ui)" }}>分</small>
          </span>
        </dd>
      </div>
      <div>
        <dt>阅读天数</dt>
        <dd style={metricNumberStyle}>
          <span className="whitespace-nowrap">
            {activeDays}
            <small style={{ fontFamily: "var(--font-ui)" }}>天</small>
          </span>
        </dd>
      </div>
      {!allTime && (
        <div>
          <dt title="按有阅读记录的天数计算">日均时长</dt>
          <dd style={metricNumberStyle}>
            <span className="whitespace-nowrap">
              {activeDays ? Math.round(minutes / activeDays) : 0}
              <small style={{ fontFamily: "var(--font-ui)" }}>分</small>
            </span>
          </dd>
        </div>
      )}
      <div>
        <dt>读过的书</dt>
        <dd style={metricNumberStyle}>
          <span className="whitespace-nowrap">
            {ranking.length}
            <small style={{ fontFamily: "var(--font-ui)" }}>本</small>
          </span>
        </dd>
      </div>
    </dl>
  );
}

export function ArchiveBreakdown({ archive, onPeriod }: Controls) {
  const { period } = archive;
  const annual = period.scope === "year";
  const records = annual ? archive.months : archive.years;
  if (!records.length) return <p className="profile-hint py-3 text-center">还没有阅读记录</p>;
  return (
    <div className="profile-breakdown">
      {records.map((item) => (
        <button
          key={item.number}
          onClick={() =>
            onPeriod(
              annual
                ? { ...period, scope: "month", month: item.number }
                : { ...period, scope: "year", year: item.number },
            )
          }
        >
          <span>
            {item.number} {annual ? "月" : "年"}
          </span>
          <span className="profile-hint">
            {item.days} 天 · {duration(item.minutes)}
          </span>
          <Icon name="chevron-right" size={13} />
        </button>
      ))}
    </div>
  );
}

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
          {expanded ? "收起" : `展开其余 ${remaining} 本`}
        </button>
      )}
    </>
  );
}

const todayStyle = {
  borderRadius: "5px",
  border: "2px solid var(--accent-vermilion-ink)",
  color: "var(--ink-primary)",
  fontWeight: 600,
};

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
              <span data-tier={cell.tier} style={isToday ? todayStyle : undefined}>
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
              {detail.minutes ? "当天未记录书名" : "当天没有阅读记录"}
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
      <PaperCard className="profile-section profile-archive rounded-[var(--ps-radius-card)]! border-t-[1px]! border-t-[var(--border-hair)]! bg-transparent!">
        <SectionHeading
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
            hint={marks[0]?.note || marks[0]?.exact || "长按选中文字，即可划线或写笔记"}
            onClick={onNotes}
          />
        </div>
      </PaperCard>
      {report && (
        <Suspense
          fallback={
            <p role="status" className="profile-hint">
              正在打开阅读报告…
            </p>
          }
        >
          <ReadingReportModal
            {...controls}
            savePng={savePng}
            onNotify={onNotify}
            onClose={() => setReport(false)}
          />
        </Suspense>
      )}
    </>
  );
}
