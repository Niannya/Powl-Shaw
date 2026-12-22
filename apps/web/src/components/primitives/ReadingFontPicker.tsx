"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_READING_FONT,
  type BuiltinReadingFont,
  type ReadingFont,
} from "@powlshaw/contracts";
import { Icon, PaperDialog, StatusNotice } from "@/components/primitives";
import { formatSiteCopy } from "@/config/site-copy";
import { applyReadingFontToDom, useAppearanceState } from "@/lib/ui/appearance";
import {
  BUILTIN_READING_FONT_OPTIONS,
  CUSTOM_FONTS_EVENT,
  deleteCustomReadingFont,
  ensureReadingFontReadyForText,
  extractCustomFontId,
  importCustomReadingFontBytes,
  importCustomReadingFontFile,
  isLocalFontAccessSupported,
  listCustomReadingFonts,
  MAX_CUSTOM_READING_FONT_BYTES,
  MAX_CUSTOM_READING_FONTS,
  queryInstalledLocalFonts,
  quoteCssFontFamily,
  type CustomReadingFontMeta,
  type ImportCustomFontOutcome,
  type InstalledLocalFontOption,
} from "@/lib/ui/reading-fonts";
import { useExtraCopy } from "@/lib/ui/site-copy-context";

const noopSubscribe = () => () => {};
const getLocalFontSupportedClient = () => isLocalFontAccessSupported();
const getLocalFontSupportedServer = () => false;

export interface ReadingFontPickerProps {
  /** Compact density for `< 640px` mobile drawer vs desktop popover. */
  readonly compact?: boolean;
}

