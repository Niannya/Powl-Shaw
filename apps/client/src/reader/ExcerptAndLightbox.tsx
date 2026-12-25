import { useState } from "react";
import { Icon, WarmDialog } from "@/components/primitives";

type ExcerptThemeKey = "washi" | "vermilion" | "inkstone" | "celadon";

const EXCERPT_THEMES: readonly {
  readonly key: ExcerptThemeKey;
  readonly label: string;
  readonly bg: string;
  readonly fg: string;
  readonly muted: string;
  readonly accent: string;
  readonly border: string;
}[] = [
  {
    key: "washi",
    label: "素纸刊页",
    bg: "#f7f6f3",
    fg: "#1b1a18",
    muted: "#6a665e",
    accent: "#b2342c",
    border: "rgba(27,26,24,0.12)",
  },
  {
    key: "vermilion",
    label: "朱砂批笺",
    bg: "#faf5ea",
    fg: "#221e17",
    muted: "#6a6052",
    accent: "#9e2a22",
    border: "rgba(178,52,44,0.28)",
  },
  {
    key: "inkstone",
    label: "墨砚夜读",
    bg: "#161412",
    fg: "#ebe6de",
    muted: "#9e968a",
    accent: "#cc6258",
    border: "rgba(235,230,222,0.16)",
  },
  {
    key: "celadon",
    label: "青瓷清笺",
    bg: "#eff6f1",
    fg: "#19231d",
    muted: "#5b6c62",
    accent: "#2b665b",
    border: "rgba(43,102,91,0.24)",
  },
];

