"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import {
  ACTIVE_FLEURON_STYLES,
  INDENT_MODES,
  normalizeFleuronStyle,
  SELF_HOSTED_FONTS,
  WORK_CUSTOM_CSS_MAX_BYTES,
  WORK_SKIN_GROUPS,
  type ActiveFleuronStyle,
  type CssSandboxWarningDto,
  type PublicWorkBgmDto,
  type PublicWorkSidenoteDto,
  type WorkLayout,
  type WorkSkinGroupId,
  type WorkTypographyConfigDto,
} from "@powlshaw/contracts";
import {
  DangerConfirmAction,
  EmptyState,
  Fleuron,
  HairlineInput,
  HairlineSelect,
  HairlineTextarea,
  Icon,
  PaperButton,
  StatusNotice,
} from "@/components/primitives";
import type { StudioRevisionRecord } from "@/app/(editorial)/desk/_data";
import { computeWordDiff, htmlToDiffPlainText } from "@/lib/ui/text-diff";

export type StudioDrawerTab = "skins" | "typography" | "attachments" | "revisions";

export interface StudioSkinDrawerProps {
  activeTab: StudioDrawerTab;
  onTabChange: (tab: StudioDrawerTab) => void;
  layoutPreset: WorkLayout;
  onLayoutPresetChange: (preset: WorkLayout) => void;
  isOwner: boolean;
  rawCustomCss: string;
  onRawCustomCssChange: (css: string) => void;
  cssWarnings: readonly CssSandboxWarningDto[];
  cssChecking: boolean;
  onCheckCss: () => void;
  colorSchemePolicy: "follow_site" | "light_only" | "custom_only";
  typography: WorkTypographyConfigDto;
  onTypographyChange: (next: WorkTypographyConfigDto) => void;
  sidenotes: readonly PublicWorkSidenoteDto[];
  onSidenotesChange: (next: readonly PublicWorkSidenoteDto[]) => void;
  bgm: PublicWorkBgmDto;
  onBgmChange: (next: PublicWorkBgmDto) => void;
  uploadingAttachment: boolean;
  uploadNotice: string | null;
  onUploadAttachment: (file: File, dimStrategy: "auto" | "dim" | "no-dim" | "paperize") => void;
  revisions: readonly StudioRevisionRecord[];
  activeChapterId: string | null;
  currentContentHtml: string;
  onRollbackRevision: (revision: StudioRevisionRecord) => void;
}

