import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentProps,
} from "react";
import { Icon, TopProgressThread } from "@/components/primitives";
import {
  getReadingSurfaceCssVars,
  opticalFontSize,
  resolveReadingPaperPalette,
  resolveShellSurfaceHex,
} from "@/lib/v3-tokens";
import { getClientPort, useBackHandler } from "@/ports/client-port";
import type { LibraryWorkContent, ReaderTypographyPrefs } from "@/ports/types";
import { ExcerptCardModal } from "@/reader/ExcerptAndLightbox";
import {
  ReaderFontFaces,
  ReaderTypographyDrawer,
  readingFonts,
  type TypographyPage,
} from "@/reader/ReaderTypographyDrawer";
import { readerKeyBlocked, useReaderInputs } from "@/reader/ReaderNavigation";
import { useReaderSelectionMenu } from "@/reader/ReaderSelection";
import "@/reader/reader.css";
import { control, Feedback } from "../coreading/CommunityControls";
import type { PowlshawSpaceViewProps } from "./PowlshawSpaceView";
import {
  BookTitleBlock,
  ChapterEnd,
  LibraryReaderDrawers,
  neighbours,
  type FollowLink,
  type LibraryPanel,
} from "./LibraryReaderDrawers";
import { RichEditorialHtml, EditorialMediaOverlay, type EditorialMedia } from "./RichEditorialHtml";
import { chapterOf, readPlace, savePlace, type WorkTarget } from "./libraryHistory";
import {
  excludedExcerptContent,
  useLibraryPages,
  usePassage,
  visibleExcerpt,
} from "./useLibraryPages";

type Props = {
  view: PowlshawSpaceViewProps;
  target: WorkTarget;
  onRead: (target: WorkTarget) => void;
  onOpened: (slug: string) => void;
  onFollow: FollowLink;
  onClose: () => void;
};
type TypographyReader = ComponentProps<typeof ReaderTypographyDrawer>["reader"];
type TocOrigin = {
  workSlug: string;
  chapter: string;
  title: string;
  ratio: number;
};
type TocAction = { kind: "jump" | "return"; origin: TocOrigin };
type RequestPlace = {
  chapter?: string | undefined;
  ratio: number;
  restore?: boolean;
  fallback?: boolean;
  focusFrame?: HTMLDivElement | null;
  toc?: TocAction | undefined;
};

// Check the live range before dismissing the selection. A range can cross a
// concealed span even when both endpoints are in ordinary text.
function canQuotePassage(frame: HTMLElement | null, text: string) {
  const prose = frame?.querySelector(".ps-editorial-html");
  const selection = window.getSelection();
  if (!prose || selection?.rangeCount !== 1 || selection.toString().trim() !== text) return false;
  const range = selection.getRangeAt(0);
  if (!prose.contains(range.commonAncestorContainer)) return false;
  for (const hidden of prose.querySelectorAll(excludedExcerptContent)) {
    if (range.intersectsNode(hidden)) return false;
  }
  return true;
}

