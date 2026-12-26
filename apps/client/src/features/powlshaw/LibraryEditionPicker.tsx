import { useEffect, useRef, useState } from "react";
import { Icon, WarmDrawer } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { LibraryEventEdition } from "@/ports/types";
import { control, quiet, selected } from "../coreading/CommunityControls";

export type LibraryCategory = "all" | LibraryEventEdition["kind"];
const groups = [
  ["contest", "破晓杯正赛"],
  ["event", "常规活动"],
] as const;
const categories = [["all", "全部"], ...groups] as const;

export function editionNumber(item: LibraryEventEdition) {
  const number = String(item.editionNumber || "")
    .trim()
    .replace(/^第\s*|\s*届$/g, "");
  return number || item.title.match(/第\s*([一二三四五六七八九十\d０-９]+)\s*届/)?.[1] || "";
}

// The catalog has no timestamp. Sort numbered entries within each series and
// keep the supplied order for events that have no comparable date or number.
function sequence(item: LibraryEventEdition) {
  const label = editionNumber(item);
  const digits = label.normalize("NFKC").match(/\d+/);
  if (digits) return Number(digits[0]);
  const chinese = /^([一二三四五六七八九])?(十)?([一二三四五六七八九])?$/.exec(label);
  if (label && chinese) {
    const value = (s?: string) => (s ? "〇一二三四五六七八九".indexOf(s) : 0);
    return chinese[2] ? (value(chinese[1]) || 1) * 10 + value(chinese[3]) : value(chinese[1]);
  }
  const year = (item.title + " " + item.slug).match(/(?:19|20)\d{2}/);
  return year ? Number(year[0]) : null;
}

export function orderEditions(editions: readonly LibraryEventEdition[]) {
  const unique = [...new Map(editions.map((item) => [item.slug, item])).values()];
  return groups.flatMap(([kind]) => {
    const rows = unique.filter((item) => item.kind === kind);
    const ranked = rows.map((item) => ({ item, rank: sequence(item) }));
    const sorted = ranked
      .filter((row) => row.rank !== null)
      .sort((a, b) => Number(b.rank) - Number(a.rank));
    let index = 0;
    return ranked.map((row) => (row.rank === null ? row.item : sorted[index++]!.item));
  });
}

type PickerProps = {
  editions: readonly LibraryEventEdition[];
  category: LibraryCategory;
  current: string | undefined;
  total: number | undefined;
  busy: boolean;
  onChoose: (category: LibraryCategory, slug: string) => void;
};