const COLOR_ONLY_RE = /(?:^|[;{\s])color\s*:/i;
const BG_DECL_RE = /background(?:-color)?\s*:/i;

function resolveGroupForPreset(preset: WorkLayout): WorkSkinGroupId {
  for (const group of WORK_SKIN_GROUPS) {
    if ((group.presets as readonly string[]).includes(preset)) {
      return group.id;
    }
  }
  return "editorial_classic";
}

function byteLengthUtf8(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Right-side Upload Studio Inspector (`04 §3.1`, V6 Innovation ④ + `D75`):
 * - Surface layer: 4 intuitive literary skin groups reaching all `8+2` underlying layouts without shrinkage
 * - Free CSS Sandbox editor with real PostCSS warnings + explicit `shareCustomCssSource` opt-in toggle (default off)
 * - Typography params (5 self-hosted fonts, mutually exclusive indent modes, 3 fleuron styles)
 * - Sidenotes, BGM epigraph, and attachment/image upload with dark-mode dimming strategy
 * - Revision Snapshots with dual shape+color `<del>` strikethrough + `<ins>` underline word-level Diff (`D75`)
 */
export function StudioSkinDrawer({
  activeTab,
  onTabChange,
  layoutPreset,
  onLayoutPresetChange,
  isOwner,
  rawCustomCss,
  onRawCustomCssChange,
  cssWarnings,
  cssChecking,
  onCheckCss,
  colorSchemePolicy,
  typography,
  onTypographyChange,
  sidenotes,
  onSidenotesChange,
  bgm,
  onBgmChange,
  uploadingAttachment,
  uploadNotice,
  onUploadAttachment,
  revisions,
  activeChapterId,
  currentContentHtml,
  onRollbackRevision,
}: Readonly<StudioSkinDrawerProps>) {
  const catalog = useSiteCopy();
  const p2Copy = useExtraCopy("p2");

  const [expandedGroup, setExpandedGroup] = useState<WorkSkinGroupId>(() =>
    resolveGroupForPreset(layoutPreset),
  );
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);
  const [imageDimStrategy, setImageDimStrategy] = useState<"auto" | "dim" | "no-dim" | "paperize">(
    "auto",
  );

  const editorCopy = catalog.desk.editor;
  const groupTitles = {
    editorial_classic: catalog.pages.work.skinGroupEditorial,
    poetry_manuscript: catalog.pages.work.skinGroupPoetry,
    dossier_stage: catalog.pages.work.skinGroupDossier,
    multimodal_free: catalog.pages.work.skinGroupMultimodal,
  };
  const studioCopy = p2Copy.studio;
  const cssBytes = useMemo(() => byteLengthUtf8(rawCustomCss), [rawCustomCss]);

  const showColorOnlyWarning =
    colorSchemePolicy === "follow_site" &&
    COLOR_ONLY_RE.test(rawCustomCss) &&
    !BG_DECL_RE.test(rawCustomCss);

  const scopedRevisions = useMemo(() => {
    const exact = revisions.filter((rev) => rev.chapterId === activeChapterId);
    return exact.length > 0 ? exact : revisions;
  }, [revisions, activeChapterId]);

  const tabBaseId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const tabs = [
    { key: "skins", label: editorCopy.panePresets, count: 0 },
    { key: "typography", label: "排印参数", count: 0 },
    { key: "attachments", label: editorCopy.paneAttachments, count: sidenotes.length },
    { key: "revisions", label: editorCopy.paneRevisions, count: scopedRevisions.length },
  ] as const;

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number;
    switch (event.key) {
      case "ArrowLeft":
        nextIndex = (index + tabs.length - 1) % tabs.length;
        break;
      case "ArrowRight":
        nextIndex = (index + 1) % tabs.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const next = tabs[nextIndex];
    if (!next) return;
    onTabChange(next.key);
    tabRefs.current[nextIndex]?.focus();
  }

  const panelProps = (key: StudioDrawerTab) => ({
    role: "tabpanel" as const,
    id: `${tabBaseId}-panel-${key}`,
    "aria-labelledby": `${tabBaseId}-tab-${key}`,
    hidden: activeTab !== key,
    tabIndex: 0,
    className: "flex-1 overflow-y-auto p-4",
  });

  const activeRevision = useMemo(() => {
    if (scopedRevisions.length === 0) return null;
    if (selectedRevisionId) {
      return scopedRevisions.find((r) => r.id === selectedRevisionId) ?? scopedRevisions[0] ?? null;
    }
    return scopedRevisions[0] ?? null;
  }, [scopedRevisions, selectedRevisionId]);

  const diffSegments = useMemo(() => {
    if (!activeRevision) return [];
    const before = htmlToDiffPlainText(activeRevision.snapshotHtml);
    const after = htmlToDiffPlainText(currentContentHtml);
    return computeWordDiff(before, after);
  }, [activeRevision, currentContentHtml]);

  const addSidenote = () => {
    const nextIndex = sidenotes.length + 1;
    onSidenotesChange([
      ...sidenotes,
      {
        id: `sn-${nextIndex}-${Date.now().toString(36)}`,
        index: nextIndex,
        label: `注${nextIndex}`,
        contentHtml: "",
      },
    ]);
  };

  return (
    <div className="flex h-full flex-col bg-[var(--bg-sheet)]">
      {/* Drawer Tablist (single-row horizontal scroll per `modern-web-guidance` `tabs`) */}
      <div
        role="tablist"
        aria-label={studioCopy.toolbarDrawerToggle}
        className="flex shrink-0 flex-nowrap items-center overflow-x-auto border-b border-[var(--border-hair)] px-3"
      >
        {tabs.map((tab, index) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              ref={(button) => {
                tabRefs.current[index] = button;
              }}
              id={`${tabBaseId}-tab-${tab.key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`${tabBaseId}-panel-${tab.key}`}
              tabIndex={active ? 0 : -1}
              onClick={() => onTabChange(tab.key)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              className={`relative inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 border-b-2 bg-transparent px-2.5 font-[family-name:var(--font-ui)] text-[0.82rem] tracking-[0.02em] whitespace-nowrap transition-colors duration-[120ms] ease-[var(--ease-editorial)] focus-visible:-outline-offset-4! ${
                active
                  ? "border-[var(--ink-primary)] font-medium text-[var(--ink-primary)]"
                  : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <span>{tab.label}</span>
              {tab.count > 0 ? (
                <span className="font-[family-name:var(--font-mono)] text-[0.72rem] tabular-nums text-[var(--ink-muted)]">
                  {tab.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div {...panelProps("skins")}>
        {activeTab === "skins" ? (
          <div className="flex flex-col gap-5">
            {/* 4 Intuitive Recommended Skin Groups (`WORK_SKIN_GROUPS` -> all 8+2 underlying presets) */}
            <div className="flex flex-col gap-3">
              {WORK_SKIN_GROUPS.map((group) => {
                const meta = studioCopy.skinGroups[group.id];
                const isGroupExpanded = expandedGroup === group.id;
                const hasSelectedPreset = (group.presets as readonly string[]).includes(
                  layoutPreset,
                );

                return (
                  <section
                    key={group.id}
                    className={`border transition-colors duration-[140ms] ${
                      hasSelectedPreset
                        ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)]"
                        : "border-[var(--border-hair)] bg-[var(--bg-sheet)]"
                    }`}
                  >
                    <button
                      type="button"
                      aria-expanded={isGroupExpanded}
                      onClick={() => {
                        setExpandedGroup(group.id);
                        if (!hasSelectedPreset && group.presets[0]) {
                          onLayoutPresetChange(group.presets[0]);
                        }
                      }}
                      className="flex min-h-[44px] w-full cursor-pointer items-start justify-between gap-3 border-0 bg-transparent p-3.5 text-left transition-colors duration-[140ms] hover:bg-[var(--bg-whisper)]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-[family-name:var(--font-display-serif)] text-[0.98rem] font-medium text-[var(--ink-primary)]">
                            {groupTitles[group.id]}
                          </span>
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                            {group.presets.length}
                          </span>
                        </div>
                        <p className="m-0 mt-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                          {meta.summary}
                        </p>
                      </div>
                      <span className="shrink-0 border border-[var(--border-hair)] bg-[var(--bg-sheet)] px-2 py-1 font-[family-name:var(--font-marginalia)] text-[12px] text-[var(--ink-muted)]">
                        {meta.specimen}
                      </span>
                    </button>

                    {isGroupExpanded ? (
                      <div className="flex flex-col gap-1.5 border-t border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3">
                        {group.presets.map((presetKey) => {
                          const pInfo = studioCopy.presets[presetKey];
                          const active = layoutPreset === presetKey;
                          return (
                            <button
                              key={presetKey}
                              type="button"
                              aria-pressed={active}
                              onClick={() => onLayoutPresetChange(presetKey)}
                              className={`flex min-h-[44px] w-full cursor-pointer flex-col items-start border px-3 py-2 text-left transition-colors duration-[140ms] ${
                                active
                                  ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                                  : "border-[var(--border-hair)] bg-transparent text-[var(--ink-secondary)] hover:border-[var(--accent-vermilion)] hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
                              }`}
                            >
                              <div className="flex w-full items-center justify-between gap-2">
                                <span className="font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
                                  {pInfo.name}
                                </span>
                                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)]">
                                  {presetKey}
                                </span>
                              </div>
                              <span className="mt-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                                {pInfo.desc}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>

            {(isOwner || typography.shareCustomCssSource) && (
              <>
                {/* Free CSS Sandbox Editor + Explicit `shareCustomCssSource` Opt-in (`D75`) */}
                <div className="flex flex-col gap-3 border-t border-[var(--border-hair)] pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="m-0 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                      <Icon name="code-2" size={14} />
                      <span>{studioCopy.cssSandboxHeading}</span>
                    </h2>
                    <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                      {(cssBytes / 1024).toFixed(1)} /{" "}
                      {(WORK_CUSTOM_CSS_MAX_BYTES / 1024).toFixed(0)} KB
                    </span>
                  </div>

                  <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-muted)]">
                    {studioCopy.cssSandboxHint}
                  </p>

                  <textarea
                    aria-label={editorCopy.paneCustomCss}
                    rows={8}
                    spellCheck={false}
                    value={rawCustomCss}
                    onChange={(e) => onRawCustomCssChange(e.target.value)}
                    placeholder={`/* 可选设计说明 */\n.verse-box {\n  border-left: 1px solid var(--ws-accent);\n  padding-left: 1.25rem;\n}`}
                    className="w-full resize-y border border-[var(--border-control)] bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-mono)] text-[12.5px] max-sm:text-[16px] leading-[1.6] text-[var(--ink-primary)] focus:border-[var(--ink-primary)] focus:outline-none"
                  />

                  <div className="flex items-center justify-between gap-2">
                    <PaperButton
                      variant="secondary"
                      busy={cssChecking}
                      onClick={onCheckCss}
                      className="px-2"
                    >
                      {studioCopy.cssCheckAction}
                    </PaperButton>
                  </div>

                  {showColorOnlyWarning ? (
                    <StatusNotice variant="error">{editorCopy.cssColorOnlyWarning}</StatusNotice>
                  ) : null}

                  {cssWarnings.length > 0 ? (
                    <div className="flex flex-col gap-1.5 border border-[var(--accent-vermilion-ink)] bg-[var(--bg-whisper)] p-3">
                      <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                        {studioCopy.cssWarningsCountTemplate.replace(
                          "{count}",
                          String(cssWarnings.length),
                        )}
                      </p>
                      <ul className="m-0 list-none space-y-1 p-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        {cssWarnings.map((w, idx) => (
                          <li key={`${w.code}-${idx}`} className="flex items-baseline gap-1.5">
                            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--accent-vermilion-ink)]">
                              {w.line !== null ? `L${w.line}` : w.severity}
                            </span>
                            <span>{w.message}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : rawCustomCss.trim().length > 0 ? (
                    <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                      {studioCopy.cssWarningsEmpty}
                    </p>
                  ) : null}

                  {/* Explicit `shareCustomCssSource` Opt-in Toggle (`04 §3.1`, `D75`, default FALSE) */}
                  <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.6] text-[var(--ink-primary)]">
                    <input
                      type="checkbox"
                      disabled={!isOwner}
                      checked={typography.shareCustomCssSource}
                      onChange={(e) =>
                        onTypographyChange({
                          ...typography,
                          shareCustomCssSource: e.target.checked,
                        })
                      }
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent-vermilion)]"
                    />
                    <span>{editorCopy.shareCustomCssSourceLabel}</span>
                  </label>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
      <div {...panelProps("typography")}>
        {activeTab === "typography" ? (
          <div className="flex flex-col gap-5">
            <HairlineSelect
              label={studioCopy.typographyDisplayFont}
              value={typography.displayFont}
              onChange={(e) =>
                onTypographyChange({
                  ...typography,
                  displayFont: e.target.value as WorkTypographyConfigDto["displayFont"],
                })
              }
            >
              {SELF_HOSTED_FONTS.map((font) => (
                <option key={font} value={font}>
                  {studioCopy.fontLabels[font]}
                </option>
              ))}
            </HairlineSelect>

            <HairlineSelect
              label={studioCopy.typographyBodyFont}
              value={typography.bodyFont}
              onChange={(e) =>
                onTypographyChange({
                  ...typography,
                  bodyFont: e.target.value as WorkTypographyConfigDto["bodyFont"],
                })
              }
            >
              {SELF_HOSTED_FONTS.map((font) => (
                <option key={font} value={font}>
                  {studioCopy.fontLabels[font]}
                </option>
              ))}
            </HairlineSelect>

            <HairlineSelect
              label={studioCopy.typographyMeasure}
              value={typography.measureWidth}
              onChange={(e) =>
                onTypographyChange({
                  ...typography,
                  measureWidth: e.target.value as WorkTypographyConfigDto["measureWidth"],
                })
              }
            >
              {(["narrow_32", "standard_40", "wide_44"] as const).map((m) => (
                <option key={m} value={m}>
                  {studioCopy.measureLabels[m]}
                </option>
              ))}
            </HairlineSelect>

            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                {studioCopy.typographyIndent}
              </legend>
              {INDENT_MODES.map((mode) => (
                <label
                  key={mode}
                  className="flex min-h-[44px] cursor-pointer items-center gap-2.5 border border-[var(--border-hair)] px-3 py-2 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-primary)]"
                >
                  <input
                    type="radio"
                    name="indentMode"
                    value={mode}
                    checked={typography.indentMode === mode}
                    onChange={() => onTypographyChange({ ...typography, indentMode: mode })}
                    className="h-4 w-4 accent-[var(--accent-vermilion)]"
                  />
                  <span>
                    {mode === "cjk_indent" ? editorCopy.indentCjk : editorCopy.indentModern}
                  </span>
                </label>
              ))}
            </fieldset>

            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                {editorCopy.fleuronLabel}
              </legend>
              {(() => {
                const fleuronLabels: Readonly<Record<ActiveFleuronStyle, string>> = {
                  cjk_rings: editorCopy.fleuronCjkRings,
                  feather: editorCopy.fleuronFeather,
                  twig: editorCopy.fleuronTwig,
                  eclipse_phases: editorCopy.fleuronEclipsePhases,
                  arch_portal: editorCopy.fleuronArchPortal,
                };
                const selectedFleuron = normalizeFleuronStyle(typography.fleuronStyle);
                return ACTIVE_FLEURON_STYLES.map((style) => {
                  const active = selectedFleuron === style;
                  return (
                    <button
                      key={style}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onTypographyChange({ ...typography, fleuronStyle: style })}
                      className={`flex min-h-[48px] cursor-pointer flex-col items-center gap-1.5 border p-3 transition-colors duration-[120ms] ${
                        active
                          ? "border-[var(--ink-primary)] bg-[var(--bg-whisper)]"
                          : "border-[var(--border-hair)] bg-transparent hover:border-[var(--border-control)]"
                      }`}
                    >
                      <Fleuron variant={style} />
                      <span className="font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                        {fleuronLabels[style]}
                      </span>
                    </button>
                  );
                });
              })()}
            </fieldset>
          </div>
        ) : null}
      </div>
      <div {...panelProps("attachments")}>
        {activeTab === "attachments" ? (
          <div className="flex flex-col gap-6">
            {/* Sidenotes Manager */}
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="m-0 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                  {studioCopy.sidenotesHeading}
                </h2>
                <PaperButton variant="secondary" onClick={addSidenote} className="px-1">
                  {studioCopy.sidenoteAddAction}
                </PaperButton>
              </div>

              {sidenotes.length === 0 ? (
                <p className="m-0 border border-dashed border-[var(--border-control)] p-3 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                  {catalog.empty.sidenotesEmpty}
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {sidenotes.map((note, idx) => (
                    <div
                      key={note.id}
                      className="flex flex-col gap-2 border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--accent-vermilion-ink)]">
                          [{note.label}]
                        </span>
                        <button
                          type="button"
                          aria-label={`删除原注 ${idx + 1}`}
                          onClick={() =>
                            onSidenotesChange(sidenotes.filter((item) => item.id !== note.id))
                          }
                          className="ps-tap-44 inline-flex min-h-[36px] cursor-pointer items-center justify-center border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                        >
                          <Icon name="trash-2" size={13} />
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        aria-label={`原注 ${idx + 1}`}
                        value={note.contentHtml}
                        onChange={(e) => {
                          const next = sidenotes.map((item) =>
                            item.id === note.id ? { ...item, contentHtml: e.target.value } : item,
                          );
                          onSidenotesChange(next);
                        }}
                        className="w-full resize-y border-0 border-b border-[var(--border-control)] bg-transparent py-1 font-[family-name:var(--font-marginalia)] text-[0.9rem] max-sm:text-[16px] text-[var(--ink-primary)] focus:border-[var(--ink-primary)] focus:outline-none"
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* BGM Accompaniment Epigraph (`bgm_meta_json`) */}
            <section className="flex flex-col gap-3 border-t border-[var(--border-hair)] pt-4">
              <h2 className="m-0 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                <Icon name="music" size={14} />
                <span>{studioCopy.bgmHeading}</span>
              </h2>
              <HairlineInput
                label={studioCopy.bgmTitleLabel}
                value={bgm.title}
                onChange={(e) => onBgmChange({ ...bgm, title: e.target.value })}
              />
              <HairlineInput
                label={studioCopy.bgmArtistLabel}
                value={bgm.artist}
                onChange={(e) => onBgmChange({ ...bgm, artist: e.target.value })}
              />
              <HairlineTextarea
                label={studioCopy.bgmLyricLabel}
                rows={2}
                value={bgm.lyricQuote}
                onChange={(e) => onBgmChange({ ...bgm, lyricQuote: e.target.value })}
              />
            </section>

            {/* Media Upload + Image Dark-Mode Dim Strategy */}
            <section className="flex flex-col gap-3 border-t border-[var(--border-hair)] pt-4">
              <h2 className="m-0 flex items-center gap-1.5 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)]">
                <Icon name="upload" size={14} />
                <span>{studioCopy.attachmentsHeading}</span>
              </h2>
              <HairlineSelect
                label="插图暗色策略"
                value={imageDimStrategy}
                onChange={(e) =>
                  setImageDimStrategy(e.target.value as "auto" | "dim" | "no-dim" | "paperize")
                }
              >
                <option value="auto">{editorCopy.imageDimAuto}</option>
                <option value="dim">{editorCopy.imageDimForce}</option>
                <option value="no-dim">{editorCopy.imageDimExempt}</option>
                <option value="paperize">{editorCopy.imagePaperizeLabel}</option>
              </HairlineSelect>

              <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 border border-[var(--border-control)] bg-transparent px-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium text-[var(--ink-primary)] hover:border-[var(--ink-primary)]">
                <Icon name="image" size={14} />
                <span>
                  {uploadingAttachment
                    ? catalog.chrome.status.loadingDelayed
                    : studioCopy.attachmentUploadButton}
                </span>
                <input
                  type="file"
                  disabled={uploadingAttachment}
                  accept="image/png,image/jpeg,image/webp,image/avif,application/pdf"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      onUploadAttachment(file, imageDimStrategy);
                      e.target.value = "";
                    }
                  }}
                  className="sr-only"
                />
              </label>

              {uploadNotice ? <StatusNotice variant="info">{uploadNotice}</StatusNotice> : null}
            </section>
          </div>
        ) : null}
      </div>
      <div {...panelProps("revisions")}>
        {activeTab === "revisions" ? (
          <div className="flex flex-col gap-4">
            {scopedRevisions.length === 0 ? (
              <EmptyState message={catalog.empty.revisionsEmpty} showWatermark={false} />
            ) : (
              <>
                <div className="flex flex-col gap-1.5">
                  {scopedRevisions.map((rev) => {
                    const selected = activeRevision?.id === rev.id;
                    return (
                      <button
                        key={rev.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedRevisionId(rev.id)}
                        className={`flex min-h-[44px] w-full cursor-pointer flex-col items-start border px-3 py-2 text-left transition-colors duration-[120ms] ${
                          selected
                            ? "border-[var(--ink-primary)] bg-[var(--bg-whisper)]"
                            : "border-[var(--border-hair)] bg-transparent hover:border-[var(--border-control)]"
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-primary)] tabular-nums">
                            v{rev.version}
                          </span>
                          <div className="flex items-center gap-2">
                            {rev.isMilestone ? (
                              <span className="border border-[var(--accent-vermilion)] px-1.5 py-0.5 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--accent-vermilion-ink)]">
                                {studioCopy.revisionMilestoneBadge}
                              </span>
                            ) : null}
                            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--ink-muted)] tabular-nums">
                              {rev.createdAt.slice(0, 10)}
                            </span>
                          </div>
                        </div>
                        {rev.changeNote ? (
                          <span className="mt-1 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-secondary)]">
                            {rev.changeNote}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {activeRevision ? (
                  <div className="flex flex-col gap-3 border-t border-[var(--border-hair)] pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium text-[var(--ink-muted)]">
                        {studioCopy.revisionCompareHint}
                      </p>
                      <div className="flex items-center gap-3 font-[family-name:var(--font-ui)] text-[12px] font-medium">
                        <del className="ps-diff-del">{studioCopy.revisionLegendDel}</del>
                        <ins className="ps-diff-ins">{studioCopy.revisionLegendIns}</ins>
                      </div>
                    </div>

                    {/* Dual-Encoded Word-Level Snapshot Diff (`<del>` strikethrough + `<ins>` underline, D75) */}
                    <div className="max-h-[300px] overflow-y-auto border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-3 font-[family-name:var(--font-body-serif)] text-[0.9rem] leading-[1.85] whitespace-pre-wrap text-[var(--ink-primary)]">
                      {diffSegments.length === 0 ? (
                        <span className="text-[var(--ink-muted)]">（两版本正文完全一致）</span>
                      ) : (
                        diffSegments.map((seg, idx) => {
                          if (seg.kind === "del") {
                            return (
                              <del key={idx} className="ps-diff-del">
                                {seg.text}
                              </del>
                            );
                          }
                          if (seg.kind === "ins") {
                            return (
                              <ins key={idx} className="ps-diff-ins">
                                {seg.text}
                              </ins>
                            );
                          }
                          return <span key={idx}>{seg.text}</span>;
                        })
                      )}
                    </div>

                    <div className="flex justify-end">
                      <DangerConfirmAction
                        label={studioCopy.revisionRollbackAction}
                        confirmTitle={studioCopy.revisionRollbackConfirmTitle}
                        confirmDescription={studioCopy.revisionRollbackConfirmDesc}
                        onConfirm={() => onRollbackRevision(activeRevision)}
                      />
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
