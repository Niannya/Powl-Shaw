"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
/**
 * Refactoring UI Constraint Brief (`04 §3.1`, `D74`, `D75`):
 * - Primary content: Manuscript title + Tiptap prose canvas (elevated `--bg-sheet` on active 4-paper `--bg-page`).
 * - Secondary content: Single sticky studio toolbar (`motif_tag`, bylines, structure, visibility) + collapsible right skin/typography/revisions inspector.
 * - Tertiary content: Autosave status, word count, offline banner, chapter draft notes.
 * - Single primary action: `<ArictiaButton tone="zone">` ("发布作品" / "发布修订更新"); secondary actions use `<PaperButton variant="secondary">` or hairline toggles.
 * - Tokens: `--bg-page`, `--bg-sheet`, `--bg-whisper`, `--ink-primary/secondary/muted`, `--border-hair`, `--border-control`, `--accent-vermilion-ink`.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type DragEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EditorContent, getHTMLFromFragment, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  EXPERIMENTAL_BLOCK_TYPES,
  WORK_MOTIF_TAG_MAX_LENGTH,
  WORK_VISIBILITIES,
  countNetWords,
  workTypographyConfigSchema,
  type CssSandboxWarningDto,
  type ExperimentalBlockType,
  type PublicWorkBgmDto,
  type PublicWorkSidenoteDto,
  type WorkLayout,
  type WorkTypographyConfigDto,
  type WorkVisibility,
} from "@powlshaw/contracts";
import { StudioPublicationFields, type PublicationSettings } from "./StudioPublicationFields";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";
import {
  ArictiaButton,
  DangerConfirmAction,
  DayNightToggle,
  HairlineInput,
  HairlineSelect,
  Icon,
  PaperButton,
  PaperDrawer,
  PaperSchemePopover,
  StatusNotice,
} from "@/components/primitives";
import type { StudioInitialData, StudioRevisionRecord } from "@/app/(editorial)/desk/_data";
import { importDocxAction, previewWorkskinCssAction } from "@/app/(editorial)/desk/editor/actions";
import {
  clearLocalStudioDraft,
  loadLocalStudioDraft,
  saveLocalStudioDraft,
  type LocalStudioDraftRecord,
} from "@/lib/ui/studio-idb";
import {
  DraftSaveQueue,
  draftDocument,
  canPublishChapters,
  newestStudioDraft,
  readDraftNotes,
  readChapterDraft,
  type StudioChapterRecord,
} from "./draft-document";
import { StudioSkinDrawer, type StudioDrawerTab } from "./StudioSkinDrawer";
import {
  ArchiveCardNode,
  ChatBlockNode,
  FoldBlockNode,
  ForeignLangMark,
  HeimuMark,
  ProseImageNode,
  SidenoteRefNode,
  TypoArtNode,
  convertMarkdownToStudioHtml,
} from "./tiptap-extensions";

const FONT_CSS_MAP: Readonly<Record<WorkTypographyConfigDto["bodyFont"], string>> = {
  genryumin: '"GenRyuMin", "Noto Serif SC", serif',
  source_han_serif: '"Noto Serif SC", "Source Han Serif SC", serif',
  lxgw_wenkai: '"Zhuque Fangsong", "STFangsong", "FangSong", serif',
  newsreader: '"Newsreader", Georgia, serif',
  jetbrains_mono: '"JetBrains Mono", ui-monospace, monospace',
};

const MEASURE_CSS_MAP: Readonly<Record<WorkTypographyConfigDto["measureWidth"], string>> = {
  narrow_32: "min(100%, 32em)",
  standard_40: "min(100%, clamp(32em, 40em, 720px))",
  wide_44: "min(100%, 44em)",
};

function subscribeOnlineStatus(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("offline", onStoreChange);
  window.addEventListener("online", onStoreChange);
  return () => {
    window.removeEventListener("offline", onStoreChange);
    window.removeEventListener("online", onStoreChange);
  };
}

function readOfflineSnapshot(): boolean {
  return typeof navigator !== "undefined" && !navigator.onLine;
}

type LocalPublicationDraft = LocalStudioDraftRecord & {
  readonly settings?: PublicationSettings;
  readonly baseVersion?: number;
};

function parseDraftContent(editor: Editor, rawDoc: string | null | undefined) {
  if (!rawDoc) return false;
  try {
    const doc = editor.schema.nodeFromJSON(JSON.parse(rawDoc));
    if (doc.type !== editor.schema.topNodeType) return false;
    doc.check();
    return doc;
  } catch {
    // Older drafts may use unsupported nodes. Preserve the current body.
    return false;
  }
}

function restoreDraftContent(editor: Editor, rawDoc: string | null | undefined) {
  const doc = parseDraftContent(editor, rawDoc);
  return !!doc && editor.commands.setContent(doc, { emitUpdate: false });
}

export interface WorkStudioEditorProps {
  initialData: StudioInitialData;
  /** Opened from pen-name management via `?byline=1`: reveal the byline controls. */
  initialBylineFocus?: boolean;
  /** Opened from a current event/contest page via `?event=<slug>`: pre-select that event. */
  initialEventSlug?: string | null;
}

