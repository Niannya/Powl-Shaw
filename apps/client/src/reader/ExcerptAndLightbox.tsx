import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent,
} from "react";
import { Icon, WarmDialog } from "@/components/primitives";
import { isTauriRuntime, useBackHandler } from "@/ports/client-port";
import type { PngSaveResult, ReaderHighlightMark } from "@/ports/types";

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
    label: "朱砂笺",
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

const KINSOKU_START = new Set("，。！？；：、）】』」〉》”’".split(""));
const KINSOKU_END = new Set("（【『「〈《“‘".split(""));
const GRAPHEMES =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export interface ExcerptSourceAccess {
  readonly visibility:
    "public" | "circle" | "private_self" | "private" | "members_only" | "unknown";
  readonly available: boolean;
  readonly revoked?: boolean;
  readonly heimuLocked?: boolean;
  readonly canShareNote?: boolean;
  /** Saved highlights must still identify the book and the exact quoted text. */
  readonly mark?: Pick<ReaderHighlightMark, "exact" | "bookId" | "anchorState">;
}

const MAX_QUOTE_LENGTH = 520;
const MAX_CARD_HEIGHT = 4096;
const CARD_FIXED_HEIGHT = 388;
const QUOTE_LINE_HEIGHT = 58;
const TITLE_FONT = '500 24px "Noto Serif SC", serif';
const BYLINE_FONT = "400 20px sans-serif";
const TITLE_LINE_HEIGHT = 36;
const BYLINE_LINE_HEIGHT = 30;
const excerptUnavailable = "这段引文暂时无法制作书摘图";
const HIDDEN_TEXT = /\[\/?黑幕\]|data-heimu|ps-block-heimu/iu;

/** A null result means the full quote can be shown. Never shorten it for export. */
export function validateExcerptSource(
  source: ExcerptSourceAccess & { readonly quote: string },
): string | null {
  const { mark } = source;
  if (
    "mark" in source &&
    !(
      mark?.exact?.trim() &&
      mark.exact === source.quote &&
      mark.bookId?.trim() &&
      mark.anchorState !== "detached"
    )
  )
    return excerptUnavailable;
  if (
    source.available !== true ||
    source.revoked ||
    (source.visibility !== "public" && source.visibility !== "circle") ||
    source.heimuLocked ||
    HIDDEN_TEXT.test(source.quote)
  ) {
    return excerptUnavailable;
  }
  if (!source.quote.trim()) return "请选择引文";
  if (
    source.quote.length > MAX_QUOTE_LENGTH * 2 ||
    Array.from(source.quote).length > MAX_QUOTE_LENGTH ||
    CARD_FIXED_HEIGHT + source.quote.split(/\r\n?|\n/u).length * QUOTE_LINE_HEIGHT > MAX_CARD_HEIGHT
  ) {
    return "请缩短引文";
  }
  return null;
}

export function formatExcerptAttribution(
  bookTitle: string,
  author?: string,
  chapterTitle?: string,
) {
  return {
    title: bookTitle.trim() ? `《${bookTitle.trim()}》` : "",
    byline: [author?.trim(), chapterTitle?.trim()].filter(Boolean).join(" · "),
  };
}

/** Canvas-safe CJK wrapping that keeps punctuation with the preceding phrase. */
export function wrapKinsokuLines(
  text: string,
  measure: (value: string) => number,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  const safeWidth = Math.max(1, maxWidth);
  let parts: string[] = [];
  const flush = () => {
    lines.push(parts.join(""));
    parts = [];
  };
  const chars = GRAPHEMES
    ? Array.from(GRAPHEMES.segment(text.replace(/\r\n?/g, "\n")), (part) => part.segment)
    : Array.from(text.replace(/\r\n?/g, "\n"));
  for (const char of chars) {
    if (char === "\n") {
      flush();
      continue;
    }
    if (!parts.length) {
      parts = [char];
      continue;
    }
    const candidate = `${parts.join("")}${char}`;
    if (measure(candidate) <= safeWidth) {
      parts.push(char);
      continue;
    }

    const previous = parts[parts.length - 1]!;
    if (KINSOKU_START.has(char) || KINSOKU_END.has(previous)) {
      const before = parts.slice(0, -1).join("");
      const carry = previous + char;
      if (before) lines.push(before);
      if (measure(carry) <= safeWidth) {
        parts = [carry];
      } else {
        lines.push(previous);
        parts = [char];
      }
    } else {
      flush();
      parts = [char];
    }
  }
  if (parts.length) lines.push(parts.join(""));
  return lines.length > 0 ? lines : [""];
}

