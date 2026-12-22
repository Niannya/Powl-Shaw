"use client";

/**
 * Refactoring UI Constraint Brief (`AdminCopyClient` — Full-Site Visual Copy Atlas):
 * - Primary content: 3-tier Site Page Tree (`全局框架 / 公开主站页面 / 个人与后台工作台`) + Interactive Visual Page Layout Blueprint + Region-Grouped Copy Cards.
 * - Secondary content: Status filter pills (`全部 / 待修改 / 已自定义 / 未保存`), global search bar, pending-pages quick-jump strip, live route preview links.
 * - Tertiary content: Variable placeholder badges (`{count}`), technical key reveal, character counters, legacy archived keys.
 * - Single primary CTA: `<ArictiaButton tone="zone">` ("保存全部修改").
 */
import { useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  COPY_OVERRIDE_KEYS,
  MAX_COPY_OVERRIDE_LENGTH,
  PROLOGUE_EPIGRAPH_LEAD,
  SAFE_PROLOGUE_AUDIO_KEY_REGEX,
  type CopyOverrideKey,
  type CopyOverridesMap,
} from "@powlshaw/contracts";
import { isCapacitorNative } from "@/lib/ui/native-bridge";
import {
  ALL_COPY_ATLAS_ENTRIES,
  COPY_PAGE_SPECS,
  COPY_TIERS,
  EXTENDED_COPY_KEYS,
  type CopyAtlasEntry,
  type CopyPageSpec,
  type CopyRegionSpec,
  type ExtendedCopyOverridesMap,
} from "@/config/copy-atlas";
import { PROLOGUE_CURATED_EPIGRAPH_POOL } from "@/config/site-copy";
import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { DeskAdminShell, managementTabs } from "@/components/desk/DeskAdminShell";
import {
  ArictiaButton,
  EmptyState,
  HairlineInput,
  HairlineTextarea,
  Icon,
  IndexTab,
  PaperButton,
  SectionRule,
  StatusNotice,
} from "@/components/primitives";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import {
  saveCopyPendingKeysAction,
  savePrologueSettingsAction,
  saveUnifiedSiteCopyAction,
} from "@/server/actions/site-config";

type CopyAdminTabKey = "overrides" | "epigraphs" | "audio";
type CopyStatusFilter = "all" | "pending" | "customized" | "dirty";

interface FeedbackState {
  readonly variant: "success" | "error" | "info";
  readonly message: string;
}

export interface AdminCopyClientProps {
  readonly actor: {
    readonly username: string;
    readonly role: "admin" | "curator" | "member";
  };
  readonly initialOverrides: CopyOverridesMap;
  readonly initialExtendedOverrides?: ExtendedCopyOverridesMap;
  readonly initialPendingKeys?: readonly string[];
  readonly initialEpigraphs: readonly string[];
  readonly initialAudioAssetKey: string | null;
  readonly builtInAudioPath: string;
}

interface EpigraphRow {
  readonly id: string;
  readonly text: string;
}

function normalizeEpigraphLine(raw: string): string {
  const trimmed = raw.trim();
  const smartQuoted = `“${PROLOGUE_EPIGRAPH_LEAD}”`;
  const straightQuoted = `"${PROLOGUE_EPIGRAPH_LEAD}"`;
  if (trimmed.startsWith(smartQuoted)) {
    return `${PROLOGUE_EPIGRAPH_LEAD}${trimmed.slice(smartQuoted.length).trimStart()}`;
  }
  if (trimmed.startsWith(straightQuoted)) {
    return `${PROLOGUE_EPIGRAPH_LEAD}${trimmed.slice(straightQuoted.length).trimStart()}`;
  }
  return trimmed;
}

function buildInitialDraftMap(
  coreOverrides: CopyOverridesMap,
  extendedOverrides: ExtendedCopyOverridesMap,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of ALL_COPY_ATLAS_ENTRIES) {
    out[entry.key] =
      entry.source === "core"
        ? (coreOverrides[entry.key as CopyOverrideKey] ?? "")
        : (extendedOverrides[entry.key] ?? "");
  }
  return out;
}

function spanClass(span: CopyRegionSpec["span"]): string {
  switch (span) {
    case 4:
      return "col-span-12 sm:col-span-4";
    case 6:
      return "col-span-12 sm:col-span-6";
    case 8:
      return "col-span-12 sm:col-span-8";
    default:
      return "col-span-12";
  }
}

