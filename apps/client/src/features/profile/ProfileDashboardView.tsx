import { lazy, Suspense, useState } from "react";
import { Icon } from "@/components/primitives";
import { INTERFACE_PAPERS, type HighlightColor } from "@/lib/v3-tokens";
import { getClientPort, isTauriRuntime } from "@/ports/client-port";
import type {
  AppLockConfig,
  AppearancePrefs,
  ByosProviderKind,
  ByosStatus,
  CustomReadingFont,
  DeviceSessionInfo,
  InboxMessage,
  PngSaveResult,
  ReaderHighlightMark,
  ReadingStatsSummary,
  ShelfBook,
  StorageUsageBreakdown,
  UserSession,
  WatchRootItem,
} from "@/ports/types";
import { ProfileIdentityCard } from "./ProfileIdentityCard";
import { ReadingCalendarCard } from "./ReadingCalendarCard";
import { canSync, connectionStatus } from "./cloudPresets";
import {
  Choices,
  formatBytes,
  ProfileRow,
  ProfileSwitch,
  SettingsGroup,
  useProfileAction,
} from "./ProfileShared";
import type { SettingsPage } from "./SettingsSheets";
import "./profile.css";

const AllNotesSheet = lazy(() =>
  import("./AllNotesSheet").then((m) => ({ default: m.AllNotesSheet })),
);
const ByosSyncSheet = lazy(() =>
  import("./ByosSyncSheet").then((m) => ({ default: m.ByosSyncSheet })),
);
const SettingsSheets = lazy(() =>
  import("./SettingsSheets").then((m) => ({ default: m.SettingsSheets })),
);

export interface ProfileUpdateInfo {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly hasUpdate: boolean;
  readonly tagName?: string;
  readonly title?: string;
  readonly notesSummary?: readonly string[];
  readonly publishedAt?: string | null;
  readonly downloadUrl?: string | null;
  readonly releaseUrl?: string | null;
}

export interface CloudConnection {
  provider: ByosProviderKind;
  endpointUrl?: string;
  bucket?: string;
  region?: string;
  username?: string;
  secret?: string;
}

export interface ReaderNoteLocation {
  readonly paragraphIndex: number;
  readonly startUtf16: number;
  readonly chapterKey: string;
  readonly status: ReaderHighlightMark["anchorState"];
}