export function WorkStudioEditor({
  initialData,
  initialBylineFocus = false,
  initialEventSlug = null,
}: Readonly<WorkStudioEditorProps>) {
  const catalog = useSiteCopy();
  const COPY = useExtraCopy("studio");
  const p2Copy = useExtraCopy("p2");

  const router = useRouter();
  const existing = initialData.existingWork;
  const editorCopy = catalog.desk.editor;
  const studioCopy = p2Copy.studio;
  const deskCopy = p2Copy.desk;

  const wholeDraft = existing?.drafts.find(
    (d) => d.chapterId === null && d.baseVersion === existing.version,
  );
  const [restored] = useState(() =>
    readChapterDraft(wholeDraft?.draftDocJson, existing?.chapters, existing?.contentHtml ?? ""),
  );
  const available = restored?.chapters ?? existing?.chapters ?? [];
  const initialDraft = existing
    ? newestStudioDraft(
        existing.drafts,
        existing.version,
        available.map((ch) => ch.id),
      )
    : undefined;
  const legacyActive = initialDraft?.chapterId ?? null;
  const firstChapterId =
    legacyActive ??
    restored?.activeChapterId ??
    (existing?.structureMode === "multi_chapter" ? (existing.chapters[0]?.id ?? null) : null);
  const opening = available.find((ch) => ch.id === firstChapterId);
  const [workId, setWorkId] = useState<string | null>(existing?.id ?? null);
  const [version, setVersion] = useState<number>(existing?.version ?? 1);
  const [slug, setSlug] = useState<string>(existing?.slug ?? "");
  const [slugLocked, setSlugLocked] = useState<boolean>(existing?.slugLocked ?? false);
  const [title, setTitle] = useState<string>(initialDraft?.draftTitle ?? existing?.title ?? "");
  const [subtitleHook, setSubtitleHook] = useState<string>(existing?.subtitleHook ?? "");
  const [motifTag, setMotifTag] = useState<string>(existing?.motifTag ?? "");
  const [structureMode, setStructureMode] = useState<"single" | "multi_chapter">(
    legacyActive
      ? "multi_chapter"
      : (restored?.structureMode ?? existing?.structureMode ?? "single"),
  );
  const [singleBody, setSingleBody] = useState(restored?.single ?? null);
  const [chapters, setChapters] = useState<StudioChapterRecord[]>(
    () => restored?.chapters ?? [...(existing?.chapters ?? [])],
  );
  const [activeChapterId, setActiveChapterId] = useState<string | null>(firstChapterId);
  const [layoutPreset, setLayoutPreset] = useState<WorkLayout>(
    existing?.layoutPreset ?? "classic_book",
  );
  const [typography, setTypography] = useState<WorkTypographyConfigDto>(
    () => existing?.typographyConfig ?? workTypographyConfigSchema.parse({}),
  );
  const [colorSchemePolicy, setColorSchemePolicy] = useState<
    "follow_site" | "light_only" | "custom_only"
  >(existing?.colorSchemePolicy ?? "follow_site");
  const [visibility, setVisibility] = useState<WorkVisibility>(
    existing?.visibility === "draft" ? "published" : (existing?.visibility ?? "published"),
  );
  const [allowRobotsIndex, setAllowRobotsIndex] = useState<boolean>(
    existing?.allowRobotsIndex ?? false,
  );
  const isOwner = existing?.isOwner ?? true;
  const fixedCredits = !isOwner;
  const [folioListed, setFolioListed] = useState(existing?.folioListed ?? true);
  const [folioStatus, setFolioStatus] = useState<"completed" | "serializing" | "wip">(
    existing?.folioStatus ?? "completed",
  );
  const [settings, setSettings] = useState<PublicationSettings>(() => {
    const names =
      existing?.authorSlugs.flatMap((slug) =>
        initialData.ownAuthors.filter((a) => a.slug === slug).map((a) => a.displayName),
      ) ?? [];
    const preselectedEvent =
      !existing && initialEventSlug
        ? initialData.events.find((ev) => ev.slug === initialEventSlug)
        : undefined;
    const preselectedTrack = preselectedEvent?.tracks[0]?.slug;
    return {
      names: names.length ? names : [initialData.ownAuthors[0]?.displayName ?? ""],
      submissions:
        preselectedEvent && preselectedTrack
          ? [{ eventSlug: preselectedEvent.slug, trackSlug: preselectedTrack }]
          : [],
      withdrawEventSlugs: [],
    };
  });
  const [changeNote, setChangeNote] = useState<string>("");
  const [isMilestone, setIsMilestone] = useState<boolean>(false);
  const [canSelfWithdraw, setCanSelfWithdraw] = useState<boolean>(
    existing?.canSelfWithdraw ?? false,
  );

  const [rawCustomCss, setRawCustomCss] = useState<string>(
    initialDraft?.draftRawCss ?? existing?.rawCustomCss ?? "",
  );
  const [compiledPreviewCss, setCompiledPreviewCss] = useState<string>("");
  const [cssWarnings, setCssWarnings] = useState<readonly CssSandboxWarningDto[]>([]);
  const [cssChecking, setCssChecking] = useState<boolean>(false);

  const [sidenotes, setSidenotes] = useState<readonly PublicWorkSidenoteDto[]>(
    (legacyActive
      ? readDraftNotes(initialDraft?.draftSidenotesJson)
      : restored?.active.sidenotes) ??
      (structureMode === "multi_chapter"
        ? opening?.sidenotes
        : (readDraftNotes(initialDraft?.draftSidenotesJson) ?? existing?.sidenotes)) ??
      [],
  );
  const [bgm, setBgm] = useState<PublicWorkBgmDto>(
    restored?.bgm ?? existing?.bgm ?? { title: "", artist: "", lyricQuote: "" },
  );

  const [viewMode, setViewMode] = useState<"zen" | "split">("zen");
  const [mobilePane, setMobilePane] = useState<"edit" | "preview">("edit");
  const [drawerOpenDesktop, setDrawerOpenDesktop] = useState<boolean>(true);
  const [drawerOpenMobile, setDrawerOpenMobile] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<StudioDrawerTab>("skins");
  const [metaExpanded, setMetaExpanded] = useState<boolean>(
    initialBylineFocus || Boolean(initialEventSlug) || !existing || existing.visibility === "draft",
  );
  const [formatBarCollapsed, setFormatBarCollapsed] = useState<boolean>(false);
  const [studioHeaderHeight, setStudioHeaderHeight] = useState<number>(58);
  const studioHeaderRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const header = studioHeaderRef.current;
    if (!header) return;
    const syncHeight = () => {
      const next = Math.ceil(header.getBoundingClientRect().height);
      if (next > 0) setStudioHeaderHeight(next);
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncHeight);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  // Entry from pen-name management lands directly on the byline controls even
  // when the metadata drawer is collapsed by default. The server page reads
  // `?byline=1` and seeds the open state, so no state is set from this effect.
  useEffect(() => {
    if (!initialBylineFocus) return;
    const timer = window.setTimeout(() => {
      document.getElementById("studio-byline")?.scrollIntoView({ block: "start" });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [initialBylineFocus]);

  const [slashMenuOpen, setSlashMenuOpen] = useState<boolean>(false);
  const [slashIndex, setSlashIndex] = useState<number>(0);
  const [draggingFile, setDraggingFile] = useState<boolean>(false);

  const [contentHtml, setContentHtml] = useState<string>(
    legacyActive
      ? (opening?.contentHtml ?? "")
      : restored
        ? restored.active.contentHtml
        : existing?.structureMode === "multi_chapter"
          ? (existing.chapters[0]?.contentHtml ?? existing.contentHtml ?? "")
          : (existing?.contentHtml ?? ""),
  );

  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "offline" | "conflict">(
    "idle",
  );
  const isOffline = useSyncExternalStore(subscribeOnlineStatus, readOfflineSnapshot, () => false);
  const [onlineRestoredNotice, setOnlineRestoredNotice] = useState<boolean>(false);
  const [pendingLocalDraft, setPendingLocalDraft] = useState<LocalStudioDraftRecord | null>(null);
  const [publishing, setPublishing] = useState<boolean>(false);
  const [uploadingAttachment, setUploadingAttachment] = useState<boolean>(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    variant: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [draftQueue] = useState(() => new DraftSaveQueue());
  const markDirty = useCallback(() => {
    draftQueue.edit();
    setSaveState("idle");
    setPendingLocalDraft(null);
    setFeedback((current) => (current?.text === editorCopy.autosaveSavedHint ? null : current));
  }, [draftQueue, editorCopy.autosaveSavedHint]);
  const slashMenuOpenRef = useRef<boolean>(false);
  const slashIndexRef = useRef<number>(0);
  const slashMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const insertExperimentalBlockRef = useRef<
    ((type: (typeof EXPERIMENTAL_BLOCK_TYPES)[number]) => void) | null
  >(null);
  const cssRequestIdRef = useRef<number>(0);
  const idbKey = `${initialData.actor.id}:${workId ?? "new"}:root`;
  const localSnapshot = useCallback(
    (docJson: string | null): LocalPublicationDraft => ({
      key: idbKey,
      baseVersion: version,
      title,
      subtitleHook,
      motifTag,
      contentHtml,
      contentDocJson: draftDocument(
        chapters,
        activeChapterId,
        contentHtml,
        docJson,
        structureMode,
        singleBody,
        sidenotes,
        bgm,
      ),
      rawCustomCss,
      sidenotesJson: JSON.stringify(sidenotes),
      updatedAt: new Date().toISOString(),
      settings,
    }),
    [
      idbKey,
      structureMode,
      singleBody,
      chapters,
      activeChapterId,
      version,
      title,
      subtitleHook,
      motifTag,
      contentHtml,
      rawCustomCss,
      sidenotes,
      bgm,
      settings,
    ],
  );

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
      }),
      HeimuMark,
      ForeignLangMark,
      SidenoteRefNode,
      FoldBlockNode,
      ArchiveCardNode,
      ChatBlockNode,
      TypoArtNode,
      ProseImageNode,
    ],
    content: contentHtml || "<p></p>",
    editorProps: {
      attributes: {
        class:
          "ps-prose min-h-[54vh] outline-none font-[family-name:var(--font-body-serif)] text-[1rem] leading-[var(--lh)] text-[var(--ink-primary)]",
        "aria-label": catalog.desk.title,
      },
      handleKeyDown: (_view, event) => {
        if (slashMenuOpenRef.current) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSlashIndex((prev) => {
              const next = (prev + 1) % EXPERIMENTAL_BLOCK_TYPES.length;
              slashIndexRef.current = next;
              return next;
            });
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setSlashIndex((prev) => {
              const next =
                (prev - 1 + EXPERIMENTAL_BLOCK_TYPES.length) % EXPERIMENTAL_BLOCK_TYPES.length;
              slashIndexRef.current = next;
              return next;
            });
            return true;
          }
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            const chosen = EXPERIMENTAL_BLOCK_TYPES[slashIndexRef.current];
            if (chosen) {
              insertExperimentalBlockRef.current?.(chosen);
            }
            return true;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            slashMenuOpenRef.current = false;
            setSlashMenuOpen(false);
            return true;
          }
        }
        if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const textBefore = _view.state.selection.$from.parent.textContent;
          if (textBefore.trim() === "") {
            slashIndexRef.current = 0;
            slashMenuOpenRef.current = true;
            setSlashIndex(0);
            setSlashMenuOpen(true);
          }
        }
        return false;
      },
    },
    onCreate: ({ editor: ed }) => {
      const restoredDoc = restoreDraftContent(
        ed,
        legacyActive
          ? initialDraft?.draftDocJson
          : (restored?.active.contentDocJson ??
              (!restored ? initialDraft?.draftDocJson : undefined)),
      );
      if (restoredDoc || restored) setContentHtml(ed.getHTML());
      // A pre-upgrade per-chapter draft may belong to a chapter the author never
      // opens before the first whole-work save. Carry it forward as well.
      if (existing && available.length && existing.drafts.length) {
        const preceding = new Map(
          existing.drafts
            .filter(
              (d) =>
                d.baseVersion === existing.version &&
                d.chapterId &&
                (!restored || d.updatedAt > (wholeDraft?.updatedAt ?? "")),
            )
            .map((d) => [d.chapterId, d]),
        );
        const merged = available.map((ch) => {
          const legacy = preceding.get(ch.id);
          const raw = legacy?.draftDocJson;
          const doc = parseDraftContent(ed, raw);
          if (!doc || !raw) return ch;
          return {
            ...ch,
            contentDocJson: raw,
            sidenotes: readDraftNotes(legacy?.draftSidenotesJson) ?? ch.sidenotes,
            contentHtml: getHTMLFromFragment(doc.content, ed.schema),
          };
        });
        setChapters(merged);
      }
    },
    onUpdate: ({ editor: ed }) => {
      markDirty();
      const html = ed.getHTML();
      setContentHtml(html);
      const currentText = ed.state.selection.$from.parent.textContent;
      if (slashMenuOpenRef.current && !currentText.startsWith("/")) {
        slashMenuOpenRef.current = false;
        setSlashMenuOpen(false);
      }
    },
  });

  useEffect(() => {
    slashMenuOpenRef.current = slashMenuOpen;
  }, [slashMenuOpen]);

  useEffect(() => {
    slashIndexRef.current = slashIndex;
  }, [slashIndex]);

  useEffect(() => {
    if (!slashMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        slashMenuContainerRef.current &&
        !slashMenuContainerRef.current.contains(event.target as Node)
      ) {
        setSlashMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [slashMenuOpen]);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!draftQueue.dirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [draftQueue]);

  // Sync online/offline feedback (`ui-states`)
  useEffect(() => {
    const onOffline = () => {
      setOnlineRestoredNotice(false);
      setSaveState("offline");
    };
    const onOnline = () => {
      setOnlineRestoredNotice(true);
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // Before v0.2.5 each chapter had its own recovery key. Offer the newer
  // chapter draft on first visit, without replaying it over a whole-work edit.
  const legacyKey =
    structureMode === "multi_chapter" &&
    activeChapterId &&
    existing?.chapters.some((ch) => ch.id === activeChapterId)
      ? `${initialData.actor.id}:${workId}:${activeChapterId}`
      : null;
  const checkedRoot = useRef<string | null>(null);
  const legacyChecked = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    const checkRoot = checkedRoot.current !== idbKey;
    const checkLegacy = legacyKey && !legacyChecked.current.has(legacyKey);
    if (!checkRoot && !checkLegacy) return;
    void Promise.all([
      loadLocalStudioDraft(idbKey),
      checkLegacy ? loadLocalStudioDraft(legacyKey) : null,
    ]).then(([root, legacy]) => {
      if (!active) return;
      checkedRoot.current = idbKey;
      if (legacyKey) legacyChecked.current.add(legacyKey);
      const newerLegacy = legacy && (!root || legacy.updatedAt > root.updatedAt);
      const rec = newerLegacy ? legacy : checkRoot ? root : null;
      if (!rec || draftQueue.dirty) return;
      const serverStamp =
        rec === legacy && !restored
          ? (existing?.drafts.find((d) => d.chapterId === activeChapterId)?.updatedAt ?? "")
          : (initialDraft?.updatedAt ?? "");
      const { settings: saved, baseVersion } = rec as LocalPublicationDraft;
      // Keep only choices still available on the same work revision. A
      // withdrawal must be confirmed afresh after reopening a manuscript.
      if (saved && (baseVersion === undefined || baseVersion === version) && !fixedCredits) {
        setSettings({
          ...saved,
          submissions: saved.submissions.filter(
            (s) =>
              initialData.events.some(
                (event) =>
                  event.slug === s.eventSlug &&
                  event.tracks.some((track) => track.slug === s.trackSlug),
              ) && !existing?.submissions.some((active) => active.eventSlug === s.eventSlug),
          ),
          withdrawEventSlugs: [],
        });
      }
      if (
        ((rec.contentHtml && rec.contentHtml !== contentHtml) ||
          (rec === root &&
            readChapterDraft(rec.contentDocJson, existing?.chapters, rec.contentHtml) &&
            rec.contentDocJson !== initialDraft?.draftDocJson)) &&
        (baseVersion === undefined || baseVersion === version) &&
        (!serverStamp || rec.updatedAt > serverStamp)
      ) {
        setPendingLocalDraft(rec);
      }
    });
    return () => {
      active = false;
    };
    // Run only when draft key switches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idbKey, legacyKey]);

  const runCssPreviewCheck = useCallback(async () => {
    const reqId = cssRequestIdRef.current + 1;
    cssRequestIdRef.current = reqId;
    if (!rawCustomCss.trim()) {
      setCompiledPreviewCss("");
      setCssWarnings([]);
      return;
    }
    setCssChecking(true);
    try {
      const res = await previewWorkskinCssAction({
        rawCss: rawCustomCss,
        workId: workId ?? "preview-draft",
        workSlug: slug || "preview-draft",
        colorSchemePolicy,
      });
      if (cssRequestIdRef.current !== reqId) return;
      if (res.ok) {
        setCompiledPreviewCss(res.compiledCss);
        setCssWarnings(res.warnings);
      }
    } finally {
      if (cssRequestIdRef.current === reqId) {
        setCssChecking(false);
      }
    }
  }, [rawCustomCss, workId, slug, colorSchemePolicy]);

  // Debounced live CSS compilation for split preview & warning display
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runCssPreviewCheck();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [runCssPreviewCheck]);

  const reportLocalFailure = useCallback(() => {
    setSaveState("idle");
    setFeedback({ variant: "error", text: catalog.errors.unexpectedErrorTitle });
  }, [catalog.errors.unexpectedErrorTitle]);

  const saveDraft = useCallback(
    async (manual: boolean) => {
      if (!workId || publishing || !editor) return;
      const snapshot = localSnapshot(JSON.stringify(editor.getJSON()));
      if (manual)
        void saveLocalStudioDraft(snapshot).then((ok) => {
          if (!ok && isOffline) reportLocalFailure();
        });
      setSaveState("saving");
      try {
        await draftQueue.save(
          async () => {
            const response = await fetch(
              "/api/desk/works/" + encodeURIComponent(workId) + "/draft",
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  workId,
                  chapterId: null,
                  baseVersion: version,
                  draftTitle: snapshot.title,
                  draftDocJson: snapshot.contentDocJson,
                  draftRawCss: snapshot.rawCustomCss,
                  draftSidenotesJson: snapshot.sidenotesJson,
                }),
              },
            );
            if (!response.ok) throw response;
            const result = await response.json().catch(() => null);
            if (result?.ok !== true) throw response;
          },
          () => {
            setSaveState("saved");
            if (manual) setFeedback({ variant: "success", text: editorCopy.autosaveSavedHint });
          },
        );
      } catch (error) {
        if (error instanceof Response) {
          const conflict = error.status === 409;
          setSaveState(conflict ? "conflict" : "idle");
          setFeedback({
            variant: "error",
            text: conflict
              ? catalog.errors.versionConflict
              : error.status === 429
                ? formatRetryAfterMessage(
                    parseRetryAfterSeconds(error, await error.json().catch(() => null)),
                  )
                : catalog.errors.unexpectedErrorTitle,
          });
        } else {
          setSaveState("offline");
          setFeedback({ variant: "error", text: p2Copy.auth.errorNetwork });
        }
      }
    },
    [
      workId,
      publishing,
      editor,
      localSnapshot,
      isOffline,
      reportLocalFailure,
      draftQueue,
      version,
      editorCopy.autosaveSavedHint,
      catalog.errors,
      p2Copy.auth.errorNetwork,
    ],
  );

  // One actor/work recovery key preserves the complete chapter order through reloads.
  useEffect(() => {
    if (!draftQueue.dirty || !editor || publishing) return;
    const localTimer = window.setTimeout(() => {
      void saveLocalStudioDraft(localSnapshot(JSON.stringify(editor.getJSON()))).then((ok) => {
        if (!ok && draftQueue.dirty) reportLocalFailure();
        else if (isOffline) setSaveState("offline");
      });
    }, 1200);
    const serverTimer = window.setTimeout(() => {
      if (!isOffline && draftQueue.dirty) void saveDraft(false);
    }, 2800);
    return () => {
      window.clearTimeout(localTimer);
      window.clearTimeout(serverTimer);
    };
  }, [draftQueue, editor, publishing, localSnapshot, reportLocalFailure, isOffline, saveDraft]);

  const insertExperimentalBlock = useCallback(
    (blockType: ExperimentalBlockType) => {
      if (!editor) return;
      markDirty();
      setSlashMenuOpen(false);

      // Remove leading `/` typed to trigger slash menu
      const { $from } = editor.state.selection;
      if ($from.parent.textContent.trim() === "/") {
        editor.chain().focus().deleteRange({ from: $from.start(), to: $from.end() }).run();
      }

      switch (blockType) {
        case "sidenote": {
          const nextIdx = sidenotes.length + 1;
          const newId = `sn-${nextIdx}-${Date.now().toString(36)}`;
          const label = `注${nextIdx}`;
          setSidenotes((prev) => [
            ...prev,
            { id: newId, index: nextIdx, label, contentHtml: "在此填写原注内容……" },
          ]);
          editor
            .chain()
            .focus()
            .insertContent({ type: "sidenoteRef", attrs: { sidenoteId: newId, label } })
            .run();
          setDrawerTab("attachments");
          break;
        }
        case "heimu": {
          if (editor.state.selection.empty) {
            editor
              .chain()
              .focus()
              .insertContent('<span class="ps-block-heimu" data-heimu="true">剧透黑幕文字</span> ')
              .run();
          } else {
            editor.chain().focus().toggleMark("heimu").run();
          }
          break;
        }
        case "fold": {
          editor
            .chain()
            .focus()
            .insertContent({
              type: "foldBlock",
              attrs: { summary: "展开附注或选段" },
              content: [
                { type: "paragraph", content: [{ type: "text", text: "在此键入折叠正文……" }] },
              ],
            })
            .run();
          break;
        }
        case "archive-card": {
          editor
            .chain()
            .focus()
            .insertContent({
              type: "archiveCard",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "〔作品编号 · 01〕" }] },
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "在此记录引文或补充说明……" }],
                },
              ],
            })
            .run();
          break;
        }
        case "chat": {
          editor
            .chain()
            .focus()
            .insertContent({
              type: "chatBlock",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "甲：这里输入对话内容。" }] },
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "乙：这里输入回应内容。" }],
                },
              ],
            })
            .run();
          break;
        }
        case "typo-art": {
          editor
            .chain()
            .focus()
            .insertContent({
              type: "typoArt",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "排版示例段落，可配合样式设置调整字距与留白。" }],
                },
              ],
            })
            .run();
          break;
        }
      }
    },
    [editor, sidenotes.length, markDirty],
  );

  useEffect(() => {
    insertExperimentalBlockRef.current = insertExperimentalBlock;
  }, [insertExperimentalBlock]);

  const handleImportFile = useCallback(
    async (file: File) => {
      if (!editor) return;
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".md") || lower.endsWith(".txt")) {
        const text = await file.text();
        const html = convertMarkdownToStudioHtml(text);
        markDirty();
        editor.commands.setContent(html || "<p></p>");
        setContentHtml(editor.getHTML());
        if (!title.trim()) {
          setTitle(file.name.replace(/\.(md|txt)$/i, ""));
        }
        setFeedback({ variant: "success", text: `已导入 ${file.name} 正文。` });
        return;
      }
      if (lower.endsWith(".docx")) {
        const formData = new FormData();
        formData.set("file", file);
        const res = await importDocxAction(formData);
        if (!res.ok) {
          setFeedback({ variant: "error", text: `导入 .docx 失败，请检查文件后重试。` });
          return;
        }
        markDirty();
        editor.commands.setContent(res.html || "<p></p>");
        setContentHtml(editor.getHTML());
        if (!title.trim()) {
          setTitle(file.name.replace(/\.docx$/i, ""));
        }
        setFeedback({
          variant: "success",
          text:
            res.warnings.length > 0
              ? `已导入 ${file.name}（${res.warnings.length} 条格式转换提示）。`
              : `已导入 ${file.name} 正文与结构。`,
        });
        return;
      }
      setFeedback({ variant: "error", text: "目前支持拖入 .docx、.md 或 .txt 文稿。" });
    },
    [editor, title, markDirty, setTitle],
  );

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void handleImportFile(file);
    }
  };

  const handleUploadAttachment = async (
    file: File,
    dimStrategy: "auto" | "dim" | "no-dim" | "paperize",
  ) => {
    if (!workId) {
      setUploadNotice("请先点击「保存草稿」或首次发布以生成作品档案，再上传插图或 PDF 附件。");
      return;
    }
    setUploadingAttachment(true);
    setUploadNotice(null);
    try {
      const purpose = file.type === "application/pdf" ? "work_pdf" : "work_image";
      const presignRes = await fetch("/api/desk/uploads/presign", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          purpose,
          mimeType: file.type || "application/octet-stream",
          byteLength: file.size,
          targetEntityId: workId,
        }),
      });
      if (!presignRes.ok) {
        const err = (await presignRes.json().catch(() => ({}))) as {
          error?: string;
          retryAfterSeconds?: number;
        };
        if (presignRes.status === 429 || err.error === "rate_limited") {
          setUploadNotice(formatRetryAfterMessage(parseRetryAfterSeconds(presignRes, err)));
        } else {
          setUploadNotice(`上传初始化失败，请稍后重试。`);
        }
        return;
      }
      const { jobId, uploadUrl } = (await presignRes.json()) as {
        jobId: string;
        uploadUrl: string;
      };
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!putRes.ok) {
        setUploadNotice(`上传至暂存区失败（HTTP ${putRes.status}）。`);
        return;
      }
      const commitRes = await fetch("/api/desk/uploads/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId }),
      });
      if (!commitRes.ok) {
        setUploadNotice(`提交转码任务失败（HTTP ${commitRes.status}）。`);
        return;
      }

      // Poll job briefly to retrieve logical work media URL
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await new Promise((r) => window.setTimeout(r, 400));
        const pollRes = await fetch(`/api/desk/uploads/${encodeURIComponent(jobId)}`);
        if (!pollRes.ok) break;
        const job = (await pollRes.json()) as {
          status?: string;
          publicUrl?: string;
          mediaPath?: string;
          errorMessage?: string;
        };
        if (job.status === "committed") {
          const src = job.publicUrl || job.mediaPath;
          if (src && purpose === "work_image" && editor) {
            markDirty();
            editor
              .chain()
              .focus()
              .insertContent({
                type: "proseImage",
                attrs: { src, alt: file.name, dimStrategy },
              })
              .run();
          }
          setUploadNotice(`✓ 已完成上传与安全处理：${file.name}`);
          return;
        }
        if (job.status === "failed") {
          setUploadNotice("上传处理失败，请重新上传或稍后重试。");
          return;
        }
      }
      setUploadNotice("附件已进入后台处理队列，稍后刷新可见。");
    } catch {
      setUploadNotice(p2Copy.auth.errorNetwork);
    } finally {
      setUploadingAttachment(false);
    }
  };

  const handleSaveDraftManual = async () => {
    if (workId) return saveDraft(true);
    if (!editor) return;
    await saveLocalStudioDraft(localSnapshot(JSON.stringify(editor.getJSON())));
    await handlePublish("draft");
  };

  const handlePublish = async (overrideVisibility?: WorkVisibility) => {
    const targetVisibility = overrideVisibility ?? visibility;
    const draft = targetVisibility === "draft";
    if (!title.trim()) {
      setFeedback({ variant: "error", text: COPY.titleRequired });
      return;
    }
    const names = settings.names.map((name) => name.trim()).filter(Boolean);
    if (!draft && !fixedCredits && (!names.length || names.length !== new Set(names).size)) {
      setMetaExpanded(true);
      setFeedback({ variant: "error", text: names.length ? COPY.duplicates : COPY.penRequired });
      return;
    }

    setPublishing(true);
    setFeedback(null);
    try {
      await draftQueue.drain();
      const docJson = editor ? JSON.stringify(editor.getJSON()) : null;
      const html = editor ? editor.getHTML() : contentHtml;

      // Flush latest edits of the currently open chapter into the chapters snapshot before publishing.
      let chaptersPayload:
        | Array<{
            readonly id?: string;
            readonly slug?: string;
            readonly title: string;
            readonly contentHtml: string;
            readonly contentDocJson: string | null;
            readonly sidenotesJson: string;
            readonly visibility: "draft" | "published" | "members_only";
          }>
        | undefined;
      if (structureMode === "multi_chapter") {
        if (!canPublishChapters(chapters, targetVisibility) || !chapters.length) {
          setFeedback({ variant: "error", text: COPY.errors["chapters_required"]! });
          return;
        }
        const flushed = chapters.map((ch) =>
          ch.id === activeChapterId
            ? { ...ch, contentHtml: html, contentDocJson: docJson, sidenotes }
            : ch,
        );
        setChapters(flushed);
        if (!activeChapterId && flushed[0]) setActiveChapterId(flushed[0].id);
        chaptersPayload = flushed.map((ch, idx) => ({
          ...(ch.id.startsWith("local-ch-") ? {} : { id: ch.id }),
          ...(ch.slug && /^[a-z0-9-]+$/u.test(ch.slug) ? { slug: ch.slug } : {}),
          title: ch.title.trim() || `第 ${idx + 1} 章`,
          contentHtml: ch.contentHtml,
          contentDocJson: ch.contentDocJson,
          sidenotesJson: JSON.stringify(ch.sidenotes ?? []),
          visibility:
            ch.visibility === "members_only" || ch.visibility === "published"
              ? ch.visibility
              : "draft",
        }));
      }

      const targetEndpoint = `/api/desk/works/${encodeURIComponent(workId ?? "new")}/publish`;
      const payload: Record<string, unknown> = {
        ...(workId ? { workId, expectedVersion: version } : {}),
        // Generated addresses can contain Han characters. Leave an unchanged
        // server address out of the optional, ASCII-only custom slug field.
        ...(!slugLocked && slug !== existing?.slug && slug.trim().length >= 2
          ? { slug: slug.trim().toLowerCase() }
          : {}),
        title: title.trim(),
        subtitleHook: subtitleHook.trim(),
        motifTag: motifTag.trim(),
        structureMode,
        ...(chaptersPayload ? { chapters: chaptersPayload } : {}),
        ...(draft
          ? {
              privateDraftDocJson: draftDocument(
                chapters,
                activeChapterId,
                html,
                docJson,
                structureMode,
                singleBody,
                sidenotes,
                bgm,
              ),
            }
          : {}),
        sidenotesJson: JSON.stringify(sidenotes),
        bgm,
        contentDocJson: docJson,
        contentHtml: html,
        rawCustomCss,
        layoutPreset,
        typographyConfig: typography,
        colorSchemePolicy,
        visibility: targetVisibility,
        allowRobotsIndex,
        ...(fixedCredits
          ? { authorSlugs: existing?.authorSlugs ?? [] }
          : {
              bylines: draft ? [] : names.map((penName) => ({ penName })),
              ...(!draft
                ? {
                    submissions: settings.submissions,
                    withdrawEventSlugs: settings.withdrawEventSlugs,
                  }
                : {}),
            }),
        ...(isOwner ? { folioListed, folioStatus } : {}),
        isMilestone,
        changeNote: changeNote.trim(),
      };

      const res = await fetch(targetEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        workId?: string;
        workSlug?: string;
        version?: number;
        visibility?: WorkVisibility;
        cssWarnings?: CssSandboxWarningDto[];
        chapters?: readonly {
          readonly id: string;
          readonly slug: string;
          readonly title: string;
          readonly sortOrder: number;
          readonly visibility: "draft" | "published" | "members_only";
        }[];
        error?: string;
        currentVersion?: number;
      };

      if (body.error === "version_conflict") {
        setSaveState("conflict");
        setFeedback({ variant: "error", text: catalog.errors.versionConflict });
        return;
      }
      if (res.status === 429 || body.error === "rate_limited") {
        setFeedback({
          variant: "error",
          text: formatRetryAfterMessage(parseRetryAfterSeconds(res, body)),
        });
        return;
      }
      if (res.status === 503) {
        setFeedback({ variant: "error", text: catalog.errors.serviceUnavailableTitle });
        return;
      }
      if (!res.ok || !body.ok) {
        setMetaExpanded(true);
        setFeedback({
          variant: "error",
          text: COPY.errors[body.error ?? ""] ?? COPY.errors["fallback"]!,
        });
        return;
      }

      const nextId = body.workId ?? workId;
      const nextSlug = body.workSlug ?? slug;
      const nextVersion = body.version ?? version + 1;
      const nextVis = body.visibility ?? targetVisibility;

      draftQueue.reset();
      setWorkId(nextId ?? null);
      setSlug(nextSlug);
      setVersion(nextVersion);
      if (nextVis !== "draft") setVisibility(nextVis);
      if (nextVis === "published" || nextVis === "members_only" || nextVis === "submitted_sealed") {
        setSlugLocked(true);
      }
      if (body.cssWarnings) {
        setCssWarnings(body.cssWarnings);
      }
      let savedChapters = chapters;
      let savedActive = activeChapterId;
      if (body.chapters && body.chapters.length > 0) {
        const activeIdx = chapters.findIndex((c) => c.id === activeChapterId);
        const syncedChapters: StudioChapterRecord[] = body.chapters.map((savedCh, idx) => {
          const prev = chapters[idx];
          return {
            id: savedCh.id,
            slug: savedCh.slug,
            title: savedCh.title,
            sortOrder: savedCh.sortOrder,
            contentHtml: prev?.id === activeChapterId ? html : (prev?.contentHtml ?? ""),
            contentDocJson: prev?.id === activeChapterId ? docJson : (prev?.contentDocJson ?? null),
            sidenotes: prev?.id === activeChapterId ? sidenotes : (prev?.sidenotes ?? []),
            visibility: savedCh.visibility,
          };
        });
        setChapters(syncedChapters);
        const nextActive = syncedChapters[Math.max(0, activeIdx)] ?? syncedChapters[0] ?? null;
        savedChapters = syncedChapters;
        savedActive = nextActive?.id ?? null;
        if (nextActive) setActiveChapterId(nextActive.id);
      }
      setChangeNote("");
      setIsMilestone(false);
      if (draft && nextId) {
        const nextKey = `${initialData.actor.id}:${nextId}:root`;
        const transferred = await saveLocalStudioDraft({
          ...localSnapshot(docJson),
          contentHtml: html,
          contentDocJson: draftDocument(
            savedChapters,
            savedActive,
            html,
            docJson,
            structureMode,
            singleBody,
            sidenotes,
            bgm,
          ),
          key: nextKey,
          baseVersion: nextVersion,
        } as LocalPublicationDraft);
        if (transferred && nextKey !== idbKey) await clearLocalStudioDraft(idbKey);
      } else {
        await clearLocalStudioDraft(idbKey);
        setSettings((current) => ({ ...current, submissions: [], withdrawEventSlugs: [] }));
      }

      setFeedback({
        variant: "success",
        text: draft
          ? editorCopy.autosaveSavedHint
          : studioCopy.publishSuccessTemplate.replace("{version}", String(nextVersion)),
      });

      if (!existing && nextId) {
        router.replace(`/desk/editor/${encodeURIComponent(nextId)}`);
      } else {
        router.refresh();
      }
    } catch {
      setFeedback({ variant: "error", text: p2Copy.auth.errorNetwork });
    } finally {
      setPublishing(false);
    }
  };

  const handleWithdraw = async () => {
    if (!workId) return;
    const res = await fetch(`/api/desk/works/${encodeURIComponent(workId)}/withdraw`, {
      method: "POST",
    });
    if (!res.ok) {
      await res.json().catch(() => ({}));
      setFeedback({ variant: "error", text: "撤回失败，请稍后重试。" });
      return;
    }
    const body = (await res.json()) as { version?: number };
    setVisibility("published");
    setCanSelfWithdraw(false);
    if (body.version) setVersion(body.version);
    setFeedback({ variant: "success", text: deskCopy.withdrawSuccessNotice });
    router.refresh();
  };

  const handleRollbackRevision = (rev: StudioRevisionRecord) => {
    if (!editor) return;
    markDirty();
    editor.commands.setContent(rev.snapshotHtml || "<p></p>");
    setContentHtml(rev.snapshotHtml);
    setRawCustomCss(rev.snapshotRawCss);
    setFeedback({
      variant: "info",
      text: `已将编辑区内容回滚至 v${rev.version}，核对无误后请点击「${editorCopy.publishUpdateAction}」保存。`,
    });
  };

  const switchChapter = (chapterId: string) => {
    if (!editor || chapterId === activeChapterId) return;
    // Persist current chapter edits in local state before switching
    if (activeChapterId) {
      const currentHtmlNow = editor.getHTML();
      const currentDocNow = JSON.stringify(editor.getJSON());
      setChapters((prev) =>
        prev.map((ch) =>
          ch.id === activeChapterId
            ? { ...ch, contentHtml: currentHtmlNow, contentDocJson: currentDocNow, sidenotes }
            : ch,
        ),
      );
    }
    const target = chapters.find((ch) => ch.id === chapterId);
    if (!target) return;
    setActiveChapterId(chapterId);
    setSidenotes(target.sidenotes);
    if (!restoreDraftContent(editor, target.contentDocJson)) {
      editor.commands.setContent(target.contentHtml || "<p></p>", { emitUpdate: false });
    }
    setContentHtml(editor.getHTML());
  };

  const moveChapter = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= chapters.length) return;
    const copy = [...chapters];
    const [moved] = copy.splice(index, 1);
    if (!moved) return;
    copy.splice(nextIdx, 0, moved);
    setChapters(copy.map((ch, idx) => ({ ...ch, sortOrder: idx })));
    markDirty();
  };

  const addLocalChapter = () => {
    // Flush active chapter before appending a new one
    const currentHtmlNow = editor ? editor.getHTML() : contentHtml;
    const currentDocNow = editor ? JSON.stringify(editor.getJSON()) : null;
    const nextOrder = chapters.length + 1;
    const newCh: StudioChapterRecord = {
      id: `local-ch-${Date.now().toString(36)}-${nextOrder}`,
      slug: `chapter-${nextOrder}`,
      title: `第 ${nextOrder} 章`,
      sortOrder: chapters.length,
      contentHtml: "<p></p>",
      contentDocJson: null,
      sidenotes: [],
      visibility: "published",
    };
    setChapters((prev) => [
      ...prev.map((ch) =>
        ch.id === activeChapterId
          ? { ...ch, contentHtml: currentHtmlNow, contentDocJson: currentDocNow, sidenotes }
          : ch,
      ),
      newCh,
    ]);
    setActiveChapterId(newCh.id);
    setSidenotes([]);
    editor?.commands.setContent("<p></p>");
    setContentHtml("<p></p>");
    markDirty();
  };

  const deleteLocalChapter = (chapterId: string) => {
    if (chapters.length <= 1) return;
    const idx = chapters.findIndex((ch) => ch.id === chapterId);
    if (idx < 0) return;
    const remaining = chapters
      .filter((ch) => ch.id !== chapterId)
      .map((ch, i) => ({ ...ch, sortOrder: i }));
    setChapters(remaining);
    if (activeChapterId === chapterId) {
      const next = remaining[Math.max(0, idx - 1)] ?? remaining[0] ?? null;
      setActiveChapterId(next?.id ?? null);
      setSidenotes(next?.sidenotes ?? []);
      if (next && editor) {
        editor.commands.setContent(next.contentHtml || "<p></p>", { emitUpdate: false });
        setContentHtml(editor.getHTML());
      }
    }
    markDirty();
  };

  const handleStructureModeChange = (nextMode: "single" | "multi_chapter") => {
    if (!editor || nextMode === structureMode) return;
    const body = {
      sidenotes,
      contentHtml: editor.getHTML(),
      contentDocJson: JSON.stringify(editor.getJSON()),
    };
    const target =
      nextMode === "single"
        ? singleBody
        : (chapters.find((ch) => ch.id === activeChapterId) ?? chapters[0]);
    if (structureMode === "multi_chapter") {
      setChapters(chapters.map((ch) => (ch.id === activeChapterId ? { ...ch, ...body } : ch)));
    } else {
      setSingleBody(body);
      setActiveChapterId(activeChapterId ?? chapters[0]?.id ?? null);
    }
    if (target) {
      setSidenotes(target.sidenotes ?? []);
      if (!restoreDraftContent(editor, target.contentDocJson))
        editor.commands.setContent(target.contentHtml || "<p></p>", { emitUpdate: false });
      setContentHtml(editor.getHTML());
    }
    markDirty();
    setStructureMode(nextMode);
    if (nextMode === "multi_chapter" && chapters.length === 0) {
      const firstCh: StudioChapterRecord = {
        id: `local-ch-${Date.now().toString(36)}-1`,
        slug: "chapter-1",
        title: "第 1 章",
        sortOrder: 0,
        ...body,
        visibility: "published",
      };
      setChapters([firstCh]);
      setActiveChapterId(firstCh.id);
    }
  };

  const activeChapter =
    structureMode === "multi_chapter"
      ? (chapters.find((ch) => ch.id === activeChapterId) ?? chapters[0] ?? null)
      : null;

  const wordCount = useMemo(() => {
    if (structureMode !== "multi_chapter" || chapters.length === 0) {
      return countNetWords(contentHtml);
    }
    return chapters.reduce(
      (sum, ch) => sum + countNetWords(ch.id === activeChapterId ? contentHtml : ch.contentHtml),
      0,
    );
  }, [activeChapterId, chapters, contentHtml, structureMode]);
  const previewCanvasStyle = {
    "--ws-display-font": FONT_CSS_MAP[typography.displayFont],
    "--ws-body-font": FONT_CSS_MAP[typography.bodyFont],
    maxWidth: MEASURE_CSS_MAP[typography.measureWidth],
  } as CSSProperties;

  const drawerProps = {
    isOwner,
    activeTab: drawerTab,
    onTabChange: setDrawerTab,
    layoutPreset,
    onLayoutPresetChange: (preset: WorkLayout) => {
      markDirty();
      setLayoutPreset(preset);
    },
    rawCustomCss,
    onRawCustomCssChange: (css: string) => {
      markDirty();
      setRawCustomCss(css);
    },
    cssWarnings,
    cssChecking,
    onCheckCss: () => void runCssPreviewCheck(),
    colorSchemePolicy,
    typography,
    onTypographyChange: (next: WorkTypographyConfigDto) => {
      markDirty();
      setTypography(next);
    },
    sidenotes,
    onSidenotesChange: (next: readonly PublicWorkSidenoteDto[]) => {
      markDirty();
      setSidenotes(next);
    },
    bgm,
    onBgmChange: (next: PublicWorkBgmDto) => {
      markDirty();
      setBgm(next);
    },
    uploadingAttachment,
    uploadNotice,
    onUploadAttachment: (file: File, strat: "auto" | "dim" | "no-dim" | "paperize") =>
      void handleUploadAttachment(file, strat),
    revisions: existing?.revisions ?? [],
    activeChapterId,
    currentContentHtml: contentHtml,
    onRollbackRevision: handleRollbackRevision,
  };

  return (
    <div
      inert={publishing}
      className="flex min-h-dvh flex-col bg-[var(--bg-page)]"
      style={{ "--studio-header-h": `${studioHeaderHeight}px` } as CSSProperties}
    >
      {/* Dedicated Single Studio Top Toolbar (`04 §3.1`, `D74` — replaces outer 58px masthead) */}
      <header
        ref={studioHeaderRef}
        className="relative z-[90] border-b border-[var(--border-hair)] bg-[var(--bg-header-frost)] backdrop-blur-[10px] lg:sticky lg:top-0"
      >
        <div className="mx-auto flex min-h-[58px] max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/desk"
              className="inline-flex min-h-[44px] shrink-0 items-center font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:text-[var(--ink-primary)] hover:underline"
            >
              {studioCopy.backToDesk}
            </Link>
            <span aria-hidden="true" className="h-4 w-px bg-[var(--border-hair)]" />
            <span className="truncate font-[family-name:var(--font-display-serif)] text-[0.98rem] text-[var(--ink-primary)]">
              {title.trim() || studioCopy.newWorkTitle}
            </span>
            <span className="hidden font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums sm:inline">
              {wordCount.toLocaleString("en-US")}
              <span className="ml-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                字
              </span>
            </span>
            <span className="hidden font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] lg:inline">
              {saveState === "saving"
                ? editorCopy.autosaveSavingHint
                : saveState === "saved"
                  ? `✓ ${editorCopy.autosaveSavedHint}`
                  : saveState === "offline"
                    ? "本地离线暂存"
                    : saveState === "conflict"
                      ? "！版本冲突"
                      : `v${version}`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mobile/Tablet Edit vs Preview Toggle (`< 1024px`) */}
            <div className="inline-flex items-center border border-[var(--border-control)] bg-[var(--bg-sheet)] lg:hidden">
              <button
                type="button"
                aria-pressed={mobilePane === "edit"}
                onClick={() => setMobilePane("edit")}
                className={`min-h-[38px] cursor-pointer border-0 px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[140ms] [@media(pointer:coarse)]:min-h-[44px] ${
                  mobilePane === "edit"
                    ? "bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                }`}
              >
                编辑
              </button>
              <button
                type="button"
                aria-pressed={mobilePane === "preview"}
                onClick={() => setMobilePane("preview")}
                className={`min-h-[38px] cursor-pointer border-0 border-l border-l-[var(--border-hair)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[140ms] [@media(pointer:coarse)]:min-h-[44px] ${
                  mobilePane === "preview"
                    ? "bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                }`}
              >
                预览
              </button>
            </div>

            {/* Zen vs Split Preview */}
            <div className="hidden items-center border border-[var(--border-control)] bg-[var(--bg-sheet)] lg:inline-flex">
              <button
                type="button"
                aria-pressed={viewMode === "zen"}
                onClick={() => setViewMode("zen")}
                className={`ps-tap-44 min-h-[36px] cursor-pointer border-0 px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[140ms] ${
                  viewMode === "zen"
                    ? "bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {editorCopy.modeZen}
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "split"}
                onClick={() => setViewMode("split")}
                className={`ps-tap-44 min-h-[36px] cursor-pointer border-0 border-l border-l-[var(--border-hair)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[140ms] ${
                  viewMode === "split"
                    ? "bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {editorCopy.modeSplit}
              </button>
            </div>

            <div className="flex items-center gap-0.5">
              <PaperSchemePopover />
              <DayNightToggle />
            </div>

            {/* Skin & Params Inspector Toggle */}
            <button
              type="button"
              data-tone="core"
              onClick={() => {
                if (typeof window !== "undefined" && window.innerWidth < 1280) {
                  setDrawerOpenMobile(true);
                } else {
                  setDrawerOpenDesktop((prev) => !prev);
                }
              }}
              className="ps-btn-bookmark min-h-[38px] font-[family-name:var(--font-ui)] text-[12px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
            >
              <Icon name="panel-right" size={14} />
              <span>{studioCopy.toolbarDrawerToggle}</span>
            </button>

            <PaperButton
              variant="secondary"
              disabled={publishing || !editor || saveState === "saving"}
              onClick={() => void handleSaveDraftManual()}
            >
              {editorCopy.saveDraftAction}
            </PaperButton>

            <ArictiaButton
              type="button"
              tone="zone"
              disabled={publishing || !editor}
              onClick={() => void handlePublish()}
            >
              {publishing
                ? catalog.chrome.status.loadingDelayed
                : existing
                  ? editorCopy.publishUpdateAction
                  : editorCopy.publishAction}
            </ArictiaButton>
          </div>
        </div>
      </header>

      {/* Offline / Restored / Local Draft Recovery / Feedback Banners */}
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-2 px-4 pt-3 sm:px-6">
        {isOffline ? (
          <StatusNotice variant="info">{catalog.chrome.status.offlineBanner}</StatusNotice>
        ) : null}
        {onlineRestoredNotice ? (
          <StatusNotice variant="success">{catalog.chrome.status.onlineRestored}</StatusNotice>
        ) : null}
        {pendingLocalDraft &&
        (pendingLocalDraft.key === idbKey || pendingLocalDraft.key === legacyKey) ? (
          <StatusNotice variant="info">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{studioCopy.draftRestoreBanner}</span>
              <div className="flex items-center gap-2">
                <PaperButton
                  variant="secondary"
                  onClick={() => {
                    if (!editor) return;
                    setTitle(pendingLocalDraft.title);
                    setSubtitleHook(pendingLocalDraft.subtitleHook);
                    setMotifTag(pendingLocalDraft.motifTag);
                    setRawCustomCss(pendingLocalDraft.rawCustomCss);
                    const recovered =
                      pendingLocalDraft.key === idbKey
                        ? readChapterDraft(
                            pendingLocalDraft.contentDocJson,
                            chapters,
                            pendingLocalDraft.contentHtml,
                          )
                        : null;
                    if (recovered) {
                      setStructureMode(recovered.structureMode);
                      setSingleBody(recovered.single);
                      setActiveChapterId(recovered.activeChapterId);
                      setChapters(recovered.chapters);
                    }
                    setSidenotes(
                      recovered?.active.sidenotes ??
                        readDraftNotes(pendingLocalDraft.sidenotesJson) ??
                        [],
                    );
                    if (recovered?.bgm) setBgm(recovered.bgm);
                    const body = recovered?.active ?? pendingLocalDraft;
                    if (!restoreDraftContent(editor, body.contentDocJson))
                      editor.commands.setContent(body.contentHtml || "<p></p>", {
                        emitUpdate: false,
                      });
                    markDirty();
                    setContentHtml(editor.getHTML());
                    setPendingLocalDraft(null);
                  }}
                >
                  {studioCopy.draftRestoreAction}
                </PaperButton>
                <PaperButton
                  variant="secondary"
                  onClick={() => {
                    void clearLocalStudioDraft(pendingLocalDraft.key);
                    setPendingLocalDraft(null);
                  }}
                >
                  {studioCopy.draftDismissAction}
                </PaperButton>
              </div>
            </div>
          </StatusNotice>
        ) : null}
        {feedback ? (
          <StatusNotice variant={feedback.variant}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{feedback.text}</span>
              {slugLocked &&
              slug &&
              (visibility === "published" || visibility === "members_only") ? (
                <Link
                  href={`/works/${encodeURIComponent(slug)}`}
                  className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] underline"
                >
                  {deskCopy.actionRead} ↗
                </Link>
              ) : null}
            </div>
          </StatusNotice>
        ) : null}
      </div>

      {/* Main Workspace Grid: Optional Chapters Rail + Editor / Split Preview + Right Skin Drawer */}
      <div className="mx-auto flex w-full max-w-[1440px] flex-1 gap-4 px-4 py-4 sm:px-6">
        {/* Multi-Chapter Left Rail (`structureMode === "multi_chapter"`) */}
        {structureMode === "multi_chapter" ? (
          <aside className="hidden w-[220px] shrink-0 flex-col border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3 lg:flex">
            <div className="mb-3 flex items-center justify-between border-b border-[var(--border-hair)] pb-2">
              <h2 className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                {studioCopy.chaptersHeading}
              </h2>
              <button
                type="button"
                disabled={!isOwner}
                onClick={addLocalChapter}
                className="ps-tap-44 inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)] hover:underline"
              >
                {studioCopy.addChapterAction}
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto">
              {chapters.map((ch, idx) => {
                const active = ch.id === activeChapterId;
                return (
                  <div
                    key={ch.id}
                    className={`flex items-center justify-between gap-1 border px-2 py-1.5 pointer-coarse:flex-wrap ${
                      active
                        ? "border-[var(--ink-primary)] bg-[var(--bg-whisper)]"
                        : "border-[var(--border-hair)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => switchChapter(ch.id)}
                      className="ps-tap-44 min-h-[36px] min-w-0 flex-1 cursor-pointer truncate border-0 bg-transparent text-left font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] pointer-coarse:basis-full"
                    >
                      <span className="mr-1 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                      {ch.title}
                      {ch.visibility === "draft" ? (
                        <span className="ml-1 text-[12px] text-[var(--ink-muted)]">（草稿）</span>
                      ) : null}
                    </button>
                    <div className="flex shrink-0 items-center pointer-coarse:ml-auto">
                      <button
                        type="button"
                        aria-label="上移章节"
                        disabled={idx === 0}
                        onClick={() => moveChapter(idx, -1)}
                        className="ps-tap-44 inline-flex h-7 w-7 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                      >
                        <Icon name="arrow-up" size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label="下移章节"
                        disabled={idx === chapters.length - 1}
                        onClick={() => moveChapter(idx, 1)}
                        className="ps-tap-44 inline-flex h-7 w-7 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30"
                      >
                        <Icon name="arrow-down" size={12} />
                      </button>
                      {isOwner && chapters.length > 1 ? (
                        <button
                          type="button"
                          aria-label="删除章节"
                          onClick={() => {
                            if (window.confirm(`确认删除「${ch.title}」？`)) {
                              deleteLocalChapter(ch.id);
                            }
                          }}
                          className="ps-tap-44 inline-flex h-7 w-7 cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)]"
                        >
                          <Icon name="trash-2" size={12} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="m-0 mt-3 border-t border-[var(--border-hair)] pt-2 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.55] text-[var(--ink-muted)]">
              可随时新增、排序与切换单章草稿/公开；点击顶部保存或发布时，将连同全部章节一并落库。
            </p>
          </aside>
        ) : null}

        {/* Center Writing Column (+ Split Live Preview) */}
        <div
          className={`grid min-w-0 flex-1 gap-4 ${
            viewMode === "split" ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1"
          }`}
        >
          {/* Manuscript Sheet */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDraggingFile(true);
            }}
            onDragLeave={() => setDraggingFile(false)}
            onDrop={handleDrop}
            className={`relative flex-col border bg-[var(--bg-sheet)] p-5 [overflow-anchor:none] sm:p-8 ${
              mobilePane === "preview" ? "hidden lg:flex" : "flex"
            } ${
              draggingFile
                ? "border-2 border-dashed border-[var(--accent-vermilion)]"
                : "border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)]"
            }`}
          >
            {/* Compact Metadata Ribbon: Title + Motif Tag + Expandable Publication Settings */}
            <div className="mb-5 flex flex-col gap-3 border-b border-[var(--border-hair)] pb-5">
              <input
                type="text"
                value={title}
                onChange={(e) => {
                  markDirty();
                  setTitle(e.target.value);
                }}
                placeholder={studioCopy.titlePlaceholder}
                aria-label={studioCopy.titlePlaceholder}
                className="w-full border-0 bg-transparent font-[family-name:var(--font-display-serif)] text-[clamp(1.5rem,2.6vw,2rem)] font-normal tracking-[0.02em] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)]"
              />

              <input
                type="text"
                value={subtitleHook}
                maxLength={240}
                onChange={(e) => {
                  markDirty();
                  setSubtitleHook(e.target.value);
                }}
                placeholder={studioCopy.subtitlePlaceholder}
                aria-label={studioCopy.subtitlePlaceholder}
                className="w-full border-0 bg-transparent font-[family-name:var(--font-marginalia)] text-[0.95rem] max-sm:text-[16px] text-[var(--ink-secondary)] placeholder:text-[var(--ink-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)]"
              />

              {/* V6 Optional `motif_tag` (<= 16 chars) + Structure / Visibility Quick Row */}
              <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label
                      htmlFor="studio-motif-tag"
                      className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]"
                    >
                      {editorCopy.motifTagLabel}
                    </label>
                    <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {Array.from(motifTag).length}/{WORK_MOTIF_TAG_MAX_LENGTH}
                    </span>
                  </div>
                  <input
                    id="studio-motif-tag"
                    type="text"
                    maxLength={WORK_MOTIF_TAG_MAX_LENGTH}
                    value={motifTag}
                    onChange={(e) => {
                      markDirty();
                      setMotifTag(e.target.value);
                    }}
                    placeholder={editorCopy.motifTagPlaceholder}
                    className="min-h-[40px] w-full border-0 border-b border-[var(--border-control)] bg-transparent py-1 font-[family-name:var(--font-marginalia)] text-[0.92rem] max-sm:text-[16px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-b-2 focus:border-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-control)]"
                  />
                </div>

                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div className="min-w-[140px] flex-1">
                    <HairlineSelect
                      label={studioCopy.visibilityLabel}
                      value={visibility}
                      disabled={!isOwner}
                      onChange={(e) => setVisibility(e.target.value as WorkVisibility)}
                    >
                      {WORK_VISIBILITIES.filter(
                        (vis) =>
                          vis !== "submitted_sealed" &&
                          (vis === "published" || vis === "members_only" || vis === visibility),
                      ).map((vis) => (
                        <option key={vis} value={vis}>
                          {vis === "draft"
                            ? deskCopy.visibilityDraft
                            : vis === "pending_review"
                              ? deskCopy.visibilityPendingReview
                              : vis === "published"
                                ? deskCopy.visibilityPublished
                                : deskCopy.visibilityMembersOnly}
                        </option>
                      ))}
                    </HairlineSelect>
                  </div>
                  <button
                    type="button"
                    aria-expanded={metaExpanded}
                    data-tone="core"
                    onClick={() => setMetaExpanded((prev) => !prev)}
                    className="ps-action-btn ps-action-btn--compact min-h-[38px] gap-1.5 px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    <Icon name="sliders-horizontal" size={13} />
                    <span>署名 · 活动 · 卷目设置</span>
                  </button>
                </div>
              </div>

              {/* Expandable Metadata Settings */}
              {metaExpanded ? (
                <div className="mt-2 grid grid-cols-1 gap-4 border-t border-[var(--border-hair)] pt-4 sm:grid-cols-2">
                  <HairlineInput
                    label={studioCopy.slugLabel}
                    hint={slugLocked ? studioCopy.slugLockedHint : studioCopy.slugHint}
                    value={slug}
                    disabled={slugLocked}
                    onChange={(e) =>
                      setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))
                    }
                    placeholder="my-work-slug"
                  />

                  <HairlineSelect
                    label="作品结构模式"
                    value={structureMode}
                    disabled={!isOwner}
                    onChange={(e) =>
                      handleStructureModeChange(e.target.value as "single" | "multi_chapter")
                    }
                  >
                    <option value="single">{editorCopy.structureSingle}</option>
                    <option value="multi_chapter">{editorCopy.structureMultiChapter}</option>
                  </HairlineSelect>

                  <StudioPublicationFields
                    initialData={initialData}
                    value={settings}
                    onChange={(next) => {
                      markDirty();
                      setSettings(next);
                    }}
                  />
                  {isOwner ? (
                    <>
                      <label className="flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        <input
                          type="checkbox"
                          checked={folioListed}
                          onChange={(e) => setFolioListed(e.target.checked)}
                          className="h-4 w-4 accent-[var(--accent-vermilion)]"
                        />
                        <span>{studioCopy.folioListedLabel}</span>
                      </label>
                      <HairlineSelect
                        label={studioCopy.folioStatusLabel}
                        value={folioStatus}
                        onChange={(e) =>
                          setFolioStatus(e.target.value as "completed" | "serializing" | "wip")
                        }
                      >
                        <option value="completed">{studioCopy.folioStatusCompleted}</option>
                        <option value="serializing">{studioCopy.folioStatusSerializing}</option>
                        <option value="wip">{studioCopy.folioStatusWip}</option>
                      </HairlineSelect>
                    </>
                  ) : null}

                  <HairlineSelect
                    label={studioCopy.colorPolicyLabel}
                    value={colorSchemePolicy}
                    onChange={(e) =>
                      setColorSchemePolicy(
                        e.target.value as "follow_site" | "light_only" | "custom_only",
                      )
                    }
                  >
                    <option value="follow_site">{editorCopy.colorFollowSite}</option>
                    <option value="light_only">{editorCopy.colorLightOnly}</option>
                    <option value="custom_only">{editorCopy.colorCustomOnly}</option>
                  </HairlineSelect>

                  <HairlineInput
                    label={studioCopy.changeNoteLabel}
                    value={changeNote}
                    onChange={(e) => setChangeNote(e.target.value)}
                    placeholder={studioCopy.changeNotePlaceholder}
                  />

                  <div className="flex flex-col gap-2 sm:col-span-2">
                    <label className="flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      <input
                        type="checkbox"
                        disabled={!isOwner}
                        checked={allowRobotsIndex}
                        onChange={(e) => setAllowRobotsIndex(e.target.checked)}
                        className="h-4 w-4 accent-[var(--accent-vermilion)]"
                      />
                      <span>{studioCopy.allowRobotsLabel}</span>
                    </label>
                    <label className="flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      <input
                        type="checkbox"
                        checked={isMilestone}
                        onChange={(e) => setIsMilestone(e.target.checked)}
                        className="h-4 w-4 accent-[var(--accent-vermilion)]"
                      />
                      <span>{studioCopy.milestoneLabel}</span>
                    </label>

                    {canSelfWithdraw && workId ? (
                      <div className="pt-2">
                        <DangerConfirmAction
                          label={editorCopy.withdrawToDraftDanger}
                          confirmTitle={deskCopy.withdrawConfirmTitle}
                          confirmDescription={deskCopy.withdrawConfirmDesc}
                          onConfirm={handleWithdraw}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            {/* Multi-Chapter Active Chapter Controls + Mobile Chapter Drawer (`structureMode === "multi_chapter"`) */}
            {structureMode === "multi_chapter" ? (
              <div className="mb-4 space-y-3 border-b border-[var(--border-hair)] pb-4">
                <details className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-3 py-2 lg:hidden">
                  <summary className="flex min-h-[38px] cursor-pointer items-center justify-between font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]">
                    <span>
                      {studioCopy.chaptersHeading}（{chapters.length}）
                    </span>
                    <span className="text-[12px] text-[var(--ink-muted)]">
                      {activeChapter?.title ?? ""}
                    </span>
                  </summary>
                  <div className="mt-2 flex flex-col gap-1.5 border-t border-[var(--border-hair)] pt-2">
                    {chapters.map((ch, idx) => (
                      <div key={ch.id} className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          onClick={() => switchChapter(ch.id)}
                          className={`min-h-[40px] min-w-0 flex-1 cursor-pointer truncate border px-2 text-left font-[family-name:var(--font-ui)] text-[12px] font-medium [@media(pointer:coarse)]:min-h-[44px] ${
                            ch.id === activeChapterId
                              ? "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                              : "border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)]"
                          }`}
                        >
                          {String(idx + 1).padStart(2, "0")} · {ch.title}
                          {ch.visibility === "draft" ? "（草稿）" : ""}
                        </button>
                        <button
                          type="button"
                          aria-label="上移章节"
                          disabled={idx === 0}
                          onClick={() => moveChapter(idx, -1)}
                          className="inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center border border-[var(--border-hair)] bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                        >
                          <Icon name="arrow-up" size={13} />
                        </button>
                        <button
                          type="button"
                          aria-label="下移章节"
                          disabled={idx === chapters.length - 1}
                          onClick={() => moveChapter(idx, 1)}
                          className="inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center border border-[var(--border-hair)] bg-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-30 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                        >
                          <Icon name="arrow-down" size={13} />
                        </button>
                        {isOwner && chapters.length > 1 ? (
                          <button
                            type="button"
                            aria-label="删除章节"
                            onClick={() => {
                              if (window.confirm(`确认删除「${ch.title}」？`)) {
                                deleteLocalChapter(ch.id);
                              }
                            }}
                            className="inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center border border-[var(--border-hair)] bg-transparent text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                          >
                            <Icon name="trash-2" size={13} />
                          </button>
                        ) : null}
                      </div>
                    ))}
                    <PaperButton
                      type="button"
                      variant="secondary"
                      disabled={!isOwner}
                      onClick={addLocalChapter}
                    >
                      {studioCopy.addChapterAction}
                    </PaperButton>
                  </div>
                </details>

                {activeChapter ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-[180px] flex-1">
                      <HairlineInput
                        label="当前章节标题"
                        value={activeChapter.title}
                        maxLength={200}
                        onChange={(e) => {
                          const nextTitle = e.target.value;
                          markDirty();
                          setChapters((prev) =>
                            prev.map((ch) =>
                              ch.id === activeChapter.id ? { ...ch, title: nextTitle } : ch,
                            ),
                          );
                        }}
                        placeholder="第 1 章"
                      />
                    </div>
                    <div className="min-w-[130px]">
                      <HairlineSelect
                        label="本章状态"
                        disabled={!isOwner}
                        value={activeChapter.visibility}
                        onChange={(e) => {
                          const nextVis =
                            e.target.value === "draft"
                              ? ("draft" as const)
                              : e.target.value === "members_only" || visibility === "members_only"
                                ? ("members_only" as const)
                                : ("published" as const);
                          markDirty();
                          setChapters((prev) =>
                            prev.map((ch) =>
                              ch.id === activeChapter.id ? { ...ch, visibility: nextVis } : ch,
                            ),
                          );
                        }}
                      >
                        <option value="published">随作品公开</option>
                        <option value="members_only">{deskCopy.visibilityMembersOnly}</option>
                        <option value="draft">暂存草稿</option>
                      </HairlineSelect>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Sticky Collapsible Monochrome Tiptap Formatting Toolbar (Zero Color Emoji, `<Icon />` only) */}
            <div className="sticky top-[var(--safe-area-top)] z-[60] -mx-5 mb-4 sm:-mx-8 lg:top-[var(--studio-header-h,58px)]">
              {formatBarCollapsed ? (
                <div className="pointer-events-none flex justify-end px-5 py-1.5 sm:px-8">
                  <button
                    type="button"
                    aria-expanded={false}
                    aria-controls="studio-format-toolbar"
                    onClick={() => setFormatBarCollapsed(false)}
                    className="pointer-events-auto inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-header-frost)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] backdrop-blur-[8px] transition-colors duration-[120ms] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)] [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    <Icon name="chevron-down" size={13} />
                    <span>展开编辑栏</span>
                  </button>
                </div>
              ) : (
                <div
                  id="studio-format-toolbar"
                  role="toolbar"
                  aria-label="正文排印工具栏"
                  className="ps-studio-format-bar flex min-h-[44px] flex-nowrap items-center gap-1 overflow-x-auto border-y border-[var(--border-hair)] px-4 py-1.5 [-webkit-overflow-scrolling:touch] sm:px-8 lg:flex-wrap lg:overflow-visible lg:py-2"
                >
                  <div
                    role="group"
                    aria-label="撤销与重做"
                    className="inline-flex shrink-0 items-center gap-0.5"
                  >
                    <button
                      type="button"
                      title={studioCopy.toolbarUndo}
                      aria-label={studioCopy.toolbarUndo}
                      onClick={() => editor?.chain().focus().undo().run()}
                      className="inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                    >
                      <Icon name="undo-2" size={15} />
                    </button>
                    <button
                      type="button"
                      title={studioCopy.toolbarRedo}
                      aria-label={studioCopy.toolbarRedo}
                      onClick={() => editor?.chain().focus().redo().run()}
                      className="inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                    >
                      <Icon name="redo-2" size={15} />
                    </button>
                  </div>

                  <span
                    role="separator"
                    aria-orientation="vertical"
                    className="mx-1 h-4 w-px border-l border-[var(--border-hair)]"
                  />

                  <div
                    role="group"
                    aria-label="标题与字体样式"
                    className="inline-flex shrink-0 items-center gap-0.5"
                  >
                    <button
                      type="button"
                      title={studioCopy.toolbarHeading}
                      aria-label={studioCopy.toolbarHeading}
                      aria-pressed={editor?.isActive("heading", { level: 2 }) ?? false}
                      onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
                      className={`inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center border-0 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] ${
                        editor?.isActive("heading", { level: 2 })
                          ? "bg-[var(--bg-whisper)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                          : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <Icon name="heading-2" size={15} />
                    </button>
                    <button
                      type="button"
                      title={studioCopy.toolbarBold}
                      aria-label={studioCopy.toolbarBold}
                      aria-pressed={editor?.isActive("bold") ?? false}
                      onClick={() => editor?.chain().focus().toggleBold().run()}
                      className={`inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center border-0 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] ${
                        editor?.isActive("bold")
                          ? "bg-[var(--bg-whisper)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                          : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <Icon name="bold" size={15} />
                    </button>
                    <button
                      type="button"
                      title={studioCopy.toolbarItalic}
                      aria-label={studioCopy.toolbarItalic}
                      aria-pressed={editor?.isActive("italic") ?? false}
                      onClick={() => editor?.chain().focus().toggleItalic().run()}
                      className={`inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center border-0 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] ${
                        editor?.isActive("italic")
                          ? "bg-[var(--bg-whisper)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                          : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <Icon name="italic" size={15} />
                    </button>
                    <button
                      type="button"
                      title={studioCopy.toolbarQuote}
                      aria-label={studioCopy.toolbarQuote}
                      aria-pressed={editor?.isActive("blockquote") ?? false}
                      onClick={() => editor?.chain().focus().toggleBlockquote().run()}
                      className={`inline-flex min-h-[38px] min-w-[38px] cursor-pointer items-center justify-center border-0 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] ${
                        editor?.isActive("blockquote")
                          ? "bg-[var(--bg-whisper)] text-[var(--accent-vermilion-ink)] shadow-[inset_0_-2px_0_var(--accent-vermilion)]"
                          : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <Icon name="quote" size={15} />
                    </button>
                  </div>

                  <span
                    role="separator"
                    aria-orientation="vertical"
                    className="mx-1 h-4 w-px border-l border-[var(--border-hair)]"
                  />

                  <div
                    role="group"
                    aria-label="外文、实验块与导入"
                    className="inline-flex shrink-0 items-center gap-1 lg:flex-wrap"
                  >
                    {/* `[En]` Foreign-Language Mark Toggle */}
                    <button
                      type="button"
                      title={editorCopy.markEnglishAction}
                      aria-pressed={editor?.isActive("foreignLang") ?? false}
                      onClick={() =>
                        editor?.chain().focus().toggleMark("foreignLang", { lang: "en" }).run()
                      }
                      className={`inline-flex min-h-[38px] cursor-pointer items-center border px-2 font-[family-name:var(--font-mono)] text-[12px] [@media(pointer:coarse)]:min-h-[44px] ${
                        editor?.isActive("foreignLang")
                          ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--accent-vermilion-ink)]"
                          : "border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-hair)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      [{studioCopy.toolbarEn}]
                    </button>

                    {/* 6 Slash Experimental Blocks Menu Trigger */}
                    <div ref={slashMenuContainerRef} className="relative">
                      <button
                        type="button"
                        aria-haspopup="menu"
                        aria-expanded={slashMenuOpen}
                        onClick={() => setSlashMenuOpen((prev) => !prev)}
                        className="inline-flex min-h-[38px] cursor-pointer items-center gap-1 border border-[var(--border-hair)] bg-transparent px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--border-control)] [@media(pointer:coarse)]:min-h-[44px]"
                      >
                        <Icon name="layers" size={13} />
                        <span>{studioCopy.toolbarSlash}</span>
                      </button>

                      {slashMenuOpen ? (
                        <div
                          role="menu"
                          aria-label={studioCopy.slashMenuTitle}
                          className="fixed inset-x-3 bottom-[max(1rem,var(--safe-area-bottom))] z-[110] max-h-[55dvh] overflow-y-auto border border-[var(--border-control)] bg-[var(--bg-sheet)] p-1.5 shadow-[var(--shadow-popover)] lg:absolute lg:inset-x-auto lg:top-full lg:bottom-auto lg:left-0 lg:z-[70] lg:mt-1.5 lg:w-[280px]"
                        >
                          <div className="flex items-center justify-between gap-2 px-2 py-1">
                            <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                              {studioCopy.slashMenuTitle}
                            </p>
                            <button
                              type="button"
                              onClick={() => setSlashMenuOpen(false)}
                              className="inline-flex min-h-[44px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] lg:hidden"
                            >
                              [ {catalog.chrome.nav.mobileDrawerClose} ]
                            </button>
                          </div>
                          {EXPERIMENTAL_BLOCK_TYPES.map((bType, idx) => {
                            const info = studioCopy.slashBlocks[bType];
                            const highlighted = idx === slashIndex;
                            return (
                              <button
                                key={bType}
                                type="button"
                                role="menuitem"
                                onClick={() => insertExperimentalBlock(bType)}
                                className={`flex min-h-[44px] w-full cursor-pointer flex-col items-start border-0 px-2.5 py-1.5 text-left ${
                                  highlighted
                                    ? "bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                                    : "bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                                }`}
                              >
                                <div className="flex w-full items-center justify-between gap-2">
                                  <span className="font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                                    {info.label}
                                  </span>
                                  <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--accent-vermilion-ink)]">
                                    {info.code}
                                  </span>
                                </div>
                                <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                  {info.desc}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>

                    {/* `.docx` / `.md` Import Button */}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex min-h-[38px] cursor-pointer items-center gap-1 border-0 bg-transparent px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
                    >
                      <Icon name="upload" size={13} />
                      <span>{studioCopy.toolbarImport}</span>
                    </button>
                  </div>

                  {/* One-click collapse toggle */}
                  <button
                    type="button"
                    aria-expanded={true}
                    aria-controls="studio-format-toolbar"
                    title="收起编辑栏"
                    onClick={() => {
                      setSlashMenuOpen(false);
                      setFormatBarCollapsed(true);
                    }}
                    className="ml-auto inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1 border border-[var(--border-hair)] bg-transparent px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    <Icon name="chevron-up" size={13} />
                    <span>收起</span>
                  </button>
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".docx,.md,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown,text/plain,application/octet-stream"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleImportFile(file);
                    e.target.value = "";
                  }
                }}
                className="sr-only"
              />
            </div>

            {/* Tiptap Rich Prose Surface */}
            <div
              data-paragraph-mode={typography.indentMode}
              className="mx-auto w-full flex-1"
              style={{ maxWidth: MEASURE_CSS_MAP[typography.measureWidth] }}
            >
              <EditorContent editor={editor} />
            </div>

            <p className="m-0 mt-6 border-t border-[var(--border-hair)] pt-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
              {editorCopy.importDocxOrMdHint}
            </p>
          </div>

          {/* Live Preview Canvas (`viewMode === "split"` on desktop OR `mobilePane === "preview"` on `< 1024px`) */}
          {viewMode === "split" || mobilePane === "preview" ? (
            <div
              data-zone="works"
              data-standard-paper="false"
              className={`border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-5 sm:p-8 ${
                viewMode === "split" ? "block" : "block lg:hidden"
              }`}
            >
              {compiledPreviewCss ? <style>{compiledPreviewCss}</style> : null}
              <div
                className="work-skin-canvas mx-auto w-full"
                data-layout-preset={layoutPreset}
                style={previewCanvasStyle}
              >
                <div className="mb-4 border-b border-[var(--border-hair)] pb-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  实时排印预览 · {studioCopy.presets[layoutPreset].name}
                  {motifTag ? ` · ${motifTag}` : ""}
                </div>
                <h1 className="m-0 mb-3 font-[family-name:var(--font-display-serif)] text-[1.75rem] font-normal text-[var(--ws-ink)]">
                  {title.trim() || studioCopy.newWorkTitle}
                </h1>
                {subtitleHook ? (
                  <p className="mb-6 pl-[2em] font-[family-name:var(--font-marginalia)] text-[0.94rem] text-[var(--ws-ink-soft)]">
                    {subtitleHook}
                  </p>
                ) : null}
                <div
                  className="ps-prose ps-work-body"
                  data-paragraph-mode={typography.indentMode}
                  dangerouslySetInnerHTML={{ __html: contentHtml }}
                />
              </div>
            </div>
          ) : null}
        </div>

        {/* Desktop Right Inspector Dock (`>= 1280px`) */}
        {drawerOpenDesktop ? (
          <aside className="hidden w-[360px] shrink-0 border border-[var(--border-hair)] bg-[var(--bg-sheet)] xl:block">
            <StudioSkinDrawer {...drawerProps} />
          </aside>
        ) : null}
      </div>

      {/* Responsive Overlay Drawer for `< 1280px` */}
      <PaperDrawer
        open={drawerOpenMobile}
        onClose={() => setDrawerOpenMobile(false)}
        title={studioCopy.toolbarDrawerToggle}
        side="right"
      >
        <StudioSkinDrawer {...drawerProps} />
      </PaperDrawer>
    </div>
  );
}
