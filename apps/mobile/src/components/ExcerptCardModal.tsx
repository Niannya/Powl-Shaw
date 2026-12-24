/*
 * Refactoring UI Step 1-3 Constraint Brief (ExcerptCardModal):
 * - Content Ranking: Primary = Live 560px landscape excerpt card preview (`素纸刊页 / 朱砂批笺 / 墨砚夜读 / 青瓷清笺`) | Secondary = 4-style selector & Save/Share buttons
 * - Strict V2.3 Rule (`U8 / A4`): Daily excerpt cards strictly keep 4 landscape styles (`560px`), never forked into 3:4 portrait (reserved for Ex-Libris colophon)
 * - Modern Web Guidance: Native modal `<dialog>` with `overscroll-behavior: contain` and `>=44x44px` controls
 */
import { useEffect, useRef, useState } from "react";
import { ArictiaButton, Icon } from "@/components/primitives";
import {
  EXCERPT_STYLE_LIST,
  renderExcerptCardPng,
  saveOrDownloadBlob,
  type ExcerptCardStyle,
} from "@/stats/exlibris-export";

const PREVIEW_THEME: Readonly<
  Record<
    ExcerptCardStyle,
    {
      readonly bg: string;
      readonly sheet: string;
      readonly ink: string;
      readonly muted: string;
      readonly accent: string;
    }
  >
> = {
  washi: { bg: "#F7F6F3", sheet: "#FEFDFB", ink: "#1C1A18", muted: "#6F6A62", accent: "#1C1A18" },
  vermilion: {
    bg: "#F7F6F3",
    sheet: "#FEFDFB",
    ink: "#1C1A18",
    muted: "#6F6A62",
    accent: "#9E3E37",
  },
  ink: { bg: "#161412", sheet: "#221F1C", ink: "#EBE6DE", muted: "#A69E92", accent: "#CC6258" },
  celadon: { bg: "#F2F4F4", sheet: "#FBFDFD", ink: "#1B2229", muted: "#5E6B73", accent: "#35634A" },
};

export function ExcerptCardModal({
  quote,
  bookTitle,
  author,
  note,
  onClose,
}: Readonly<{
  quote: string;
  bookTitle: string;
  author: string;
  note?: string;
  onClose: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const [style, setStyle] = useState<ExcerptCardStyle>("washi");
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "cancelled" | "error">("idle");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      if (dialog.open) dialog.close();
    };
  }, [onClose]);

  const theme = PREVIEW_THEME[style];

  const handleSave = async () => {
    setSaveStatus("idle");
    try {
      const blob = await renderExcerptCardPng({
        style,
        quote,
        bookTitle,
        author,
        ...(note ? { note } : {}),
      });
      const outcome = await saveOrDownloadBlob(blob, `powlshaw-excerpt-${style}.png`, bookTitle);
      setSaveStatus(outcome === "saved" ? "saved" : "cancelled");
      window.setTimeout(() => setSaveStatus("idle"), 2000);
    } catch {
      setSaveStatus("error");
      window.setTimeout(() => setSaveStatus("idle"), 2400);
    }
  };

  const isOutsideCard = (e: React.PointerEvent<HTMLDialogElement>) => {
    const panel = dialogRef.current?.firstElementChild as HTMLElement | null;
    if (!panel) return false;
    const r = panel.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="生成书摘图"
      onPointerDown={(e) => {
        pressedOutsideRef.current = isOutsideCard(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isOutsideCard(e)) onClose();
        pressedOutsideRef.current = false;
      }}
      className="fixed inset-0 flex h-dvh w-screen items-end justify-center bg-transparent p-0 sm:items-center sm:p-4"
    >
      <div className="flex max-h-[90dvh] w-full max-w-[600px] flex-col border border-[var(--border-control)] bg-[var(--bg-page)] text-[var(--ink-primary)]">
        <header className="flex h-[48px] shrink-0 items-center justify-between border-b border-[var(--border-hair)] px-4">
          <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[16px] font-normal">
            生成书摘图
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭书摘图弹窗"
            className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
          >
            <Icon name="x" size={16} />
          </button>
        </header>

        <div className="ps-drawer-scroll flex flex-1 flex-col gap-4 p-4">
          {/* 560px-proportion landscape excerpt preview */}
          <div className="p-3" style={{ backgroundColor: theme.bg }}>
            <div
              className="p-5"
              style={{
                backgroundColor: theme.sheet,
                borderTop: `2px solid ${theme.accent}`,
                color: theme.ink,
              }}
            >
              <p className="m-0 font-[family-name:var(--font-body-serif)] text-[16px] leading-[1.8]">
                {quote}
              </p>
              {note ? (
                <p
                  className="mt-3 mb-0 pl-3 font-[family-name:var(--font-marginalia)] text-[13.5px] leading-[1.65]"
                  style={{ borderLeft: `2px solid ${theme.accent}`, color: theme.muted }}
                >
                  {note}
                </p>
              ) : null}
              <div
                className="mt-5 flex items-center justify-between gap-2 pt-2"
                style={{ color: theme.muted }}
              >
                <span className="truncate ps-ui-micro">
                  《{bookTitle}》 · {author || "佚名"}
                </span>
                <span className="ps-latin-eyebrow shrink-0">POWLSHAW · EST. 2017</span>
              </div>
            </div>
          </div>

          {/* 4-style selector (`素纸刊页 / 朱砂批笺 / 墨砚夜读 / 青瓷清笺`) */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {EXCERPT_STYLE_LIST.map((item) => {
              const active = style === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStyle(item.key)}
                  className="min-h-[44px] px-2 ps-ui-micro cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--bg-sheet)" : "var(--bg-whisper)",
                    border: active
                      ? "1.5px solid var(--ink-primary)"
                      : "1px solid var(--border-hair)",
                    color: active ? "var(--ink-primary)" : "var(--ink-muted)",
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <footer
          className="flex shrink-0 items-center justify-between border-t border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-3"
          style={{ paddingBottom: "calc(12px + var(--safe-area-bottom))" }}
        >
          <ArictiaButton tone="zone" onClick={() => void handleSave()}>
            {saveStatus === "saved"
              ? "已保存书摘图"
              : saveStatus === "cancelled"
                ? "已取消保存"
                : saveStatus === "error"
                  ? "保存失败，请重试"
                  : "保存图片"}
          </ArictiaButton>
          <span className="ps-ui-micro text-[var(--ink-muted)]">横排 560px @2× PNG</span>
        </footer>
      </div>
    </dialog>
  );
}