export interface ProfileDashboardViewProps {
  readonly session: UserSession | null;
  readonly isDark: boolean;
  readonly appearance: AppearancePrefs;
  readonly stats: ReadingStatsSummary;
  readonly books: readonly ShelfBook[];
  readonly marks: readonly ReaderHighlightMark[];
  readonly inbox: readonly InboxMessage[];
  readonly byos: Omit<ByosStatus, "autoSyncOnLaunch"> & {
    readonly autoSyncOnLaunch?: boolean;
  };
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
    patch: {
      note: string;
      color: HighlightColor;
      visibility: "private_self" | "public";
    },
  ) => Promise<void>;
  readonly onOpenBookAtLocation?: (
    bookId: string,
    chapterIndex: number,
    location?: ReaderNoteLocation,
  ) => void;
  readonly onNavigateLocation?: (
    location: ReaderNoteLocation & {
      readonly bookId: string;
      readonly chapterIndex: number;
    },
  ) => void;
  readonly onDeleteMark: (markId: string, partition?: "personal" | "account") => Promise<void>;
  readonly onConfigureByos: (
    input: CloudConnection & {
      syncBookFiles: boolean;
      autoSyncOnLaunch?: boolean;
    },
  ) => Promise<void>;
  readonly onTestByosConnection?: (input: CloudConnection) => Promise<{
    ok: boolean;
    message: string;
    latencyMs?: number;
  }>;
  readonly onStartGoogleDriveAuth?: () => Promise<{
    readonly started: boolean;
    readonly nonce: string;
    readonly expiresAtMs: number;
  }>;
  readonly onCancelGoogleDriveAuth?: (nonce: string) => Promise<void>;
  /** The app awaits its first sync. A direct port returns the new connection. */
  readonly onFinishGoogleDriveAuth?: (input: {
    code: string;
    nonce: string;
    syncBookFiles?: boolean;
    autoSyncOnLaunch?: boolean;
  }) => Promise<void | ByosStatus>;
  readonly onTakePendingOAuthUrl?: () => Promise<string | null>;
  readonly autoSyncOnLaunch?: boolean;
  readonly onToggleAutoSync?: (enabled: boolean) => void | Promise<void>;
  readonly onTriggerByosSync: () => Promise<void>;
  readonly onResolveConflict: (
    conflictId: string,
    resolution: "keep_both" | "keep_local" | "keep_remote",
  ) => Promise<void>;
  readonly onDisconnectByos: () => Promise<void>;
  readonly onExportBackup: (includeOriginals: boolean) => Promise<void>;
  readonly onImportBackup?: () => Promise<{
    restored: boolean;
    cancelled?: boolean;
    partial?: boolean;
    booksFailed?: number;
    booksRestored?: number;
    marksRestored?: number;
    groupsRestored?: number;
  }>;
  readonly onClearCache: () => Promise<void>;
  readonly onSaveAppLock: (config: AppLockConfig, newPin?: string) => Promise<void>;
  readonly onAddWatchRoot: () => Promise<void>;
  readonly onRemoveWatchRoot: (id: string) => Promise<void>;
  readonly onNotify: (message: string, tone?: "neutral" | "success" | "error") => void;
  readonly onSavePng?: (filename: string, base64Png: string) => Promise<boolean | PngSaveResult>;
  readonly onSharePng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly shared: boolean }>;
  readonly onCopyPng?: (
    filename: string,
    base64Png: string,
  ) => Promise<{ readonly copied: boolean }>;
  readonly customFonts?: readonly Pick<CustomReadingFont, "id" | "name" | "family" | "bytes">[];
  readonly onImportCustomFont?: () => Promise<void>;
  readonly onRemoveCustomFont?: (id: string) => Promise<void>;
  readonly updateInfo?: ProfileUpdateInfo | null;
  readonly updateIgnoredVersion?: string | null;
  readonly onCheckUpdate?: (fresh: boolean) => Promise<ProfileUpdateInfo | null>;
  readonly onDownloadUpdate?: (url: string) => Promise<void>;
  readonly onIgnoreUpdateVersion?: (version: string) => void;
}

type Page = SettingsPage | "notes" | "sync";
type Open = (page: SettingsPage | "sync") => void;

function AppearanceCard({
  appearance,
  isDark,
  onUpdateAppearance,
  onOpen,
  customFonts,
}: Pick<
  ProfileDashboardViewProps,
  "appearance" | "isDark" | "onUpdateAppearance" | "customFonts"
> & {
  onOpen: Open;
}) {
  return (
    <SettingsGroup
      title="外观与阅读"
      action={
        <Choices
          label="显示模式"
          value={appearance.themePreference}
          onChange={(themePreference) => onUpdateAppearance({ themePreference })}
          options={[
            ["system", "跟随系统"],
            ["light", "日间"],
            ["dark", "夜间"],
          ]}
        />
      }
    >
      <div className="profile-papers" role="group" aria-label="界面纸色">
        {INTERFACE_PAPERS.map((paper) => {
          const tone = isDark ? paper.night : paper.day;
          const selected = appearance.interfacePaper === paper.key;
          return (
            <button
              type="button"
              key={paper.key}
              className="min-h-[44px] min-w-[44px]"
              aria-pressed={selected}
              style={{ backgroundColor: tone.page, color: tone.ink }}
              onClick={() => onUpdateAppearance({ interfacePaper: paper.key })}
            >
              <span
                className="profile-stationery"
                aria-hidden
                style={{ backgroundColor: tone.sheet, borderColor: tone.whisper }}
              >
                <span style={{ backgroundColor: tone.whisper }} />
                <i />
                <i />
              </span>
              <span className="flex items-center justify-center gap-1">
                {isDark ? paper.nightLabel : paper.dayLabel}
                {selected && <Icon name="check" size={12} />}
              </span>
            </button>
          );
        })}
      </div>
      <ProfileSwitch
        label="半透明背景"
        hint="关闭后，底栏和面板使用纯色背景"
        checked={appearance.paperMist}
        onChange={(paperMist) => onUpdateAppearance({ paperMist })}
      />
      <ProfileSwitch
        label="放大书架封面"
        hint="同时增大书籍之间的间距"
        checked={appearance.largeText}
        onChange={(largeText) => onUpdateAppearance({ largeText })}
      />
      <ProfileRow
        title="本地阅读字体"
        hint={customFonts?.length ? `已导入 ${customFonts.length} 款字体` : "从本机导入字体"}
        onClick={() => onOpen("fonts")}
      />
    </SettingsGroup>
  );
}

