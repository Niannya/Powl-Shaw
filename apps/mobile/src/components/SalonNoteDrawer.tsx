/*
 * Refactoring UI Step 1-3 Constraint Brief (SalonNoteDrawer):
 * - Content Ranking: Primary = Celadon dashed top-bar note editor (`联网后发布` offline queue ready) | Secondary = Linked-work pen name picker (strictly filtered per `P0-03a`!) & quote preview
 * - Hard Security Invariant (`spec.md §5.5`): Local plain-text excerpts never auto-link `@slug`/`[[title]]` and never allow unrelated pen names; copyrighted co-reading books cannot send excerpts here
 * - Modern Web Guidance: Native modal `<dialog>` with `overscroll-behavior: contain`
 */
import { useEffect, useRef, useState } from "react";
import { ArictiaButton, Icon, Stamp } from "@/components/primitives";

export interface SalonPenNameOption {
  readonly id: string;
  readonly slug: string | null;
  readonly name: string;
  readonly isAccountDefault: boolean;
  /** True ONLY when this owned pen name is credited as an author on `linkedWorkSlug` (`P0-03a`). */
  readonly creditedForWork?: boolean;
}

export interface SalonNoteDraftPayload {
  readonly title: string;
  readonly body: string;
  readonly quoteText?: string;
  readonly linkedWorkSlug?: string;
  readonly linkedChapterSlug?: string;
  readonly contentRevision?: number;
  readonly paragraphIndex?: number;
  readonly offsetStart?: number;
  readonly offsetEnd?: number;
  readonly authorSlug: string | null;
  readonly authorPenNameId: string;
}