type CardKind = "excerpt" | "finis";
type CardAction = "share" | "copy" | "save";
type DrawCard = (canvas: HTMLCanvasElement) => string | null;

interface CardPng {
  readonly filename: string;
  readonly base64: string;
  readonly blob: Blob;
}

async function renderCardPng(
  kind: CardKind,
  draw: DrawCard,
  signal: AbortSignal,
): Promise<CardPng | string> {
  await document.fonts?.ready;
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  try {
    const error = draw(canvas);
    if (error) return error;
    const filename = `powlshaw-${kind}-${Date.now()}.png`;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    signal.throwIfAborted();
    if (!blob) {
      const base64 = canvas.toDataURL("image/png").split(",")[1];
      if (!base64) throw new Error("PNG encoding failed");
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      return { filename, base64, blob: new Blob([bytes], { type: "image/png" }) };
    }
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = reader.onabort = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    if (!base64) throw new Error("PNG encoding failed");
    return { filename, base64, blob };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function downloadBase64(filename: string, base64: string) {
  const link = document.createElement("a");
  link.href = `data:image/png;base64,${base64}`;
  link.download = filename;
  link.click();
}

type PngResult = boolean | PngSaveResult | { readonly cancelled: true; readonly saved?: false };
type SavePng = (filename: string, base64Png: string) => Promise<PngResult>;

export function resolvePngSave(result: PngResult | undefined, native: boolean) {
  if (typeof result === "object" && "cancelled" in result && result.cancelled) return "cancelled";
  if (result === true || (typeof result === "object" && result.saved)) return "saved";
  // The web adapter returns saved:false. A native dialog can return the same
  // value on dismissal, so a second download is only safe in a browser.
  return native ? "unsaved" : "download";
}

async function saveCardPng(
  filename: string,
  base64: string,
  onSavePng?: SavePng,
  canExport?: () => boolean,
) {
  if (!base64) return "图片生成失败，请重试";
  if (canExport && !canExport()) return "图片未保存";
  const result = await onSavePng?.(filename, base64);
  switch (resolvePngSave(result, isTauriRuntime())) {
    case "cancelled":
      return "已取消保存";
    case "saved":
      return "图片已保存";
    case "unsaved":
      return "图片未保存";
    case "download":
      if (canExport && !canExport()) return "图片未保存";
      downloadBase64(filename, base64);
      return "已开始下载";
  }
}

interface CardPngProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly bookTitle: string;
  readonly onSavePng?: SavePng;
  readonly onSharePng?: (
    filename: string,
    base64Png: string,
  ) => Promise<
    | { readonly shared: boolean; readonly cancelled?: boolean }
    | { readonly cancelled: true; readonly shared?: false }
  >;
  readonly onCopyPng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly copied: boolean }>;
}

const shareUnsupported = "当前设备不支持直接分享，可复制或保存图片";
const copyUnsupported = "当前设备不支持复制图片，请保存或分享";

function isShareCancelled(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    (("name" in error && error.name === "AbortError") ||
      ("cancelled" in error && error.cancelled === true))
  );
}

function isUnsupportedAction(error: unknown) {
  const details =
    typeof error === "object" && error !== null
      ? [
          "name" in error && error.name,
          "code" in error && error.code,
          "message" in error && error.message,
        ]
      : [error];
  return details.some(
    (value) =>
      typeof value === "string" &&
      /(?:^|[\s_-])(?:unsupported|not[ _-]?supported(?:error)?|unimplemented|not[ _-]?implemented)(?:$|[\s_:-])/iu.test(
        value,
      ),
  );
}

