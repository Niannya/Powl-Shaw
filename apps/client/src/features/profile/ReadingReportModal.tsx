import { useEffect, useMemo, useRef, useState } from "react";
import { ArictiaButton, Icon, WarmDrawer, WarmSwitch } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { ProfileDashboardViewProps } from "./ProfileDashboardView";
import { Choices, downloadBlob } from "./ProfileShared";
import {
  duration,
  localMonth,
  stepPeriod,
  type ArchivePeriod,
  type ReadingArchive,
} from "./readingArchive";
import { drawPoster, templates, type Template } from "./readingPoster";

interface Controls {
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

export function ArchiveSummary({ archive }: { archive: ReadingArchive }) {
  const { minutes, activeDays, ranking } = archive;
  const allTime = archive.period.scope === "all";
  return (
    <dl
      className="profile-metrics"
      style={allTime ? { gridTemplateColumns: "repeat(3, minmax(0, 1fr))" } : undefined}
    >
      <div>
        <dt>阅读时长</dt>
        <dd>
          {minutes >= 60 && (
            <span>
              {Math.floor(minutes / 60)}
              <small>时</small>
            </span>
          )}
          <span>
            {minutes % 60}
            <small>分</small>
          </span>
        </dd>
      </div>
      <div>
        <dt>阅读天数</dt>
        <dd>
          {activeDays}
          <small>天</small>
        </dd>
      </div>
      {!allTime && (
        <div>
          <dt title="按有阅读记录的天数计算">日均时长</dt>
          <dd>
            {activeDays ? Math.round(minutes / activeDays) : 0}
            <small>分</small>
          </dd>
        </div>
      )}
      <div>
        <dt>读过的书</dt>
        <dd>
          {ranking.length}
          <small>本</small>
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

type ReportProps = Controls &
  Pick<ProfileDashboardViewProps, "onNotify"> & {
    onClose: () => void;
    savePng: ProfileDashboardViewProps["onSavePng"];
  };

export function ReadingReportModal({ archive, onPeriod, onClose, savePng, onNotify }: ReportProps) {
  const [theme, setTheme] = useState<Template>("washi");
  const [showTitles, setShowTitles] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const request = useMemo(() => ({ archive, theme, showTitles }), [archive, theme, showTitles]);
  const [rendered, setRendered] = useState<{
    request: typeof request;
    status: "ready" | "error";
  }>();
  // Invalidate during render, including a rapid return to a previous selection.
  const preview = rendered?.request === request ? rendered.status : "loading";
  const [saveStatus, setSaveStatus] = useState<"saving" | "saved" | "error" | null>(null);
  const busy = saveStatus === "saving";
  const clear = () => setSaveStatus(null);
  useBackHandler(true, onClose);

  useEffect(() => {
    let active = true;
    async function render() {
      if (document.fonts) await document.fonts.ready;
      if (!active || !canvas.current) return;
      drawPoster(canvas.current, request.archive, request.theme, request.showTitles);
      setRendered({ request, status: "ready" });
    }
    void render().catch(() => {
      if (active) setRendered({ request, status: "error" });
    });
    return () => {
      active = false;
    };
  }, [request]);

  async function save() {
    const surface = canvas.current;
    if (busy || !surface || preview !== "ready") return;
    const filename = `powlshaw-reading-${archive.key || "all"}-${theme}.png`;
    setSaveStatus("saving");
    try {
      if (savePng) {
        const base64 = surface.toDataURL("image/png").split(",")[1];
        if (!base64) throw new Error();
        const result = await savePng(filename, base64);
        const saved = typeof result === "boolean" ? result : result.saved;
        setSaveStatus(saved ? "saved" : null);
        return;
      }
      const blob = await new Promise<Blob | null>((resolve) =>
        surface.toBlob(resolve, "image/png"),
      );
      if (!blob) throw new Error();
      downloadBlob(blob, filename);
      clear();
      onNotify("已开始下载阅读报告", "success");
    } catch {
      setSaveStatus("error");
    }
  }
  const controls = {
    archive,
    onPeriod: (next: ArchivePeriod) => {
      clear();
      onPeriod(next);
    },
  };
  return (
    <WarmDrawer open title="统计与报告" onClose={onClose} maxHeightClass="max-h-[92dvh]">
      <fieldset className="profile-stack" disabled={busy}>
        <ArchiveControls {...controls} />
        <ArchiveSummary archive={archive} />
        <Choices
          label="报告版式"
          options={templates}
          value={theme}
          onChange={(key) => {
            clear();
            setTheme(key);
          }}
        />
        <WarmSwitch
          label="显示书名"
          checked={showTitles}
          disabled={busy}
          onCheckedChange={(checked) => {
            clear();
            setShowTitles(checked);
          }}
        />
        <canvas
          ref={canvas}
          width={1680}
          height={2240}
          className="w-full rounded-[var(--ps-radius-control)] border border-[var(--border-hair)]"
          style={{ visibility: preview === "ready" ? "visible" : "hidden" }}
          aria-label={archive.title + "阅读报告预览"}
          hidden={preview === "error"}
        />
        {preview === "error" && <p role="alert">报告图片生成失败，请重新打开报告。</p>}
        <ArictiaButton disabled={busy || preview !== "ready"} onClick={() => void save()}>
          <Icon name="download" size={16} />
          <span className="ml-2">{busy ? "正在保存…" : "保存高清阅读报告"}</span>
        </ArictiaButton>
        {busy && <p role="status">正在保存阅读报告…</p>}
        {saveStatus === "saved" && <p role="status">阅读报告已导出</p>}
        {saveStatus === "error" && <p role="alert">图片保存失败，请检查存储空间后重试。</p>}
        {archive.period.scope !== "month" && (
          <>
            <h3 className="ps-display-title">
              {archive.period.scope === "year" ? "每月阅读" : "历年阅读"}
            </h3>
            <ArchiveBreakdown {...controls} />
          </>
        )}
        <h3 className="ps-display-title">常读书目</h3>
        {archive.ranking.length ? (
          <ol>
            {archive.ranking.map((book) => (
              <li key={book.id} className="flex justify-between gap-3 py-1">
                <span>《{book.title}》</span>
                <span className="profile-hint shrink-0">{book.days} 天</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="profile-hint">这段时间还没有记录书名</p>
        )}
      </fieldset>
    </WarmDrawer>
  );
}