export function version(value: string) {
  return "v" + value.trim().replace(/^v/i, "");
}

export function currentVersion(info?: ProfileUpdateInfo | null) {
  return "破晓 · " + version(info?.currentVersion || "3.0.2");
}

export function newRelease(info?: ProfileUpdateInfo | null, ignored?: string | null) {
  return info?.hasUpdate && info.latestVersion !== ignored ? info : null;
}

function SettingsCards(props: ProfileDashboardViewProps & { onOpen: Open }) {
  const { storage, byos, appLock, onOpen } = props;
  const release = newRelease(props.updateInfo, props.updateIgnoredVersion);
  const used =
    storage.localBooksBytes +
    storage.coReadingCacheBytes +
    storage.ftsIndexBytes +
    storage.coverThumbnailsBytes;
  const syncHint = byos.conflicts.length
    ? `有 ${byos.conflicts.length} 处同步冲突需要处理`
    : byos.connected
      ? connectionStatus(byos)
      : "使用个人云盘同步阅读进度、划线与笔记";
  return (
    <>
      <AppearanceCard {...props} />
      <SettingsGroup title="同步、备份与存储">
        <ProfileRow
          title="跨设备云同步"
          hint={syncHint}
          icon={canSync(byos) ? "cloud" : "cloud-off"}
          onClick={() => onOpen("sync")}
        />
        <ProfileRow
          title="导出本地备份"
          hint="备份书架、进度、笔记和统计，可选是否包含原书"
          icon="download"
          onClick={() => onOpen("backup")}
        />
        <ProfileRow
          title="从本地备份恢复"
          hint={
            props.onImportBackup ? "选择破晓导出的 .psv3 或 ZIP 备份" : "请在破晓客户端中恢复备份"
          }
          icon="file-up"
          disabled={!props.onImportBackup}
          onClick={() => onOpen("restore")}
        />
        <ProfileRow
          title="本机存储与文件夹"
          hint={`已用 ${formatBytes(used)} · 管理书库文件夹和缓存`}
          onClick={() => onOpen("storage")}
        />
      </SettingsGroup>
      <SettingsGroup title="隐私与版本">
        <ProfileRow
          title="应用锁与隐私"
          hint={`应用锁${appLock.enabled ? "已开启" : "未开启"} · 后台${appLock.privacyMaskOnBackground ? "隐藏" : "显示"}阅读内容`}
          icon="shield"
          onClick={() => onOpen("privacy")}
        />
        <ProfileRow
          title="关于破晓"
          hint={
            release ? (
              <span className="profile-pill" data-tone="update">
                发现新版本 {version(release.latestVersion)}
              </span>
            ) : (
              currentVersion(props.updateInfo)
            )
          }
          icon="info"
          onClick={() => onOpen("about")}
        />
      </SettingsGroup>
    </>
  );
}

const ignoredVersionKey = "powlshaw.profile.ignoredUpdateVersion";