async function exportCardPng(
  action: CardAction,
  { filename, base64, blob }: CardPng,
  { onSharePng, onCopyPng, onSavePng, bookTitle: title }: CardPngProps,
  canExport: () => boolean,
) {
  if (!canExport()) return "图片已失效，请重新打开";
  if (action === "save") return saveCardPng(filename, base64, onSavePng, canExport);

  if (action === "share") {
    if (onSharePng) {
      try {
        const result = await onSharePng(filename, base64);
        if (result.cancelled) return "已取消分享";
        if (result.shared) return "图片已分享";
      } catch (error) {
        if (isShareCancelled(error)) return "已取消分享";
        if (!isUnsupportedAction(error)) throw error;
      }
    }
    if (!canExport()) return "图片已失效，请重新打开";
    if (typeof File === "undefined" || !navigator.share) return shareUnsupported;
    const files = [new File([blob], filename, { type: "image/png" })];
    if (!navigator.canShare?.({ files })) return shareUnsupported;
    await navigator.share({ files, title });
    return "图片已分享";
  }

  if (onCopyPng) {
    try {
      if ((await onCopyPng(filename, base64)).copied) return "图片已复制";
    } catch (error) {
      if (!isUnsupportedAction(error)) throw error;
    }
  }
  if (!canExport()) return "图片已失效，请重新打开";
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return copyUnsupported;
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  return "图片已复制";
}

const pngButton =
  "ps-ui-label min-h-[44px] min-w-[44px] cursor-pointer rounded-[2px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-1 py-2 text-[13px] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] disabled:cursor-wait disabled:opacity-60";

function useCardPng(kind: CardKind, props: CardPngProps, draw: DrawCard, allowed?: () => boolean) {
  const [png, setPng] = useState<CardPng | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);

  // Encode before the tap so browser share and clipboard calls keep user activation.
  useLayoutEffect(() => {
    setPng(null);
    setMessage("");
    setBusy(false);
    if (!props.open) return;
    const job = new AbortController();
    current.current = job;
    void renderCardPng(kind, draw, job.signal)
      .then((result) => {
        if (job.signal.aborted) return;
        if (typeof result === "string") setMessage(result);
        else setPng(result);
      })
      .catch(() => {
        if (!job.signal.aborted) setMessage("图片生成失败，请重试");
      });
    return () => job.abort();
  }, [kind, draw, props.open]);

  const close = () => {
    current.current?.abort();
    props.onClose();
  };

  const run = async (action: CardAction) => {
    const job = current.current;
    if (!png || busy || !job || job.signal.aborted) return;
    const canExport = () => !job.signal.aborted && (!allowed || allowed());
    setBusy(true);
    setMessage("");
    try {
      const status = await exportCardPng(action, png, props, canExport);
      if (!job.signal.aborted) setMessage(status);
    } catch (error) {
      if (job.signal.aborted) return;
      if (action === "share" && isShareCancelled(error)) {
        setMessage("已取消分享");
      } else if (action === "share") {
        setMessage(isUnsupportedAction(error) ? shareUnsupported : "图片分享失败，请重试");
      } else if (action === "copy") {
        setMessage(isUnsupportedAction(error) ? copyUnsupported : "图片复制失败，请重试");
      } else setMessage("图片保存失败，请重试");
    } finally {
      if (!job.signal.aborted) setBusy(false);
    }
  };

  const disabled = busy || !png;
  const actions = (
    <>
      <div role="status" className="ps-ui-label min-h-5 text-[13px] text-[var(--ink-secondary)]">
        {message || (!png ? "正在生成图片…" : "")}
      </div>
      <div className={`grid gap-2 ${kind === "excerpt" ? "grid-cols-3" : "grid-cols-2"}`}>
        <button
          type="button"
          className={pngButton}
          disabled={disabled}
          onClick={() => void run("share")}
        >
          分享图片
        </button>
        {kind === "excerpt" && (
          <button
            type="button"
            className={pngButton}
            disabled={disabled}
            onClick={() => void run("copy")}
          >
            复制图片
          </button>
        )}
        <button
          type="button"
          className={pngButton}
          disabled={disabled}
          onClick={() => void run("save")}
        >
          保存图片
        </button>
      </div>
    </>
  );
  return { actions, busy, close };
}

export interface ExcerptCardModalProps extends CardPngProps {
  readonly quote: string;
  readonly source?: ExcerptSourceAccess;
  readonly note?: string;
  readonly author?: string;
  readonly chapterTitle?: string;
}

