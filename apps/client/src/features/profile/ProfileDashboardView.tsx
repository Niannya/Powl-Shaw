import { useMemo, useState } from "react";
import {
  EmptyPlate,
  Icon,
  MoonWindowAvatar,
  PaperCard,
  Stamp,
  WarmDialog,
  WarmDrawer,
} from "@/components/primitives";
import {
  HIGHLIGHT_SWATCHES,
  INTERFACE_PAPERS,
  type HighlightColor,
  type InterfacePaper,
} from "@/lib/v3-tokens";
import { ExcerptCardModal } from "@/reader/ExcerptAndLightbox";
import { NoteQuickEditor } from "@/reader/NoteQuickEditor";
import { useBackHandler } from "@/ports/client-port";
import type {
  AppLockConfig,
  AppearancePrefs,
  ByosProviderKind,
  ByosStatus,
  DeviceSessionInfo,
  InboxMessage,
  ReaderHighlightMark,
  ReadingStatsSummary,
  ShelfBook,
  StorageUsageBreakdown,
  UserSession,
  WatchRootItem,
} from "@/ports/types";

export interface ProfileDashboardViewProps {
  readonly session: UserSession | null;
  readonly isDark: boolean;
  readonly appearance: AppearancePrefs;
  readonly stats: ReadingStatsSummary;
  readonly books: readonly ShelfBook[];
  readonly marks: readonly ReaderHighlightMark[];
  readonly inbox: readonly InboxMessage[];
  readonly byos: ByosStatus;
  readonly storage: StorageUsageBreakdown;
  readonly appLock: AppLockConfig;
  readonly watchRoots: readonly WatchRootItem[];
  readonly devices: readonly DeviceSessionInfo[];
  readonly onToggleDark: () => void;
  readonly onUpdateAppearance: (patch: Partial<AppearancePrefs>) => void;
  readonly onOpenLogin: () => void;
  readonly onLogout: () => Promise<void>;
  readonly onUpdateProfile: (patch: {
    displayName?: string;
    bio?: string;
    avatarDataUrl?: string;
  }) => Promise<void>;
  readonly onChangePassword: (input: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<void>;
  readonly onRefreshDevices: () => Promise<void>;
  readonly onRevokeDevice: (sessionId: string) => Promise<void>;
  readonly onMarkAllInboxRead: () => Promise<void>;
  readonly onUpdateMark: (
    mark: ReaderHighlightMark,
    patch: { note: string; color: HighlightColor; visibility: "private_self" | "public" },
  ) => Promise<void>;
  readonly onDeleteMark: (markId: string) => Promise<void>;
  readonly onConfigureByos: (input: {
    provider: ByosProviderKind;
    endpointUrl?: string;
    bucket?: string;
    region?: string;
    username?: string;
    secret?: string;
    syncBookFiles: boolean;
  }) => Promise<void>;
  readonly onTriggerByosSync: () => Promise<void>;
  readonly onResolveConflict: (
    conflictId: string,
    resolution: "keep_both" | "keep_local" | "keep_remote",
  ) => Promise<void>;
  readonly onDisconnectByos: () => Promise<void>;
  readonly onExportBackup: (includeOriginals: boolean) => Promise<void>;
  readonly onClearCache: () => Promise<void>;
  readonly onSaveAppLock: (config: AppLockConfig, newPin?: string) => Promise<void>;
  readonly onAddWatchRoot: () => Promise<void>;
  readonly onRemoveWatchRoot: (id: string) => Promise<void>;
  readonly onNotify: (message: string, tone?: "neutral" | "success" | "error") => void;
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} 分`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} 时 ${m} 分` : `${h} 小时`;
}

