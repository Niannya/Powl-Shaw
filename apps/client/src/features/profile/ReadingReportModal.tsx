import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, WarmDrawer, WarmSwitch } from "@/components/primitives";
import { isTauriRuntime, useBackHandler } from "@/ports/client-port";
import type { ProfileDashboardViewProps } from "./ProfileDashboardView";
import { Choices, downloadBlob } from "./ProfileShared";
import type { ArchivePeriod } from "./readingArchive";
import {
  ArchiveControls,
  ArchiveSummary,
  ArchiveBreakdown,
  type Controls,
} from "./ReadingCalendarCard";
import { drawPoster, templates, type Template } from "./readingPoster";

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
  const [saveStatus, setSaveStatus] = useState<"saving" | "saved" | "downloading" | "error" | null>(
    null,
  );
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
        try {
          const base64 = surface.toDataURL("image/png").split(",")[1];
          if (!base64) throw new Error();
          const result = await savePng(filename, base64);
          const saved = typeof result === "boolean" ? result : result.saved;
          // A dismissed native picker must never start a second download.
          if (saved || isTauriRuntime()) {
            setSaveStatus(saved ? "saved" : null);
            return;
          }
        } catch (error) {
          if (isTauriRuntime()) throw error;
        }
      }
      if (surface !== canvas.current) return;
      const blob = await new Promise<Blob | null>((resolve) =>
        surface.toBlob(resolve, "image/png"),
      );
      if (surface !== canvas.current) return;
      if (!blob) throw new Error();
      downloadBlob(blob, filename);
      setSaveStatus("downloading");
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
        <button
          type="button"
          className="ps-action-btn profile-button ps-tap-44"
          disabled={busy || preview !== "ready"}
          onClick={() => void save()}
        >
          <Icon name="download" size={16} />
          <span className="ml-2">{busy ? "正在保存…" : "保存高清阅读报告"}</span>
        </button>
        {busy && <p role="status">正在保存阅读报告…</p>}
        {saveStatus === "downloading" && <p role="status">已开始下载阅读报告</p>}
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