export function ExcerptCardModal(props: ExcerptCardModalProps) {
  if (!props.open) return null;
  const { source } = props;
  const error = source
    ? validateExcerptSource({ ...source, quote: props.quote })
    : excerptUnavailable;
  if (!source || error !== null) {
    return (
      <WarmDialog
        open
        onClose={props.onClose}
        title="书摘图"
        widthClass="w-[min(460px,calc(100vw-24px))] rounded-[2px]! [&_.ps-touch-btn]:rounded-[2px]!"
      >
        <p role="alert" className="ps-ui-label text-[14px] text-[var(--ink-secondary)]">
          {error}
        </p>
      </WarmDialog>
    );
  }
  const note =
    source.canShareNote === true && props.note && !HIDDEN_TEXT.test(props.note)
      ? props.note.trim()
      : "";
  return (
    <ExcerptPreview
      key={JSON.stringify([props.quote, props.bookTitle, props.author, props.chapterTitle, note])}
      {...props}
      source={source}
      note={note}
    />
  );
}

function ExcerptPreview(props: ExcerptCardModalProps & { source: ExcerptSourceAccess }) {
  const { quote, source, note: permittedNote, bookTitle, author, chapterTitle } = props;
  const [themeKey, setThemeKey] = useState<ExcerptThemeKey>("washi");
  const [includeNote, setIncludeNote] = useState(false);
  const note = includeNote ? permittedNote : "";
  const { title, byline } = formatExcerptAttribution(bookTitle, author, chapterTitle);
  const theme = EXCERPT_THEMES.find((item) => item.key === themeKey) ?? EXCERPT_THEMES[0]!;

  const draw = useCallback(
    (canvas: HTMLCanvasElement) => {
      const width = 1080;
      const margin = 96;
      const quoteWidth = width - margin * 2;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error();
      const measure = (text: string) => ctx.measureText(text).width;
      ctx.font = '400 34px "Noto Serif SC", "Zhuque Fangsong", serif';
      const lines = wrapKinsokuLines(quote, measure, quoteWidth);
      ctx.font = '400 24px "Zhuque Fangsong", "Noto Serif SC", serif';
      const noteLines = note?.trim()
        ? wrapKinsokuLines(`批注：${note.trim()}`, measure, quoteWidth)
        : [];
      ctx.font = TITLE_FONT;
      const titleLines = title ? wrapKinsokuLines(title, measure, quoteWidth) : [];
      ctx.font = BYLINE_FONT;
      const bylineLines = byline ? wrapKinsokuLines(byline, measure, quoteWidth) : [];
      const footerHeight =
        titleLines.length * TITLE_LINE_HEIGHT + bylineLines.length * BYLINE_LINE_HEIGHT;
      const noteHeight = noteLines.length > 0 ? noteLines.length * 38 + 30 : 0;
      // The fixed height already reserves one row each for the title and byline.
      const extraHeight = Math.max(0, footerHeight - TITLE_LINE_HEIGHT - BYLINE_LINE_HEIGHT);
      const height = Math.max(
        720,
        CARD_FIXED_HEIGHT + lines.length * QUOTE_LINE_HEIGHT + noteHeight + extraHeight,
      );
      if (height > MAX_CARD_HEIGHT) {
        return noteHeight && height - noteHeight <= MAX_CARD_HEIGHT
          ? "请取消附上批注"
          : "请缩短引文";
      }
      canvas.width = width;
      canvas.height = height;
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2;
      ctx.strokeRect(48, 48, width - 96, height - 96);
      ctx.fillStyle = theme.accent;
      ctx.fillRect(88, 96, 6, 42);
      ctx.font = '500 22px "Newsreader", Georgia, serif';
      ctx.fillStyle = theme.muted;
      ctx.fillText("POWLSHAW · EXCERPT", 112, 124);
      ctx.fillStyle = theme.fg;
      ctx.font = '400 34px "Noto Serif SC", "Zhuque Fangsong", serif';
      let y = 216;
      for (const line of lines) {
        ctx.fillText(line, margin, y);
        y += QUOTE_LINE_HEIGHT;
      }
      if (noteLines.length > 0) {
        y += 12;
        ctx.strokeStyle = theme.border;
        ctx.beginPath();
        ctx.moveTo(margin, y - 30);
        ctx.lineTo(width - margin, y - 30);
        ctx.stroke();
        ctx.fillStyle = theme.muted;
        ctx.font = '400 24px "Zhuque Fangsong", "Noto Serif SC", serif';
        for (const line of noteLines) {
          ctx.fillText(line, margin, y);
          y += 38;
        }
      }
      if (footerHeight) {
        let footerY = height - 80 - footerHeight;
        ctx.strokeStyle = theme.border;
        ctx.beginPath();
        ctx.moveTo(margin, footerY);
        ctx.lineTo(width - margin, footerY);
        ctx.stroke();
        ctx.textAlign = "left";
        ctx.fillStyle = theme.fg;
        ctx.font = TITLE_FONT;
        for (const line of titleLines) {
          footerY += TITLE_LINE_HEIGHT;
          ctx.fillText(line, margin, footerY);
        }
        ctx.fillStyle = theme.muted;
        ctx.font = BYLINE_FONT;
        for (const line of bylineLines) {
          footerY += BYLINE_LINE_HEIGHT;
          ctx.fillText(line, margin, footerY);
        }
      }
      return null;
    },
    [quote, note, theme, title, byline],
  );
  const { actions, busy, close } = useCardPng("excerpt", props, draw, () => {
    const access = { ...source, quote };
    return validateExcerptSource(access) === null && (!note || access.canShareNote === true);
  });

  return (
    <WarmDialog
      open
      onClose={close}
      title="书摘图"
      widthClass="w-[min(560px,calc(100vw-24px))] rounded-[2px]! [&_.ps-touch-btn]:rounded-[2px]!"
    >
      <div className="flex flex-col gap-4">
        <div
          className="rounded-[2px] p-6"
          style={{
            backgroundColor: theme.bg,
            color: theme.fg,
            border: `1px solid ${theme.border}`,
          }}
        >
          <div className="mb-4 flex items-center gap-2.5">
            <span className="h-4 w-[3px] rounded-[2px]" style={{ backgroundColor: theme.accent }} />
            <span className="ps-latin-eyebrow" style={{ color: theme.muted }}>
              POWLSHAW · EXCERPT
            </span>
          </div>
          <p className="ps-prose m-0 text-[16px] leading-[1.9] whitespace-pre-wrap [overflow-wrap:anywhere]">
            {quote}
          </p>
          {note?.trim() ? (
            <p
              className="ps-marginalia mt-3 mb-0 border-t pt-2.5 text-[13.5px] whitespace-pre-wrap [overflow-wrap:anywhere]"
              style={{ borderColor: theme.border, color: theme.muted }}
            >
              批注：{note}
            </p>
          ) : null}
          {(title || byline) && (
            <div
              className="mt-5 flex flex-col gap-1 border-t pt-3 text-left text-[12.5px] whitespace-pre-wrap [line-break:strict] [overflow-wrap:anywhere]"
              style={{ borderColor: theme.border }}
            >
              {title && <span className="ps-display-title">{title}</span>}
              {byline && <span style={{ color: theme.muted }}>{byline}</span>}
            </div>
          )}
        </div>
        {permittedNote && (
          <label className="ps-ui-label flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-2 text-[14px]">
            <input
              type="checkbox"
              checked={includeNote}
              disabled={busy}
              onChange={(event) => setIncludeNote(event.currentTarget.checked)}
            />
            附上批注
          </label>
        )}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {EXCERPT_THEMES.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={item.key === themeKey}
              disabled={busy}
              onClick={() => setThemeKey(item.key)}
              className={`ps-ui-label flex min-h-[44px] min-w-[44px] flex-col items-center gap-1.5 rounded-[2px] border p-2 text-[12px] cursor-pointer ${item.key === themeKey ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]" : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-secondary)]"}`}
            >
              <span
                className="h-5 w-full rounded-[2px] border"
                style={{ backgroundColor: item.bg, borderColor: item.border }}
              />
              {item.label}
            </button>
          ))}
        </div>
        {actions}
      </div>
    </WarmDialog>
  );
}