function formatDurationParts(minutes: number): { readonly num: string; readonly unit: string } {
  if (minutes < 60) return { num: String(minutes), unit: "分" };
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? { num: `${h}h${m}`, unit: "m" } : { num: String(h), unit: "小时" };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProfileDashboardView({
  session,
  isDark,
  appearance,
  stats,
  books,
  marks,
  inbox,
  byos,
  storage,
  appLock,
  watchRoots,
  devices,
  onToggleDark,
  onUpdateAppearance,
  onOpenLogin,
  onLogout,
  onUpdateProfile,
  onChangePassword,
  onRefreshDevices,
  onRevokeDevice,
  onMarkAllInboxRead,
  onUpdateMark,
  onDeleteMark,
  onConfigureByos,
  onTriggerByosSync,
  onResolveConflict,
  onDisconnectByos,
  onExportBackup,
  onClearCache,
  onSaveAppLock,
  onAddWatchRoot,
  onRemoveWatchRoot,
  onNotify,
}: ProfileDashboardViewProps) {
  const [inboxOpen, setInboxOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [byosOpen, setByosOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  // Notes manager state
  const [notesQuery, setNotesQuery] = useState("");
  const [notesColorFilter, setNotesColorFilter] = useState<HighlightColor | "all">("all");
  const [editingMark, setEditingMark] = useState<ReaderHighlightMark | null>(null);
  const [excerptMark, setExcerptMark] = useState<ReaderHighlightMark | null>(null);

  useBackHandler(
    Boolean(
      excerptMark ||
      editingMark ||
      aboutOpen ||
      privacyOpen ||
      storageOpen ||
      byosOpen ||
      notesOpen ||
      reportOpen ||
      accountOpen ||
      inboxOpen,
    ),
    () => {
      if (excerptMark) setExcerptMark(null);
      else if (editingMark) setEditingMark(null);
      else if (aboutOpen) setAboutOpen(false);
      else if (privacyOpen) setPrivacyOpen(false);
      else if (storageOpen) setStorageOpen(false);
      else if (byosOpen) setByosOpen(false);
      else if (notesOpen) setNotesOpen(false);
      else if (reportOpen) setReportOpen(false);
      else if (accountOpen) setAccountOpen(false);
      else if (inboxOpen) setInboxOpen(false);
    },
  );

  // Account edit form
  const [profileName, setProfileName] = useState(session?.displayName ?? "");
  const [profileBio, setProfileBio] = useState(session?.bio ?? "");
  const [curPwd, setCurPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");

  // BYOS config form (WebDAV / S3 first — zero browser bounce!)
  const [byosProvider, setByosProvider] = useState<ByosProviderKind>(byos.provider ?? "webdav");
  const [byosEndpoint, setByosEndpoint] = useState(byos.endpointLabel);
  const [byosBucket, setByosBucket] = useState("");
  const [byosRegion, setByosRegion] = useState("auto");
  const [byosUser, setByosUser] = useState("");
  const [byosSecret, setByosSecret] = useState("");
  const [byosSyncBooks, setByosSyncBooks] = useState(byos.syncBookFiles);

  // AppLock PIN setup
  const [pinDraft, setPinDraft] = useState("");

  // Report long-image template
  const [reportTheme, setReportTheme] = useState<"washi" | "inkstone" | "seasonal">("washi");

  const unreadCount = inbox.filter((m) => !m.read).length;

  // Build current-month 7-column heatmap matrix
  const monthCalendar = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7; // Mon=0
    const byDate = new Map(stats.days.map((d) => [d.date, d.minutes]));
    const cells: { day: number | null; minutes: number; isToday: boolean }[] = [];
    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ day: null, minutes: 0, isToday: false });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({
        day: d,
        minutes: byDate.get(iso) ?? 0,
        isToday: d === now.getDate(),
      });
    }
    return { year, month: month + 1, cells };
  }, [stats.days]);

  const filteredMarks = useMemo(() => {
    const q = notesQuery.trim().toLowerCase();
    return marks.filter((m) => {
      if (notesColorFilter !== "all" && m.color !== notesColorFilter) return false;
      if (!q) return true;
      return (
        m.exact.toLowerCase().includes(q) ||
        m.note.toLowerCase().includes(q) ||
        m.bookTitle.toLowerCase().includes(q)
      );
    });
  }, [marks, notesColorFilter, notesQuery]);

  const exportNotesMarkdown = () => {
    const lines = [
      `# 破晓读书笔记汇总`,
      ``,
      `导出时间：${new Date().toLocaleString("zh-CN")}`,
      ``,
      ...filteredMarks.flatMap((m) => [
        `## 《${m.bookTitle}》 · ${m.chapterTitle}`,
        `> ${m.exact}`,
        m.note ? `\n${m.note}` : "",
        ``,
      ]),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `powlshaw-notes-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify("已导出 Markdown 笔记集", "success");
  };

  const exportReadingReportPng = () => {
    const canvas = document.createElement("canvas");
    const w = 960;
    const h = 1280;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const palette =
      reportTheme === "inkstone"
        ? { bg: "#161412", card: "#221f1c", fg: "#ebe6de", muted: "#9e968a", accent: "#cc6258" }
        : reportTheme === "seasonal"
          ? { bg: "#eff6f1", card: "#ffffff", fg: "#19231d", muted: "#5b6c62", accent: "#2b665b" }
          : { bg: "#f7f6f3", card: "#fefdfb", fg: "#1b1a18", muted: "#6a665e", accent: "#b2342c" };

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = palette.accent;
    ctx.fillRect(72, 88, 6, 48);
    ctx.fillStyle = palette.fg;
    ctx.font = '500 42px "Noto Serif SC", Georgia, serif';
    ctx.fillText(`破晓阅读报告 · ${monthCalendar.year} 年 ${monthCalendar.month} 月`, 98, 128);
    ctx.fillStyle = palette.muted;
    ctx.font = '400 22px "Newsreader", serif';
    ctx.fillText("POWLSHAW READING ARCHIVE · EST. 2017", 98, 168);

    const kpis = [
      { label: "累计阅读", value: formatDuration(stats.totalMinutes) },
      { label: "本月活跃", value: `${stats.monthActiveDays} 天` },
      { label: "已读完", value: `${stats.finishedCount} 本` },
      { label: "划线与笔记", value: `${stats.notesCount} 条` },
    ];
    kpis.forEach((k, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = 72 + col * 420;
      const y = 230 + row * 165;
      ctx.fillStyle = palette.card;
      ctx.fillRect(x, y, 396, 140);
      ctx.fillStyle = palette.muted;
      ctx.font = "400 22px sans-serif";
      ctx.fillText(k.label, x + 28, y + 48);
      ctx.fillStyle = palette.fg;
      ctx.font = '500 42px "JetBrains Mono", monospace';
      ctx.fillText(k.value, x + 28, y + 106);
    });

    ctx.fillStyle = palette.fg;
    ctx.font = '500 26px "Noto Serif SC", serif';
    ctx.fillText("藏书与最近在读", 72, 620);
    books.slice(0, 6).forEach((b, i) => {
      const y = 680 + i * 74;
      ctx.fillStyle = palette.card;
      ctx.fillRect(72, y - 40, w - 144, 58);
      ctx.fillStyle = palette.fg;
      ctx.font = '500 24px "Noto Serif SC", serif';
      ctx.fillText(`《${b.title.slice(0, 24)}》`, 96, y - 2);
      ctx.fillStyle = palette.muted;
      ctx.font = "400 20px sans-serif";
      ctx.fillText(`${b.author} · ${Math.round(b.progressPercent)}%`, 640, y - 2);
    });

    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `powlshaw-reading-report-${monthCalendar.year}-${monthCalendar.month}.png`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify("阅读报告长图已保存", "success");
    }, "image/png");
  };

  return (
    <div className="mx-auto w-full max-w-[920px] px-4 pt-3 pb-10 sm:px-7">
      {/* Top 52px Bar: Title + One-Tap Day/Night + Inbox Bell */}
      <header className="mb-4 flex h-[52px] items-center justify-between gap-2">
        <h1 className="ps-display-title m-0 text-[24px] text-[var(--ink-primary)]">我的</h1>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={isDark ? "切至日间素纸" : "切至夜间墨砚"}
            onClick={onToggleDark}
            className="ps-touch-btn flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            <Icon name={isDark ? "sun" : "moon"} size={19} />
          </button>
          <button
            type="button"
            aria-label="站内消息信箱"
            onClick={() => setInboxOpen(true)}
            className="ps-touch-btn relative flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-primary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
          >
            <Icon name="bell" size={19} />
            {unreadCount > 0 ? (
              <span className="ps-tabular absolute top-2 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-vermilion)] px-1 text-[10px] text-white">
                {unreadCount}
              </span>
            ) : null}
          </button>
        </div>
      </header>

      <div className="flex flex-col gap-4">
        {/* 1. Moon-Window Avatar Identity Card */}
        <PaperCard className="p-4 sm:p-5">
          {session?.authenticated ? (
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setProfileName(session.displayName);
                  setProfileBio(session.bio);
                  setAccountOpen(true);
                  void onRefreshDevices();
                }}
                className="flex min-w-0 flex-1 items-center gap-3.5 border-0 bg-transparent p-0 text-left cursor-pointer"
              >
                <MoonWindowAvatar src={session.avatarUrl} name={session.displayName} size={54} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="ps-display-title truncate text-[19px] text-[var(--ink-primary)]">
                      {session.displayName}
                    </span>
                    <Stamp tone="vermilion">破晓成员</Stamp>
                  </div>
                  <p className="ps-ui-label mt-1 mb-0 truncate text-[12.5px] text-[var(--ink-muted)]">
                    {session.bio || `主笔名：${session.primaryPenName || session.username}`}
                  </p>
                </div>
              </button>
              <Icon name="chevron-right" size={18} className="shrink-0 text-[var(--ink-muted)]" />
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3.5">
                <MoonWindowAvatar name="破" size={52} />
                <div className="min-w-0">
                  <div className="ps-display-title text-[18px] text-[var(--ink-primary)]">
                    本机私人书架
                  </div>
                  <p className="ps-ui-label mt-1 mb-0 text-[12px] leading-snug text-[var(--ink-muted)] [text-wrap:pretty]">
                    登录后开启共读、书友圈与展厅
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenLogin}
                className="ps-ui-label ps-pressable min-h-[40px] shrink-0 rounded-full border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
              >
                登录 / 注册
              </button>
            </div>
          )}
        </PaperCard>

        {/* 2. Reading Statistics Dashboard + Soft 3-Tier Vermilion Heatmap Calendar */}
        <PaperCard className="p-4 sm:p-5">
          <div className="mb-3.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="ps-latin-eyebrow block text-[var(--ink-muted)]">
                READING ARCHIVE · {monthCalendar.year}.
                {String(monthCalendar.month).padStart(2, "0")}
              </span>
              <h2 className="ps-display-title mt-0.5 mb-0 text-[17px] text-[var(--ink-primary)]">
                阅读仪表盘
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setReportOpen(true)}
              className="ps-ui-label inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-1.5 text-[12px] text-[var(--ink-primary)] cursor-pointer hover:border-[var(--accent-vermilion)]"
            >
              统计与报告
              <Icon name="chevron-right" size={14} />
            </button>
          </div>

          {/* 4 KPI Cells (Refactoring UI §4.4 baseline-aligned value + secondary unit) */}
          <div className="mb-4 grid grid-cols-4 gap-2">
            {(
              [
                { label: "累计时长", ...formatDurationParts(stats.totalMinutes) },
                { label: "本月天数", num: String(stats.monthActiveDays), unit: "天" },
                { label: "已读完", num: String(stats.finishedCount), unit: "本" },
                { label: "全部笔记", num: String(stats.notesCount), unit: "条" },
              ] as const
            ).map((kpi) => (
              <div
                key={kpi.label}
                className="rounded-[12px] bg-[var(--bg-whisper)] px-2 py-2.5 text-center"
              >
                <div className="flex items-baseline justify-center gap-0.5">
                  <span className="ps-tabular text-[18px] leading-none font-medium text-[var(--ink-stat-emphasis,var(--ink-primary))]">
                    {kpi.num}
                  </span>
                  <span className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                    {kpi.unit}
                  </span>
                </div>
                <div className="ps-ui-label mt-1.5 text-[11.5px] text-[var(--ink-muted)]">
                  {kpi.label}
                </div>
              </div>
            ))}
          </div>

          {/* Frameless 7-Column Soft Dot-Matrix Month Calendar */}
          <div>
            <div className="mb-1.5 grid grid-cols-7 text-center text-[11px] text-[var(--ink-muted)]">
              {["一", "二", "三", "四", "五", "六", "日"].map((w) => (
                <span key={w} className="ps-ui-label">
                  {w}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {monthCalendar.cells.map((cell, idx) => {
                if (cell.day === null) return <span key={idx} />;
                const tier =
                  cell.minutes >= 60 ? 3 : cell.minutes >= 20 ? 2 : cell.minutes > 0 ? 1 : 0;
                const bg =
                  tier === 3
                    ? "var(--ps-cal-tier3)"
                    : tier === 2
                      ? "var(--ps-cal-tier2)"
                      : tier === 1
                        ? "var(--ps-cal-tier1)"
                        : "var(--bg-whisper)";
                return (
                  <div
                    key={idx}
                    title={`${cell.day}日 · ${cell.minutes}分钟`}
                    className={`relative flex h-8 items-center justify-center rounded-[8px] text-[12px] ${
                      cell.isToday ? "ring-1 ring-[var(--accent-vermilion)]" : ""
                    }`}
                    style={{ backgroundColor: bg }}
                  >
                    <span className="ps-tabular text-[var(--ink-primary)]">{cell.day}</span>
                    {/* Dual visual encoding for highest activity tier */}
                    {tier === 3 ? (
                      <span
                        aria-hidden="true"
                        className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[var(--accent-vermilion)]"
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </PaperCard>

        {/* 3. High-Frequency Reading Assets Dual Entry */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <PaperCard className="p-4">
            <button
              type="button"
              onClick={() => setNotesOpen(true)}
              className="flex w-full items-start justify-between gap-3 border-0 bg-transparent p-0 text-left cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Icon name="pen-line" size={16} className="text-[var(--accent-vermilion-ink)]" />
                  <span className="ps-display-title text-[16px] text-[var(--ink-primary)]">
                    全部笔记与书摘
                  </span>
                  <span className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                    {marks.length}
                  </span>
                </div>
                <p className="ps-marginalia mt-1.5 mb-0 line-clamp-1 text-[12.5px] text-[var(--ink-secondary)]">
                  {marks[0]?.exact || "长按正文划线写下的每一条想法都会安全归档在此"}
                </p>
              </div>
              <Icon
                name="chevron-right"
                size={17}
                className="mt-1 shrink-0 text-[var(--ink-muted)]"
              />
            </button>
          </PaperCard>

          <PaperCard className="p-4">
            <button
              type="button"
              onClick={() => setByosOpen(true)}
              className="flex w-full items-start justify-between gap-3 border-0 bg-transparent p-0 text-left cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Icon
                    name={byos.connected ? "cloud" : "cloud-off"}
                    size={16}
                    className="text-[var(--zone-salon-ink)]"
                  />
                  <span className="ps-display-title text-[16px] text-[var(--ink-primary)]">
                    跨设备云同步（BYOS）
                  </span>
                </div>
                <p className="ps-ui-label mt-1.5 mb-0 truncate text-[12.5px] text-[var(--ink-secondary)]">
                  {byos.connected
                    ? `${byos.provider?.toUpperCase()} · 上次同步 ${byos.lastSyncAt?.slice(5, 16).replace("T", " ") ?? "刚刚"}`
                    : "支持 WebDAV（坚果云/NAS）/ S3 免跳转直连"}
                </p>
              </div>
              <Icon
                name="chevron-right"
                size={17}
                className="mt-1 shrink-0 text-[var(--ink-muted)]"
              />
            </button>
          </PaperCard>
        </div>

        {/* 4. Warm Grouped Settings Cards */}
        {/* Group 1: Appearance & Reading */}
        <PaperCard className="p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="ps-latin-eyebrow block text-[var(--ink-muted)]">
                01 / APPEARANCE
              </span>
              <span className="ps-display-title text-[16px] text-[var(--ink-primary)]">
                外观与阅读
              </span>
            </div>
            <div className="inline-flex shrink-0 rounded-full bg-[var(--bg-whisper)] p-0.5">
              {(
                [
                  { key: "system", label: "跟随系统" },
                  { key: "light", label: "日间" },
                  { key: "dark", label: "夜间" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => onUpdateAppearance({ themePreference: opt.key })}
                  className={`ps-ui-label whitespace-nowrap rounded-full border-0 px-2.5 py-1 text-[11.5px] cursor-pointer ${
                    appearance.themePreference === opt.key
                      ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                      : "bg-transparent text-[var(--ink-muted)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 4 Visual Interface Paper Preview Cards */}
          <div className="mb-4 grid grid-cols-4 gap-2">
            {INTERFACE_PAPERS.map((paper) => {
              const active = appearance.interfacePaper === paper.key;
              const tone = isDark ? paper.night : paper.day;
              return (
                <button
                  key={paper.key}
                  type="button"
                  onClick={() =>
                    onUpdateAppearance({ interfacePaper: paper.key as InterfacePaper })
                  }
                  className={`flex flex-col gap-1.5 rounded-[12px] border p-2 text-left cursor-pointer transition-all ${
                    active
                      ? "border-[var(--accent-vermilion)] ring-1 ring-[var(--accent-vermilion)]"
                      : "border-[var(--ps-border-card)]"
                  }`}
                  style={{ backgroundColor: tone.page }}
                >
                  <div
                    className="flex h-9 flex-col justify-between rounded-[7px] border p-1.5"
                    style={{
                      backgroundColor: tone.sheet,
                      borderColor: isDark ? "rgba(235,230,222,0.12)" : "rgba(27,26,24,0.08)",
                    }}
                  >
                    <span
                      className="h-1.5 w-8 rounded-full opacity-70"
                      style={{ backgroundColor: tone.ink }}
                    />
                    <span
                      className="h-1 w-11 rounded-full opacity-35"
                      style={{ backgroundColor: tone.ink }}
                    />
                  </div>
                  <span className="ps-ui-label text-center text-[12px]" style={{ color: tone.ink }}>
                    {isDark ? paper.nightLabel : paper.dayLabel}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="divide-y divide-[var(--border-hair)]">
            <label className="flex items-center justify-between py-3 cursor-pointer">
              <div>
                <div className="ps-ui-label text-[14px] text-[var(--ink-primary)]">
                  轻透纸雾效果
                </div>
                <div className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                  关闭后全端底栏与抽屉退化为 100% 实色净纸
                </div>
              </div>
              <input
                type="checkbox"
                checked={appearance.paperMist}
                onChange={(e) => onUpdateAppearance({ paperMist: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-vermilion)]"
              />
            </label>
            <label className="flex items-center justify-between py-3 cursor-pointer">
              <div>
                <div className="ps-ui-label text-[14px] text-[var(--ink-primary)]">
                  大字书架模式
                </div>
                <div className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                  书架网格自动切换为更宽松的大封面列数
                </div>
              </div>
              <input
                type="checkbox"
                checked={appearance.largeText}
                onChange={(e) => onUpdateAppearance({ largeText: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-vermilion)]"
              />
            </label>
          </div>
        </PaperCard>

        {/* Group 2: Sync, Backup & Storage */}
        <PaperCard className="divide-y divide-[var(--border-hair)] px-4 sm:px-5">
          <div className="py-3">
            <span className="ps-latin-eyebrow text-[var(--ink-muted)]">
              02 / SYNC & STORAGE · 同步、备份与存储
            </span>
          </div>
          <button
            type="button"
            onClick={() => setByosOpen(true)}
            className="flex w-full items-center justify-between border-0 bg-transparent py-3.5 text-left cursor-pointer"
          >
            <div>
              <div className="ps-ui-label text-[14px] text-[var(--ink-primary)]">
                个人云盘同步（WebDAV / S3 / 网盘）
              </div>
              <div className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                {byos.connected ? `已连接 ${byos.endpointLabel}` : "未配置 · 个人数据完全归你所有"}
              </div>
            </div>
            <Icon name="chevron-right" size={17} className="text-[var(--ink-muted)]" />
          </button>
          <button
            type="button"
            onClick={() => void onExportBackup(false)}
            className="flex w-full items-center justify-between border-0 bg-transparent py-3.5 text-left cursor-pointer"
          >
            <div>
              <div className="ps-ui-label text-[14px] text-[var(--ink-primary)]">
                导出本地完整备份
              </div>
              <div className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                流式归档书架记录、阅读进度、全部笔记与统计
              </div>
            </div>
            <Icon name="download" size={17} className="text-[var(--ink-muted)]" />
          </button>
          <button
            type="button"
            onClick={() => setStorageOpen(true)}
            className="flex w-full items-center justify-between border-0 bg-transparent py-3.5 text-left cursor-pointer"
          >
            <div>
              <div className="ps-ui-label text-[14px] text-[var(--ink-primary)]">
                本机存储、监听文件夹与缓存清理
              </div>
              <div className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                已用{" "}
                {formatBytes(
                  storage.localBooksBytes +
                    storage.coReadingCacheBytes +
                    storage.coverThumbnailsBytes +
                    storage.ftsIndexBytes,
                )}
              </div>
            </div>
            <Icon name="chevron-right" size={17} className="text-[var(--ink-muted)]" />
          </button>
        </PaperCard>

        {/* Group 3: Privacy, Security & About */}
        <PaperCard className="divide-y divide-[var(--border-hair)] px-4 sm:px-5">
          <div className="py-3">
            <span className="ps-latin-eyebrow text-[var(--ink-muted)]">
              03 / PRIVACY & ABOUT · 隐私、安全与关于
            </span>
          </div>
          <button
            type="button"
            onClick={() => setPrivacyOpen(true)}
            className="flex w-full items-center justify-between border-0 bg-transparent py-3.5 text-left cursor-pointer"
          >
            <div>
              <div className="ps-ui-label text-[14px] text-[var(--ink-primary)]">
                隐私防窥与应用锁
              </div>
              <div className="ps-ui-label text-[12px] text-[var(--ink-muted)]">
                {appLock.enabled ? "已开启 PIN 应用锁" : "未开启"} ·{" "}
                {appLock.privacyMaskOnBackground ? "后台素纸遮罩已开启" : "后台遮罩未开启"}
              </div>
            </div>
            <Icon name="shield" size={17} className="text-[var(--ink-muted)]" />
          </button>
          <button
            type="button"
            onClick={() => setAboutOpen(true)}
            className="flex w-full items-center justify-between border-0 bg-transparent py-3.5 text-left cursor-pointer"
          >
            <div>
              <div className="ps-ui-label text-[14px] text-[var(--ink-primary)]">
                版本与开源许可声明
              </div>
              <div className="ps-tabular text-[12px] text-[var(--ink-muted)]">
                PowlShaw Reader V3 · Tauri v2
              </div>
            </div>
            <Icon name="info" size={17} className="text-[var(--ink-muted)]" />
          </button>
        </PaperCard>
      </div>

      {/* ================= Secondary Drawers & Dialogs ================= */}

      {/* Inbox Drawer */}
      <WarmDrawer
        open={inboxOpen}
        onClose={() => setInboxOpen(false)}
        title="站内消息信箱"
        headerRight={
          unreadCount > 0 ? (
            <button
              type="button"
              onClick={() => void onMarkAllInboxRead()}
              className="ps-ui-label rounded-full border border-[var(--ps-border-card)] bg-transparent px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] cursor-pointer"
            >
              全部已读
            </button>
          ) : null
        }
      >
        {inbox.length === 0 ? (
          <EmptyPlate
            icon="mail"
            title="信箱一片清净"
            description="共读批注回复、点赞与展厅消息会汇集在这里。"
          />
        ) : (
          <div className="flex flex-col gap-2">
            {inbox.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-[12px] border p-3 ${
                  msg.read
                    ? "border-[var(--ps-border-card)] bg-[var(--bg-page)]"
                    : "border-[color-mix(in_oklab,var(--accent-vermilion)_36%,transparent)] bg-[var(--bg-sheet)]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="ps-ui-label text-[13.5px] text-[var(--ink-primary)]">
                    {msg.title}
                  </span>
                  <span className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                    {msg.createdAt.slice(5, 16).replace("T", " ")}
                  </span>
                </div>
                <p className="ps-prose mt-1 mb-0 text-[13px] text-[var(--ink-secondary)]">
                  {msg.preview}
                </p>
              </div>
            ))}
          </div>
        )}
      </WarmDrawer>

      {/* Full Notes & Highlights Manager Drawer (with in-place edit!) */}
      <WarmDrawer
        open={notesOpen}
        onClose={() => setNotesOpen(false)}
        title={`全部笔记与书摘（${marks.length}）`}
        maxHeightClass="max-h-[88dvh]"
        headerRight={
          marks.length > 0 ? (
            <button
              type="button"
              onClick={exportNotesMarkdown}
              className="ps-ui-label rounded-full border border-[var(--ps-border-card)] bg-transparent px-2.5 py-1 text-[11.5px] text-[var(--ink-primary)] cursor-pointer"
            >
              导出 MD
            </button>
          ) : null
        }
      >
        <div className="mb-3 flex flex-col gap-2">
          <input
            type="search"
            value={notesQuery}
            onChange={(e) => setNotesQuery(e.target.value)}
            placeholder="跨书搜索划线原文、笔记或书名…"
            className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setNotesColorFilter("all")}
              className={`ps-ui-label rounded-full border px-3 py-1 text-[12px] cursor-pointer ${
                notesColorFilter === "all"
                  ? "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                  : "border-[var(--ps-border-card)] bg-transparent text-[var(--ink-muted)]"
              }`}
            >
              全部
            </button>
            {HIGHLIGHT_SWATCHES.map((s) => (
              <button
                key={s.color}
                type="button"
                onClick={() => setNotesColorFilter(s.color)}
                className={`ps-ui-label inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] cursor-pointer ${
                  notesColorFilter === s.color
                    ? "border-[var(--ink-primary)] bg-[var(--bg-sheet)] text-[var(--ink-primary)]"
                    : "border-[var(--ps-border-card)] bg-transparent text-[var(--ink-muted)]"
                }`}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: isDark ? s.nightHex : s.dayHex }}
                />
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {filteredMarks.length === 0 ? (
          <EmptyPlate
            icon="pen-line"
            title="还没有笔记"
            description="在任意书籍中长按拖选文字即可划线与写下想法；即使移除原书，你的笔记也会安全脱锚保留在此。"
          />
        ) : (
          <div className="flex flex-col gap-2.5">
            {filteredMarks.map((m) => {
              const sw = HIGHLIGHT_SWATCHES.find((s) => s.color === m.color);
              return (
                <div
                  key={m.id}
                  className="rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-3.5"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="ps-display-title truncate text-[13.5px] text-[var(--ink-primary)]">
                      《{m.bookTitle}》
                      {m.anchorState === "detached" ? (
                        <span className="ps-ui-label ml-1.5 text-[11px] text-[var(--ink-muted)]">
                          （已脱锚保留）
                        </span>
                      ) : null}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setExcerptMark(m)}
                        className="ps-ui-label border-0 bg-transparent p-0 text-[12px] text-[var(--ink-muted)] cursor-pointer hover:text-[var(--ink-primary)]"
                      >
                        书摘图
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingMark(m)}
                        className="ps-ui-label border-0 bg-transparent p-0 text-[12px] text-[var(--accent-vermilion-ink)] cursor-pointer"
                      >
                        编辑
                      </button>
                    </div>
                  </div>
                  <blockquote
                    className="ps-marginalia m-0 border-l-[2.5px] pl-2.5 text-[13px] leading-relaxed text-[var(--ink-secondary)]"
                    style={{ borderColor: isDark ? sw?.nightHex : sw?.dayHex }}
                  >
                    {m.exact}
                  </blockquote>
                  {m.note ? (
                    <p className="ps-prose mt-2 mb-0 text-[13.5px] text-[var(--ink-primary)]">
                      {m.note}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </WarmDrawer>

      {/* Reading Report & Long-Image Export Dialog */}
      <WarmDialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        title="阅读统计与报告长图"
        subtitle={`${monthCalendar.year} 年 ${monthCalendar.month} 月破晓藏书档案`}
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { key: "washi", label: "素纸刊页" },
                { key: "inkstone", label: "墨砚夜读" },
                { key: "seasonal", label: "季节藏书笺" },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setReportTheme(t.key)}
                className={`ps-ui-label rounded-[10px] border py-2 text-[12.5px] cursor-pointer ${
                  reportTheme === t.key
                    ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                    : "border-[var(--ps-border-card)] bg-[var(--bg-page)] text-[var(--ink-secondary)]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="rounded-[12px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-4">
            <div className="ps-display-title text-[16px]">
              本月活跃 {stats.monthActiveDays} 天 · 累计阅读 {formatDuration(stats.totalMinutes)}
            </div>
            <div className="ps-ui-label mt-1 text-[12.5px] text-[var(--ink-muted)]">
              已读完 {stats.finishedCount} 本 · 写下 {stats.notesCount} 条划线笔记
            </div>
          </div>

          <button
            type="button"
            onClick={exportReadingReportPng}
            className="ps-ui-label inline-flex items-center justify-center gap-2 rounded-[11px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] py-2.5 text-[13.5px] text-[var(--bg-sheet)] cursor-pointer"
          >
            <Icon name="download" size={16} />
            生成并保存月度报告长图
          </button>
        </div>
      </WarmDialog>

      {/* BYOS Cloud Sync Dialog (WebDAV / S3 First + Conflict Merge `<del>/<ins>`) */}
      <WarmDialog
        open={byosOpen}
        onClose={() => setByosOpen(false)}
        title="跨设备云同步（BYOS）"
        subtitle="优先支持 WebDAV / S3（App 内直填零跳转、国内免代理），破晓侧零托管"
        widthClass="w-[min(520px,calc(100vw-24px))]"
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-4 gap-1.5">
            {(
              [
                { key: "webdav", label: "WebDAV" },
                { key: "s3", label: "S3 / R2" },
                { key: "gdrive", label: "GDrive" },
                { key: "onedrive", label: "OneDrive" },
              ] as const
            ).map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setByosProvider(p.key)}
                className={`ps-ui-label rounded-[9px] border py-2 text-[12px] cursor-pointer ${
                  byosProvider === p.key
                    ? "border-[var(--accent-vermilion)] bg-[var(--bg-whisper)] text-[var(--ink-primary)]"
                    : "border-[var(--ps-border-card)] bg-[var(--bg-page)] text-[var(--ink-secondary)]"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <form
            className="flex flex-col gap-2.5"
            onSubmit={async (e) => {
              e.preventDefault();
              await onConfigureByos({
                provider: byosProvider,
                endpointUrl: byosEndpoint.trim(),
                bucket: byosBucket.trim(),
                region: byosRegion.trim(),
                username: byosUser.trim(),
                secret: byosSecret,
                syncBookFiles: byosSyncBooks,
              });
              onNotify("云盘配置已保存（凭据仅存系统密钥链）", "success");
            }}
          >
            {byosProvider === "webdav" || byosProvider === "s3" ? (
              <>
                <input
                  type="url"
                  required
                  value={byosEndpoint}
                  onChange={(e) => setByosEndpoint(e.target.value)}
                  placeholder={
                    byosProvider === "webdav"
                      ? "WebDAV 地址（如 https://dav.jianguoyun.com/dav/powlshaw）"
                      : "S3 兼容 Endpoint（如 https://<account>.r2.cloudflarestorage.com）"
                  }
                  className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
                />
                {byosProvider === "s3" ? (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={byosBucket}
                      onChange={(e) => setByosBucket(e.target.value)}
                      placeholder="Bucket 名称"
                      className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
                    />
                    <input
                      type="text"
                      value={byosRegion}
                      onChange={(e) => setByosRegion(e.target.value)}
                      placeholder="Region（如 auto）"
                      className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
                    />
                  </div>
                ) : null}
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={byosUser}
                    onChange={(e) => setByosUser(e.target.value)}
                    placeholder={byosProvider === "webdav" ? "账号 / 邮箱" : "Access Key ID"}
                    className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
                  />
                  <input
                    type="password"
                    value={byosSecret}
                    onChange={(e) => setByosSecret(e.target.value)}
                    placeholder={byosProvider === "webdav" ? "应用密码" : "Secret Access Key"}
                    className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
                  />
                </div>
              </>
            ) : (
              <p className="ps-ui-label m-0 rounded-[10px] bg-[var(--bg-whisper)] p-3 text-[12.5px] text-[var(--ink-secondary)]">
                将通过系统安全浏览器完成{" "}
                {byosProvider === "gdrive" ? "Google Drive (drive.file)" : "OneDrive (AppFolder)"}{" "}
                OAuth PKCE 授权，刷新令牌仅存于本机系统密钥链。
              </p>
            )}

            <label className="flex items-center justify-between rounded-[10px] bg-[var(--bg-whisper)] px-3 py-2.5 cursor-pointer">
              <span className="ps-ui-label text-[13px] text-[var(--ink-primary)]">
                同步本地电子书原文件（默认仅同步进度、笔记、分组与封面覆写）
              </span>
              <input
                type="checkbox"
                checked={byosSyncBooks}
                onChange={(e) => setByosSyncBooks(e.target.checked)}
                className="accent-[var(--accent-vermilion)]"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {byos.connected ? (
                <button
                  type="button"
                  onClick={() => void onDisconnectByos()}
                  className="ps-ui-label border-0 bg-transparent px-1 text-[12.5px] text-[var(--accent-vermilion-ink)] cursor-pointer"
                >
                  断开连接
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                {byos.connected ? (
                  <button
                    type="button"
                    onClick={() => void onTriggerByosSync()}
                    className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3.5 py-2 text-[13px] cursor-pointer"
                  >
                    立即同步
                  </button>
                ) : null}
                <button
                  type="submit"
                  className="ps-ui-label rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
                >
                  保存配置
                </button>
              </div>
            </div>
          </form>

          {/* Sync Conflict Vertical Dual-Card with `<del>`/`<ins>` & Safe "两版都保留" Primary CTA */}
          {byos.conflicts.length > 0 ? (
            <div className="flex flex-col gap-3 border-t border-[var(--border-hair)] pt-3">
              <div className="ps-ui-label text-[12.5px] text-[var(--accent-vermilion-ink)]">
                待处理同步冲突（{byos.conflicts.length}）
              </div>
              {byos.conflicts.map((c) => (
                <div
                  key={c.id}
                  className="rounded-[12px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] p-3"
                >
                  <div className="ps-display-title mb-2 text-[14px]">
                    《{c.bookTitle}》 · {c.entityLabel}
                  </div>
                  <div className="mb-2 rounded-[9px] bg-[var(--surface-diff-del)] p-2.5 text-[13px]">
                    <div className="ps-ui-label mb-1 text-[11px] text-[var(--ink-muted)]">
                      本机版本 · {c.localUpdatedAt}
                    </div>
                    <del className="no-underline">{c.localText}</del>
                  </div>
                  <div className="mb-3 rounded-[9px] bg-[var(--surface-diff-ins)] p-2.5 text-[13px]">
                    <div className="ps-ui-label mb-1 text-[11px] text-[var(--ink-muted)]">
                      云端版本 · {c.remoteUpdatedAt}
                    </div>
                    <ins className="no-underline">{c.remoteText}</ins>
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => void onResolveConflict(c.id, "keep_local")}
                      className="ps-ui-label rounded-[8px] border border-[var(--ps-border-card)] bg-transparent px-3 py-1.5 text-[12px] cursor-pointer"
                    >
                      仅留本机
                    </button>
                    <button
                      type="button"
                      onClick={() => void onResolveConflict(c.id, "keep_remote")}
                      className="ps-ui-label rounded-[8px] border border-[var(--ps-border-card)] bg-transparent px-3 py-1.5 text-[12px] cursor-pointer"
                    >
                      仅留云端
                    </button>
                    <button
                      type="button"
                      onClick={() => void onResolveConflict(c.id, "keep_both")}
                      className="ps-ui-label rounded-[8px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3.5 py-1.5 text-[12px] text-[var(--bg-sheet)] cursor-pointer"
                    >
                      两版都保留
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </WarmDialog>

      {/* Storage & Watch Folders Dialog */}
      <WarmDialog
        open={storageOpen}
        onClose={() => setStorageOpen(false)}
        title="存储、监听目录与缓存"
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { label: "本地电子书", bytes: storage.localBooksBytes },
                { label: "共读离线正文", bytes: storage.coReadingCacheBytes },
                { label: "封面缩略图", bytes: storage.coverThumbnailsBytes },
                { label: "FTS5 检索索引", bytes: storage.ftsIndexBytes },
              ] as const
            ).map((item) => (
              <div key={item.label} className="rounded-[10px] bg-[var(--bg-page)] p-3">
                <div className="ps-ui-label text-[11.5px] text-[var(--ink-muted)]">
                  {item.label}
                </div>
                <div className="ps-tabular mt-0.5 text-[15px] text-[var(--ink-primary)]">
                  {formatBytes(item.bytes)}
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={async () => {
              await onClearCache();
              onNotify("已清理缩略图与临时缓存（书籍与笔记完好无损）", "success");
            }}
            className="ps-ui-label rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] py-2.5 text-[13px] text-[var(--ink-primary)] cursor-pointer"
          >
            清理临时缓存（不删除书籍与笔记）
          </button>

          <div className="border-t border-[var(--border-hair)] pt-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="ps-ui-label text-[13px] text-[var(--ink-primary)]">
                监听书库文件夹（桌面）
              </span>
              <button
                type="button"
                onClick={() => void onAddWatchRoot()}
                className="ps-ui-label rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-1 text-[12px] cursor-pointer"
              >
                + 添加目录
              </button>
            </div>
            {watchRoots.length === 0 ? (
              <p className="ps-ui-label m-0 text-[12px] text-[var(--ink-muted)]">
                未添加监听目录；网络盘或移动硬盘掉线时绝不会误删书架记录
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {watchRoots.map((root) => (
                  <div
                    key={root.id}
                    className="flex items-center justify-between rounded-[9px] bg-[var(--bg-page)] px-3 py-2"
                  >
                    <span className="ps-tabular truncate text-[12px]">{root.path}</span>
                    <button
                      type="button"
                      onClick={() => void onRemoveWatchRoot(root.id)}
                      className="border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </WarmDialog>

      {/* Privacy & App Lock Dialog */}
      <WarmDialog
        open={privacyOpen}
        onClose={() => setPrivacyOpen(false)}
        title="隐私防窥与应用锁"
        subtitle="应用锁 PIN 与凭据仅存于系统安全密钥链"
      >
        <div className="flex flex-col gap-3">
          <label className="flex items-center justify-between rounded-[11px] bg-[var(--bg-page)] px-3.5 py-3 cursor-pointer">
            <span className="ps-ui-label text-[13.5px]">启用应用锁</span>
            <input
              type="checkbox"
              checked={appLock.enabled}
              onChange={(e) => void onSaveAppLock({ ...appLock, enabled: e.target.checked })}
              className="accent-[var(--accent-vermilion)]"
            />
          </label>
          <div className="flex gap-2">
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={pinDraft}
              onChange={(e) => setPinDraft(e.target.value)}
              placeholder={appLock.hasPin ? "输入新 4–8 位数字 PIN 以修改" : "设置 4–8 位数字 PIN"}
              className="min-w-0 flex-1 rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[13.5px]"
            />
            <button
              type="button"
              onClick={async () => {
                if (pinDraft.length < 4) {
                  onNotify("PIN 至少需要 4 位数字", "error");
                  return;
                }
                await onSaveAppLock({ ...appLock, enabled: true }, pinDraft);
                setPinDraft("");
                onNotify("应用锁 PIN 已保存", "success");
              }}
              className="ps-ui-label shrink-0 rounded-[10px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-3.5 py-2 text-[13px] text-[var(--bg-sheet)] cursor-pointer"
            >
              设置 PIN
            </button>
          </div>
          <label className="flex items-center justify-between rounded-[11px] bg-[var(--bg-page)] px-3.5 py-3 cursor-pointer">
            <div>
              <div className="ps-ui-label text-[13.5px]">切后台自动覆盖素纸防窥遮罩</div>
              <div className="ps-ui-label text-[11.5px] text-[var(--ink-muted)]">
                防止多任务切换器预览正在阅读的正文
              </div>
            </div>
            <input
              type="checkbox"
              checked={appLock.privacyMaskOnBackground}
              onChange={(e) =>
                void onSaveAppLock({ ...appLock, privacyMaskOnBackground: e.target.checked })
              }
              className="accent-[var(--accent-vermilion)]"
            />
          </label>
          <label className="flex items-center justify-between rounded-[11px] bg-[var(--bg-page)] px-3.5 py-3 cursor-pointer">
            <span className="ps-ui-label text-[13.5px]">快捷方式中隐藏具体书名</span>
            <input
              type="checkbox"
              checked={appLock.hideTitleInShortcuts}
              onChange={(e) =>
                void onSaveAppLock({ ...appLock, hideTitleInShortcuts: e.target.checked })
              }
              className="accent-[var(--accent-vermilion)]"
            />
          </label>
        </div>
      </WarmDialog>

      {/* Account, Profile, Password & Device Sessions Dialog */}
      <WarmDialog
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
        title="账号资料与设备管理"
      >
        {session ? (
          <div className="flex flex-col gap-4">
            <form
              className="flex flex-col gap-2.5"
              onSubmit={async (e) => {
                e.preventDefault();
                await onUpdateProfile({ displayName: profileName.trim(), bio: profileBio.trim() });
                onNotify("个人资料已更新", "success");
              }}
            >
              <input
                type="text"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                placeholder="显示昵称"
                className="rounded-[10px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3 py-2 text-[14px]"
              />
              <textarea
                rows={2}
                value={profileBio}
                onChange={(e) => setProfileBio(e.target.value)}
                placeholder="个人简介"
                className="rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] p-2.5 text-[13.5px]"
              />
              <button
                type="submit"
                className="ps-ui-label self-end rounded-[9px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] px-4 py-1.5 text-[12.5px] text-[var(--bg-sheet)] cursor-pointer"
              >
                保存资料
              </button>
            </form>

            <form
              className="flex flex-col gap-2 border-t border-[var(--border-hair)] pt-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!curPwd || !newPwd) return;
                await onChangePassword({ currentPassword: curPwd, newPassword: newPwd });
                setCurPwd("");
                setNewPwd("");
                onNotify("密码修改成功", "success");
              }}
            >
              <span className="ps-ui-label text-[12px] text-[var(--ink-muted)]">修改登录密码</span>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="password"
                  value={curPwd}
                  onChange={(e) => setCurPwd(e.target.value)}
                  placeholder="当前密码"
                  className="rounded-[9px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2 text-[13px]"
                />
                <input
                  type="password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="新密码"
                  className="rounded-[9px] border border-[var(--ps-border-card)] bg-[var(--bg-page)] px-3 py-2 text-[13px]"
                />
              </div>
              <button
                type="submit"
                className="ps-ui-label self-end rounded-[9px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-page)] px-3.5 py-1.5 text-[12.5px] cursor-pointer"
              >
                更新密码
              </button>
            </form>

            <div className="border-t border-[var(--border-hair)] pt-3">
              <div className="ps-ui-label mb-2 text-[12px] text-[var(--ink-muted)]">
                已登录设备（{devices.length}）
              </div>
              <div className="flex flex-col gap-1.5">
                {devices.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between rounded-[9px] bg-[var(--bg-page)] px-3 py-2 text-[12.5px]"
                  >
                    <div>
                      <div className="ps-ui-label text-[var(--ink-primary)]">
                        {d.deviceLabel} {d.isCurrent ? "（本机）" : ""}
                      </div>
                      <div className="ps-ui-label text-[11px] text-[var(--ink-muted)]">
                        {d.devicePlatform} · v{d.appVersion}
                      </div>
                    </div>
                    {!d.isCurrent ? (
                      <button
                        type="button"
                        onClick={() => void onRevokeDevice(d.id)}
                        className="ps-ui-label border-0 bg-transparent text-[12px] text-[var(--accent-vermilion-ink)] cursor-pointer"
                      >
                        注销
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={async () => {
                await onLogout();
                setAccountOpen(false);
                onNotify("已退出破晓账号（个人书架与本地笔记完全保留）");
              }}
              className="ps-ui-label rounded-[10px] border border-[color-mix(in_oklab,var(--accent-vermilion)_40%,transparent)] bg-transparent py-2.5 text-[13px] text-[var(--accent-vermilion-ink)] cursor-pointer"
            >
              退出破晓账号（不影响个人本地书库）
            </button>
          </div>
        ) : null}
      </WarmDialog>

      {/* About & Open-Source Licenses */}
      <WarmDialog
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        title="关于破晓阅读器 V3"
        subtitle="POWLSHAW · EST. 2017"
      >
        <div className="ps-prose flex flex-col gap-2.5 text-[13.5px] leading-relaxed text-[var(--ink-secondary)]">
          <p className="m-0">
            破晓全平台阅读器 V3 基于 Tauri v2 + React 19 + 标准原生 SQLite（FTS5、零
            SQLCipher）构建，覆盖 Android、iOS、Windows、macOS 与 Linux 五端，100% 本地原生交互。
          </p>
          <div className="rounded-[10px] bg-[var(--bg-page)] p-3 text-[12.5px]">
            <div className="ps-ui-label mb-1 text-[var(--ink-primary)]">开源组件与字体声明</div>
            <ul className="m-0 list-disc pl-4 space-y-1">
              <li>阅读解析核心：`foliate-js`（MIT License，安全无脚本补丁版）</li>
              <li>
                随包排印字体：Source Han Serif SC、GenRyuMin、Zhuque Fangsong、LXGW
                WenKai、Newsreader、JetBrains Mono（SIL Open Font License 1.1）
              </li>
            </ul>
          </div>
        </div>
      </WarmDialog>

      {/* In-Place Mark Editor from All Notes */}
      <NoteQuickEditor
        open={Boolean(editingMark)}
        isDark={isDark}
        isCoReading={false}
        quoteText={editingMark?.exact ?? ""}
        initialNote={editingMark?.note ?? ""}
        initialColor={editingMark?.color ?? "red"}
        initialVisibility={editingMark?.visibility ?? "private_self"}
        onClose={() => setEditingMark(null)}
        onSave={async (patch) => {
          if (!editingMark) return;
          await onUpdateMark(editingMark, patch);
          onNotify("笔记已更新", "success");
        }}
        onDelete={async () => {
          if (!editingMark) return;
          await onDeleteMark(editingMark.id);
          onNotify("已删除笔记");
        }}
      />

      <ExcerptCardModal
        open={Boolean(excerptMark)}
        onClose={() => setExcerptMark(null)}
        quote={excerptMark?.exact ?? ""}
        {...(excerptMark?.note ? { note: excerptMark.note } : {})}
        bookTitle={excerptMark?.bookTitle ?? ""}
        author={excerptMark?.bookAuthor ?? ""}
        {...(excerptMark?.chapterTitle ? { chapterTitle: excerptMark.chapterTitle } : {})}
      />
    </div>
  );
}
