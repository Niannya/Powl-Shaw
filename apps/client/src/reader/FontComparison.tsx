import { useEffect, useRef, useState } from "react";
import { resolveReadingPaperPalette, type ReadingFontPreset } from "@/lib/v3-tokens";
import type { ReaderTypographyPrefs } from "@/ports/types";

const specimen = "雨停了。她问：“第 12 页的那句话，你还记得吗？”\n他翻回去，慢慢读了一遍。";
const defaultFamily = "var(--font-body-serif)";

type Props = {
  current: ReadingFontPreset | null;
  trial: ReadingFontPreset;
  prefs: Pick<
    ReaderTypographyPrefs,
    "dayPaper" | "nightPaper" | "extraDim" | "fontSizePx" | "lineHeight" | "writingDirection"
  >;
  isDark: boolean;
  scope: "仅本书" | "全局排版";
  onApply: (font: ReadingFontPreset) => void;
};

function opticalFontSize(sizePx: number, font: ReadingFontPreset | null) {
  return sizePx * (font?.opticalScale ?? 1);
}

async function fontReady(node: HTMLElement, font: ReadingFontPreset | null) {
  const { fontSize, fontFamily } = getComputedStyle(node);
  // A loaded fallback must never stand in for a removed local face.
  const custom = font?.source === "custom";
  const family = custom ? font.cssFamily.replace(/,\s*var\(--font-body-serif\)$/, "") : fontFamily;
  const descriptor = fontSize + " " + family;
  const faces = await document.fonts.load(descriptor, specimen);
  return (!custom || faces.length > 0) && document.fonts.check(descriptor, specimen);
}

export function FontComparison({ current, trial, prefs, isDark, scope, onApply }: Props) {
  const currentText = useRef<HTMLParagraphElement>(null);
  const trialText = useRef<HTMLParagraphElement>(null);
  const submitted = useRef(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const paper = resolveReadingPaperPalette({
    isDark,
    dayPaper: prefs.dayPaper,
    nightPaper: prefs.nightPaper,
    extraDim: isDark ? prefs.extraDim : 0,
  });
  const vertical = prefs.writingDirection === "vertical-rl";
  const same =
    current?.key === trial.key ||
    ((current?.cssFamily ?? defaultFamily) === trial.cssFamily &&
      (current?.opticalScale ?? 1) === trial.opticalScale);

  useEffect(() => {
    if (!currentText.current || !trialText.current) return;
    let active = true;
    void Promise.all([
      fontReady(currentText.current, current),
      fontReady(trialText.current, trial),
    ]).then(
      ([currentReady, trialReady]) => {
        if (active) setStatus(currentReady && trialReady ? "ready" : "error");
      },
      () => {
        if (active) setStatus("error");
      },
    );
    return () => {
      active = false;
    };
  }, [current, trial, prefs.fontSizePx]);

  return (
    <div className="grid w-full min-w-0 gap-2 border-y border-[var(--border-hair)] py-2">
      <span className="ps-ui-label empty:hidden" role="status">
        {status === "loading"
          ? "正在载入字体"
          : status === "error"
            ? "字体载入失败，请重新选择"
            : same
              ? "请试用其他字体"
              : null}
      </span>
      <div
        className={status === "error" ? "hidden" : "grid gap-3"}
        style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 15rem), 1fr))" }}
      >
        {[
          { label: "当前字体", font: current, ref: currentText },
          { label: "试用字体", font: trial, ref: trialText },
        ].map(({ label, font, ref }) => (
          <div key={label} className="grid min-w-0 grid-rows-[auto_1fr] gap-1">
            <span className="ps-ui-label truncate">
              {label} · {font?.label ?? "默认衬线字体"}
            </span>
            <p
              ref={ref}
              className="m-0 max-h-[32dvh] w-full min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap rounded-[5px] p-3"
              style={{
                backgroundColor: paper.sheet,
                color: paper.ink1,
                fontFamily: font?.cssFamily ?? defaultFamily,
                fontSize: opticalFontSize(prefs.fontSizePx, font),
                lineHeight: prefs.lineHeight,
                writingMode: vertical ? "vertical-rl" : "horizontal-tb",
                height: vertical ? prefs.fontSizePx * 15 : undefined,
                overflowWrap: "anywhere",
              }}
            >
              <span className={status === "ready" ? undefined : "invisible"}>{specimen}</span>
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="ps-ui-label">{scope}</span>
        <button
          type="button"
          className="reader-action min-h-[44px] min-w-[44px]"
          disabled={same || status !== "ready"}
          onClick={() => {
            if (same || status !== "ready" || submitted.current) return;
            submitted.current = true;
            onApply(trial);
          }}
        >
          使用这款字体
        </button>
      </div>
    </div>
  );
}