export interface FinisBookplateModalProps extends CardPngProps {
  readonly author: string;
  readonly durationSeconds?: number;
  readonly completedAt?: string;
  readonly reflection?: string;
}

export function FinisBookplateModal(props: FinisBookplateModalProps) {
  const { open, bookTitle, author, durationSeconds = 0, completedAt, reflection } = props;
  const date = completedAt
    ? new Date(completedAt).toLocaleDateString("zh-CN")
    : new Date().toLocaleDateString("zh-CN");
  const duration =
    durationSeconds > 0
      ? `${Math.floor(durationSeconds / 3600)}小时${Math.floor((durationSeconds % 3600) / 60)}分`
      : "阅读完成";
  const draw = useCallback(
    (canvas: HTMLCanvasElement) => {
      canvas.width = 1080;
      canvas.height = 1440;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas-context");
      const paper = "#faf5ea";
      ctx.fillStyle = paper;
      ctx.fillRect(0, 0, 1080, 1440);
      ctx.strokeStyle = "#b2342c";
      ctx.lineWidth = 2;
      ctx.strokeRect(68, 68, 944, 1304);
      ctx.strokeStyle = "rgba(27,26,24,0.22)";
      ctx.lineWidth = 1;
      ctx.strokeRect(104, 104, 872, 1232);
      ctx.fillStyle = "#b2342c";
      ctx.font = '500 26px "Newsreader", Georgia, serif';
      ctx.fillText("POWLSHAW", 132, 178);
      ctx.font = '500 92px "Newsreader", Georgia, serif';
      ctx.fillText("FINIS", 132, 330);
      ctx.font = '400 28px "Noto Serif SC", serif';
      ctx.fillStyle = "#6a6052";
      ctx.fillText("阅读完成 · DAWN SUN-BIRD", 132, 384);
      ctx.fillStyle = "#221e17";
      ctx.font = '500 42px "Noto Serif SC", serif';
      const titleLines = wrapKinsokuLines(
        bookTitle,
        (value) => ctx.measureText(value).width,
        760,
      ).slice(0, 3);
      let y = 620;
      for (const line of titleLines) {
        ctx.fillText(line, 132, y);
        y += 62;
      }
      ctx.font = '400 28px "Zhuque Fangsong", "Noto Serif SC", serif';
      ctx.fillStyle = "#6a6052";
      ctx.fillText(author, 132, y + 24);
      ctx.font = "400 24px sans-serif";
      ctx.fillText(`${duration} · ${date}`, 132, 1110);
      if (reflection?.trim()) {
        ctx.font = '400 25px "Zhuque Fangsong", "Noto Serif SC", serif';
        const lines = wrapKinsokuLines(
          reflection.trim(),
          (value) => ctx.measureText(value).width,
          760,
        ).slice(0, 3);
        y = 1200;
        for (const line of lines) {
          ctx.fillText(line, 132, y);
          y += 38;
        }
      }
      return null;
    },
    [bookTitle, author, duration, date, reflection],
  );
  const { actions, close } = useCardPng("finis", props, draw);
  return (
    <WarmDialog
      open={open}
      onClose={close}
      title="读完藏书票"
      subtitle="竖版 3:4 · 1080 × 1440"
      widthClass="w-[min(460px,calc(100vw-24px))] rounded-[2px]! [&_.ps-touch-btn]:rounded-[2px]!"
    >
      <div className="flex flex-col gap-4">
        <div className="reader-bookplate mx-auto aspect-[3/4] w-full max-w-[260px] rounded-[2px] border border-[#b2342c] bg-[#faf5ea] p-3 text-[#221e17] shadow-sm">
          <div className="flex h-full flex-col rounded-[2px] border border-[#b2342c] p-3">
            <div className="ps-latin-eyebrow text-[#b2342c]">POWLSHAW</div>
            <div className="mt-3 text-[30px] leading-none font-medium tracking-[0.08em]">FINIS</div>
            <div className="mt-2 text-[11px] text-[#6a6052]">DAWN SUN-BIRD</div>
            <div className="mt-4 line-clamp-2 text-[18px] leading-snug">{bookTitle}</div>
            <div className="mt-1 truncate text-[13px] text-[#6a6052]">{author}</div>
            <div className="ps-ui-label mt-auto pt-3 text-[12px] text-[#6a6052]">
              {duration} · {date}
            </div>
            {reflection ? (
              <div className="mt-2 line-clamp-3 text-[12px] text-[#6a6052]">{reflection}</div>
            ) : null}
          </div>
        </div>
        {actions}
      </div>
    </WarmDialog>
  );
}

