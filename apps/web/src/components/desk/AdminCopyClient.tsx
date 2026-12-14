"use client";

import { FORM_COPY } from "@/config/form-copy";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
import { useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  COPY_OVERRIDE_KEYS,
  MAX_COPY_OVERRIDE_LENGTH,
  PROLOGUE_EPIGRAPH_LEAD,
  SAFE_PROLOGUE_AUDIO_KEY_REGEX,
  type CopyOverrideKey,
  type CopyOverridesMap,
} from "@powlshaw/contracts";
import { DeskAdminShell, managementTabs } from "@/components/desk/DeskAdminShell";
import {
  ArictiaButton,
  EmptyState,
  HairlineInput,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  IndexTab,
  PaperButton,
  SectionRule,
  StatusNotice,
} from "@/components/primitives";
import { RouteHeadingFocus } from "@/components/primitives/RouteHeadingFocus";
import {
  ADMIN_DESK_COPY as admin,
  getSiteCopyByKey,
  INACTIVE_COPY_KEYS,
  P2_UI_COPY,
  P3_UI_COPY,
  PROLOGUE_CURATED_EPIGRAPH_POOL,
  SITE_COPY,
} from "@/config/site-copy";
import {
  savePrologueSettingsAction,
  saveSiteCopyOverridesAction,
} from "@/server/actions/site-config";

type CopyAdminTabKey = "overrides" | "epigraphs" | "audio";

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
  readonly initialEpigraphs: readonly string[];
  readonly initialAudioAssetKey: string | null;
  readonly builtInAudioPath: string;
}

interface EpigraphRow {
  readonly id: string;
  readonly text: string;
}

interface CopyGroup {
  readonly id: string;
  readonly label: string;
  readonly prefixes: readonly string[];
}

const COPY_GROUPS: readonly CopyGroup[] = [
  { id: "prologue", label: "门廊扉页", prefixes: ["prologue."] },
  { id: "chrome", label: "顶栏与页脚", prefixes: ["chrome."] },
  { id: "home", label: "首页", prefixes: ["pages.home."] },
  { id: "powlshaw", label: "正赛与活动", prefixes: ["pages.powlshaw.", "pages.events."] },
  { id: "reviews", label: "评议与提问箱", prefixes: ["pages.reviews."] },
  { id: "reading", label: "共读室", prefixes: ["pages.reading."] },
  { id: "lab", label: "实验室", prefixes: ["pages.lab."] },
  { id: "salon", label: "展厅", prefixes: ["pages.salon.", "empty.salon"] },
  { id: "wander", label: "空房间与检索", prefixes: ["pages.wander.", "pages.search."] },
  {
    id: "works",
    label: "作品与作者",
    prefixes: ["pages.work.", "pages.authorProfile.", "pages.about.", "pages.auth."],
  },
  { id: "desk", label: "后台与空态提示", prefixes: ["desk.", "pages.inbox.", "empty.", "errors."] },
  { id: "history", label: "历史文案", prefixes: [] },
];

const fieldLabels: Partial<Record<CopyOverrideKey, string>> = P3_UI_COPY.adminP3.copyFieldLabels;