export function AdminCopyClient({
  actor,
  initialOverrides,
  initialExtendedOverrides = {},
  initialPendingKeys = [],
  initialEpigraphs,
  initialAudioAssetKey,
  builtInAudioPath,
}: Readonly<AdminCopyClientProps>) {
  const catalog = useSiteCopy();
  const formCopy = useExtraCopy("forms");
  const admin = useExtraCopy("adminDesk");
  const p2Copy = useExtraCopy("p2");
  const p3Copy = useExtraCopy("p3");
  const isNative = useSyncExternalStore(
    () => () => {},
    isCapacitorNative,
    () => false,
  );
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<CopyAdminTabKey>("overrides");
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  // Unified copy overrides state (core + extended)
  const [draftMap, setDraftMap] = useState<Record<string, string>>(() =>
    buildInitialDraftMap(initialOverrides, initialExtendedOverrides),
  );
  const [coreBaseline, setCoreBaseline] = useState<CopyOverridesMap>(initialOverrides);
  const [extBaseline, setExtBaseline] =
    useState<ExtendedCopyOverridesMap>(initialExtendedOverrides);
  const [savingOverrides, setSavingOverrides] = useState(false);

  // Shared "待修改" review checklist state (persisted in DB)
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(
    () => new Set(initialPendingKeys),
  );
  const [savingPending, setSavingPending] = useState(false);

  // Visual Explorer state
  const [selectedPageId, setSelectedPageId] = useState<string>("page-home");
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<CopyStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showTechKeys, setShowTechKeys] = useState(false);

  // Prologue epigraphs & audio state
  const [epigraphRows, setEpigraphRows] = useState<EpigraphRow[]>(() =>
    (initialEpigraphs.length > 0 ? initialEpigraphs : PROLOGUE_CURATED_EPIGRAPH_POOL).map(
      (text, idx) => ({ id: `epi-init-${idx}`, text }),
    ),
  );
  const [nextRowSeq, setNextRowSeq] = useState(() => initialEpigraphs.length + 100);
  const [audioAssetInput, setAudioAssetInput] = useState(initialAudioAssetKey ?? "");
  const [checkedSettings, setCheckedSettings] = useState(false);
  const [savingPrologue, setSavingPrologue] = useState(false);

  const normalizedPool = epigraphRows.map((row) => normalizeEpigraphLine(row.text));
  const epigraphIssues = normalizedPool.map((line, index) => {
    if (!line) return formCopy.required;
    if (Array.from(line).length > 120) return formCopy.tooLong(120);
    const first = normalizedPool.indexOf(line);
    return first === index ? null : formCopy.epigraphRepeat(first + 1);
  });
  const trimmedAudio = audioAssetInput.trim();
  const invalidAudio = Boolean(trimmedAudio && !SAFE_PROLOGUE_AUDIO_KEY_REGEX.test(trimmedAudio));

  const baselineValueFor = (entry: CopyAtlasEntry): string =>
    entry.source === "core"
      ? (coreBaseline[entry.key as CopyOverrideKey] ?? "")
      : (extBaseline[entry.key] ?? "");

  // Compute per-page & global stats in one pass
  const stats = useMemo(() => {
    const byPage = new Map<
      string,
      { total: number; customized: number; pending: number; dirty: number }
    >();
    const byRegion = new Map<
      string,
      { total: number; customized: number; pending: number; sample: string }
    >();
    let totalActive = 0;
    let totalCustomized = 0;
    let totalPending = 0;
    let totalDirty = 0;

    for (const entry of ALL_COPY_ATLAS_ENTRIES) {
      const draftVal = (draftMap[entry.key] ?? "").trim();
      const baseVal = baselineValueFor(entry).trim();
      const isCustomized = draftVal.length > 0;
      const isDirty = draftVal !== baseVal;
      const isPending = pendingKeys.has(entry.key);

      if (!entry.inactive) {
        totalActive += 1;
        if (isCustomized) totalCustomized += 1;
        if (isPending) totalPending += 1;
      }
      if (isDirty) totalDirty += 1;

      const ps = byPage.get(entry.pageId) ?? { total: 0, customized: 0, pending: 0, dirty: 0 };
      ps.total += 1;
      if (isCustomized) ps.customized += 1;
      if (isPending) ps.pending += 1;
      if (isDirty) ps.dirty += 1;
      byPage.set(entry.pageId, ps);

      const rk = `${entry.pageId}::${entry.sectionId}`;
      const rs = byRegion.get(rk) ?? {
        total: 0,
        customized: 0,
        pending: 0,
        sample: draftVal || entry.defaultText,
      };
      rs.total += 1;
      if (isCustomized) rs.customized += 1;
      if (isPending) rs.pending += 1;
      byRegion.set(rk, rs);
    }

    return { byPage, byRegion, totalActive, totalCustomized, totalPending, totalDirty };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftMap, coreBaseline, extBaseline, pendingKeys]);

  const pageMap = useMemo(() => new Map(COPY_PAGE_SPECS.map((p) => [p.id, p])), []);
  const selectedPage: CopyPageSpec = pageMap.get(selectedPageId) ?? COPY_PAGE_SPECS[0]!;

  const pendingPages = useMemo(
    () =>
      COPY_PAGE_SPECS.filter((p) => (stats.byPage.get(p.id)?.pending ?? 0) > 0).map((p) => ({
        page: p,
        count: stats.byPage.get(p.id)?.pending ?? 0,
      })),
    [stats.byPage],
  );

  const isGlobalSearch = searchQuery.trim().length > 0;

  const visibleEntries = useMemo(() => {
    const terms = searchQuery.trim().toLowerCase().split(/\s+/u).filter(Boolean);

    return ALL_COPY_ATLAS_ENTRIES.filter((entry) => {
      const draftVal = (draftMap[entry.key] ?? "").trim();
      const baseVal = baselineValueFor(entry).trim();
      const isCustomized = draftVal.length > 0;
      const isDirty = draftVal !== baseVal;
      const isPending = pendingKeys.has(entry.key);

      if (statusFilter === "pending" && !isPending) return false;
      if (statusFilter === "customized" && !isCustomized) return false;
      if (statusFilter === "dirty" && !isDirty) return false;

      if (isGlobalSearch) {
        const page = pageMap.get(entry.pageId);
        const regionLabel = page?.wireframe.flat().find((r) => r.id === entry.sectionId)?.label;
        const haystack = [
          page?.title,
          page?.route,
          regionLabel,
          entry.label,
          entry.defaultText,
          draftVal,
          entry.key,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return terms.every((t) => haystack.includes(t));
      }

      if (entry.pageId !== selectedPage.id) return false;
      if (selectedRegionId !== null && entry.sectionId !== selectedRegionId) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    draftMap,
    coreBaseline,
    extBaseline,
    pendingKeys,
    statusFilter,
    searchQuery,
    isGlobalSearch,
    selectedPage.id,
    selectedRegionId,
    pageMap,
  ]);

  // Group visible entries by page + region so editors always see exact spatial context
  const groupedSections = useMemo(() => {
    const map = new Map<
      string,
      {
        readonly page: CopyPageSpec;
        readonly region: CopyRegionSpec;
        readonly items: CopyAtlasEntry[];
      }
    >();
    for (const entry of visibleEntries) {
      const page = pageMap.get(entry.pageId);
      if (!page) continue;
      const region = page.wireframe.flat().find((r) => r.id === entry.sectionId) ??
        page.wireframe[0]?.[0] ?? {
          id: entry.sectionId,
          label: entry.sectionId,
          hint: "",
        };
      const groupKey = `${page.id}::${region.id}`;
      const existing = map.get(groupKey);
      if (existing) existing.items.push(entry);
      else map.set(groupKey, { page, region, items: [entry] });
    }
    return [...map.values()];
  }, [visibleEntries, pageMap]);

  const persistPendingSet = async (nextSet: Set<string>, successMsg?: string) => {
    setPendingKeys(nextSet);
    setSavingPending(true);
    try {
      const result = await saveCopyPendingKeysAction([...nextSet]);
      if (!result.ok) {
        setPendingKeys(pendingKeys);
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setPendingKeys(new Set(result.data.pendingKeys));
      if (successMsg) setFeedback({ variant: "info", message: successMsg });
    } catch {
      setPendingKeys(pendingKeys);
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setSavingPending(false);
    }
  };

  const toggleSinglePending = (key: string) => {
    const next = new Set(pendingKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    void persistPendingSet(next);
  };

  const togglePagePending = (page: CopyPageSpec, markAll: boolean) => {
    const next = new Set(pendingKeys);
    const pageKeys = ALL_COPY_ATLAS_ENTRIES.filter((e) => e.pageId === page.id && !e.inactive).map(
      (e) => e.key,
    );
    for (const k of pageKeys) {
      if (markAll) next.add(k);
      else next.delete(k);
    }
    void persistPendingSet(
      next,
      markAll
        ? `已将「${page.title}」全部 ${pageKeys.length} 条文案标记为待修改。`
        : `已清除「${page.title}」的待修改标记。`,
    );
  };

  const handleSaveAllOverrides = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingOverrides) return;

    const corePayload: Partial<Record<CopyOverrideKey, string>> = {};
    const extPayload: Record<string, string> = {};

    for (const key of COPY_OVERRIDE_KEYS) {
      const trimmed = (draftMap[key] ?? "").trim();
      if (!trimmed) continue;
      if (trimmed.length > MAX_COPY_OVERRIDE_LENGTH) {
        setFeedback({
          variant: "error",
          message: `「${key}」${formCopy.tooLong(MAX_COPY_OVERRIDE_LENGTH)}`,
        });
        return;
      }
      corePayload[key] = trimmed;
    }

    for (const key of EXTENDED_COPY_KEYS) {
      const trimmed = (draftMap[key] ?? "").trim();
      if (!trimmed) continue;
      if (trimmed.length > MAX_COPY_OVERRIDE_LENGTH) {
        setFeedback({
          variant: "error",
          message: `「${key}」${formCopy.tooLong(MAX_COPY_OVERRIDE_LENGTH)}`,
        });
        return;
      }
      extPayload[key] = trimmed;
    }

    setFeedback(null);
    setSavingOverrides(true);
    try {
      const result = await saveUnifiedSiteCopyAction({
        coreOverrides: corePayload,
        extendedOverrides: extPayload,
        coreBaseline,
        extendedBaseline: extBaseline,
      });
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setCoreBaseline(result.data.coreOverrides);
      setExtBaseline(result.data.extendedOverrides);
      setDraftMap(buildInitialDraftMap(result.data.coreOverrides, result.data.extendedOverrides));
      setFeedback({ variant: "success", message: p3Copy.adminP3.copySavedNotice });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setSavingOverrides(false);
    }
  };

  const handleSwitchTab = (tab: CopyAdminTabKey) => {
    setActiveTab(tab);
    setFeedback(null);
  };

  const handleAddEpigraph = () => {
    if (epigraphRows.length >= 200) return;
    const seq = nextRowSeq + 1;
    setNextRowSeq(seq);
    setEpigraphRows((prev) => [...prev, { id: `epi-${seq}`, text: PROLOGUE_EPIGRAPH_LEAD }]);
  };

  const handleLoadCuratedEpigraphs = () => {
    const base = nextRowSeq + 1;
    setNextRowSeq(base + PROLOGUE_CURATED_EPIGRAPH_POOL.length);
    setEpigraphRows(
      PROLOGUE_CURATED_EPIGRAPH_POOL.map((line, idx) => ({
        id: `epi-curated-${base + idx}`,
        text: line,
      })),
    );
    setFeedback(null);
  };

  const handleMoveEpigraph = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= epigraphRows.length) return;
    setEpigraphRows((prev) => {
      const next = [...prev];
      const currentItem = next[index];
      const targetItem = next[target];
      if (!currentItem || !targetItem) return prev;
      next[index] = targetItem;
      next[target] = currentItem;
      return next;
    });
  };

  const handleRemoveEpigraph = (index: number) => {
    if (epigraphRows.length <= 1) return;
    setEpigraphRows((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSavePrologueSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingPrologue) return;

    setCheckedSettings(true);
    if (normalizedPool.length < 1 || normalizedPool.length > 200) {
      setFeedback({ variant: "error", message: formCopy.epigraphCount });
      return;
    }
    const issueIndex = epigraphIssues.findIndex(Boolean);
    if (issueIndex !== -1 || invalidAudio) {
      setFeedback(null);
      setActiveTab(issueIndex !== -1 ? "epigraphs" : "audio");
      const id = issueIndex !== -1 ? `epigraph-${issueIndex}` : "prologue-audio";
      window.requestAnimationFrame(() => document.getElementById(id)?.focus());
      return;
    }
    const audioAssetKey = trimmedAudio.length > 0 ? trimmedAudio : null;

    setFeedback(null);
    setSavingPrologue(true);
    try {
      const result = await savePrologueSettingsAction({
        epigraphs: normalizedPool,
        audioAssetKey,
      });
      if (!result.ok) {
        const detail =
          result.error.fieldErrors?.["epigraphs"]?.[0] ??
          result.error.fieldErrors?.["audioAssetKey"]?.[0] ??
          result.error.message;
        setFeedback({ variant: "error", message: detail });
        return;
      }
      setEpigraphRows((prev) =>
        result.data.epigraphs.map((line, idx) => ({
          id: prev[idx]?.id ?? `epi-saved-${idx}`,
          text: line,
        })),
      );
      setCheckedSettings(false);
      setAudioAssetInput(result.data.audioAssetKey ?? "");
      setFeedback({ variant: "success", message: p3Copy.adminP3.epigraphSavedNotice });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: p2Copy.auth.errorNetwork });
    } finally {
      setSavingPrologue(false);
    }
  };

  const selectedPageStats = stats.byPage.get(selectedPage.id) ?? {
    total: 0,
    customized: 0,
    pending: 0,
    dirty: 0,
  };

  return (
    <DeskAdminShell
      activeSection="copy"
      role={actor.role}
      username={actor.username}
      title={catalog.desk.admin.copyOverridesHeading}
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />

      <div role="tablist" aria-label={p3Copy.adminP3.copyPageTitle} className={managementTabs}>
        <IndexTab
          active={activeTab === "overrides"}
          count={stats.totalActive}
          onClick={() => handleSwitchTab("overrides")}
        >
          全站文案地图
        </IndexTab>
        <IndexTab
          active={activeTab === "epigraphs"}
          count={epigraphRows.length}
          onClick={() => handleSwitchTab("epigraphs")}
        >
          {admin.epigraphs}
        </IndexTab>
        <IndexTab active={activeTab === "audio"} onClick={() => handleSwitchTab("audio")}>
          {admin.audio}
        </IndexTab>
      </div>

      {feedback ? (
        <StatusNotice variant={feedback.variant} className="mb-5">
          {feedback.message}
        </StatusNotice>
      ) : null}

      {activeTab === "overrides" ? (
        <div role="tabpanel" aria-label="全站文案地图">
          <form onSubmit={(e) => void handleSaveAllOverrides(e)} noValidate className="space-y-5">
            {/* Sticky Global Command Bar: Search + Status Filter + Save */}
            <div className="z-20 space-y-3 border-y border-[var(--border-hair)] bg-[var(--surface-admin-sticky)] py-3 lg:sticky lg:top-[var(--header-main-h)]">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                <div className="min-w-0 flex-1">
                  <HairlineInput
                    type="search"
                    label="全局检索页面、区域或文案"
                    placeholder="搜页面名、路径（如 /salon/folios）、区块或任意现有文案……"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={showTechKeys}
                      onChange={(e) => setShowTechKeys(e.target.checked)}
                      className="h-4 w-4 accent-[var(--ink-primary)]"
                    />
                    <span>显示技术键名</span>
                  </label>
                  <ArictiaButton type="submit" tone="zone" disabled={savingOverrides}>
                    {savingOverrides
                      ? catalog.chrome.status.loadingDelayed
                      : stats.totalDirty > 0
                        ? `保存全部修改（${stats.totalDirty}）`
                        : "保存全部修改"}
                  </ArictiaButton>
                </div>
              </div>

              {/* Status Filter Pills */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { id: "all", label: "全部文案", count: stats.totalActive },
                      { id: "pending", label: "待修改", count: stats.totalPending },
                      { id: "customized", label: "已自定义", count: stats.totalCustomized },
                      { id: "dirty", label: "本次未保存", count: stats.totalDirty },
                    ] as const
                  ).map((pill) => {
                    const active = statusFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setStatusFilter(pill.id)}
                        className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 border px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                          active
                            ? pill.id === "pending"
                              ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                              : "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                            : "border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        <span>{pill.label}</span>
                        <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                          {pill.count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {(searchQuery || statusFilter !== "all" || selectedRegionId !== null) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setStatusFilter("all");
                      setSelectedRegionId(null);
                    }}
                    className="inline-flex min-h-[36px] cursor-pointer items-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)] underline underline-offset-4 hover:text-[var(--ink-primary)] [@media(pointer:coarse)]:min-h-[44px]"
                  >
                    重置筛选
                  </button>
                )}
              </div>
            </div>

            {/* Pending-Pages Quick Overview Strip ("哪些页面的文案有待修改") */}
            {pendingPages.length > 0 ? (
              <div className="border border-[var(--border-hair)] border-l-2 border-l-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                    有待修改文案的页面（{pendingPages.length}）：
                  </span>
                  {pendingPages.map(({ page, count }) => (
                    <button
                      key={page.id}
                      type="button"
                      onClick={() => {
                        setSelectedPageId(page.id);
                        setSelectedRegionId(null);
                        setSearchQuery("");
                        setStatusFilter("pending");
                      }}
                      className="inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] hover:border-[var(--accent-vermilion)] hover:text-[var(--accent-vermilion-ink)] [@media(pointer:coarse)]:min-h-[44px]"
                    >
                      <span>{page.title}</span>
                      <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--accent-vermilion-ink)] tabular-nums">
                        {count}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Mobile Page Tree Selector (`< 1024px`) */}
            <div className="lg:hidden">
              <label
                htmlFor="mobile-copy-page-select"
                className="mb-1.5 block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]"
              >
                选择要管理的站点页面
              </label>
              <select
                id="mobile-copy-page-select"
                value={selectedPage.id}
                onChange={(e) => {
                  setSelectedPageId(e.target.value);
                  setSelectedRegionId(null);
                  setSearchQuery("");
                }}
                className="min-h-[44px] w-full border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[13px] max-sm:text-[16px] font-medium text-[var(--ink-primary)]"
              >
                {COPY_TIERS.map((tier) => (
                  <optgroup key={tier.id} label={tier.label}>
                    {COPY_PAGE_SPECS.filter((p) => p.tier === tier.id).map((page) => {
                      const ps = stats.byPage.get(page.id);
                      const pendingTag = ps?.pending ? ` · 待改 ${ps.pending}` : "";
                      return (
                        <option key={page.id} value={page.id}>
                          {page.title}（{page.route} · {ps?.total ?? 0} 条{pendingTag}）
                        </option>
                      );
                    })}
                  </optgroup>
                ))}
              </select>
            </div>

            {/* Desktop Two-Column Visual Explorer: Left 3-Tier Site Page Tree + Right Visual Page Map & Editor */}
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[264px_minmax(0,1fr)]">
              {/* Left Persistent 3-Tier Site Page Tree (`>= 1024px`) */}
              <aside
                aria-label="站点页面分级目录"
                className="sticky top-[calc(var(--header-main-h)+8.5rem)] hidden max-h-[calc(100dvh-var(--header-main-h)-10rem)] space-y-4 overflow-y-auto border border-[var(--border-hair)] bg-[var(--surface-admin-sidebar)] p-3 lg:block"
              >
                {COPY_TIERS.map((tier) => {
                  const tierPages = COPY_PAGE_SPECS.filter((p) => p.tier === tier.id);
                  return (
                    <div key={tier.id}>
                      <div className="mb-1.5 flex items-baseline justify-between px-2">
                        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.06em] text-[var(--ink-muted)]">
                          {tier.label}
                        </span>
                        <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                          {tierPages.length} 页
                        </span>
                      </div>
                      <ul className="m-0 list-none space-y-0.5 p-0">
                        {tierPages.map((page) => {
                          const ps = stats.byPage.get(page.id) ?? {
                            total: 0,
                            customized: 0,
                            pending: 0,
                            dirty: 0,
                          };
                          const active = !isGlobalSearch && selectedPage.id === page.id;
                          return (
                            <li key={page.id}>
                              <button
                                type="button"
                                aria-current={active ? "page" : undefined}
                                onClick={() => {
                                  setSelectedPageId(page.id);
                                  setSelectedRegionId(null);
                                  setSearchQuery("");
                                }}
                                className={`flex w-full cursor-pointer flex-col gap-0.5 border-0 border-l-2 px-2.5 py-2 text-left transition-colors duration-[120ms] ${
                                  active
                                    ? "border-l-[var(--accent-vermilion)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-[var(--shadow-sheet-subtle)]"
                                    : "border-l-transparent bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                                }`}
                              >
                                <div className="flex w-full items-center justify-between gap-1.5">
                                  <span className="truncate font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
                                    {page.title}
                                  </span>
                                  <span className="inline-flex shrink-0 items-center gap-1 font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                                    {ps.pending > 0 ? (
                                      <span className="border border-[var(--accent-vermilion)] px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                                        待 {ps.pending}
                                      </span>
                                    ) : null}
                                    {ps.dirty > 0 ? (
                                      <span className="text-[var(--ink-primary)]">*{ps.dirty}</span>
                                    ) : null}
                                    <span className="text-[var(--ink-muted)]">{ps.total}</span>
                                  </span>
                                </div>
                                <span className="truncate font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                                  {page.route}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </aside>

              {/* Right Workspace: Selected Page Blueprint + Section-Grouped Copy Cards */}
              <div className="min-w-0 space-y-5">
                {!isGlobalSearch ? (
                  <section
                    data-zone={selectedPage.zone}
                    aria-label={`${selectedPage.title}页面结构定位`}
                    className="space-y-4 border border-[var(--border-hair)] border-t-2 border-t-[var(--zone-accent)] bg-[var(--bg-sheet)] p-4 sm:p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-baseline gap-2.5">
                          <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[1.22rem] font-normal text-[var(--ink-primary)]">
                            {selectedPage.title}
                          </h2>
                          <code className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-secondary)]">
                            {selectedPage.route}
                          </code>
                        </div>
                        <p className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium leading-[1.6] text-[var(--ink-secondary)]">
                          {selectedPage.summary}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {selectedPage.liveHref ? (
                          <Link
                            href={selectedPage.liveHref}
                            {...(isNative ? {} : { target: "_blank", rel: "noopener noreferrer" })}
                            className="inline-flex min-h-[38px] items-center gap-1 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] no-underline hover:border-[var(--zone-accent)] hover:text-[var(--zone-accent-ink)] [@media(pointer:coarse)]:min-h-[44px]"
                          >
                            <span>前往真页核对</span>
                            <Icon name="arrow-up-right" size={13} />
                          </Link>
                        ) : null}

                        {selectedPage.tier !== "archived" ? (
                          <PaperButton
                            variant="secondary"
                            disabled={savingPending}
                            onClick={() =>
                              togglePagePending(selectedPage, selectedPageStats.pending === 0)
                            }
                          >
                            {selectedPageStats.pending > 0 ? "清除本页待改" : "标为待修改页"}
                          </PaperButton>
                        ) : null}
                      </div>
                    </div>

                    {/* Interactive Visual Page Wireframe / Region Map */}
                    <div className="space-y-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                          页面区域结构图（点击区块直接筛选该区域文案）
                        </span>
                        {selectedRegionId !== null ? (
                          <button
                            type="button"
                            onClick={() => setSelectedRegionId(null)}
                            className="cursor-pointer border-0 bg-transparent p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--zone-accent-ink)] underline underline-offset-4"
                          >
                            查看本页全部区域（{selectedPageStats.total}）
                          </button>
                        ) : (
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                            共 {selectedPageStats.total} 条 · 已改 {selectedPageStats.customized} ·
                            待改 {selectedPageStats.pending}
                          </span>
                        )}
                      </div>

                      <div className="space-y-2">
                        {selectedPage.wireframe.map((row, rowIdx) => (
                          <div key={rowIdx} className="grid grid-cols-12 gap-2">
                            {row.map((region) => {
                              const rk = `${selectedPage.id}::${region.id}`;
                              const rs = stats.byRegion.get(rk) ?? {
                                total: 0,
                                customized: 0,
                                pending: 0,
                                sample: "",
                              };
                              const active = selectedRegionId === region.id;
                              return (
                                <button
                                  key={region.id}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() =>
                                    setSelectedRegionId((prev) =>
                                      prev === region.id ? null : region.id,
                                    )
                                  }
                                  className={`${spanClass(region.span)} flex min-h-[68px] cursor-pointer flex-col justify-between gap-1.5 border p-3 text-left transition-colors duration-[120ms] ${
                                    active
                                      ? "border-[var(--zone-accent)] border-l-2 bg-[var(--bg-sheet)] shadow-[var(--shadow-sheet-subtle)]"
                                      : "border-[var(--border-hair)] bg-[var(--bg-sheet)] hover:border-[var(--border-control)]"
                                  }`}
                                >
                                  <div className="flex w-full items-baseline justify-between gap-2">
                                    <span
                                      className={`font-[family-name:var(--font-ui)] text-[12.5px] font-medium ${
                                        active
                                          ? "text-[var(--zone-accent-ink)]"
                                          : "text-[var(--ink-primary)]"
                                      }`}
                                    >
                                      {region.label}
                                    </span>
                                    <span className="inline-flex shrink-0 items-center gap-1.5 font-[family-name:var(--font-mono)] text-[12px] tabular-nums">
                                      {rs.pending > 0 ? (
                                        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                                          待 {rs.pending}
                                        </span>
                                      ) : null}
                                      {rs.customized > 0 ? (
                                        <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                                          改 {rs.customized}
                                        </span>
                                      ) : null}
                                      <span className="text-[var(--ink-muted)]">{rs.total}</span>
                                    </span>
                                  </div>
                                  <span className="line-clamp-1 font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-muted)]">
                                    {region.hint}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  </section>
                ) : (
                  <p
                    role="status"
                    className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-secondary)]"
                  >
                    全站检索「{searchQuery.trim()}」命中 {visibleEntries.length} 条文案，横跨{" "}
                    {new Set(visibleEntries.map((e) => e.pageId)).size} 个页面。
                  </p>
                )}

                {/* Copy Cards Grouped by Page Section */}
                {groupedSections.length === 0 ? (
                  <EmptyState
                    message={
                      statusFilter === "pending"
                        ? "当前筛选范围内没有标记为「待修改」的文案。"
                        : p3Copy.adminP3.copyNoMatches
                    }
                    action={
                      <PaperButton
                        variant="secondary"
                        onClick={() => {
                          setSearchQuery("");
                          setStatusFilter("all");
                          setSelectedRegionId(null);
                        }}
                      >
                        显示全部文案
                      </PaperButton>
                    }
                  />
                ) : (
                  <div className="space-y-6">
                    {groupedSections.map(({ page, region, items }) => (
                      <section key={`${page.id}::${region.id}`} className="space-y-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border-hair)] pb-2">
                          <div className="flex flex-wrap items-baseline gap-2">
                            {isGlobalSearch ? (
                              <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-2 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                                {page.title}
                              </span>
                            ) : null}
                            <h3 className="m-0 font-[family-name:var(--font-display-serif)] text-[1rem] font-normal text-[var(--ink-primary)]">
                              {region.label}
                            </h3>
                            <span className="font-[family-name:var(--font-ui)] text-[12px] text-[var(--ink-muted)]">
                              {region.hint}
                            </span>
                          </div>
                          <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
                            {items.length} 条
                          </span>
                        </div>

                        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 xl:grid-cols-2">
                          {items.map((entry) => {
                            const currentDraft = draftMap[entry.key] ?? "";
                            const trimmed = currentDraft.trim();
                            const baseVal = baselineValueFor(entry).trim();
                            const isOverridden = trimmed.length > 0;
                            const isDirty = trimmed !== baseVal;
                            const isPending = pendingKeys.has(entry.key);
                            const isTooLong = trimmed.length > MAX_COPY_OVERRIDE_LENGTH;
                            const missingPlaceholders = isOverridden
                              ? entry.placeholders.filter((ph) => !trimmed.includes(`{${ph}}`))
                              : [];
                            const useTextarea =
                              entry.defaultText.length > 26 || currentDraft.length > 26;

                            return (
                              <li
                                key={entry.key}
                                className={`min-w-0 border bg-[var(--bg-sheet)] p-4 [overflow-wrap:anywhere] ${
                                  isPending
                                    ? "border-[var(--border-control)] border-l-2 border-l-[var(--accent-vermilion)]"
                                    : "border-[var(--border-hair)]"
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-primary)]">
                                        {entry.label}
                                      </span>
                                      {isPending ? (
                                        <span className="border border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                                          待修改
                                        </span>
                                      ) : null}
                                      {isDirty ? (
                                        <span className="border border-[var(--ink-primary)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                                          {admin.editing}
                                        </span>
                                      ) : isOverridden ? (
                                        <span className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                                          {admin.copied}
                                        </span>
                                      ) : null}
                                    </div>
                                    {showTechKeys ? (
                                      <code className="block font-[family-name:var(--font-mono)] text-[12px] break-all text-[var(--ink-muted)]">
                                        {entry.key}
                                      </code>
                                    ) : null}
                                  </div>

                                  <div className="flex shrink-0 items-center gap-1.5">
                                    {!entry.inactive ? (
                                      <button
                                        type="button"
                                        disabled={savingPending}
                                        aria-pressed={isPending}
                                        onClick={() => toggleSinglePending(entry.key)}
                                        className={`inline-flex min-h-[34px] cursor-pointer items-center border px-2 font-[family-name:var(--font-ui)] text-[12px] font-medium transition-colors duration-[120ms] [@media(pointer:coarse)]:min-h-[44px] ${
                                          isPending
                                            ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                                            : "border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)]"
                                        }`}
                                      >
                                        {isPending ? "标为已改" : "标记待改"}
                                      </button>
                                    ) : null}

                                    <button
                                      type="button"
                                      disabled={savingOverrides || !isOverridden}
                                      title={p3Copy.adminP3.copyResetSingle}
                                      aria-label={`${entry.label} · ${p3Copy.adminP3.copyResetSingle}`}
                                      onClick={() =>
                                        setDraftMap((prev) => ({ ...prev, [entry.key]: "" }))
                                      }
                                      className="inline-flex min-h-[34px] min-w-[34px] cursor-pointer items-center justify-center border border-[var(--border-hair)] bg-transparent px-2 text-[var(--ink-secondary)] hover:border-[var(--border-control)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:min-h-[44px]"
                                    >
                                      <Icon name="rotate-ccw" size={13} />
                                    </button>
                                  </div>
                                </div>

                                <p className="m-0 mt-2 border-l-2 border-l-[var(--border-hair)] pl-2.5 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.6] text-[var(--ink-secondary)]">
                                  {entry.defaultText}
                                </p>

                                {entry.placeholders.length > 0 ? (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                    <span>动态变量：</span>
                                    {entry.placeholders.map((ph) => (
                                      <code
                                        key={ph}
                                        className="border border-[var(--border-hair)] bg-[var(--bg-whisper)] px-1 font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-primary)]"
                                      >
                                        {`{${ph}}`}
                                      </code>
                                    ))}
                                  </div>
                                ) : null}

                                <div className="mt-2">
                                  {entry.inactive ? (
                                    <p className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] text-[var(--ink-muted)]">
                                      {p3Copy.adminP3.copyInactive}
                                      {currentDraft ? (
                                        <span className="mt-1 block text-[var(--ink-primary)]">
                                          旧自定义值：{currentDraft}
                                        </span>
                                      ) : null}
                                    </p>
                                  ) : useTextarea ? (
                                    <HairlineTextarea
                                      disabled={savingOverrides}
                                      label={entry.label}
                                      rows={2}
                                      maxLength={MAX_COPY_OVERRIDE_LENGTH}
                                      placeholder="留空沿用上方默认文案；输入新文案保存后全站生效"
                                      value={currentDraft}
                                      error={
                                        isTooLong
                                          ? formCopy.tooLong(MAX_COPY_OVERRIDE_LENGTH)
                                          : missingPlaceholders.length > 0
                                            ? `提示：建议保留变量 ${missingPlaceholders.map((p) => `{${p}}`).join("、")}`
                                            : null
                                      }
                                      containerClassName="[&>label]:sr-only"
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setDraftMap((prev) => ({ ...prev, [entry.key]: val }));
                                      }}
                                    />
                                  ) : (
                                    <HairlineInput
                                      disabled={savingOverrides}
                                      label={entry.label}
                                      maxLength={MAX_COPY_OVERRIDE_LENGTH}
                                      placeholder="留空沿用上方默认文案"
                                      value={currentDraft}
                                      error={
                                        isTooLong
                                          ? formCopy.tooLong(MAX_COPY_OVERRIDE_LENGTH)
                                          : missingPlaceholders.length > 0
                                            ? `提示：建议保留变量 ${missingPlaceholders.map((p) => `{${p}}`).join("、")}`
                                            : null
                                      }
                                      containerClassName="[&>label]:sr-only"
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setDraftMap((prev) => ({ ...prev, [entry.key]: val }));
                                      }}
                                    />
                                  )}
                                </div>

                                {!entry.inactive ? (
                                  <p className="m-0 mt-1 text-right font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
                                    {trimmed.length} / {MAX_COPY_OVERRIDE_LENGTH}
                                  </p>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] pt-5">
                  <ArictiaButton type="submit" tone="zone" disabled={savingOverrides}>
                    {savingOverrides
                      ? catalog.chrome.status.loadingDelayed
                      : stats.totalDirty > 0
                        ? `保存全部修改（${stats.totalDirty}）`
                        : "保存全部修改"}
                  </ArictiaButton>
                </div>
              </div>
            </div>
          </form>
        </div>
      ) : null}

      {activeTab === "epigraphs" ? (
        <div role="tabpanel" aria-label={admin.epigraphs}>
          <SectionRule
            eyebrow={catalog.desk.admin.epigraphPoolHeading}
            spacingTop="none"
            trailing={
              <span className="font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
                {epigraphRows.length} / 200
              </span>
            }
          />

          <StatusNotice variant="info" className="mt-5">
            {p3Copy.adminP3.epigraphLeadHint}
          </StatusNotice>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <PaperButton
              variant="primary"
              disabled={epigraphRows.length >= 200}
              onClick={handleAddEpigraph}
            >
              {p3Copy.adminP3.epigraphAddAction}
            </PaperButton>
            <PaperButton variant="secondary" onClick={handleLoadCuratedEpigraphs}>
              {p3Copy.adminP3.epigraphLoadCuratedAction}
            </PaperButton>
          </div>

          <form onSubmit={(e) => void handleSavePrologueSettings(e)} noValidate className="mt-5">
            <ul className="m-0 divide-y divide-[var(--border-hair)] p-0 list-none">
              {epigraphRows.map((row, idx) => {
                const normalizedPreview = normalizedPool[idx] ?? "";
                const hasLead = normalizedPreview.startsWith(PROLOGUE_EPIGRAPH_LEAD);
                const charCount = Array.from(normalizedPreview).length;

                return (
                  <li key={row.id} className="py-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                      <HairlineInput
                        label={`#${idx + 1}`}
                        value={row.text}
                        id={`epigraph-${idx}`}
                        required
                        error={checkedSettings ? (epigraphIssues[idx] ?? null) : null}
                        containerClassName="flex-1"
                        onChange={(e) => {
                          const val = e.target.value;
                          setEpigraphRows((prev) =>
                            prev.map((item) =>
                              item.id === row.id ? { ...item, text: val } : item,
                            ),
                          );
                        }}
                      />

                      <div className="flex items-center gap-1">
                        <span className="mr-2 font-[family-name:var(--font-mono)] text-[12px] tabular-nums text-[var(--ink-muted)]">
                          {charCount} / 120
                        </span>
                        <button
                          type="button"
                          aria-label={`#${idx + 1} ↑`}
                          disabled={idx === 0}
                          onClick={() => handleMoveEpigraph(idx, -1)}
                          className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-transparent text-[var(--ink-primary)] transition-colors duration-[120ms] ease-[var(--ease-editorial)] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ink-muted)]"
                        >
                          <Icon name="arrow-up" size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label={`#${idx + 1} ↓`}
                          disabled={idx === epigraphRows.length - 1}
                          onClick={() => handleMoveEpigraph(idx, 1)}
                          className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-transparent text-[var(--ink-primary)] transition-colors duration-[120ms] ease-[var(--ease-editorial)] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ink-muted)]"
                        >
                          <Icon name="arrow-down" size={14} />
                        </button>
                        <button
                          type="button"
                          aria-label={`#${idx + 1} ✕`}
                          disabled={epigraphRows.length <= 1}
                          onClick={() => handleRemoveEpigraph(idx)}
                          className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center border border-[var(--border-control)] bg-transparent text-[var(--ink-primary)] transition-colors duration-[120ms] ease-[var(--ease-editorial)] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-[var(--ink-muted)]"
                        >
                          <Icon name="x" size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="mt-2 bg-[var(--bg-whisper)] px-3 py-2 font-[family-name:var(--font-marginalia)] text-[0.95rem] leading-[1.7]">
                      {hasLead ? (
                        <>
                          <span className="text-[var(--ink-muted)]">
                            “{PROLOGUE_EPIGRAPH_LEAD}”
                          </span>
                          <span className="text-[var(--ink-primary)]">
                            {normalizedPreview.slice(PROLOGUE_EPIGRAPH_LEAD.length)}
                          </span>
                        </>
                      ) : (
                        <span className="text-[var(--ink-primary)]">
                          {normalizedPreview || "—"}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] pt-5">
              <ArictiaButton type="submit" tone="zone" disabled={savingPrologue}>
                {savingPrologue
                  ? catalog.chrome.status.loadingDelayed
                  : p3Copy.adminP3.epigraphSaveAction}
              </ArictiaButton>
            </div>
          </form>
        </div>
      ) : null}

      {activeTab === "audio" ? (
        <div role="tabpanel" aria-label={admin.audio}>
          <SectionRule eyebrow={catalog.desk.admin.prologueAudioHeading} spacingTop="none" />

          <form onSubmit={(e) => void handleSavePrologueSettings(e)} noValidate className="mt-5">
            <HairlineInput
              id="prologue-audio"
              label={p3Copy.adminP3.audioKeyLabel}
              error={checkedSettings && invalidAudio ? formCopy.audioKey : null}
              placeholder={p3Copy.adminP3.audioKeyPlaceholder}
              maxLength={256}
              value={audioAssetInput}
              onChange={(e) => setAudioAssetInput(e.target.value)}
              className="font-[family-name:var(--font-mono)]"
            />

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <PaperButton variant="secondary" onClick={() => setAudioAssetInput(builtInAudioPath)}>
                <Icon name="music" size={14} />
                <span>{p3Copy.adminP3.audioUseBuiltInAction}</span>
              </PaperButton>
              <PaperButton variant="secondary" onClick={() => setAudioAssetInput("")}>
                {p3Copy.adminP3.audioClearAction}
              </PaperButton>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] pt-5">
              <ArictiaButton type="submit" tone="zone" disabled={savingPrologue}>
                {savingPrologue
                  ? catalog.chrome.status.loadingDelayed
                  : p3Copy.adminP3.epigraphSaveAction}
              </ArictiaButton>
            </div>
          </form>
        </div>
      ) : null}
    </DeskAdminShell>
  );
}
