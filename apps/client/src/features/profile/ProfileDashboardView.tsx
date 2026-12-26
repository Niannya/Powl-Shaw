import { useState } from "react";
import type { HighlightColor } from "@/lib/v3-tokens";
import { getClientPort, isTauriRuntime } from "@/ports/client-port";
import type {
  AppLockConfig,
  LocalBackupImportResult,
  LocalBackupRequest,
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
import { AllNotesSheet } from "./AllNotesSheet";
import { ByosSyncSheet } from "./ByosSyncSheet";
import { useProfileAction } from "./ProfileShared";
import { SettingsCards, SettingsSheets, type SettingsPage } from "./SettingsSheets";
import "./profile.css";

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
  readonly autoSyncOnLaunch?: boolean;
  readonly onToggleAutoSync?: (enabled: boolean) => void | Promise<void>;
  readonly onTriggerByosSync: () => Promise<void>;
  readonly onResolveConflict: (
    conflictId: string,
    resolution: "keep_both" | "keep_local" | "keep_remote",
  ) => Promise<void>;
  readonly onDisconnectByos: () => Promise<void>;
  readonly onExportBackup: (includeOriginals: boolean) => Promise<void>;
  readonly onImportBackup?: (request: LocalBackupRequest) => Promise<LocalBackupImportResult>;
  readonly onClearCache: () => Promise<void>;
  readonly onSaveAppLock: (config: AppLockConfig, newPin?: string) => Promise<void>;
  readonly onAddWatchRoot: () => Promise<void>;
  readonly onRemoveWatchRoot: (id: string) => Promise<void>;
  readonly onNotify: (message: string, tone?: "neutral" | "success" | "error") => void;
  readonly onSavePng?: (filename: string, base64Png: string) => Promise<boolean | PngSaveResult>;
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
  const [originals, setOriginals] = useState(false);
  const updates = useUpdates(props);
  const close = () => setPage(null);
  const savePng = props.onSavePng ?? (isTauriRuntime() ? getClientPort().savePng : undefined);
  const nativeBackup =
    !props.onImportBackup && isTauriRuntime()
      ? {
          onImportBackup: (request: LocalBackupRequest) =>
            getClientPort().importLocalBackup(request),
        }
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
      {page === "notes" && (
        <AllNotesSheet
          {...{ marks, isDark, onUpdateMark, onDeleteMark, onNotify }}
          {...(props.onOpenBookAtLocation && {
            onOpenBookAtLocation: props.onOpenBookAtLocation,
          })}
          {...(props.onNavigateLocation && { onNavigateLocation: props.onNavigateLocation })}
          savePng={savePng}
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
          {...updates}
          backup={{ action: backupAction, originals, setOriginals }}
          page={page}
          onClose={close}
        />
      )}
    </div>
  );
}