function groupIdForCopyKey(key: CopyOverrideKey): string {
  if (INACTIVE_COPY_KEYS.has(key)) return "history";
  for (const group of COPY_GROUPS) {
    if (group.prefixes.some((prefix) => key.startsWith(prefix))) {
      return group.id;
    }
  }
  return "desk";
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

function buildInitialDraftOverrides(overrides: CopyOverridesMap): Record<CopyOverrideKey, string> {
  const out = {} as Record<CopyOverrideKey, string>;
  for (const key of COPY_OVERRIDE_KEYS) {
    out[key] = overrides[key] ?? "";
  }
  return out;
}

export function AdminCopyClient({
  actor,
  initialOverrides,
  initialEpigraphs,
  initialAudioAssetKey,
  builtInAudioPath,
}: Readonly<AdminCopyClientProps>) {
  const catalog = useSiteCopy();

  const router = useRouter();
  const [activeTab, setActiveTab] = useState<CopyAdminTabKey>("overrides");
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const [draftOverrides, setDraftOverrides] = useState<Record<CopyOverrideKey, string>>(() =>
    buildInitialDraftOverrides(initialOverrides),
  );
  const [baselineOverrides, setBaselineOverrides] = useState<CopyOverridesMap>(initialOverrides);
  const [activeGroup, setActiveGroup] = useState<string>("prologue");
  const [searchQuery, setSearchQuery] = useState("");
  const [onlyModified, setOnlyModified] = useState(false);
  const [savingOverrides, setSavingOverrides] = useState(false);

  const [epigraphRows, setEpigraphRows] = useState<EpigraphRow[]>(() =>
    (initialEpigraphs.length > 0 ? initialEpigraphs : PROLOGUE_CURATED_EPIGRAPH_POOL).map(
      (text, idx) => ({ id: `epi-init-${idx}`, text }),
    ),
  );
  const [nextRowSeq, setNextRowSeq] = useState(() => initialEpigraphs.length + 100);
  const [audioAssetInput, setAudioAssetInput] = useState(initialAudioAssetKey ?? "");
  const [checkedSettings, setCheckedSettings] = useState(false);
  const normalizedPool = epigraphRows.map((row) => normalizeEpigraphLine(row.text));
  const epigraphIssues = normalizedPool.map((line, index) => {
    if (!line) return FORM_COPY.required;
    if (Array.from(line).length > 120) return FORM_COPY.tooLong(120);
    const first = normalizedPool.indexOf(line);
    return first === index ? null : FORM_COPY.epigraphRepeat(first + 1);
  });
  const trimmedAudio = audioAssetInput.trim();
  const invalidAudio = Boolean(trimmedAudio && !SAFE_PROLOGUE_AUDIO_KEY_REGEX.test(trimmedAudio));
  const [savingPrologue, setSavingPrologue] = useState(false);

  const dirtyCount = useMemo(
    () =>
      COPY_OVERRIDE_KEYS.filter(
        (key) => (draftOverrides[key] ?? "").trim() !== (baselineOverrides[key] ?? "").trim(),
      ).length,
    [draftOverrides, baselineOverrides],
  );

  const isSearching = onlyModified || searchQuery.trim().length > 0;

  const filteredKeys = useMemo(() => {
    const terms = searchQuery.trim().toLowerCase().split(/\s+/u);
    return COPY_OVERRIDE_KEYS.filter((key) => {
      const overrideText = draftOverrides[key] ?? "";
      const group = groupIdForCopyKey(key);
      if (onlyModified && !overrideText.trim() && !baselineOverrides[key]) {
        return false;
      }
      if (!searchQuery.trim()) {
        return onlyModified || group === activeGroup;
      }
      const defaultText = getSiteCopyByKey(SITE_COPY, key);
      const text = [
        key,
        fieldLabels[key],
        COPY_GROUPS.find((g) => g.id === group)?.label,
        defaultText,
        overrideText,
        baselineOverrides[key],
      ]
        .join(" ")
        .toLowerCase();
      return terms.every((term) => text.includes(term));
    });
  }, [activeGroup, baselineOverrides, draftOverrides, onlyModified, searchQuery]);

  const handleSwitchTab = (tab: CopyAdminTabKey) => {
    setActiveTab(tab);
    setFeedback(null);
  };

  const handleResetFilters = () => {
    setSearchQuery("");
    setOnlyModified(false);
  };

  const handleSaveOverrides = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingOverrides) return;

    const payload: Partial<Record<CopyOverrideKey, string>> = {};
    for (const key of COPY_OVERRIDE_KEYS) {
      const trimmed = (draftOverrides[key] ?? "").trim();
      if (trimmed.length === 0) continue;
      if (trimmed.length > MAX_COPY_OVERRIDE_LENGTH) {
        setActiveGroup(groupIdForCopyKey(key));
        setSearchQuery(key);
        setOnlyModified(false);
        setFeedback({
          variant: "error",
          message: `${fieldLabels[key] ?? key}，${FORM_COPY.tooLong(MAX_COPY_OVERRIDE_LENGTH)}`,
        });
        return;
      }
      payload[key] = trimmed;
    }

    setFeedback(null);
    setSavingOverrides(true);
    try {
      const result = await saveSiteCopyOverridesAction(payload, baselineOverrides);
      if (!result.ok) {
        setFeedback({ variant: "error", message: result.error.message });
        return;
      }
      setDraftOverrides(buildInitialDraftOverrides(result.data.overrides));
      setBaselineOverrides(result.data.overrides);
      setFeedback({ variant: "success", message: P3_UI_COPY.adminP3.copySavedNotice });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: P2_UI_COPY.auth.errorNetwork });
    } finally {
      setSavingOverrides(false);
    }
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
      const copy = [...prev];
      const currentItem = copy[index];
      const targetItem = copy[target];
      if (!currentItem || !targetItem) return prev;
      copy[index] = targetItem;
      copy[target] = currentItem;
      return copy;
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
      setFeedback({ variant: "error", message: FORM_COPY.epigraphCount });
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
      setFeedback({ variant: "success", message: P3_UI_COPY.adminP3.epigraphSavedNotice });
      router.refresh();
    } catch {
      setFeedback({ variant: "error", message: P2_UI_COPY.auth.errorNetwork });
    } finally {
      setSavingPrologue(false);
    }
  };

  return (
    <DeskAdminShell
      activeSection="copy"
      role={actor.role}
      username={actor.username}
      title={catalog.desk.admin.copyOverridesHeading}
    >
      <RouteHeadingFocus targetId="desk-shell-heading" />

      <div role="tablist" aria-label={P3_UI_COPY.adminP3.copyPageTitle} className={managementTabs}>
        <IndexTab
          active={activeTab === "overrides"}
          count={dirtyCount}
          onClick={() => handleSwitchTab("overrides")}
        >
          全站文案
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
        <div role="tabpanel" aria-label="全站文案">
          <form onSubmit={(e) => void handleSaveOverrides(e)} noValidate className="space-y-4">
            <div className="z-10 space-y-3 border-y border-[var(--border-hair)] bg-[var(--surface-admin-sticky)] py-3 lg:sticky lg:top-[var(--header-main-h)]">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                <div className="grid min-w-0 flex-1 grid-cols-1 items-end gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto]">
                  <HairlineSelect
                    label={admin.filterByGroup}
                    containerClassName="min-w-0"
                    value={isSearching ? "" : activeGroup}
                    onChange={(e) => {
                      setActiveGroup(e.target.value);
                      handleResetFilters();
                    }}
                  >
                    {isSearching && (
                      <option value="" disabled>
                        {admin.filterByGroup}
                      </option>
                    )}
                    {COPY_GROUPS.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.label}
                      </option>
                    ))}
                  </HairlineSelect>
                  <HairlineInput
                    type="search"
                    containerClassName="min-w-0"
                    label={catalog.chrome.nav.search}
                    placeholder={P3_UI_COPY.adminP3.copySearchPlaceholder}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />

                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]">
                    <input
                      type="checkbox"
                      checked={onlyModified}
                      onChange={(e) => setOnlyModified(e.target.checked)}
                      className="h-4 w-4 accent-[var(--ink-primary)]"
                    />
                    <span>{P3_UI_COPY.adminP3.copyOnlyModified}</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium tabular-nums text-[var(--ink-secondary)]">
                    已修改 {dirtyCount} 项
                  </span>
                  <ArictiaButton type="submit" tone="zone" disabled={savingOverrides}>
                    {savingOverrides ? catalog.chrome.status.loadingDelayed : "保存全部修改"}
                  </ArictiaButton>
                </div>
              </div>
            </div>
            <p
              role="status"
              className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] tabular-nums"
            >
              {isSearching
                ? `检索结果 ${filteredKeys.length} 项`
                : `${COPY_GROUPS.find((group) => group.id === activeGroup)?.label ?? "全站文案"} · ${filteredKeys.length} 项`}
            </p>

            {filteredKeys.length === 0 ? (
              <EmptyState
                message={P3_UI_COPY.adminP3.copyNoMatches}
                action={
                  <PaperButton variant="secondary" onClick={handleResetFilters}>
                    {P3_UI_COPY.adminP3.copyClearSearch}
                  </PaperButton>
                }
              />
            ) : (
              <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 lg:grid-cols-2">
                {filteredKeys.map((key) => {
                  const defaultCopy = getSiteCopyByKey(SITE_COPY, key);
                  const currentDraft = draftOverrides[key] ?? "";
                  const trimmedLen = currentDraft.trim().length;
                  const isOverridden = trimmedLen > 0;
                  const dirty = currentDraft.trim() !== (baselineOverrides[key] ?? "").trim();
                  const isTooLong = trimmedLen > MAX_COPY_OVERRIDE_LENGTH;
                  const useTextarea = defaultCopy.length > 28;

                  return (
                    <li
                      key={key}
                      className="min-w-0 border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-4 [overflow-wrap:anywhere]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          {fieldLabels[key] && (
                            <div className="font-[family-name:var(--font-ui)] text-[13px] font-medium">
                              {fieldLabels[key]}
                            </div>
                          )}
                          {(dirty || isOverridden) && (
                            <span className="mr-2 inline-block font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)] underline underline-offset-4">
                              {dirty ? admin.editing : admin.copied}
                            </span>
                          )}
                          <code className="font-[family-name:var(--font-mono)] text-[12px] leading-[1.5] break-all text-[var(--ink-muted)]">
                            {key}
                          </code>
                        </div>
                        <PaperButton
                          variant="secondary"
                          className="shrink-0 whitespace-nowrap"
                          disabled={savingOverrides || !isOverridden}
                          onClick={() =>
                            setDraftOverrides((prev) => ({
                              ...prev,
                              [key]: "",
                            }))
                          }
                        >
                          <Icon name="rotate-ccw" size={13} />
                          <span>{P3_UI_COPY.adminP3.copyResetSingle}</span>
                        </PaperButton>
                      </div>

                      <p className="m-0 mt-1.5 font-[family-name:var(--font-ui)] text-sm leading-[1.6] text-[var(--ink-secondary)]">
                        {defaultCopy}
                      </p>

                      <div className="mt-2">
                        {INACTIVE_COPY_KEYS.has(key) ? (
                          <p className="font-[family-name:var(--font-ui)] text-[13px] font-medium text-[var(--ink-secondary)]">
                            {P3_UI_COPY.adminP3.copyInactive}
                            {currentDraft && (
                              <span className="block break-words">{currentDraft}</span>
                            )}
                          </p>
                        ) : useTextarea ? (
                          <HairlineTextarea
                            disabled={savingOverrides}
                            label={fieldLabels[key] ?? key}
                            rows={2}
                            maxLength={MAX_COPY_OVERRIDE_LENGTH}
                            placeholder={P3_UI_COPY.adminP3.copyOverridePlaceholder}
                            value={currentDraft}
                            error={isTooLong ? FORM_COPY.tooLong(MAX_COPY_OVERRIDE_LENGTH) : null}
                            containerClassName="[&>label]:sr-only"
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraftOverrides((prev) => ({
                                ...prev,
                                [key]: val,
                              }));
                            }}
                          />
                        ) : (
                          <HairlineInput
                            disabled={savingOverrides}
                            label={fieldLabels[key] ?? key}
                            maxLength={MAX_COPY_OVERRIDE_LENGTH}
                            placeholder={P3_UI_COPY.adminP3.copyOverridePlaceholder}
                            value={currentDraft}
                            error={isTooLong ? FORM_COPY.tooLong(MAX_COPY_OVERRIDE_LENGTH) : null}
                            containerClassName="[&>label]:sr-only"
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraftOverrides((prev) => ({
                                ...prev,
                                [key]: val,
                              }));
                            }}
                          />
                        )}
                      </div>

                      <p className="m-0 mt-1 text-right font-[family-name:var(--font-mono)] text-[11px] tabular-nums text-[var(--ink-muted)]">
                        {trimmedLen} / {MAX_COPY_OVERRIDE_LENGTH}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] pt-5">
              <ArictiaButton type="submit" tone="zone" disabled={savingOverrides}>
                {savingOverrides ? catalog.chrome.status.loadingDelayed : "保存全部修改"}
              </ArictiaButton>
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
            {P3_UI_COPY.adminP3.epigraphLeadHint}
          </StatusNotice>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <PaperButton
              variant="primary"
              disabled={epigraphRows.length >= 200}
              onClick={handleAddEpigraph}
            >
              {P3_UI_COPY.adminP3.epigraphAddAction}
            </PaperButton>
            <PaperButton variant="secondary" onClick={handleLoadCuratedEpigraphs}>
              {P3_UI_COPY.adminP3.epigraphLoadCuratedAction}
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
                  : P3_UI_COPY.adminP3.epigraphSaveAction}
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
              label={P3_UI_COPY.adminP3.audioKeyLabel}
              error={checkedSettings && invalidAudio ? FORM_COPY.audioKey : null}
              placeholder={P3_UI_COPY.adminP3.audioKeyPlaceholder}
              maxLength={256}
              value={audioAssetInput}
              onChange={(e) => setAudioAssetInput(e.target.value)}
              className="font-[family-name:var(--font-mono)]"
            />

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <PaperButton variant="secondary" onClick={() => setAudioAssetInput(builtInAudioPath)}>
                <Icon name="music" size={14} />
                <span>{P3_UI_COPY.adminP3.audioUseBuiltInAction}</span>
              </PaperButton>
              <PaperButton variant="secondary" onClick={() => setAudioAssetInput("")}>
                {P3_UI_COPY.adminP3.audioClearAction}
              </PaperButton>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-[var(--border-hair)] pt-5">
              <ArictiaButton type="submit" tone="zone" disabled={savingPrologue}>
                {savingPrologue
                  ? catalog.chrome.status.loadingDelayed
                  : P3_UI_COPY.adminP3.epigraphSaveAction}
              </ArictiaButton>
            </div>
          </form>
        </div>
      ) : null}
    </DeskAdminShell>
  );
}