function useLibraryChapter({ target, view, onOpened }: Props) {
  const [request, load] = useState<RequestPlace>(() => {
    const place = readPlace(target.slug);
    return target.chapterSlug
      ? { chapter: target.chapterSlug, ratio: 0 }
      : { chapter: place.chapterSlug ?? undefined, ratio: place.scrollRatio, restore: true };
  });
  const [loaded, setLoaded] = useState<{
    work: LibraryWorkContent;
    ratio: number;
    toc: TocAction | undefined;
  } | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(true);
  const fetchWork = useEffectEvent(async (slug: string, chapter?: string) =>
    view.onLoadLibraryWork(slug, chapter),
  );
  const didOpen = useEffectEvent(() => {
    if (!loaded) onOpened(target.slug);
  });
  useEffect(() => {
    let ignore = false;
    async function run() {
      const { chapter, restore } = request;
      let retryDefault = false;
      try {
        const content = await fetchWork(target.slug, chapter);
        if (ignore) return;
        if (restore && chapter && !content) {
          retryDefault = true;
          return;
        }
        if (
          !content ||
          content.slug !== target.slug ||
          (request.toc && request.toc.origin.workSlug !== content.slug) ||
          content.allowBookshelf !== false ||
          (!content.sanitizedHtml?.trim() && !content.paragraphs?.length)
        )
          throw new Error();
        const mismatch = !!chapter && chapterOf(content) !== chapter;
        if (!restore && mismatch) throw new Error();
        if (request.fallback || mismatch) savePlace(content, 0);
        didOpen();
        // The keyed article is about to unmount. Keep focus on its persistent frame
        // only if the reader hasn't moved to another control while loading.
        const frame = request.focusFrame;
        if (frame?.contains(document.activeElement) && !frame.closest("[inert]")) {
          frame.focus({ preventScroll: true });
        }
        setLoaded({ work: content, ratio: mismatch ? 0 : request.ratio, toc: request.toc });
      } catch (error) {
        if (ignore) return;
        const code = error instanceof Error ? error.message : error;
        retryDefault = !!(restore && chapter && (code === "not_found" || code === "http_404"));
        if (request.toc?.kind === "return") setFailure("原章节暂时无法打开");
        else if (!retryDefault)
          setFailure(chapter ? "暂时无法打开这一章。" : "暂时无法打开这篇作品。");
      } finally {
        if (!ignore) {
          // Replace the request so a manual retry never replays the removed chapter.
          if (retryDefault) load({ ratio: 0, fallback: true });
          else setBusy(false);
        }
      }
    }
    void run();
    return () => {
      ignore = true;
    };
  }, [target.slug, request]);
  function navigate(next: RequestPlace) {
    setFailure("");
    setBusy(true);
    load(next);
  }
  return {
    work: loaded?.work ?? null,
    ratio: loaded?.ratio ?? 0,
    arrival: loaded?.toc,
    busy,
    failure,
    navigate,
    retry: () => navigate({ ...request }),
    clearError: () => setFailure(""),
  };
}

// Keep native changes ordered even when the next work replaces this dialog.
let volumeChange = Promise.resolve();
function useLibraryVolume(dialog: React.RefObject<HTMLDialogElement | null>, enabled: boolean) {
  const [foreground, setForeground] = useState(false);
  useLayoutEffect(() => {
    const reader = dialog.current;
    if (!enabled || !reader) return;
    let active = false;
    function intercept(next: boolean) {
      if (active === next) return;
      active = next;
      setForeground(next);
      volumeChange = volumeChange.then(() => getClientPort().setVolumeTurn(next)).catch(() => {});
    }
    // App lock, privacy curtain and global search are modal dialogs outside
    // the reader. A Salon drawer underneath the reader may still be open.
    function sync() {
      const focused = document.activeElement?.closest("dialog[open]");
      intercept(
        !!reader?.open &&
          !document.hidden &&
          document.hasFocus() &&
          (!focused || focused === reader),
      );
    }
    const release = () => intercept(false);
    sync();
    document.addEventListener("focusin", sync);
    document.addEventListener("toggle", sync, true);
    document.addEventListener("visibilitychange", sync);
    reader.addEventListener("close", release);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", release);
    window.addEventListener("pagehide", release);
    window.addEventListener("pageshow", sync);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("toggle", sync, true);
      document.removeEventListener("visibilitychange", sync);
      reader.removeEventListener("close", release);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", release);
      window.removeEventListener("pagehide", release);
      window.removeEventListener("pageshow", sync);
      release();
    };
  }, [dialog, enabled]);
  return enabled && foreground;
}

export function LibraryWorkReader(props: Props) {
  return <LibraryReaderSession key={props.target.slug} {...props} />;
}