export function ReadingFontPicker({ compact = false }: Readonly<ReadingFontPickerProps>) {
  const readingPaperCopy = useExtraCopy("readingPaper");
  const { readingFont } = useAppearanceState();
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [customFonts, setCustomFonts] = useState<readonly CustomReadingFontMeta[]>([]);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [busyImport, setBusyImport] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly variant: "success" | "info" | "error";
    readonly text: string;
  } | null>(null);

  // Desktop Chromium progressive enhancement: pick from OS-installed fonts directly
  const supportsLocalFonts = useSyncExternalStore(
    noopSubscribe,
    getLocalFontSupportedClient,
    getLocalFontSupportedServer,
  );
  const [installedOpen, setInstalledOpen] = useState(false);
  const [installedLoading, setInstalledLoading] = useState(false);
  const [installedFonts, setInstalledFonts] = useState<readonly InstalledLocalFontOption[]>([]);
  const [installedQuery, setInstalledQuery] = useState("");
  const [installedError, setInstalledError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void listCustomReadingFonts(readingPaperCopy.readingFontCustomSectionTitle).then((list) => {
        if (!active) return;
        setCustomFonts(list);
      });
    };
    refresh();
    window.addEventListener(CUSTOM_FONTS_EVENT, refresh);
    return () => {
      active = false;
      window.removeEventListener(CUSTOM_FONTS_EVENT, refresh);
    };
  }, [readingPaperCopy.readingFontCustomSectionTitle]);

  const mapImportError = (outcome: Exclude<ImportCustomFontOutcome, { ok: true }>): string => {
    switch (outcome.code) {
      case "limit_reached":
        return readingPaperCopy.readingFontLimitError;
      case "too_large":
        return readingPaperCopy.readingFontSizeError;
      case "ttc_unsupported":
      case "invalid_format":
        return readingPaperCopy.readingFontFormatError;
      default:
        return readingPaperCopy.readingFontLoadError;
    }
  };

  const handleSelectBuiltin = (key: BuiltinReadingFont) => {
    setFeedback(null);
    applyReadingFontToDom(key, true);
    if (key !== "default" && key !== "system_sans" && key !== "system_serif") {
      setLoadingKey(key);
      void ensureReadingFontReadyForText(key).finally(() => {
        setLoadingKey((cur) => (cur === key ? null : cur));
      });
    }
  };

  const handleSelectCustom = (meta: CustomReadingFontMeta) => {
    const key: ReadingFont = `custom:${meta.id}`;
    setFeedback(null);
    setLoadingKey(key);
    applyReadingFontToDom(key, true);
    void ensureReadingFontReadyForText(key).finally(() => {
      setLoadingKey((cur) => (cur === key ? null : cur));
    });
  };

  const handleFileChange = async (file: File | null) => {
    if (!file || busyImport) return;
    setBusyImport(true);
    setFeedback(null);
    try {
      const outcome = await importCustomReadingFontFile(
        file,
        readingPaperCopy.readingFontCustomSectionTitle,
      );
      if (!outcome.ok) {
        setFeedback({ variant: "error", text: mapImportError(outcome) });
        return;
      }
      applyReadingFontToDom(outcome.key, true);
      setFeedback({
        variant: "success",
        text: formatSiteCopy(readingPaperCopy.readingFontImportedNoticeTemplate, {
          name: outcome.font.label,
        }),
      });
    } finally {
      setBusyImport(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleOpenInstalledPicker = async () => {
    setInstalledOpen(true);
    setInstalledError(null);
    setInstalledQuery("");
    if (installedFonts.length > 0) return;
    setInstalledLoading(true);
    try {
      const list = await queryInstalledLocalFonts();
      setInstalledFonts(list);
      if (list.length === 0) {
        setInstalledError(readingPaperCopy.readingFontInstalledDenied);
      }
    } catch {
      setInstalledError(readingPaperCopy.readingFontInstalledDenied);
    } finally {
      setInstalledLoading(false);
    }
  };

  const handlePickInstalledFont = async (item: InstalledLocalFontOption) => {
    if (busyImport) return;
    setBusyImport(true);
    setFeedback(null);
    setInstalledError(null);
    try {
      const blob = await item.blob();
      if (blob.size > MAX_CUSTOM_READING_FONT_BYTES) {
        setInstalledError(readingPaperCopy.readingFontSizeError);
        return;
      }
      const buffer = await blob.arrayBuffer();
      const outcome = await importCustomReadingFontBytes(
        buffer,
        item.fullName || item.family,
        `${item.postscriptName || item.family}.ttf`,
        readingPaperCopy.readingFontCustomSectionTitle,
      );
      if (!outcome.ok) {
        setInstalledError(mapImportError(outcome));
        return;
      }
      applyReadingFontToDom(outcome.key, true);
      setInstalledOpen(false);
      setFeedback({
        variant: "success",
        text: formatSiteCopy(readingPaperCopy.readingFontImportedNoticeTemplate, {
          name: outcome.font.label,
        }),
      });
    } catch {
      setInstalledError(readingPaperCopy.readingFontLoadError);
    } finally {
      setBusyImport(false);
    }
  };

  const handleDeleteCustom = async (meta: CustomReadingFontMeta) => {
    setFeedback(null);
    const activeCustomId = extractCustomFontId(readingFont);
    const removed = await deleteCustomReadingFont(meta.id);
    if (removed && activeCustomId === meta.id) {
      applyReadingFontToDom(DEFAULT_READING_FONT, true);
    }
  };

  const activeFontLabel = useMemo(() => {
    const customId = extractCustomFontId(readingFont);
    if (customId) {
      return (
        customFonts.find((f) => f.id === customId)?.label ??
        readingPaperCopy.readingFontCustomSectionTitle
      );
    }
    const builtinKey = readingFont as BuiltinReadingFont;
    return (
      readingPaperCopy.readingFontLabels[builtinKey] ?? readingPaperCopy.readingFontLabels.default
    );
  }, [customFonts, readingFont, readingPaperCopy]);

  const filteredInstalled = useMemo(() => {
    const q = installedQuery.trim().toLowerCase();
    const list = q
      ? installedFonts.filter(
          (item) =>
            item.family.toLowerCase().includes(q) ||
            item.fullName.toLowerCase().includes(q) ||
            item.postscriptName.toLowerCase().includes(q),
        )
      : installedFonts;
    return list.slice(0, 80);
  }, [installedFonts, installedQuery]);

  const atCustomLimit = customFonts.length >= MAX_CUSTOM_READING_FONTS;

  return (
    <div className="space-y-2.5 font-[family-name:var(--font-ui)] text-[12px] font-medium">
      <div className="flex items-baseline justify-between gap-2">
        <span className="shrink-0 tracking-[0.04em] text-[var(--ink-muted)]">
          {readingPaperCopy.readingFontSectionTitle}
        </span>
        <span className="truncate text-[var(--ink-secondary)]">
          {loadingKey ? readingPaperCopy.readingFontLoadingHint : activeFontLabel}
        </span>
      </div>

      {/* 6 SIL OFL Open-Source + 2 System Fonts */}
      <div className="grid grid-cols-2 gap-1.5">
        {BUILTIN_READING_FONT_OPTIONS.map((opt) => {
          const active = readingFont === opt.key;
          const label = readingPaperCopy.readingFontLabels[opt.key];
          const hint = readingPaperCopy.readingFontHints[opt.key];
          return (
            <button
              key={opt.key}
              type="button"
              aria-pressed={active}
              onClick={() => handleSelectBuiltin(opt.key)}
              className={`flex ${compact ? "min-h-[44px]" : "min-h-[36px] [@media(pointer:coarse)]:min-h-[44px]"} cursor-pointer items-center justify-between gap-1.5 border px-2 text-left transition-colors duration-[140ms] ${
                active
                  ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)] text-[var(--accent-vermilion-ink)]"
                  : "border-[var(--border-control)] bg-[var(--bg-sheet)] text-[var(--ink-primary)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-whisper)]"
              }`}
            >
              <span
                className="min-w-0 truncate text-[14px] leading-snug font-normal"
                style={{ fontFamily: opt.cssFamily }}
              >
                {label}
              </span>
              <span
                className={`shrink-0 font-[family-name:var(--font-ui)] text-[12px] font-medium ${
                  active ? "text-[var(--accent-vermilion-ink)]" : "text-[var(--ink-muted)]"
                }`}
              >
                {hint}
              </span>
            </button>
          );
        })}
      </div>

      {/* Device-Local Custom Fonts (IndexedDB, zero upload) */}
      <div className="space-y-1.5 border-t border-dashed border-[var(--border-hair)] pt-2">
        <div className="flex items-center justify-between gap-2 text-[var(--ink-muted)]">
          <span>{readingPaperCopy.readingFontCustomSectionTitle}</span>
          <span className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums">
            {customFonts.length}/{MAX_CUSTOM_READING_FONTS}
          </span>
        </div>

        {customFonts.length > 0 ? (
          <div className="flex flex-col gap-1">
            {customFonts.map((meta) => {
              const key: ReadingFont = `custom:${meta.id}`;
              const active = readingFont === key;
              return (
                <div
                  key={meta.id}
                  className={`flex items-stretch border ${
                    active
                      ? "border-[var(--accent-vermilion)] bg-[var(--surface-mark-reading)]"
                      : "border-[var(--border-hair)] bg-[var(--bg-sheet)]"
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectCustom(meta)}
                    className={`flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 border-0 bg-transparent px-2 text-left ${
                      compact
                        ? "min-h-[44px]"
                        : "min-h-[34px] [@media(pointer:coarse)]:min-h-[44px]"
                    } ${active ? "text-[var(--accent-vermilion-ink)]" : "text-[var(--ink-primary)]"}`}
                  >
                    <span className="min-w-0 truncate text-[14px] font-normal">{meta.label}</span>
                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {(meta.byteLength / (1024 * 1024)).toFixed(1)}MB
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={formatSiteCopy(readingPaperCopy.readingFontDeleteAriaTemplate, {
                      name: meta.label,
                    })}
                    onClick={() => void handleDeleteCustom(meta)}
                    className={`inline-flex shrink-0 cursor-pointer items-center justify-center border-0 border-l border-[var(--border-hair)] bg-transparent px-2 text-[var(--ink-muted)] hover:text-[var(--accent-vermilion-ink)] ${
                      compact
                        ? "min-h-[44px] min-w-[44px]"
                        : "min-h-[34px] min-w-[34px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]"
                    }`}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              );
            })}
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          id={fileInputId}
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          accept=".ttf,.otf,.woff2,font/ttf,font/otf,font/woff2"
          className="sr-only"
          onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
        />

        <div className={`grid gap-1.5 ${supportsLocalFonts ? "grid-cols-2" : "grid-cols-1"}`}>
          <button
            type="button"
            disabled={busyImport || atCustomLimit}
            onClick={() => fileInputRef.current?.click()}
            className={`inline-flex ${compact ? "min-h-[44px]" : "min-h-[34px] [@media(pointer:coarse)]:min-h-[44px]"} cursor-pointer items-center justify-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:opacity-55`}
          >
            <Icon name="upload" size={13} />
            <span className="truncate">{readingPaperCopy.readingFontImportAction}</span>
          </button>

          {supportsLocalFonts ? (
            <button
              type="button"
              disabled={busyImport || atCustomLimit}
              onClick={() => void handleOpenInstalledPicker()}
              className={`inline-flex ${compact ? "min-h-[44px]" : "min-h-[34px] [@media(pointer:coarse)]:min-h-[44px]"} cursor-pointer items-center justify-center gap-1.5 border border-[var(--border-control)] bg-[var(--bg-sheet)] px-2 text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] disabled:cursor-not-allowed disabled:opacity-55`}
            >
              <Icon name="search" size={13} />
              <span className="truncate">{readingPaperCopy.readingFontInstalledAction}</span>
            </button>
          ) : null}
        </div>

        <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] leading-[1.55] font-medium text-[var(--ink-muted)]">
          {readingPaperCopy.readingFontImportHint}
        </p>

        {feedback ? <StatusNotice variant={feedback.variant}>{feedback.text}</StatusNotice> : null}
      </div>

      {/* Desktop Chromium Installed OS Font Picker Dialog */}
      {supportsLocalFonts ? (
        <PaperDialog
          open={installedOpen}
          onClose={() => setInstalledOpen(false)}
          title={readingPaperCopy.readingFontInstalledDialogTitle}
          closedBy="any"
          maxWidthClass="max-w-[520px]"
        >
          <div className="space-y-3 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
            <input
              type="search"
              value={installedQuery}
              onChange={(e) => setInstalledQuery(e.target.value)}
              aria-label={readingPaperCopy.readingFontInstalledDialogTitle}
              placeholder={readingPaperCopy.readingFontInstalledSearchPlaceholder}
              className="min-h-[44px] w-full border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 font-[family-name:var(--font-ui)] text-[14px] font-normal text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
            />
            {installedError ? <StatusNotice variant="error">{installedError}</StatusNotice> : null}
            {installedLoading ? (
              <p className="m-0 py-6 text-center text-[var(--ink-muted)]">
                {readingPaperCopy.readingFontInstalledLoading}
              </p>
            ) : filteredInstalled.length === 0 ? (
              <p className="m-0 py-6 text-center text-[var(--ink-muted)]">
                {readingPaperCopy.readingFontInstalledEmpty}
              </p>
            ) : (
              <div className="max-h-[48dvh] divide-y divide-[var(--border-hair)] overflow-y-auto border border-[var(--border-hair)]">
                {filteredInstalled.map((item) => (
                  <button
                    key={`${item.family}-${item.postscriptName}`}
                    type="button"
                    disabled={busyImport}
                    onClick={() => void handlePickInstalledFont(item)}
                    className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-3 bg-[var(--bg-sheet)] px-3 py-2 text-left text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] disabled:opacity-55"
                  >
                    <span
                      className="min-w-0 truncate text-[14px] font-normal"
                      style={{
                        fontFamily: `${quoteCssFontFamily(item.family)}, var(--font-body-serif)`,
                      }}
                    >
                      {item.fullName || item.family}
                    </span>
                    <span className="shrink-0 text-[12px] text-[var(--ink-muted)]">
                      {item.style}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </PaperDialog>
      ) : null}
    </div>
  );
}