export function LibraryEditionPicker({
  editions,
  category,
  current,
  total,
  busy,
  onChoose,
}: PickerProps) {
  const [open, setOpen] = useState(false);
  const activeOption = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  useBackHandler(open, close);
  const choices = editions.filter((item) => category === "all" || item.kind === category);
  const active = choices.find((item) => item.slug === current);
  const allSelected = current === "";
  const allLabel =
    category === "event" ? "全部活动" : category === "contest" ? "全部正赛" : "全部作品";
  const allText = total == null ? allLabel : `${allLabel} · ${total} 篇`;
  const label =
    category === "event" ? "选择活动" : category === "contest" ? "选择届次" : "选择届次或活动";
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      activeOption.current?.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, current]);
  function choose(slug: string) {
    close();
    if (slug !== current) onChoose(category, slug);
  }
  function option(item: LibraryEventEdition, inDrawer = false) {
    const chosen = item.slug === current;
    const number = editionNumber(item);
    return (
      <button
        type="button"
        key={item.slug}
        ref={inDrawer && chosen ? activeOption : undefined}
        aria-pressed={chosen}
        disabled={busy}
        onClick={() => choose(item.slug)}
        className={
          "flex min-h-[60px] w-full min-w-0 cursor-pointer items-center gap-2 rounded-[2px] border bg-[var(--bg-sheet)] px-3 py-2 text-left disabled:cursor-default " +
          (chosen
            ? "border-[var(--accent-vermilion)]"
            : "border-[var(--border-hair)] hover:border-[var(--border-control)]")
        }
      >
        <span className="ps-ui-label shrink-0 rounded-[2px] border border-[var(--ps-border-card-strong)] px-1.5 py-0.5 text-[var(--accent-vermilion-ink)]">
          {item.kind === "contest"
            ? number
              ? /^\d+$/.test(number)
                ? `第 ${number} 届`
                : `第${number}届`
              : "正赛"
            : "活动"}
        </span>
        <span className="min-w-0 flex-1">
          <span className="ps-display-title line-clamp-2 text-[16px] leading-snug text-[var(--ink-primary)]">
            {item.title}
          </span>
          {item.theme && (
            <span className="ps-marginalia mt-1 block truncate text-[14px] text-[var(--ink-secondary)]">
              {item.theme}
            </span>
          )}
        </span>
        <span className="ps-tabular shrink-0 text-[12px] text-[var(--ink-secondary)]">
          {item.workCount} 篇
        </span>
        {chosen && (
          <Icon name="check" size={15} className="shrink-0 text-[var(--accent-vermilion-ink)]" />
        )}
      </button>
    );
  }
  return (
    <div className="min-w-0 space-y-2">
      <div
        role="group"
        aria-label="作品类别"
        className="grid grid-cols-[0.75fr_1.25fr_1fr] rounded-[2px] border border-[var(--border-hair)] bg-[var(--bg-whisper)] p-0.5 sm:max-w-[420px]"
      >
        {categories.map(([key, name]) => (
          <button
            type="button"
            key={key}
            aria-pressed={key === category}
            disabled={busy || (key !== "all" && !editions.some((ed) => ed.kind === key))}
            className={
              "ps-editorial-chip disabled:opacity-60 " + (key === category ? selected : quiet)
            }
            onClick={() => {
              if (key !== category) onChoose(key, "");
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="sm:hidden">
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={busy}
          onClick={() => setOpen(true)}
          className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[2px] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 text-left text-[var(--ink-primary)]"
        >
          <span className="ps-display-title min-w-0 flex-1 truncate text-[16px]">
            {active?.title ?? (allSelected ? allLabel : label)}
          </span>
          {(active || allSelected) && (
            <span className="ps-tabular shrink-0 text-[12px] text-[var(--ink-secondary)]">
              {active?.workCount ?? total} 篇
            </span>
          )}
          <Icon name="chevron-down" size={16} className="shrink-0" />
        </button>
      </div>
      <div className="hidden sm:block">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            aria-pressed={allSelected}
            onClick={() => choose("")}
            className={control}
          >
            {allText}
          </button>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={busy}
            className={control}
            onClick={() => setOpen(true)}
          >
            {label}
            <Icon name="chevron-down" size={15} />
          </button>
        </div>
        <div
          className="ps-no-scrollbar flex gap-2 overflow-x-auto py-1"
          role="group"
          aria-label={label}
        >
          {choices.map((item) => (
            <div key={item.slug} className="w-[272px] shrink-0">
              {option(item)}
            </div>
          ))}
        </div>
      </div>
      <WarmDrawer
        open={open}
        onClose={close}
        title={label}
        maxHeightClass="max-h-[86dvh] [--ps-radius-drawer:2px]"
      >
        <button
          type="button"
          disabled={busy}
          onClick={() => choose("")}
          ref={allSelected ? activeOption : undefined}
          aria-pressed={allSelected}
          className={"ps-editorial-chip w-full " + (allSelected ? selected : quiet)}
        >
          {allText}
        </button>
        {groups.map(([key, name]) => {
          const rows = choices.filter((item) => item.kind === key);
          return rows.length ? (
            <section key={key} className="mt-4">
              <h3 className="ps-ui-label my-2 border-b border-[var(--border-hair)] pb-2 text-[var(--ink-muted)]">
                {name}
              </h3>
              <div className="grid gap-2">{rows.map((item) => option(item, true))}</div>
            </section>
          ) : null;
        })}
      </WarmDrawer>
    </div>
  );
}