// A manual check can return data before the host publishes new props.
function useUpdates(props: ProfileDashboardViewProps) {
  const [checked, setChecked] = useState<{
    source: ProfileDashboardViewProps["updateInfo"];
    result: ProfileUpdateInfo;
  } | null>(null);
  const { updateInfo, updateIgnoredVersion, onCheckUpdate, onIgnoreUpdateVersion } = props;
  const [dismissed, setDismissed] = useState<string | null>(() => {
    if (onIgnoreUpdateVersion || updateIgnoredVersion !== undefined) return null;
    try {
      return localStorage.getItem(ignoredVersionKey);
    } catch {
      return null;
    }
  });
  return {
    updateInfo: checked && checked.source === updateInfo ? checked.result : (updateInfo ?? null),
    updateIgnoredVersion: dismissed ?? updateIgnoredVersion ?? null,
    ...(onCheckUpdate && {
      async onCheckUpdate(fresh: boolean) {
        const result = await onCheckUpdate(fresh);
        if (result) setChecked({ source: updateInfo, result });
        return result;
      },
    }),
    onIgnoreUpdateVersion(version: string) {
      setDismissed(version);
      if (onIgnoreUpdateVersion) onIgnoreUpdateVersion(version);
      else {
        try {
          localStorage.setItem(ignoredVersionKey, version);
        } catch {
          // The banner stays dismissed for this session if storage is unavailable.
        }
      }
    },
  };
}

export function ProfileDashboardView(props: ProfileDashboardViewProps) {
  const [page, setPage] = useState<Page | null>(null);
  // Each drawer reconnects to its own operation, including results settled while closed.
  const cloudAction = useProfileAction();
  const [syncing, setSyncing] = useState(false);
  const backupAction = useProfileAction();
  const restoreAction = useProfileAction();
  const [originals, setOriginals] = useState(false);
  const updates = useUpdates(props);
  const close = () => setPage(null);
  const savePng = props.onSavePng ?? (isTauriRuntime() ? getClientPort().savePng : undefined);
  const nativeBackup =
    !props.onImportBackup && isTauriRuntime()
      ? { onImportBackup: () => getClientPort().importLocalBackup() }
      : {};
  const { books, stats, marks, isDark, onNotify, onUpdateMark, onDeleteMark } = props;

  return (
    <div className="mx-auto flex w-full max-w-[920px] flex-col gap-4 px-4 pt-3 pb-10 sm:px-7">
      <ProfileIdentityCard
        {...props}
        onAccount={() => setPage("account")}
        onInbox={() => setPage("inbox")}
      />
      <ReadingCalendarCard
        {...{ books, stats, marks, onNotify }}
        onNotes={() => setPage("notes")}
        savePng={savePng}
      />
      <SettingsCards {...props} {...nativeBackup} {...updates} onOpen={setPage} />
      <Suspense fallback={null}>
        {page === "notes" && (
          <AllNotesSheet
            {...{ books, marks, isDark, onUpdateMark, onDeleteMark, onNotify }}
            session={props.session}
            {...(props.onOpenBookAtLocation && {
              onOpenBookAtLocation: props.onOpenBookAtLocation,
            })}
            {...(props.onNavigateLocation && { onNavigateLocation: props.onNavigateLocation })}
            savePng={savePng}
            {...(props.onSharePng && { onSharePng: props.onSharePng })}
            {...(props.onCopyPng && { onCopyPng: props.onCopyPng })}
            onClose={close}
          />
        )}
        {page === "sync" && (
          <ByosSyncSheet
            {...props}
            action={cloudAction}
            syncing={syncing}
            setSyncing={setSyncing}
            onClose={close}
          />
        )}
        {page && page !== "sync" && page !== "notes" && (
          <SettingsSheets
            {...props}
            {...nativeBackup}
            {...updates}
            backup={{ action: backupAction, restoreAction, originals, setOriginals }}
            page={page}
            onClose={close}
          />
        )}
      </Suspense>
    </div>
  );
}
