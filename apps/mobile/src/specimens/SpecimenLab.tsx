import { useEffect, useMemo, useRef, useState } from "react";
import { BunkoCover } from "@/components/BunkoCover";
import {
  buildReadingSurfaceVars,
  ChapterEndRitual,
  ChapterOpener,
  FootnoteSlip,
  JumpMemorySlip,
  PinnedBookMemo,
  SelectionDock,
  TxtEncodingPreviewSlip,
  TypographyDrawer,
} from "@/components/ReaderPrimitives";
import {
  AnthologyFrontispiece,
  ExLibrisColophonPreview,
  NonIdealStatesShowcase,
} from "@/components/RitualPlates";
import {
  BookshelfView,
  CommunityIndexView,
  CoReadingView,
  MobileShellFrame,
  ProfileView,
  type PrimaryTab,
} from "@/components/ShellChrome";
import { DayNightToggle, Fleuron, Icon, Stamp } from "@/components/primitives";
import {
  buildMonotonicComicSpreads,
  clusterChebyshevDots,
  computeOpticalFontSize,
  computeSharedSpreadHeight,
  DAY_READING_PAPERS,
  deriveEffectiveTheme,
  isPushDrawerEligible,
  isTwoColumnEligible,
  MOBILE_READING_FONTS,
  NIGHT_READING_PAPERS,
  solveExtraDimPalette,
  type DayReadingPaper,
  type ExtraDimLevel,
  type HighlightColor,
  type HighlightStyle,
  type InterfacePaper,
  type NightReadingPaper,
} from "@/lib/mobile-tokens";
import { SAMPLE_BOOKS, SAMPLE_COMIC_PAGES, SAMPLE_FRONTISPIECES } from "@/specimens/sample-data";

export type SpecimenBoardId =
  "A" | "B" | "C" | "D" | "E" | "F" | "G" | "A+" | "B+" | "C+" | "D+" | "E+" | "F+";

export type BlindTestMode = "none" | "quarter" | "grayscale" | "nologo";

const ENGINEERING_BOARDS: readonly { readonly id: SpecimenBoardId; readonly label: string }[] = [
  { id: "A", label: "A 书架与DK2" },
  { id: "B", label: "B 404色板" },
  { id: "C", label: "C 划词与排版盘" },
  { id: "D", label: "D 折屏左轨双栏" },
  { id: "E", label: "E 漫画/扉页/藏书票/月历" },
  { id: "F", label: "F 844×390矮横屏" },
  { id: "G", label: "G 竖排与尾花圆滴" },
];

const AESTHETIC_BOARDS: readonly { readonly id: SpecimenBoardId; readonly label: string }[] = [
  { id: "A+", label: "A+ 书架案头混排" },
  { id: "B+", label: "B+ 多文体章首至尾花" },
  { id: "C+", label: "C+ 划词坞与两级盘" },
  { id: "D+", label: "D+ 扉页⇄3:4藏书票" },
  { id: "E+", label: "E+ 四大刊页血缘" },
  { id: "F+", label: "F+ 六大非理想态" },
];

interface HighlightSnapshot {
  readonly active: boolean;
  readonly color: HighlightColor;
  readonly style: HighlightStyle;
}