export function ImageLightbox({
  src,
  alt,
  onClose,
}: Readonly<{ src: string | null; alt?: string; onClose: () => void }>) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    ox: number;
    oy: number;
  } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  useBackHandler(Boolean(src), onClose);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!src || !dialog) return;
    const root = dialog.closest(".ps-reader-root");
    const opener = document.activeElement;
    const fallback = root?.querySelector<HTMLElement>(".reader-stage");
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      const target =
        opener instanceof HTMLElement && opener.isConnected && root?.contains(opener)
          ? opener
          : fallback;
      target?.focus({ preventScroll: true });
    };
  }, [src]);
  useLayoutEffect(() => {
    if (!src) {
      setScale(1);
      setOffset({ x: 0, y: 0 });
      dragRef.current = null;
    }
  }, [src]);
  if (!src) return null;
  const clampOffset = (value: { x: number; y: number }, nextScale: number) => {
    const viewport = viewportRef.current;
    const image = imageRef.current;
    if (!viewport || !image) return value;
    const imageWidth =
      image.offsetWidth || image.getBoundingClientRect().width / Math.max(scale, 1);
    const imageHeight =
      image.offsetHeight || image.getBoundingClientRect().height / Math.max(scale, 1);
    const maxX = Math.max(0, (imageWidth * nextScale - viewport.clientWidth) / 2);
    const maxY = Math.max(0, (imageHeight * nextScale - viewport.clientHeight) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, value.x)),
      y: Math.min(maxY, Math.max(-maxY, value.y)),
    };
  };
  const updateScale = (next: number) => {
    const clamped = Math.max(1, Math.min(5, Number(next.toFixed(2))));
    setScale(clamped);
    if (clamped === 1) {
      setOffset({ x: 0, y: 0 });
      dragRef.current = null;
    } else setOffset((value) => clampOffset(value, clamped));
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    updateScale(scale - event.deltaY * 0.002);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (!event.isPrimary || scale <= 1 || dragRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      ox: offset.x,
      oy: offset.y,
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLImageElement>) => {
    const start = dragRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    setOffset(
      clampOffset(
        { x: start.ox + event.clientX - start.x, y: start.oy + event.clientY - start.y },
        scale,
      ),
    );
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
  };
  return (
    <dialog
      ref={dialogRef}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      aria-label="插图灯箱"
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none flex-col overflow-hidden border-0 bg-[rgba(11,11,12,0.92)] p-0 text-[#ebe6de] open:flex"
      style={{ paddingTop: "var(--ps-safe-top)", paddingBottom: "var(--ps-safe-bottom)" }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex items-center justify-between px-4 py-3">
        <span className="ps-ui-label truncate text-[13px] opacity-80">{alt || "插图预览"}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            aria-label="缩小"
            onClick={() => updateScale(scale - 0.5)}
            className="ps-touch-btn flex items-center justify-center rounded-[2px] border-0 bg-white/10 text-white cursor-pointer"
          >
            <Icon name="zoom-out" size={17} />
          </button>
          <button
            type="button"
            aria-label="放大"
            onClick={() => updateScale(scale + 0.5)}
            className="ps-touch-btn flex items-center justify-center rounded-[2px] border-0 bg-white/10 text-white cursor-pointer"
          >
            <Icon name="zoom-in" size={17} />
          </button>
          <a
            href={src}
            download="powlshaw-illustration.png"
            aria-label="保存原图"
            className="ps-touch-btn flex items-center justify-center rounded-[2px] bg-white/10 text-white"
          >
            <Icon name="download" size={17} />
          </a>
          <button
            ref={closeRef}
            type="button"
            aria-label="关闭灯箱"
            onClick={onClose}
            className="ps-touch-btn flex items-center justify-center rounded-[2px] border-0 bg-white/15 text-white cursor-pointer"
          >
            <Icon name="x" size={18} />
          </button>
        </div>
      </div>
      <div
        ref={viewportRef}
        className="flex flex-1 items-center justify-center overflow-hidden p-4"
        onWheel={onWheel}
        onDoubleClick={() => {
          updateScale(scale > 1 ? 1 : 2);
        }}
      >
        <img
          ref={imageRef}
          src={src}
          alt={alt || "插图"}
          draggable={false}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onLostPointerCapture={onPointerUp}
          onLoad={() => setOffset((value) => clampOffset(value, scale))}
          className="max-h-full max-w-full select-none object-contain"
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            touchAction: scale > 1 ? "none" : "auto",
          }}
        />
      </div>
    </dialog>
  );
}