export function SalonNoteDrawer({
  isOnline,
  quoteText,
  linkedWorkSlug,
  linkedChapterSlug,
  contentRevision,
  paragraphIndex,
  offsetStart,
  offsetEnd,
  availablePenNames,
  initialBody = "",
  onSubmit,
  onClose,
}: Readonly<{
  isOnline: boolean;
  quoteText?: string;
  linkedWorkSlug?: string;
  linkedChapterSlug?: string;
  contentRevision?: number;
  paragraphIndex?: number;
  offsetStart?: number;
  offsetEnd?: number;
  availablePenNames: readonly SalonPenNameOption[];
  initialBody?: string;
  onSubmit: (payload: SalonNoteDraftPayload) => Promise<void> | void;
  onClose: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState(initialBody);
  const [submitting, setSubmitting] = useState(false);
  // Strict P0-03a: only allow non-default pen names that belong to the intersection of owned pens AND credited authors of linkedWorkSlug
  const permittedPenNames = linkedWorkSlug
    ? availablePenNames.filter((p) => p.isAccountDefault || p.creditedForWork === true)
    : availablePenNames.filter((p) => p.isAccountDefault);
  const [penNameId, setPenNameId] = useState(() => permittedPenNames[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      if (dialog.open) dialog.close();
    };
  }, [onClose]);

  const charCount = Array.from(body).length;

  const handleSave = async () => {
    if (submitting) return;
    if (!body.trim()) {
      setError("请输入随笔正文");
      return;
    }
    if (charCount > 20000) {
      setError("随笔正文超出 20,000 字上限，请精简后再发");
      return;
    }
    const chosen = permittedPenNames.find((p) => p.id === penNameId);
    if (!chosen) {
      setError("请选择有效的署名身份");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({
        title: title.trim(),
        body: body.trim(),
        ...(quoteText ? { quoteText } : {}),
        ...(linkedWorkSlug ? { linkedWorkSlug } : {}),
        ...(linkedChapterSlug ? { linkedChapterSlug } : {}),
        ...(contentRevision !== undefined ? { contentRevision } : {}),
        ...(paragraphIndex !== undefined ? { paragraphIndex } : {}),
        ...(offsetStart !== undefined ? { offsetStart } : {}),
        ...(offsetEnd !== undefined ? { offsetEnd } : {}),
        authorSlug: chosen.slug,
        authorPenNameId: chosen.id,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "随笔未能保存，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="发到展厅随笔"
      className="fixed inset-0 flex h-dvh w-screen items-end justify-center bg-transparent p-0 sm:items-center sm:p-4"
    >
      <div
        className="flex max-h-[88dvh] w-full max-w-[560px] flex-col border border-[var(--border-control)] bg-[var(--bg-page)] text-[var(--ink-primary)]"
        style={{ borderTop: "2px dashed var(--zone-salon-accent)" }}
      >
        <header className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-hair)] px-4">
          <div className="flex items-center gap-2">
            <h2 className="m-0 font-[family-name:var(--font-display-serif)] text-[16px] font-normal">
              发到展厅随笔
            </h2>
            {!isOnline ? (
              <Stamp variant="dashed" tone="salon">
                联网后发布
              </Stamp>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭随笔抽屉"
            className="inline-flex h-[44px] w-[44px] items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
          >
            <Icon name="x" size={16} />
          </button>
        </header>

        <div className="ps-drawer-scroll flex flex-1 flex-col gap-3.5 p-4">
          {quoteText ? (
            <blockquote
              className="m-0 bg-[var(--bg-whisper)] py-2.5 pr-3 pl-3 font-[family-name:var(--font-marginalia)] text-[14px] leading-[1.7] text-[var(--ink-secondary)]"
              style={{ borderLeft: "2px dashed var(--zone-salon-accent)" }}
            >
              “{quoteText}”
            </blockquote>
          ) : null}

          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="标题（可选）"
            className="min-h-[44px] w-full border-0 border-b border-[var(--border-hair)] bg-transparent font-[family-name:var(--font-display-serif)] text-[16px] text-[var(--ink-primary)] focus:border-[var(--zone-salon-accent)] focus:outline-none"
          />

          <textarea
            aria-label="随笔正文"
            rows={7}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="写下你的随想（最高 20,000 字，离线时自动保存待联网后发布）……"
            className="min-h-[160px] w-full resize-y border border-[var(--border-hair)] bg-[var(--bg-sheet)] p-3 font-[family-name:var(--font-body-serif)] text-[15px] leading-[1.75] text-[var(--ink-primary)] focus:border-[var(--zone-salon-accent)] focus:outline-none"
          />

          {permittedPenNames.length > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="ps-ui-micro text-[var(--ink-muted)]">署名身份</span>
              <div className="flex flex-wrap gap-1.5">
                {permittedPenNames.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={penNameId === p.id}
                    onClick={() => setPenNameId(p.id)}
                    className="min-h-[44px] px-3 ps-ui-micro cursor-pointer"
                    style={{
                      backgroundColor: penNameId === p.id ? "var(--bg-sheet)" : "var(--bg-whisper)",
                      border:
                        penNameId === p.id
                          ? "1.5px solid var(--zone-salon-accent)"
                          : "1px solid var(--border-hair)",
                      color: penNameId === p.id ? "var(--ink-primary)" : "var(--ink-secondary)",
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="ps-ui-micro m-0 text-[var(--ink-muted)]">
              当前仅使用账号默认身份（未关联站内对应笔名作品）
            </p>
          )}

          {error ? (
            <p role="alert" className="ps-ui-micro m-0 text-[var(--accent-vermilion-ink)]">
              {error}
            </p>
          ) : null}
        </div>

        <footer
          className="flex shrink-0 items-center justify-between border-t border-[var(--border-hair)] bg-[var(--bg-sheet)] px-4 py-3"
          style={{ paddingBottom: "calc(12px + var(--safe-area-bottom))" }}
        >
          <ArictiaButton tone="zone" disabled={submitting} onClick={() => void handleSave()}>
            {submitting ? "保存中…" : isOnline ? "发布到展厅" : "联网后发布"}
          </ArictiaButton>
          <span className="ps-ui-micro ps-tabular text-[var(--ink-muted)]">
            {charCount} / 20000
          </span>
        </footer>
      </div>
    </dialog>
  );
}