export function ExcerptCardModal({
  open,
  onClose,
  quote,
  note,
  bookTitle,
  author,
  chapterTitle,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  quote: string;
  note?: string;
  bookTitle: string;
  author: string;
  chapterTitle?: string;
}>) {
  const [themeKey, setThemeKey] = useState<ExcerptThemeKey>("washi");
  const theme = EXCERPT_THEMES.find((t) => t.key === themeKey) ?? EXCERPT_THEMES[0]!;

  const exportPng = () => {
    const canvas = document.createElement("canvas");
    const w = 1080;
    const h = 720;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 2;
    ctx.strokeRect(48, 48, w - 96, h - 96);

    ctx.fillStyle = theme.accent;
    ctx.fillRect(88, 96, 6, 42);
    ctx.font = '500 22px "Newsreader", Georgia, serif';
    ctx.fillStyle = theme.muted;
    ctx.fillText("POWLSHAW · EXCERPT", 112, 124);

    // Wrap quote text
    ctx.fillStyle = theme.fg;
    ctx.font = '400 34px "Noto Serif SC", Georgia, serif';
    const maxW = w - 196;
    const chars = Array.from(quote.slice(0, 220));
    const lines: string[] = [];
    let line = "";
    for (const ch of chars) {
      if (ch === "\n") {
        lines.push(line);
        line = "";
        continue;
      }
      if (ctx.measureText(line + ch).width > maxW) {
        lines.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    if (line) lines.push(line);
    let y = 216;
    for (const l of lines.slice(0, 7)) {
      ctx.fillText(l, 96, y);
      y += 56;
    }

    if (note?.trim()) {
      ctx.fillStyle = theme.muted;
      ctx.font = '400 24px "Zhuque Fangsong", "Noto Serif SC", serif';
      ctx.fillText(`批注：${note.trim().slice(0, 48)}`, 96, h - 178);
    }

    ctx.fillStyle = theme.fg;
    ctx.font = '500 24px "Noto Serif SC", serif';
    ctx.fillText(`《${bookTitle}》`, 96, h - 102);
    ctx.fillStyle = theme.muted;
    ctx.font = "400 20px sans-serif";
    ctx.fillText([author, chapterTitle].filter(Boolean).join(" · "), 96, h - 70);

    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `powlshaw-excerpt-${Date.now()}.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  };

  return (
    <WarmDialog
      open={open}
      onClose={onClose}
      title="生成破晓书摘图"
      subtitle="4 套横排素纸版式，导出高清 PNG 图片"
      widthClass="w-[min(560px,calc(100vw-24px))]"
    >
      <div className="flex flex-col gap-4">
        {/* Live Preview */}
        <div
          className="rounded-[14px] p-6 transition-colors"
          style={{
            backgroundColor: theme.bg,
            color: theme.fg,
            border: `1px solid ${theme.border}`,
          }}
        >
          <div className="mb-4 flex items-center gap-2.5">
            <span className="h-4 w-[3px] rounded-full" style={{ backgroundColor: theme.accent }} />
            <span className="ps-latin-eyebrow" style={{ color: theme.muted }}>
              POWLSHAW · EXCERPT
            </span>
          </div>
          <p className="ps-prose m-0 text-[16px] leading-[1.9]">{quote}</p>
          {note?.trim() ? (
            <p
              className="ps-marginalia mt-3 mb-0 border-t pt-2.5 text-[13.5px]"
              style={{ borderColor: theme.border, color: theme.muted }}
            >
              批注：{note}
            </p>
          ) : null}
          <div
            className="mt-5 flex items-baseline justify-between border-t pt-3 text-[12.5px]"
            style={{ borderColor: theme.border }}
          >
            <span className="ps-display-title">《{bookTitle}》</span>
            <span style={{ color: theme.muted }}>
              {[author, chapterTitle].filter(Boolean).join(" · ")}
            </span>
          </div>
        </div>

        {/* Theme Switcher */}
        <div className="grid grid-cols-4 gap-2">
          {EXCERPT_THEMES.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setThemeKey(t.key)}
              className={`ps-ui-label flex flex-col items-center gap-1.5 rounded-[11px] border p-2 text-[12px] cursor-pointer ${
                t.key === themeKey
                  ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                  : "border-[var(--ps-border-card)] bg-[var(--bg-sheet)] text-[var(--ink-secondary)]"
              }`}
            >
              <span
                className="h-5 w-full rounded-[6px] border"
                style={{ backgroundColor: t.bg, borderColor: t.border }}
              />
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card)] bg-transparent px-4 py-2 text-[13px] text-[var(--ink-secondary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={exportPng}
            className="ps-ui-label inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
          >
            <Icon name="download" size={15} />
            保存高清书摘图
          </button>
        </div>
      </div>
    </WarmDialog>
  );
}

export function ImageLightbox({
  src,
  alt,
  onClose,
}: Readonly<{
  src: string | null;
  alt?: string;
  onClose: () => void;
}>) {
  const [scale, setScale] = useState(1);

  if (!src) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="插图灯箱"
      className="fixed inset-0 z-[70] flex flex-col bg-[rgba(11,11,12,0.92)] text-[#ebe6de]"
      style={{ paddingTop: "var(--ps-safe-top)", paddingBottom: "var(--ps-safe-bottom)" }}
    >
      <div className="flex items-center justify-between px-4 py-3">
        <span className="ps-ui-label truncate text-[13px] opacity-80">{alt || "插图预览"}</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="缩小"
            onClick={() => setScale((s) => Math.max(1, Number((s - 0.5).toFixed(1))))}
            className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-white/10 text-white cursor-pointer"
          >
            <Icon name="zoom-out" size={17} />
          </button>
          <button
            type="button"
            aria-label="放大"
            onClick={() => setScale((s) => Math.min(4, Number((s + 0.5).toFixed(1))))}
            className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-white/10 text-white cursor-pointer"
          >
            <Icon name="zoom-in" size={17} />
          </button>
          <a
            href={src}
            download="powlshaw-illustration.png"
            aria-label="保存原图"
            className="ps-touch-btn flex items-center justify-center rounded-full bg-white/10 text-white"
          >
            <Icon name="download" size={17} />
          </a>
          <button
            type="button"
            aria-label="关闭灯箱"
            onClick={onClose}
            className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-white/15 text-white cursor-pointer"
          >
            <Icon name="x" size={18} />
          </button>
        </div>
      </div>

      <div
        className="flex flex-1 items-center justify-center overflow-auto p-4"
        onDoubleClick={() => setScale((s) => (s > 1 ? 1 : 2))}
      >
        <img
          src={src}
          alt={alt || "插图"}
          className="max-h-full max-w-full object-contain transition-transform duration-200"
          style={{ transform: `scale(${scale})` }}
        />
      </div>
    </div>
  );
}