export function SpecimenLab({
  initialBoard = "A+",
  interfacePaper,
  isDark,
  cleanMode = false,
  initialBlindMode = "none",
  initialLargeText = false,
  onChangeInterfacePaper,
  onToggleDark,
  onSwitchToShell,
}: Readonly<{
  initialBoard?: SpecimenBoardId;
  interfacePaper: InterfacePaper;
  isDark: boolean;
  cleanMode?: boolean;
  initialBlindMode?: BlindTestMode;
  initialLargeText?: boolean;
  onChangeInterfacePaper: (p: InterfacePaper) => void;
  onToggleDark: () => void;
  onSwitchToShell: () => void;
}>) {
  const [board, setBoard] = useState<SpecimenBoardId>(initialBoard);
  const [blindMode, setBlindMode] = useState<BlindTestMode>(initialBlindMode);
  const [largeText, setLargeText] = useState(initialLargeText);

  // Centralized reader theme state (zero stale snapshot drift, `V-13`)
  const [dayPaper, setDayPaper] = useState<DayReadingPaper>("warm");
  const [nightPaper, setNightPaper] = useState<NightReadingPaper>("obsidian");
  const [extraDim, setExtraDim] = useState<ExtraDimLevel>(0);
  const [readerPref, setReaderPref] = useState<"light" | "dark">(isDark ? "dark" : "light");
  const [baseFontSize, setBaseFontSize] = useState(18);
  const [spacingPreset, setSpacingPreset] = useState<"compact" | "normal" | "relaxed">("normal");
  const [fontKey, setFontKey] = useState("default");
  const [originalStyle, setOriginalStyle] = useState(false);
  const [pageMode, setPageMode] = useState<"cover" | "slide" | "scroll">("cover");
  const [writingMode, setWritingMode] = useState<"horizontal" | "vertical">("horizontal");
  const [twoColRequested, setTwoColRequested] = useState(true);

  // Real mark + undo snapshot state (`P1-5`)
  const [mark, setMark] = useState<HighlightSnapshot>({
    active: true,
    color: "red",
    style: "fill",
  });
  const [prevMark, setPrevMark] = useState<HighlightSnapshot>({
    active: false,
    color: "red",
    style: "fill",
  });
  const [dockOpen, setDockOpen] = useState(true);
  const [actionStatus, setActionStatus] = useState<string>("");
  const [footnoteOpen, setFootnoteOpen] = useState(true);
  const [jumpSlipOpen, setJumpSlipOpen] = useState(false);
  const [memoText, setMemoText] = useState("人物线索：钟楼守夜人与第三章车站老人为同一人。");

  // Board D real container geometry measurement (`P1-7`: R = W - 400 >= 18E + 2M)
  const boardDRef = useRef<HTMLDivElement>(null);
  const [boardDWidth, setBoardDWidth] = useState<number>(780);
  useEffect(() => {
    const el = boardDRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setBoardDWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [board]);

  // Apply root font-size scaling when `largeText` is toggled (`P2-3`)
  useEffect(() => {
    document.documentElement.style.fontSize = largeText ? "20px" : "16px";
    return () => {
      document.documentElement.style.fontSize = "16px";
    };
  }, [largeText]);

  // Comic spread controls
  const [singleCover, setSingleCover] = useState(true);
  const [shiftOffset, setShiftOffset] = useState(false);
  const [comicGutter, setComicGutter] = useState<0 | 2>(0);
  const spreads = useMemo(
    () => buildMonotonicComicSpreads(SAMPLE_COMIC_PAGES, { singleCover, shiftOffset }),
    [singleCover, shiftOffset],
  );

  const [demoTab, setDemoTab] = useState<PrimaryTab>("shelf");

  const activeFont =
    MOBILE_READING_FONTS.find((f) => f.key === fontKey) ?? MOBILE_READING_FONTS[0]!;
  const opticalFontSize = computeOpticalFontSize(baseFontSize, activeFont.opticalScale);

  const effectiveReaderDark =
    deriveEffectiveTheme({
      themePreference: readerPref,
      systemTheme: isDark ? "dark" : "light",
      extraDim,
    }) === "dark";

  const toggleReaderTheme = () => {
    if (effectiveReaderDark) {
      setExtraDim(0);
      setReaderPref("light");
    } else {
      setReaderPref("dark");
    }
  };

  const readingVars = buildReadingSurfaceVars({
    isDark: effectiveReaderDark,
    dayPaper,
    nightPaper,
    extraDim,
  });

  const applyHighlightColor = (nextColor: HighlightColor) => {
    setPrevMark(mark);
    setMark({ active: true, color: nextColor, style: mark.style });
  };

  const applyHighlightStyle = (nextStyle: HighlightStyle) => {
    setPrevMark(mark);
    setMark({ active: mark.active, color: mark.color, style: nextStyle });
  };

  const undoHighlight = () => {
    setMark(prevMark.active ? { ...prevMark, active: false } : { ...mark, active: false });
  };

  // Board G Chebyshev clustering demo (`max(|dx|, |dy|) < 44`)
  const sampleDotAnchors = useMemo(
    () => [
      { id: "p1", x: 180, y: 218, count: 2 },
      { id: "p2", x: 152, y: 224, count: 3 },
      { id: "p3", x: 64, y: 220, count: 1 },
    ],
    [],
  );
  const clusteredDots = useMemo(
    () => clusterChebyshevDots(sampleDotAnchors, 44),
    [sampleDotAnchors],
  );

  // Board D real layout decision from measured container width
  const boardDUsableW = Math.max(280, boardDWidth - 72);
  const pushDrawerEligible = isPushDrawerEligible(boardDUsableW, opticalFontSize, 20, 400);
  const boardDReadingW = pushDrawerEligible ? boardDUsableW - 400 : boardDUsableW;
  const twoColAllowedD = isTwoColumnEligible(boardDReadingW, opticalFontSize, 24, 36);

  const renderBoard = () => {
    switch (board) {
      case "A":
      case "A+":
        return (
          <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 sm:p-4">
            <div className="bg-[var(--bg-page)] sm:border sm:border-[var(--border-hair)]">
              <BookshelfView
                books={SAMPLE_BOOKS}
                largeText={largeText}
                showGhostImport={board === "A+"}
              />
            </div>
            {board === "A+" ? (
              <section className="mx-3 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4 sm:mx-0">
                <h2 className="ps-ui-micro mt-0 mb-3 text-[var(--ink-muted)]">
                  @container 三档 LOD 对照（LOD 0: 68px / LOD 1: 102px / LOD 2: 148px）
                </h2>
                <div className="flex flex-wrap items-end gap-5">
                  <div className="w-[68px]">
                    <BunkoCover book={SAMPLE_BOOKS[0]!} />
                    <div className="mt-1 ps-ui-micro text-[11px] text-[var(--ink-muted)]">
                      LOD 0
                    </div>
                  </div>
                  <div className="w-[102px]">
                    <BunkoCover book={SAMPLE_BOOKS[0]!} showSlotBelow />
                    <div className="ps-ui-micro text-[11px] text-[var(--ink-muted)]">LOD 1</div>
                  </div>
                  <div className="w-[148px]">
                    <BunkoCover book={SAMPLE_BOOKS[0]!} showSlotBelow />
                    <div className="ps-ui-micro text-[11px] text-[var(--ink-muted)]">LOD 2</div>
                  </div>
                  <div className="w-[102px]">
                    <BunkoCover book={SAMPLE_BOOKS[4]!} showSlotBelow />
                    <div className="ps-ui-micro text-[11px] text-[var(--ink-muted)]">抽印本</div>
                  </div>
                  <div className="w-[102px]">
                    <BunkoCover book={SAMPLE_BOOKS[7]!} showSlotBelow />
                    <div className="ps-ui-micro text-[11px] text-[var(--ink-muted)]">38:62贴画</div>
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        );

      case "B":
        return (
          <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-6 p-4">
            <section className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4">
              <h2 className="ps-display-title mt-0 mb-3 text-[18px] font-normal">
                404 组移动端色彩矩阵实景（10 阅读纸 + 15 极暗夜纸 + 40 微洗腰封）
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                {[...DAY_READING_PAPERS, ...NIGHT_READING_PAPERS].map((p, idx) => {
                  const isNight = idx >= 5;
                  return (
                    <div
                      key={`${isNight ? "n" : "d"}-${p.key}`}
                      className="border border-[var(--border-hair)] p-3"
                      style={{ backgroundColor: p.sheet, color: p.ink1 }}
                    >
                      <div className="flex items-center justify-between text-[12px]">
                        <span>
                          {isNight ? "夜" : "昼"} · {p.label}
                        </span>
                        <span style={{ color: p.ink3 }}>{p.sheet}</span>
                      </div>
                      <p className="mt-2 mb-2 text-[13.5px] leading-[1.65]">
                        <span
                          style={{
                            borderBottom: `1px solid ${p.redDisplay}`,
                            backgroundColor: `color-mix(in oklab, ${p.redDisplay} 10%, ${p.sheet})`,
                          }}
                        >
                          窑红底色
                        </span>{" "}
                        <span style={{ textDecoration: `underline 1.5px ${p.salonText}` }}>
                          青瓷直线
                        </span>{" "}
                        <span style={{ textDecoration: `underline wavy ${p.yellowMark}` }}>
                          藤黄波浪
                        </span>
                      </p>
                      <div
                        className="border-t pt-1.5 text-[11px]"
                        style={{ borderColor: p.borderControl, color: p.ink2 }}
                      >
                        共享点线：{p.redText}
                      </div>
                    </div>
                  );
                })}
              </div>

              <h3 className="ps-ui-micro mt-6 mb-2 text-[var(--ink-muted)]">
                15 套极暗夜读色板（5 夜纸 × 15% / 30% / 45%，与门禁 180 组算法位级一致）
              </h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-5">
                {([15, 30, 45] as const).flatMap((lvl) =>
                  NIGHT_READING_PAPERS.map((p) => {
                    const solved = solveExtraDimPalette(p.key as NightReadingPaper, lvl);
                    return (
                      <div
                        key={`${p.key}-${lvl}`}
                        className="border border-[var(--border-hair)] p-2.5"
                        style={{ backgroundColor: solved.sheet, color: solved.ink1 }}
                      >
                        <div className="flex justify-between text-[11px]">
                          <span>
                            {p.label} · {lvl}%
                          </span>
                          <span style={{ color: solved.ink3 }}>{solved.sheet}</span>
                        </div>
                        <div className="mt-1 text-[12px]" style={{ color: solved.ink2 }}>
                          次墨 {solved.ink2} / 弱墨 {solved.ink3}
                        </div>
                      </div>
                    );
                  }),
                )}
              </div>

              <h3 className="ps-ui-micro mt-6 mb-2 text-[var(--ink-muted)]">
                五阶微洗封面与 22% 同色微洗腰封（当前界面素纸 × 5 阶 paperIndex，40 组 0 违规）
              </h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {([0, 1, 2, 3, 4] as const).map((idx) => (
                  <div
                    key={idx}
                    data-paper-index={idx}
                    className="flex aspect-[2/3] flex-col justify-between border border-[var(--border-subtle-strong)]"
                    style={{ backgroundColor: "var(--cover-bg)" }}
                  >
                    <div className="p-2.5">
                      <div className="font-[family-name:var(--font-display-serif)] text-[14px] text-[var(--ink-primary)]">
                        纸阶 #{idx}
                      </div>
                      <div className="ps-ui-micro mt-1 text-[var(--ink-secondary)]">作者次墨</div>
                    </div>
                    <div className="ps-cover-obi flex items-center justify-between px-2.5 py-1.5">
                      <span className="ps-ui-micro text-[11px] text-[var(--ink-muted)]">
                        22% 腰封
                      </span>
                      <span style={{ color: "var(--accent-vermilion-ink)" }}>◆</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        );

      case "B+":
        return (
          <div className="mx-auto grid w-full max-w-[980px] grid-cols-1 gap-6 p-4 lg:grid-cols-2">
            <article
              data-reading-surface="true"
              style={readingVars}
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 pb-6 text-[var(--ink-primary)]"
            >
              <ChapterOpener
                ordinalLabel="CHAPTER 03"
                title="第三章 玻璃塔与清晨六点的回声"
                epigraph="“一切尚未命名的清晨，都在旧报摊的油墨气味里醒来。”"
                bookmarked
              />
              <div className="ps-prose-body space-y-3 text-[16px] leading-[1.82]">
                <p className="m-0 indent-[2em]">
                  他推开朝北的那扇木窗，街角报摊上的油墨味混着清晨的冷雾飘了进来。
                  <span className="ps-shared-envelope">
                    <span className="ps-mark-span" data-color="red" data-style="fill">
                      钟楼刚好敲过六下，远处港口的汽笛拉出一条很细的灰线。
                    </span>
                  </span>
                </p>
                <p className="m-0 indent-[2em]">
                  桌角压着那本折了右上角的书，页边只有一行淡淡的仿宋铅笔注，没有多余的记号。
                </p>
              </div>
              <ChapterEndRitual isCoReading bubbleCount={14} />
            </article>

            <article
              data-reading-surface="true"
              style={readingVars}
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-5 pb-6 text-[var(--ink-primary)]"
            >
              <ChapterOpener
                ordinalLabel="诗剧与注疏文体保真"
                title="渡口短歌（终章）"
                genre="poetry"
              />
              <div className="space-y-4 text-[15.5px] leading-[1.8]">
                <div className="pl-2 font-[family-name:var(--font-body-serif)]">
                  <div>潮水退过第三级石阶时</div>
                  <div>灯塔把影子折成两半</div>
                  <div className="mt-2">一半留在昨晚的渡轮甲板</div>
                  <div>一半夹进今天翻开的书页</div>
                </div>
                <div className="border-t border-[var(--border-hair)] pt-3 text-[14.5px]">
                  <div>
                    <strong className="font-medium text-[var(--ink-primary)]">守夜人</strong>
                    <span className="ml-2 font-[family-name:var(--font-marginalia)] text-[var(--ink-secondary)]">
                      （合上怀表，面向东侧灰白的雾）
                    </span>
                  </div>
                  <p className="mt-1 mb-0 pl-4">船要开了，把书签折好就行。</p>
                </div>
                <blockquote className="m-0 border-l-2 border-[var(--border-hair)] pl-3 font-[family-name:var(--font-marginalia)] text-[13.5px] text-[var(--ink-secondary)]">
                  〔校注〕此处沿用 2024 年手稿分行，严禁压平为首行缩进小说段。
                </blockquote>
              </div>
              <ChapterEndRitual isFinalChapter />
            </article>
          </div>
        );

      case "C":
      case "C+":
        return (
          <div className="mx-auto grid w-full max-w-[980px] grid-cols-1 gap-6 p-2 sm:p-4 lg:grid-cols-2">
            {/* Left: Anchored Live Prose + Real-Undo Selection Dock + Pure-Data Footnote + Jump Slip */}
            <div
              data-reading-surface="true"
              style={readingVars}
              className="relative flex flex-col justify-between overflow-hidden border border-[var(--border-hair)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
            >
              <div className="px-4 pt-3 pb-4 sm:px-5">
                <div
                  className="flex h-[44px] items-center justify-between text-[12px]"
                  style={{ color: "var(--ps-running-ink)" }}
                >
                  <span className="ps-ui-micro truncate">第三章 玻璃塔的回声</span>
                  <button
                    type="button"
                    onClick={() => setJumpSlipOpen((v) => !v)}
                    className="inline-flex h-[44px] items-center gap-1 border-0 bg-transparent ps-ui-micro text-[var(--accent-vermilion-ink)] cursor-pointer"
                  >
                    <span>返回原位置</span>
                    <Icon name="chevron-down" size={12} />
                  </button>
                </div>

                {jumpSlipOpen ? (
                  <div className="mt-1 mb-2 flex justify-end">
                    <JumpMemorySlip
                      entries={[
                        {
                          id: "j1",
                          chapterTitle: "第一章 港口与白昼",
                          excerpt: "他推开朝北的那扇木窗，街角报摊上的油墨味",
                          progressText: "14.2%",
                        },
                        {
                          id: "j2",
                          chapterTitle: "第二章 钟楼记事",
                          excerpt: "铜钟在六点零三分停止摆动，余震仍留在窗棂",
                          progressText: "28.9%",
                        },
                        {
                          id: "j3",
                          chapterTitle: "序言 编者说明",
                          excerpt: "本卷所有分章保留 2017 年初版标点格局",
                          progressText: "2.1%",
                        },
                      ]}
                      onJump={(e) => {
                        setActionStatus(`已回退至 ${e.chapterTitle}`);
                        setJumpSlipOpen(false);
                      }}
                      onClose={() => setJumpSlipOpen(false)}
                    />
                  </div>
                ) : null}

                <p
                  className="ps-prose-body mt-2 mb-3 indent-[2em]"
                  style={{
                    fontFamily: activeFont.cssFamily,
                    fontSize: `${opticalFontSize}px`,
                    lineHeight:
                      spacingPreset === "compact" ? 1.7 : spacingPreset === "relaxed" ? 1.9 : 1.8,
                  }}
                >
                  窗外的雾慢慢变薄，
                  {mark.active ? (
                    <span className="ps-shared-envelope">
                      <span
                        className="ps-mark-span"
                        data-color={mark.color}
                        data-style={mark.style}
                        data-selected="true"
                      >
                        他第一次看清远岸码头的防波堤其实是一条微微折弯的墨线
                      </span>
                    </span>
                  ) : (
                    <span>他第一次看清远岸码头的防波堤其实是一条微微折弯的墨线</span>
                  )}
                  <button
                    type="button"
                    onClick={() => setFootnoteOpen((v) => !v)}
                    aria-label="查看脚注 1"
                    className="mx-0.5 inline-flex h-[24px] min-w-[24px] items-center justify-center border-0 bg-transparent align-super font-[family-name:var(--font-mono)] text-[11px] text-[var(--accent-vermilion-ink)] cursor-pointer"
                  >
                    ①
                  </button>
                  ，像折角压过的一页宣纸。
                </p>
                {actionStatus ? (
                  <p role="status" className="ps-ui-micro m-0 text-[var(--ink-muted)]">
                    {actionStatus}
                  </p>
                ) : null}
              </div>

              {footnoteOpen ? (
                <FootnoteSlip
                  label="注 ①"
                  runs={[
                    { type: "text", text: "防波堤旧称“东石堤”，见于 " },
                    { type: "em", text: "1928 年海港测绘图" },
                    { type: "text", text: " 卷二附注（纯数据 runs 树渲染，零 HTML 跨界）。" },
                  ]}
                  onJumpToOrigin={() => setActionStatus("已跳转至卷二原注位置")}
                  onClose={() => setFootnoteOpen(false)}
                />
              ) : null}

              <div className="p-2.5">
                {dockOpen ? (
                  <SelectionDock
                    selectedCharCount={24}
                    activeColor={mark.color}
                    activeStyle={mark.style}
                    isHighlighted={mark.active}
                    narrowLabels={largeText}
                    onSelectStyle={applyHighlightStyle}
                    onSelectColor={applyHighlightColor}
                    onUndoHighlight={undoHighlight}
                    onAction={(act) => setActionStatus(`已触发动作：${act}`)}
                    onClose={() => setDockOpen(false)}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setDockOpen(true)}
                    className="min-h-[44px] w-full border border-[var(--border-control)] bg-transparent ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
                  >
                    重新唤起划词坞
                  </button>
                )}
              </div>
            </div>

            {/* Right: Anchored Prose Visible Through 12% Scrim + <=56dvh Zero-Scroll 2-Level Typography Drawer */}
            <div
              data-reading-surface="true"
              style={readingVars}
              className="flex flex-col justify-between overflow-hidden border border-[var(--border-hair)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
            >
              <div className="px-5 py-4" style={{ backgroundColor: "var(--ps-reader-bg-scrim)" }}>
                <p
                  className="ps-prose-body m-0 indent-[2em]"
                  style={{
                    fontFamily: activeFont.cssFamily,
                    fontSize: `${opticalFontSize}px`,
                    lineHeight:
                      spacingPreset === "compact" ? 1.7 : spacingPreset === "relaxed" ? 1.9 : 1.8,
                  }}
                >
                  上半屏实时锚定真实正文：调整字号、行距、阅读纸色、极暗夜读与二级滑入字体（当前：
                  {activeFont.label} {opticalFontSize.toFixed(1)}px）时，此处文字与行盒即时响应。
                </p>
              </div>
              <TypographyDrawer
                isDark={effectiveReaderDark}
                dayPaper={dayPaper}
                nightPaper={nightPaper}
                extraDim={extraDim}
                baseFontSize={baseFontSize}
                spacingPreset={spacingPreset}
                fontKey={fontKey}
                originalStyle={originalStyle}
                pageMode={pageMode}
                writingMode={writingMode}
                twoColumnAllowed={false}
                twoColumnEnabled={false}
                onToggleDark={toggleReaderTheme}
                onChangeDayPaper={setDayPaper}
                onChangeNightPaper={setNightPaper}
                onChangeExtraDim={setExtraDim}
                onChangeBaseFontSize={setBaseFontSize}
                onChangeSpacing={setSpacingPreset}
                onChangeFont={setFontKey}
                onToggleOriginalStyle={() => setOriginalStyle((v) => !v)}
                onChangePageMode={setPageMode}
                onChangeWritingMode={setWritingMode}
                onToggleTwoColumn={() => setTwoColRequested((v) => !v)}
              />
            </div>

            <div className="border border-[var(--border-hair)] bg-[var(--bg-sheet)]">
              <PinnedBookMemo
                stableIdentity="reading:cat-case-2026"
                value={memoText}
                onChange={setMemoText}
              />
              <div className="p-4">
                <div className="ps-ui-micro mb-2 text-[var(--ink-muted)]">
                  笔记列表（零外框 · 2px 对应色左竖丝）
                </div>
                <div className="pl-3" style={{ borderLeft: "2px solid var(--accent-vermilion)" }}>
                  <div className="font-[family-name:var(--font-marginalia)] text-[13.5px] text-[var(--ink-secondary)]">
                    “钟楼刚好敲过六下，远处港口的汽笛拉出一条很细的灰线。”
                  </div>
                  <p className="mt-1 mb-0 text-[14px] text-[var(--ink-primary)]">
                    与终章的雾气首尾呼应。
                  </p>
                </div>
              </div>
            </div>
            <TxtEncodingPreviewSlip />
          </div>
        );

      case "D":
        return (
          <div ref={boardDRef} className="mx-auto flex w-full max-w-[1080px] flex-col gap-6 p-4">
            <div className="relative overflow-hidden border border-[var(--border-hair)]">
              <MobileShellFrame
                activeTab={demoTab}
                onSelectTab={setDemoTab}
                isDark={isDark}
                onToggleDark={onToggleDark}
                forceRail
              >
                <div
                  className={
                    pushDrawerEligible ? "grid grid-cols-[1fr_400px]" : "relative flex flex-col"
                  }
                >
                  <div
                    data-reading-surface="true"
                    style={readingVars}
                    className="border-r border-[var(--border-hair)] bg-[var(--bg-sheet)] p-6 text-[var(--ink-primary)]"
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 ps-ui-micro text-[var(--ink-muted)]">
                      <span className="ps-tabular">
                        实测净宽 W={boardDUsableW}px · E={opticalFontSize.toFixed(1)}px ·{" "}
                        {pushDrawerEligible
                          ? "R ≥ 18E+2M（并排推挤抽屉）"
                          : "R < 18E+2M（轻遮罩浮叠抽屉）"}
                      </span>
                      <Stamp variant="solid">
                        {twoColAllowedD ? "双栏可用 (≥18字/栏)" : "单栏锁定"}
                      </Stamp>
                    </div>
                    <div
                      className={twoColAllowedD && twoColRequested ? "grid grid-cols-2 gap-9" : ""}
                    >
                      <p
                        className="ps-prose-body m-0 indent-[2em] leading-[1.85]"
                        style={{
                          fontFamily: activeFont.cssFamily,
                          fontSize: `${opticalFontSize}px`,
                        }}
                      >
                        左栏正文：清晨六点，港口薄雾尚未散尽。他沿着潮湿的石阶走下防波堤，手里握着那册刚装订好的抽印本。双栏排版下外边距保持清晰呼吸，单栏严格满足
                        18 个实测汉字宽度。
                      </p>
                      <p
                        className="ps-prose-body m-0 indent-[2em] leading-[1.85]"
                        style={{
                          fontFamily: activeFont.cssFamily,
                          fontSize: `${opticalFontSize}px`,
                        }}
                      >
                        右栏正文：当容器宽不足以在右侧 400px 抽屉弹出后仍维持 R ≥ 18E + 2M
                        时，抽屉自动转为右侧 340–360px 浮叠态，避免挤碎正文。
                      </p>
                    </div>
                  </div>

                  <div
                    className={
                      pushDrawerEligible
                        ? "bg-[var(--bg-sheet)]"
                        : "mt-4 ml-auto w-full max-w-[360px] border-t border-l border-[var(--border-control)] bg-[var(--bg-sheet)]"
                    }
                  >
                    <TypographyDrawer
                      isDark={effectiveReaderDark}
                      dayPaper={dayPaper}
                      nightPaper={nightPaper}
                      extraDim={extraDim}
                      baseFontSize={baseFontSize}
                      spacingPreset={spacingPreset}
                      fontKey={fontKey}
                      originalStyle={originalStyle}
                      pageMode={pageMode}
                      writingMode={writingMode}
                      twoColumnAllowed={twoColAllowedD}
                      twoColumnEnabled={twoColRequested}
                      onToggleDark={toggleReaderTheme}
                      onChangeDayPaper={setDayPaper}
                      onChangeNightPaper={setNightPaper}
                      onChangeExtraDim={setExtraDim}
                      onChangeBaseFontSize={setBaseFontSize}
                      onChangeSpacing={setSpacingPreset}
                      onChangeFont={setFontKey}
                      onToggleOriginalStyle={() => setOriginalStyle((v) => !v)}
                      onChangePageMode={setPageMode}
                      onChangeWritingMode={setWritingMode}
                      onToggleTwoColumn={() => setTwoColRequested((v) => !v)}
                    />
                  </div>
                </div>
              </MobileShellFrame>
            </div>
          </div>
        );

      case "D+":
        return (
          <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 p-4">
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <AnthologyFrontispiece data={SAMPLE_FRONTISPIECES[0]!} />
              <ExLibrisColophonPreview
                stableIdentity="event:powlshaw-10"
                title="第十届破晓杯入围作品合订卷"
                author="破晓编委会"
                finishedDate="2026.12.24"
                readingDays={12}
                totalDuration="6h 42m"
                sampleQuote="钟楼刚好敲过六下，远处港口的汽笛拉出一条很细的灰线。"
              />
            </div>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <AnthologyFrontispiece data={SAMPLE_FRONTISPIECES[1]!} />
              <AnthologyFrontispiece data={SAMPLE_FRONTISPIECES[2]!} />
            </div>
          </div>
        );

      case "E":
        return (
          <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 p-4">
            <section className="border border-[var(--border-hair)] bg-[#1c1a18] p-4 text-[#e4dfd6]">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="ps-ui-micro">
                  漫画单调半页槽游标 + 共享整数高 {comicGutter}px 中缝（宽图 20w&gt;23h
                  独占，偏移作用于封面之后）
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSingleCover((v) => !v)}
                    className="min-h-[44px] border border-[#7e786e] bg-transparent px-3 ps-ui-micro text-[#e4dfd6] cursor-pointer"
                  >
                    封面单页显示：{singleCover ? "开" : "关"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShiftOffset((v) => !v)}
                    className="min-h-[44px] border border-[#7e786e] bg-transparent px-3 ps-ui-micro text-[#e4dfd6] cursor-pointer"
                  >
                    调整双页位置：{shiftOffset ? "+1 槽" : "默认"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setComicGutter((g) => (g === 0 ? 2 : 0))}
                    className="min-h-[44px] border border-[#7e786e] bg-transparent px-3 ps-ui-micro text-[#e4dfd6] cursor-pointer"
                  >
                    显示细中缝：{comicGutter === 2 ? "开 (2px)" : "关 (0px)"}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {spreads.map((sp) => {
                  const p0 = sp.pages[0]!;
                  const p1 = sp.pages[1];
                  const h = computeSharedSpreadHeight(320, 200, comicGutter, p0.page, p1?.page);
                  return (
                    <div
                      key={sp.index}
                      className="flex flex-col items-center border border-[#3a3632] bg-[#151514] p-3"
                    >
                      <div
                        className="flex items-center justify-center"
                        style={{ gap: `${comicGutter}px`, height: `${h}px` }}
                      >
                        {sp.pages.map((placed) => {
                          const w = Math.round((placed.page.width / placed.page.height) * h);
                          return (
                            <div
                              key={placed.page.ordinal}
                              className="flex flex-col items-center justify-center bg-[#f4f2ec] text-[12px] text-[#1b1a18]"
                              style={{ width: `${w}px`, height: `${h}px` }}
                            >
                              <span>{placed.page.label}</span>
                              <span className="font-[family-name:var(--font-mono)] text-[10px] text-[#6a665e]">
                                {placed.side} · s={placed.slotStart}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      <span className="mt-2 font-[family-name:var(--font-mono)] text-[11px] text-[#978f83]">
                        Spread #{sp.index} · {sp.isSingle ? "独占" : `${sp.pages.length} 页槽`} · h=
                        {h}px
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <ExLibrisColophonPreview
                stableIdentity="sha256:le-clezio-proces-verbal"
                title="诉讼笔录"
                author="Jean-Marie G. Le Clézio"
                finishedDate="2026.12.24"
                readingDays={9}
                totalDuration="4h 18m"
                sampleQuote="人往往在最平静的午后决定离开一座居住了十年的城。"
              />
              <div className="border border-[var(--border-hair)] bg-[var(--bg-page)]">
                <ProfileView
                  interfacePaper={interfacePaper}
                  isDark={isDark}
                  onChangeInterfacePaper={onChangeInterfacePaper}
                />
              </div>
            </div>
          </div>
        );

      case "E+":
        return (
          <div className="mx-auto grid w-full max-w-[1160px] grid-cols-1 gap-6 p-4 lg:grid-cols-2">
            <div className="border border-[var(--border-hair)] bg-[var(--bg-page)]">
              <BookshelfView books={SAMPLE_BOOKS.slice(0, 6)} />
            </div>
            <div className="border border-[var(--border-hair)] bg-[var(--bg-page)]">
              <CoReadingView />
            </div>
            <div className="border border-[var(--border-hair)] bg-[var(--bg-page)]">
              <CommunityIndexView showFusionPreview />
            </div>
            <div className="border border-[var(--border-hair)] bg-[var(--bg-page)]">
              <ProfileView
                interfacePaper={interfacePaper}
                isDark={isDark}
                onChangeInterfacePaper={onChangeInterfacePaper}
              />
            </div>
          </div>
        );

      case "F":
        return (
          <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5 p-3">
            <div className="ps-ui-micro text-[var(--ink-muted)]">
              844×390 / 640×380 矮横屏适配：92px 两行划词坞 + 左右双栏合订扉页与藏书票预览
            </div>
            <div data-reading-surface="true" style={readingVars}>
              <SelectionDock
                selectedCharCount={18}
                activeColor={mark.color}
                activeStyle={mark.style}
                isHighlighted={mark.active}
                compactHeight
                narrowLabels={largeText}
                onSelectStyle={applyHighlightStyle}
                onSelectColor={applyHighlightColor}
                onUndoHighlight={undoHighlight}
                onAction={() => {}}
                onClose={() => {}}
              />
            </div>
            <AnthologyFrontispiece data={SAMPLE_FRONTISPIECES[0]!} compactLandscape />
            <ExLibrisColophonPreview
              stableIdentity="sha256:short-2char-title"
              title="雪国"
              author="川端康成"
              finishedDate="2026.12.24"
              readingDays={4}
              sampleQuote="穿过县界长长的隧道，便是雪国。夜空下一片白茫茫。"
              compactLandscape
            />
          </div>
        );

      case "F+":
        return (
          <div className="mx-auto w-full max-w-[1040px] p-4">
            <NonIdealStatesShowcase />
          </div>
        );

      case "G":
        return (
          <div className="mx-auto flex w-full max-w-[920px] flex-col gap-6 p-4">
            <section
              data-reading-surface="true"
              data-writing-mode="vertical-rl"
              style={readingVars}
              className="border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-6 text-[var(--ink-primary)]"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 ps-ui-micro text-[var(--ink-muted)]">
                <span>
                  中文右起竖排（vertical-rl）：双线左移 + 切比雪夫圆滴聚类（
                  {sampleDotAnchors.length} 锚点 → {clusteredDots.length} 簇零碰撞）
                </span>
                <Stamp variant="dashed" tone="vermilion">
                  vertical-rl
                </Stamp>
              </div>
              {/* Block container (NOT flex!) so vertical-rl columns flow cleanly right-to-left */}
              <div className="relative overflow-x-auto border-y border-[var(--border-hair)] py-5">
                <div
                  className="ml-auto block h-[270px] w-max pr-2"
                  style={{ writingMode: "vertical-rl" }}
                >
                  <h2 className="ps-display-title mt-0 mb-0 ml-7 text-[22px] leading-[1.4] font-medium">
                    第三章 玻璃塔的回声
                  </h2>
                  <p className="mt-0 mb-0 ml-5 text-[17px] leading-[1.95]">
                    清晨六点，他推开朝北的木窗。
                    <span className="ps-shared-envelope">
                      <span className="ps-mark-span" data-color="red" data-style="fill">
                        街角报摊的油墨气味混着海雾飘了进来，钟楼刚好敲过六下。
                      </span>
                    </span>
                  </p>
                  <p className="mt-0 mb-0 ml-5 text-[17px] leading-[1.95]">
                    远处港口的汽笛拉出一条很细的灰线，正像折角压过的一页宣纸。
                  </p>
                  <p className="mt-0 mb-0 ml-5 text-[17px] leading-[1.95]">
                    他在页边落下一行极淡的铅笔注，随即合卷步入晨雾。
                  </p>
                </div>

                {/* Chebyshev clustered margin dots (`max(|dx|, |dy|) < 44`, 44x44px hit targets) */}
                <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
                  {clusteredDots.map((cluster) => (
                    <button
                      key={cluster.ids.join("-")}
                      type="button"
                      aria-label={`聚类批注 ${cluster.label} 条（包含 ${cluster.ids.join("、")}）`}
                      className="inline-flex h-[44px] min-w-[44px] items-center justify-center gap-1.5 border-0 bg-transparent px-1 cursor-pointer"
                    >
                      <span
                        className="inline-flex h-[22px] min-w-[22px] items-center justify-center border border-[var(--accent-vermilion)] bg-[var(--surface-bubble-drop)] px-1 font-[family-name:var(--font-mono)] text-[11px] text-[var(--accent-vermilion-ink)]"
                        style={
                          cluster.ids.length > 1
                            ? {
                                boxShadow:
                                  "2px -2px 0 -1px var(--bg-sheet), 2px -2px 0 0 var(--accent-vermilion)",
                              }
                            : undefined
                        }
                      >
                        {cluster.label}
                      </span>
                      <span className="ps-ui-micro text-[11px] text-[var(--ink-muted)]">
                        {cluster.ids.length > 1 ? `合并 ${cluster.ids.length} 段` : "独立圆滴"}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-5 flex flex-col items-center gap-3">
                <Fleuron variant="cjk-rings" />
                <Fleuron variant="eclipse-phases" />
              </div>
            </section>
          </div>
        );
    }
  };

  const blindStyle =
    blindMode === "grayscale"
      ? { filter: "grayscale(1)" }
      : blindMode === "quarter"
        ? {
            transform: "scale(0.25)",
            transformOrigin: "top center",
          }
        : undefined;

  return (
    <div className="min-h-dvh bg-[var(--bg-page)] text-[var(--ink-primary)]">
      {!cleanMode ? (
        <header className="sticky top-0 z-40 border-b border-[var(--border-hair)] bg-[var(--bg-page)] px-3 py-2">
          <div className="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onSwitchToShell}
                className="inline-flex min-h-[36px] items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
              >
                <Icon name="library" size={14} />
                <span>实机壳体</span>
              </button>
              <span className="ps-ui-micro px-1 text-[var(--ink-muted)]">工程 A–G</span>
              {ENGINEERING_BOARDS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={board === b.id}
                  onClick={() => setBoard(b.id)}
                  className="min-h-[34px] border px-2 ps-ui-micro cursor-pointer"
                  style={{
                    borderColor: board === b.id ? "var(--ink-primary)" : "var(--border-hair)",
                    backgroundColor: board === b.id ? "var(--bg-sheet)" : "transparent",
                    color: board === b.id ? "var(--ink-primary)" : "var(--ink-muted)",
                  }}
                >
                  {b.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="ps-ui-micro px-1 text-[var(--ink-muted)]">审美 A+–F+</span>
              {AESTHETIC_BOARDS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={board === b.id}
                  onClick={() => setBoard(b.id)}
                  className="min-h-[34px] border px-2 ps-ui-micro cursor-pointer"
                  style={{
                    borderColor: board === b.id ? "var(--accent-vermilion)" : "var(--border-hair)",
                    backgroundColor: board === b.id ? "var(--bg-sheet)" : "transparent",
                    color: board === b.id ? "var(--accent-vermilion-ink)" : "var(--ink-muted)",
                  }}
                >
                  {b.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <select
                aria-label="界面素纸"
                value={interfacePaper}
                onChange={(e) => onChangeInterfacePaper(e.target.value as InterfacePaper)}
                className="min-h-[34px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 ps-ui-micro text-[var(--ink-primary)]"
              >
                <option value="washi">暖白 / 暖灰</option>
                <option value="porcelain">浅米 / 深灰</option>
                <option value="dawn">冷白 / 冷灰</option>
                <option value="gallery">纯白 / 纯黑 DK2</option>
              </select>
              <DayNightToggle
                isDark={isDark}
                onToggle={onToggleDark}
                className="h-[34px] w-[34px]"
              />
              <button
                type="button"
                aria-pressed={largeText}
                onClick={() => setLargeText((v) => !v)}
                className="min-h-[34px] border border-[var(--border-control)] bg-transparent px-2 ps-ui-micro text-[var(--ink-primary)] cursor-pointer"
              >
                {largeText ? "1.25× 大字" : "1.0× 标准"}
              </button>
              {(
                [
                  ["none", "常规"],
                  ["quarter", "1/4缩略"],
                  ["grayscale", "纯灰度"],
                  ["nologo", "隐Logo"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={blindMode === m}
                  onClick={() => setBlindMode(m)}
                  className="min-h-[34px] border px-2 ps-ui-micro cursor-pointer"
                  style={{
                    borderColor: blindMode === m ? "var(--ink-primary)" : "var(--border-hair)",
                    backgroundColor: blindMode === m ? "var(--bg-sheet)" : "transparent",
                    color: blindMode === m ? "var(--ink-primary)" : "var(--ink-muted)",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </header>
      ) : null}

      <div className={blindMode === "nologo" ? "ps-blind-nologo" : ""} style={blindStyle}>
        {blindMode === "nologo" ? (
          <style>{`.ps-blind-nologo [data-brand-mark="true"] { visibility: hidden; }`}</style>
        ) : null}
        {renderBoard()}
      </div>
    </div>
  );
}