function LibraryReaderSession(props: Props) {
  const { target, view, onClose, onRead, onFollow } = props;
  const {
    work,
    ratio: initial,
    arrival,
    busy,
    failure,
    navigate,
    retry,
    clearError,
  } = useLibraryChapter(props);
  const dialog = useRef<HTMLDialogElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  // Paper belongs to this open Library reader. Never rewrite the user's saved reader paper.
  const [localPrefs, setLocalPrefs] = useState<ReaderTypographyPrefs>(() => ({
    ...view.readerPrefs,
    dayPaper: "default",
  }));
  const [localDark, setLocalDark] = useState(view.isDark);
  const prefs = view.onUpdateReaderPrefs
    ? {
        ...view.readerPrefs,
        dayPaper: localPrefs.dayPaper,
        nightPaper: localPrefs.nightPaper,
        extraDim: localPrefs.extraDim,
      }
    : localPrefs;
  const dark = view.onToggleDark ? view.isDark : localDark;
  const [panel, setPanel] = useState<LibraryPanel | null>(null);
  const [origin, setOrigin] = useState<TocOrigin | null>(null);
  const [typePage, setTypePage] = useState<TypographyPage>("main");
  const [media, setMedia] = useState<EditorialMedia | null>(null);
  const [excerpt, setExcerpt] = useState<{ quote: string; work: LibraryWorkContent } | null>(null);
  const [notice, notify] = useState("");
  const [hud, setHud] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const blocked = !!(panel || media || excerpt);
  const fonts = useMemo(() => readingFonts(view.customFonts), [view.customFonts]);
  const font = fonts.find((item) => item.key === prefs.fontKey) ?? fonts[0]!;
  const proseFamily = prefs.usePublisherStyles ? "var(--font-body-serif)" : font.cssFamily;
  const palette = resolveReadingPaperPalette({
    isDark: dark,
    dayPaper: prefs.dayPaper,
    nightPaper: prefs.nightPaper,
    extraDim: dark ? prefs.extraDim : 0,
  });
  const vars = {
    ...getReadingSurfaceCssVars(palette),
    "--ps-reader-font": proseFamily,
    "--leaf-size":
      opticalFontSize(prefs.fontSizePx, prefs.usePublisherStyles ? 1 : font.opticalScale) + "px",
    "--leaf-leading": prefs.lineHeight,
    "--leaf-margin": { compact: 16, standard: 26, wide: 40 }[prefs.marginPreset] + "px",
    colorScheme: dark ? "dark" : "light",
  } as CSSProperties;
  const pages = useLibraryPages(work, initial, prefs, proseFamily, () => {
    if (!arrival || !work || arrival.origin.workSlug !== work.slug) return;
    if (arrival.kind === "jump") setOrigin((saved) => saved ?? arrival.origin);
    else if (chapterOf(work) === arrival.origin.chapter)
      setOrigin((saved) => (saved === arrival.origin ? null : saved));
  });
  const { frame, article, layout, ratio } = pages;
  const { passage, dismiss } = usePassage(frame, blocked || !work);
  const { prev, next } = work ? neighbours(work) : { prev: null, next: null };
  const authors = work?.penNames?.filter(Boolean).join("、") || work?.penName || "";
  const current = work?.currentChapter?.title || work?.toc.find((item) => item.isCurrent)?.title;
  const title = current || work?.title || target.title;
  const count = work ? work.sidenotes.length + work.backlinks.length + work.comments.length : 0;
  const multi = (work?.toc.length ?? 0) > 1;

  function update(patch: Partial<ReaderTypographyPrefs>) {
    setLocalPrefs((old) => ({ ...old, ...patch }));
    const shared = { ...patch };
    delete shared.dayPaper;
    delete shared.nightPaper;
    delete shared.extraDim;
    if (Object.keys(shared).length) view.onUpdateReaderPrefs?.(shared);
  }
  const controls = {
    book: { title: work?.title ?? target.title, author: authors },
    prefs,
    isDark: dark,
    onUpdatePrefs: update,
    onToggleDark: view.onToggleDark ?? (() => setLocalDark(!dark)),
    ...(view.onImportCustomFont ? { onImportCustomFont: view.onImportCustomFont } : {}),
    ...(view.onRemoveCustomFont ? { onRemoveCustomFont: view.onRemoveCustomFont } : {}),
    onNotify: (message: string) => notify(message),
  } satisfies Pick<
    TypographyReader,
    | "prefs"
    | "isDark"
    | "onUpdatePrefs"
    | "onToggleDark"
    | "onImportCustomFont"
    | "onRemoveCustomFont"
    | "onNotify"
  > & { book: Pick<TypographyReader["book"], "title" | "author"> };

  const syncChrome = useEffectEvent((hex: string, icons: boolean, hide: boolean) =>
    view.onChromeSync?.(hex, icons, hide),
  );
  const restoreChrome = useEffectEvent(() => {
    let shell = resolveShellSurfaceHex(view.interfacePaper ?? "washi", view.isDark);
    const validHex = /^#[0-9a-f]{6}$/i;
    if (!view.interfacePaper || !validHex.test(shell)) {
      const page = getComputedStyle(document.documentElement).getPropertyValue("--bg-page").trim();
      if (validHex.test(page)) shell = page;
    }
    if (validHex.test(shell)) syncChrome(shell, !view.isDark, false);
  });
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    const changed = () => setFullscreen(document.fullscreenElement === surface.current);
    document.addEventListener("fullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      el.close();
      restoreChrome();
    };
  }, []);
  useLayoutEffect(() => {
    // Apply the paper after a simultaneous shell theme update has settled.
    const frameId = requestAnimationFrame(() => {
      if (dialog.current?.open) syncChrome(palette.sheet, !dark, prefs.immersiveHideStatusBar);
    });
    // Escape, Android back and work replacement all disconnect this layout effect.
    return () => cancelAnimationFrame(frameId);
  }, [palette.sheet, dark, prefs.immersiveHideStatusBar, view.interfacePaper]);
  useReaderSelectionMenu(dialog, view.onSelectionMenuSuppressed, blocked || !work);
  const dock = useRef<HTMLDivElement>(null);
  const bottomDock = passage?.dock === "bottom" && !blocked;
  useLayoutEffect(() => {
    const el = dock.current;
    const visual = window.visualViewport;
    if (!bottomDock || !el || !visual) return;
    const measure = () => {
      const occlusion = Math.max(0, window.innerHeight - visual.height - visual.offsetTop);
      el.style.setProperty("--ps-viewport-occlusion", `${occlusion}px`);
    };
    measure();
    visual.addEventListener("resize", measure);
    visual.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    return () => {
      visual.removeEventListener("resize", measure);
      visual.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [bottomDock]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => notify(""), 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function openPanel(value: LibraryPanel | null) {
    dismiss();
    setTypePage("main");
    setPanel(value);
  }
  function chapter(slug: string, direction?: -1 | 1, toc?: TocAction) {
    if (!work || busy) return;
    openPanel(null);
    const ratio = toc?.kind === "return" ? toc.origin.ratio : direction === -1 ? 1 : 0;
    const prose = frame.current;
    if (chapterOf(work) === slug) {
      if (!pages.seek(ratio)) {
        if (toc?.kind === "return") notify("原章节暂时无法打开");
        return;
      }
      clearError();
      if (toc) setOrigin(toc.kind === "jump" ? toc.origin : null);
    } else {
      navigate({
        chapter: slug,
        ratio,
        toc,
        focusFrame: prose?.contains(document.activeElement) ? prose : null,
      });
    }
    setHud(false);
  }
  function selectFromToc(slug: string) {
    if (!work || busy) return;
    const from = chapterOf(work);
    if (origin || !from) return chapter(slug);
    const ratio = pages.getRatio();
    if (from === slug && ratio === 0) return openPanel(null);
    chapter(slug, undefined, {
      kind: "jump",
      origin: {
        workSlug: work.slug,
        chapter: from,
        title: work.toc.find((item) => item.slug === from)?.title || title,
        ratio,
      },
    });
  }
  function turn(delta: -1 | 1) {
    if (!work || busy || blocked || failure || passage) return false;
    const modal = document.activeElement?.closest('dialog[open], [aria-modal="true"]');
    if (modal && modal !== dialog.current) return false;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && frame.current?.contains(selection.anchorNode))
      return false;
    if (pages.step(delta)) return false;
    const slug = delta > 0 ? next : prev;
    if (!slug) {
      setHud(true);
      return false;
    }
    chapter(slug, delta);
    return true;
  }
  function back() {
    if (media) setMedia(null);
    else if (excerpt) setExcerpt(null);
    else if (panel === "type" && typePage !== "main") setTypePage("main");
    else if (panel) openPanel(null);
    else if (dismiss()) return;
    else if (hud && work) setHud(false);
    else onClose();
  }
  useBackHandler(true, back);
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" && !["+", "=", "-"].includes(event.key)) return;
    if (readerKeyBlocked(event, dialog)) return;
    if (event.key === "Escape") {
      if (media) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      back();
      return;
    }
    if (blocked || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    update({
      fontSizePx: Math.min(28, Math.max(13, prefs.fontSizePx + (event.key === "-" ? -1 : 1))),
    });
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => handleKey(event);
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  const volume = useLibraryVolume(
    dialog,
    !!work && prefs.volumeKeyTurn && !blocked && !busy && !failure && !passage,
  );
  const inputs = useReaderInputs({
    ownerDialog: dialog,
    rtl: layout.vertical,
    blocked: blocked || busy,
    swipe: layout.paged,
    volume,
    oneHand: prefs.oneHandNextOnly,
    turn,
    back,
    toggle: () => setHud((value) => !value),
    search: () => openPanel(multi || origin ? "toc" : "related"),
    bookmark: () => openPanel("related"),
    dismissSelection: dismiss,
  });
  function generate() {
    if (!work || busy || failure) {
      notify("正文暂时无法制作书摘图");
      return;
    }
    if (passage && !canQuotePassage(frame.current, passage.text)) {
      dismiss();
      notify("请重新选择可见的正文");
      return;
    }
    const text = passage?.text ?? visibleExcerpt(frame.current);
    openPanel(null);
    if (text) setExcerpt({ quote: text, work });
    else notify("请先选中一段正文");
  }
  async function copyOrLookup(text: string, lookup: boolean) {
    dismiss();
    try {
      if (lookup) {
        if (!(await view.onOpenSystemLookup?.(text))) notify("暂时无法查词");
      } else {
        await navigator.clipboard.writeText(text);
        notify("已复制");
      }
    } catch {
      notify(lookup ? "暂时无法查词" : "复制失败，请重试");
    }
  }
  async function toggleFullscreen() {
    openPanel(null);
    try {
      if (fullscreen) await document.exitFullscreen();
      else await surface.current!.requestFullscreen();
      setHud(false);
    } catch {
      notify("当前设备不支持全屏");
    }
  }
  const pct = Math.round(ratio * 100);
  const scrubValue = Math.round(ratio * 1000);
  const shown = (hud || !work) && !passage && !blocked;
  const actions = [
    { key: "toc", label: "目录", icon: "list" },
    { key: "type", label: "排版", icon: "type" },
    { key: "related", label: "边注与关联", icon: "message-circle" },
    { key: "excerpt", label: "书摘图", icon: "image" },
  ] as const;
  return (
    <dialog
      ref={dialog}
      data-ps-library-reader="true"
      aria-label={target.title}
      data-reading-surface="true"
      className="ps-library-dialog ps-reader-root"
      style={vars}
      onCancel={(event) => {
        event.preventDefault();
        back();
      }}
    >
      <div
        className="ps-library-surface motion-safe:animate-[ps-panel-enter_180ms_ease-out]"
        ref={surface}
      >
        {!!view.customFonts?.length && <ReaderFontFaces fonts={view.customFonts} />}
        <div className="ps-work-loading">
          <TopProgressThread active={busy} />
        </div>
        {work && (
          <>
            <div
              {...inputs}
              className="ps-work-canvas"
              inert={blocked}
              data-mode={layout.vertical ? "vertical" : layout.paged ? "paged" : "scroll"}
              data-spread={(layout.paged && prefs.twoColumnDesktop) || undefined}
              data-motion={prefs.pageTurnMode}
              style={{ "--leaf-gap": pages.gap + "px" } as CSSProperties}
            >
              <div
                className="ps-work-frame pointer-coarse:bottom-[calc(var(--ps-safe-bottom)+64px)]!"
                ref={frame}
                onScroll={pages.onScroll}
                onWheel={(event) => pages.onWheel(event, turn)}
                tabIndex={0}
                aria-label="作品正文"
              >
                <article key={chapterOf(work)} ref={article} className="ps-work-leaf">
                  <BookTitleBlock work={work} authors={authors} />
                  <RichEditorialHtml
                    html={work.sanitizedHtml}
                    paragraphs={work.paragraphs}
                    sidenotes={work.sidenotes}
                    onMedia={setMedia}
                    onRead={onRead}
                  />
                  <ChapterEnd work={work} onChapter={chapter} onRead={onRead} />
                </article>
              </div>
            </div>
            {!shown && !blocked && prefs.showHeaderFooterMeta && (
              <div className="ps-leaf-meta ps-ui-label" aria-hidden="true">
                <span className="truncate">{title}</span>
                <span className="ps-tabular">
                  {layout.paged
                    ? Math.round(ratio * (pages.pages - 1)) + 1 + " / " + pages.pages
                    : pct + "%"}
                </span>
              </div>
            )}
          </>
        )}
        <div
          className="ps-work-hud [&_button]:rounded-[var(--ps-radius-control)]!"
          data-visible={shown}
          inert={!shown}
        >
          <header className="ps-work-top gap-2">
            <button type="button" className={control} onClick={onClose} aria-label="返回">
              <Icon name="arrow-left" size={19} />
            </button>
            <span className="ps-ui-label min-w-0 flex-1 truncate text-center">{title}</span>
            {work && (
              <button
                type="button"
                className={control}
                aria-label="更多"
                onClick={() => openPanel("more")}
              >
                <Icon name="more-horizontal" size={19} />
              </button>
            )}
          </header>
          {work && (
            <footer className="ps-work-bottom max-w-none! rounded-none! shadow-none!">
              <div className="mx-auto flex min-h-11 max-w-[760px] items-center gap-2">
                {multi && (
                  <button
                    className={control}
                    type="button"
                    onClick={() => prev && chapter(prev)}
                    disabled={!prev || busy}
                  >
                    上一章
                  </button>
                )}
                <input
                  type="range"
                  className="ps-range min-w-[44px] flex-1"
                  aria-label="阅读进度"
                  style={{ "--range-pct": scrubValue / 10 + "%" } as CSSProperties}
                  min={0}
                  max={1000}
                  value={scrubValue}
                  aria-valuetext={pct + "%"}
                  onChange={(e) => pages.seek(e.currentTarget.valueAsNumber / 1000)}
                />
                <span className="ps-ui-label ps-tabular w-[5ch] shrink-0 text-right">{pct}%</span>
                {multi && (
                  <button
                    className={control}
                    type="button"
                    onClick={() => next && chapter(next)}
                    disabled={!next || busy}
                  >
                    下一章
                  </button>
                )}
              </div>
              <div className="mx-auto flex max-w-[760px]">
                {actions.map((action) =>
                  action.key === "toc" && !work.toc.length && !origin ? null : (
                    <button
                      type="button"
                      key={action.key}
                      className="ps-ui-label ps-pressable flex-1"
                      onClick={() =>
                        action.key === "excerpt" ? generate() : openPanel(action.key)
                      }
                    >
                      <span className="relative">
                        <Icon name={action.icon} size={18} />
                        {action.key === "related" && count > 0 && (
                          <span className="ps-work-count translate-x-full">
                            {count > 99 ? "99+" : count}
                          </span>
                        )}
                      </span>
                      {action.label}
                    </button>
                  ),
                )}
              </div>
            </footer>
          )}
        </div>
        {!work && busy && (
          <div className="ps-work-message rounded-[2px]!">
            <Feedback>正在打开作品…</Feedback>
          </div>
        )}
        {failure && (
          <div className="ps-work-message rounded-[2px]!">
            <Feedback error={failure} />
            <button type="button" className="ps-action-btn" onClick={retry}>
              重试
            </button>
            {work && (
              <button type="button" className={control} onClick={clearError}>
                继续阅读
              </button>
            )}
          </div>
        )}
        {passage && !blocked && (
          <div
            ref={dock}
            role="group"
            aria-label="选中文字操作"
            data-dock={passage.dock}
            className="ps-passage ps-ui-label touch-manipulation data-[dock=bottom]:inset-x-3 data-[dock=bottom]:w-auto! data-[dock=bottom]:transform-none!"
            style={
              passage.dock === "float"
                ? {
                    top: passage.y,
                    left: "clamp(min(140px, 50%), " + passage.x + "px, max(50%, 100% - 140px))",
                  }
                : {
                    bottom:
                      "calc(max(var(--ps-safe-bottom, 0px), var(--ps-ime-bottom, 0px), var(--ps-viewport-occlusion, 0px)) + 12px)",
                  }
            }
            onMouseDown={(event) => event.preventDefault()}
          >
            <button type="button" onClick={() => void copyOrLookup(passage.text, false)}>
              复制
            </button>
            <button type="button" onClick={generate}>
              生成书摘图
            </button>
            {view.onOpenSystemLookup && (
              <button type="button" onClick={() => void copyOrLookup(passage.text, true)}>
                查词
              </button>
            )}
          </div>
        )}
        {/* The shared drawer only reads title and author from its book preview. */}
        {work && panel === "type" && (
          <ReaderTypographyDrawer
            reader={controls as TypographyReader}
            page={typePage}
            setPage={setTypePage}
            fonts={fonts}
            activeFont={font}
            direction={null}
            setDirection={() => {}}
            close={() => openPanel(null)}
          />
        )}
        {work && panel && panel !== "type" && (
          <LibraryReaderDrawers
            panel={panel}
            work={work}
            onClose={() => openPanel(null)}
            onChapter={selectFromToc}
            returnPoint={
              origin && {
                title: origin.title,
                ratio: origin.ratio,
                busy,
                onReturn: () => chapter(origin.chapter, undefined, { kind: "return", origin }),
                onDiscard: () => {
                  setOrigin(null);
                  clearError();
                },
              }
            }
            onFollow={onFollow}
            onExcerpt={generate}
            immersive={prefs.immersiveHideStatusBar}
            toggleImmersive={() =>
              update({ immersiveHideStatusBar: !prefs.immersiveHideStatusBar })
            }
            fullscreen={fullscreen}
            toggleFullscreen={() => void toggleFullscreen()}
          />
        )}
        {media && <EditorialMediaOverlay media={media} onClose={() => setMedia(null)} />}
        {work && excerpt && (
          <ExcerptCardModal
            open
            onClose={() => setExcerpt(null)}
            quote={excerpt.quote}
            source={{
              // The library endpoint returns published works to the public audience.
              visibility: "public",
              available: !busy && !failure && work === excerpt.work && work.slug === target.slug,
              canShareNote: false,
            }}
            bookTitle={work.title}
            author={authors}
            {...(current ? { chapterTitle: current } : {})}
            {...(view.onSavePng ? { onSavePng: view.onSavePng } : {})}
            {...(view.onSharePng ? { onSharePng: view.onSharePng } : {})}
            {...(view.onCopyPng ? { onCopyPng: view.onCopyPng } : {})}
          />
        )}
        {notice && (
          <div className="ps-work-message ps-ui-label rounded-[2px]!" role="status">
            {notice}
          </div>
        )}
      </div>
    </dialog>
  );
}
