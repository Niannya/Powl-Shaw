import { useEffect, useRef, useState } from "react";
import { EmptyPlate, Icon, MoonWindowAvatar, Stamp, WarmDrawer } from "@/components/primitives";
import { getClientPort, isTauriRuntime, nativePlatform, useBackHandler } from "@/ports/client-port";
import type {
  ApiConnectionProbeResult,
  ApiOriginInfo,
  AppLockConfig,
  CustomReadingFont,
  ByosRestoreResult,
  LocalBackupPreview,
  LocalBackupRequest,
} from "@/ports/types";
import type {
  ProfileDashboardViewProps as Dashboard,
  ProfileUpdateInfo,
} from "./ProfileDashboardView";
import { prepareAvatar } from "./avatar";
import {
  currentVersion,
  newRelease,
  settingsTitles,
  version,
  type SettingsPage,
} from "./ProfileDashboardView";
import {
  Choices,
  formatBytes,
  formatTime,
  ProfileRow,
  ProfileSwitch,
  ProgressLabel,
  readerCopy,
  useProfileAction,
} from "./ProfileShared";

export type { SettingsPage } from "./ProfileDashboardView";

type UpdateProps = Pick<
  Dashboard,
  | "updateInfo"
  | "updateIgnoredVersion"
  | "onCheckUpdate"
  | "onDownloadUpdate"
  | "onIgnoreUpdateVersion"
>;

function releaseDate(iso?: string | null) {
  if (!iso) return null;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso + "T00:00:00" : iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}

function ReleaseCard({
  info,
  onDownloadUpdate,
  onDismiss,
}: {
  onDownloadUpdate: UpdateProps["onDownloadUpdate"];
  info: ProfileUpdateInfo;
  onDismiss: () => void;
}) {
  const { busy, run, status } = useProfileAction();
  const published = releaseDate(info.publishedAt);
  const notes =
    info.notesSummary?.map((note) => note.trim()).filter((note) => note && readerCopy(note)) ?? [];
  const url = [info.downloadUrl, info.releaseUrl].find(
    (link) => link && /^https?:\/\//i.test(link),
  );
  return (
    <section className="profile-release" aria-label="版本更新">
      <h3 className="ps-display-title text-[18px]">最新版本 {version(info.latestVersion)}</h3>
      {published && <p className="profile-hint mt-1">{published} 发布</p>}
      {notes.length > 0 && (
        <ul className="my-3 list-disc space-y-1 pl-5">
          {notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      )}
      <button
        className="profile-button ps-tap-44 mt-3 min-h-12 w-full"
        type="button"
        disabled={busy || !url || !onDownloadUpdate}
        onClick={() => {
          if (url && onDownloadUpdate)
            void run("正在打开下载…", "已打开下载", "未能打开下载，请重试。", () =>
              onDownloadUpdate(url),
            );
        }}
      >
        <Icon name="download" size={16} />
        <span className="ml-2">下载更新</span>
      </button>
      {(!url || !onDownloadUpdate) && (
        <p className="profile-hint mt-2">当前无法直接下载，请稍后再试。</p>
      )}
      {status}
      <button className="profile-link mt-1 w-full" disabled={busy} onClick={onDismiss}>
        忽略此版本
      </button>
    </section>
  );
}

function mirrorOrigin(value: string) {
  const address = value.trim();
  if (!/^https:\/\/[^/\\?#@\s]+\/?$/i.test(address)) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

function NetworkSettings() {
  const [info, setInfo] = useState<ApiOriginInfo | null>(null);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { run, busy, status, clear } = useProfileAction();

  function showOrigin(next: ApiOriginInfo) {
    setInfo(next);
    setDraft(next.origin);
  }

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const next = await getClientPort().getApiOrigin();
        if (current) showOrigin(next);
      } catch {
        if (current) setFailed(true);
      }
    }
    void load();
    return () => {
      current = false;
    };
  }, [attempt]);

  const origin = mirrorOrigin(draft);
  function testConnection() {
    if (!origin) return;
    void run<ApiConnectionProbeResult>(
      "正在测试连接…",
      (result) => {
        const latency = `${result.latencyMs} ms`;
        if (!result.ok) {
          const reason = result.message || result.errorCode || "请检查网络和服务器地址";
          return { state: "error", message: `连接失败（${latency}） · ${reason}` };
        }
        const server = result.serverVersion ? ` · 服务器版本 ${result.serverVersion}` : "";
        return { state: "success", message: `连接成功 · ${latency}${server}` };
      },
      "无法连接服务器，请检查网络和镜像地址后重试。",
      () => getClientPort().probeApiOrigin(origin),
    );
  }

  function saveOrigin(value: string | null) {
    void run(
      "正在保存…",
      value === null ? "已恢复默认服务器" : "服务器地址已保存",
      "未能保存服务器地址，请检查地址后重试。",
      async () => showOrigin(await getClientPort().setApiOrigin(value)),
    );
  }

  return (
    <section className="profile-stack border-t border-[var(--border-hair)] pt-4">
      <h3 className="ps-display-title text-[18px]">高级 / 网络连接</h3>
      {info ? (
        <>
          <p className="profile-hint break-all">
            当前服务器{info.isCustom ? "（自定义）" : "（默认）"} {info.origin}
          </p>
          <label className="profile-field">
            服务器地址
            <input
              type="url"
              inputMode="url"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              placeholder={info.defaultOrigin || "https://powlshaw.com"}
              disabled={busy}
              value={draft}
              aria-invalid={!origin}
              aria-describedby="mirror-help"
              onChange={(event) => {
                clear();
                setDraft(event.currentTarget.value);
              }}
            />
          </label>
          <p id="mirror-help" className="profile-hint">
            {origin
              ? "请只使用可信的镜像。测试连接不会更改当前服务器。"
              : "请输入以 https:// 开头的域名，不含路径、账号或查询参数。"}
          </p>
          <div className="flex flex-wrap gap-2" aria-busy={busy}>
            <button
              type="button"
              className="profile-button ps-tap-44"
              disabled={busy || !origin}
              onClick={testConnection}
            >
              测试连接
            </button>
            <button
              type="button"
              className="profile-button ps-tap-44"
              disabled={busy || !origin || origin === info.origin}
              onClick={() => origin && saveOrigin(origin)}
            >
              保存
            </button>
            <button
              type="button"
              className="profile-link ps-tap-44"
              disabled={busy || (!info.isCustom && draft === info.origin)}
              onClick={() => saveOrigin(null)}
            >
              恢复默认
            </button>
          </div>
          {status}
        </>
      ) : failed ? (
        <p role="alert">
          无法读取当前服务器。
          <button
            type="button"
            className="profile-link ps-tap-44"
            onClick={() => {
              setFailed(false);
              setAttempt((count) => count + 1);
            }}
          >
            重试
          </button>
        </p>
      ) : (
        <p role="status">正在读取服务器地址…</p>
      )}
    </section>
  );
}

function About({
  updateInfo,
  updateIgnoredVersion,
  onCheckUpdate,
  onIgnoreUpdateVersion,
  onDownloadUpdate,
}: UpdateProps) {
  const check = useProfileAction();
  const [manual, setManual] = useState<string | null>(null);
  const release = newRelease(
    updateInfo,
    manual === updateInfo?.latestVersion ? null : updateIgnoredVersion,
  );
  async function checkNow() {
    if (!onCheckUpdate) return;
    await check.run(
      "正在检查…",
      (result) => ({
        state: "success",
        message: result.hasUpdate ? `发现新版本 ${version(result.latestVersion)}` : "已是最新版本",
      }),
      "检查更新失败，请检查网络连接后重试。",
      async () => {
        const result = await onCheckUpdate(true);
        if (!result) throw new Error();
        setManual(result.latestVersion);
        return result;
      },
    );
  }
  return (
    <div className="profile-stack">
      <div className="profile-version">
        <h3 className="ps-display-title text-[19px]">{currentVersion(updateInfo)}</h3>
        {onCheckUpdate && (
          <button
            className="profile-button"
            type="button"
            disabled={check.busy}
            aria-busy={check.busy}
            onClick={() => void checkNow()}
          >
            {check.busy ? <ProgressLabel>正在检查…</ProgressLabel> : "检查更新"}
          </button>
        )}
      </div>
      {!check.busy && check.status}

      {release && (
        <ReleaseCard
          key={release.latestVersion}
          info={release}
          onDownloadUpdate={onDownloadUpdate}
          onDismiss={() => {
            check.clear();
            setManual(null);
            onIgnoreUpdateVersion?.(release.latestVersion);
          }}
        />
      )}
      <p>书库和笔记保存在本机。你可以导出备份，也可以用个人云盘同步阅读进度和笔记。</p>
      <NetworkSettings />
      <details className="profile-hint text-left">
        <summary className="min-h-[44px] cursor-pointer py-3">开源许可与字体致谢</summary>
        <p>阅读排版使用 foliate-js，遵循 MIT 许可。</p>
        <p>
          感谢思源宋体、源流明体、朱雀仿宋、霞鹜文楷、Newsreader 和 JetBrains Mono
          的设计者。随附字体遵循 SIL 开放字体许可 1.1。
        </p>
      </details>
    </div>
  );
}

function RestoreBackup({
  onImportBackup,
  restoreAction,
  restoreResult,
  setRestoreResult,
  backupPreviewLocal,
  restoreReviewed,
}: Pick<Dashboard, "onImportBackup" | "backupPreviewLocal" | "restoreReviewed"> &
  Pick<BackupState, "restoreAction" | "restoreResult" | "setRestoreResult">) {
  const { run, busy, status } = restoreAction;
  const [proposal, setProposal] = useState<LocalBackupPreview | undefined>(
    () => backupPreviewLocal ?? undefined,
  );
  const undo = restoreResult?.undoTicket;
  const pending = useRef<(() => void) | undefined>(undefined);
  const open = useRef(false);
  useEffect(() => {
    if (backupPreviewLocal !== undefined) setProposal(backupPreviewLocal ?? undefined);
  }, [backupPreviewLocal]);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      pending.current?.();
    };
  }, []);

  function request(input: LocalBackupRequest) {
    if (!onImportBackup || busy) return;
    const send = onImportBackup;
    const reading = input.action === "preview";
    const applying = input.action === "restore";
    const undoing = input.action === "undo";
    const failed = reading
      ? "无法读取备份。请检查文件是否完整。"
      : undoing
        ? "撤回未完成，请核对本机笔记。"
        : applying
          ? "恢复未完成，书库可能已有变动。请核对内容后重新预览。"
          : "笔记未导入。请重新预览并核对匹配结果。";
    void run(
      reading ? "正在核对备份…" : undoing ? "正在撤回…" : applying ? "正在合并书库…" : "正在处理…",
      (result) => {
        if ("preview" in result) {
          const cancel = () => {
            void send({ action: "cancel", ticket: result.ticket }).catch(() => {});
          };
          if (open.current) {
            setProposal(result);
            pending.current = cancel;
          } else cancel();
          return { state: "neutral", message: "" };
        }
        if ("cancelled" in result) return { state: "neutral", message: "已取消恢复。" };
        if ("undone" in result) {
          setRestoreResult(null);
          return {
            state: "success",
            message: `已撤回 ${result.undone} 条笔记，保留 ${result.kept} 条后来有改动的记录。`,
          };
        }
        setRestoreResult(result);
        const counts = result.undoTicket
          ? `已导入 ${result.marksRestored} 条仅自己可见的笔记。`
          : `已恢复 ${result.booksRestored} 本书、${result.marksRestored} 条笔记和 ${result.groupsRestored} 个分组。`;
        const failedCount = Math.max(result.booksFailed ?? 0, result.failedBookIds?.length ?? 0);
        const conflicts = result.conflicts?.length ?? 0;
        const failures = failedCount
          ? `另有 ${failedCount} 本书未恢复，请检查原文件。`
          : result.partial
            ? "部分内容未恢复，请核对书库和备份。"
            : "";
        const review = conflicts ? `有 ${conflicts} 项冲突，请在「跨设备云同步」中查看。` : "";
        return {
          state: failures ? "error" : review ? "neutral" : "success",
          message: counts + failures + review,
        };
      },
      failed,
      () => {
        if (!reading) {
          pending.current = undefined;
          setProposal(undefined);
        }
        // Full restore invalidates the native undo ticket before applying.
        // A notes-only import replaces it only after a successful commit.
        if (applying) setRestoreResult(null);
        return send(input);
      },
    );
  }

  const plan = proposal?.preview;
  return (
    <>
      <ProfileRow
        title="从本地备份恢复"
        hint={onImportBackup ? "选择文件，预览后再决定恢复范围" : "请在 PowlShaw 客户端中恢复备份"}
        icon="file-up"
        disabled={!onImportBackup || busy || !!plan}
        expanded={!!plan}
        onClick={() => request({ action: "preview" })}
      />
      {plan && proposal && (
        <div className="profile-stack pb-4" aria-live="polite">
          <p>
            预计新增 {plan.books} 本书、{plan.marks} 条笔记和 {plan.groups} 个分组。备份包含{" "}
            {plan.originals} 份原文件。
          </p>
          {plan.conflicts > 0 && <p>合并后还有 {plan.conflicts} 项冲突待处理。</p>}
          {plan.invalidBooks > 0 && <p>将跳过 {plan.invalidBooks} 本信息不完整的书。</p>}
          {plan.removed > 0 && (
            <p id="backup-removal-warning" role="alert">
              合并书库将按备份中的删除记录移除本机 {plan.removed} 条记录。建议先导出本机备份。
            </p>
          )}
          <p>
            只导入笔记时，按原书和原文位置匹配。可导入 {plan.notes.matched} 条，重复{" "}
            {plan.notes.duplicates} 条，未匹配 {plan.notes.unmatched} 条。阅读进度保持原样。
          </p>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={busy}
              className="profile-link ps-tap-44 w-full justify-center"
              onClick={() => request({ action: "cancel", ticket: proposal.ticket })}
            >
              取消
            </button>
            {plan.notes.matched > 0 && (
              <button
                type="button"
                className="profile-link ps-tap-44 w-full justify-center"
                disabled={busy}
                onClick={() => request({ action: "notes", ticket: proposal.ticket })}
              >
                只导入匹配的笔记
              </button>
            )}
            <button
              type="button"
              className="profile-button ps-tap-44 min-h-12 w-full"
              disabled={busy || restoreReviewed === false}
              aria-describedby={plan.removed > 0 ? "backup-removal-warning" : undefined}
              onClick={() => request({ action: "restore", ticket: proposal.ticket })}
            >
              合并书库
            </button>
          </div>
        </div>
      )}
      {status}
      {undo && !proposal && (
        <div className="profile-stack">
          <p className="profile-hint">
            本次使用期间可以撤回上次导入的 {restoreResult.marksRestored}{" "}
            条笔记。再次导入、恢复书库或切换账号后将无法撤回。
          </p>
          <button
            type="button"
            className="profile-link ps-tap-44"
            disabled={busy}
            onClick={() => request({ action: "undo", ticket: undo })}
          >
            撤回上次导入的笔记
          </button>
        </div>
      )}
    </>
  );
}

type BackupState = {
  action: ReturnType<typeof useProfileAction>;
  restoreAction: ReturnType<typeof useProfileAction>;
  restoreResult: ByosRestoreResult | null;
  setRestoreResult: (result: ByosRestoreResult | null) => void;
  originals: boolean;
  setOriginals: (value: boolean) => void;
};

// The current port normalizer drops the native omission report. Request the
// same local command once when originals are included so its result survives.
async function exportWithOriginals() {
  const { invoke } = await import("@tauri-apps/api/core");
  const result = await invoke<{
    cancelled?: boolean;
    filename?: string;
    bytes?: number;
    omittedBookFiles?: number;
  }>("backup_export_local", { includeOriginals: true });
  if (result?.cancelled) return { status: "cancelled" } as const;
  if (typeof result?.filename !== "string" || typeof result.bytes !== "number")
    throw new Error("备份未完成");
  return {
    status: "saved" as const,
    filename: result.filename,
    bytes: result.bytes,
    omittedBookFiles: result.omittedBookFiles ?? 0,
  };
}

function Backup({
  books,
  onExportBackup,
  originals,
  setOriginals,
  action,
}: Pick<Dashboard, "onExportBackup" | "books"> & BackupState) {
  const linkedBooks = books.filter(
    (book) => book.origin === "local" && book.storageMode === "link",
  ).length;
  const { run, status, busy } = action;
  return (
    <div className="profile-stack">
      <p>
        导出的 .psv3
        备份包含书架记录、阅读进度、笔记和阅读统计。换设备后，请在「从本地备份恢复」中选择这个文件。
      </p>
      <ProfileSwitch
        label="包含原书文件"
        hint="会核对原书文件。无法读取或已更改的文件会跳过。"
        checked={originals}
        onChange={setOriginals}
        disabled={busy}
      />
      {originals && linkedBooks > 0 && (
        <p className="profile-hint">
          有 {linkedBooks} 本书关联了外部文件。请确保文件可以打开，并保留访问权限。
        </p>
      )}
      {status}
      <button
        className="profile-button ps-tap-44 min-h-12"
        type="button"
        disabled={busy}
        onClick={() =>
          void run(
            "正在导出备份…",
            (result) => {
              if (result.status === "cancelled")
                return { state: "neutral", message: "已取消导出。" };
              const omitted =
                "omittedBookFiles" in result && typeof result.omittedBookFiles === "number"
                  ? result.omittedBookFiles
                  : 0;
              return omitted > 0
                ? {
                    state: "neutral",
                    message: `备份已导出。有 ${omitted} 份原书文件未包含在内，请检查文件和访问权限后重新备份。`,
                  }
                : { state: "success", message: "备份已导出。" };
            },
            "导出失败，请检查存储空间后重试。",
            () =>
              originals && isTauriRuntime() ? exportWithOriginals() : onExportBackup(originals),
          )
        }
      >
        导出备份
      </button>
    </div>
  );
}

function Storage({
  storage,
  watchRoots,
  onAddWatchRoot,
  onRemoveWatchRoot,
  onClearCache,
}: Pick<
  Dashboard,
  "storage" | "watchRoots" | "onAddWatchRoot" | "onRemoveWatchRoot" | "onClearCache"
>) {
  const { run, status, busy } = useProfileAction();
  return (
    <div className="profile-stack">
      <dl className="border-y border-[var(--border-hair)]">
        {(
          [
            ["本地电子书", storage.localBooksBytes],
            ["共读离线正文", storage.coReadingCacheBytes],
            ["封面缩略图", storage.coverThumbnailsBytes],
            ["全文索引缓存", storage.ftsIndexBytes],
          ] as const
        ).map(([label, bytes]) => (
          <div
            className="flex min-h-12 items-center justify-between gap-2 border-t border-[var(--border-hair)] py-1.5 first:border-t-0"
            key={label}
          >
            <dt>{label}</dt>
            <dd className="tabular-nums">{formatBytes(bytes)}</dd>
          </div>
        ))}
      </dl>
      <button
        className="profile-button"
        disabled={busy}
        onClick={() =>
          void run(
            "正在清理…",
            "临时缓存已清理，书籍和笔记均已保留。",
            "清理失败，请重试。",
            onClearCache,
          )
        }
      >
        清理临时缓存
      </button>
      {status}
      {nativePlatform() === "desktop" && (
        <>
          <div className="flex items-center justify-between gap-3">
            <h3 className="ps-display-title">监听文件夹</h3>
            <button
              className="profile-link ps-tap-44"
              disabled={busy}
              onClick={() =>
                void run("正在选择文件夹…", "", "无法添加文件夹，请检查访问权限。", onAddWatchRoot)
              }
            >
              添加文件夹
            </button>
          </div>
          {!watchRoots.length && (
            <p className="profile-hint">在电脑上添加书库文件夹后，PowlShaw 会自动发现新书。</p>
          )}
          <div className="border-y border-[var(--border-hair)]">
            {watchRoots.map((root) => (
              <div
                key={root.id}
                className="border-t border-[var(--border-hair)] py-3 first:border-t-0"
              >
                <p>{root.path}</p>
                <div className="flex items-center justify-between gap-2">
                  <span className="profile-hint">
                    {root.bookCount} 本
                    {root.lastScannedAt && " · " + formatTime(root.lastScannedAt)}
                  </span>
                  <button
                    className="profile-link ps-tap-44"
                    disabled={busy}
                    aria-label={"停止监听 " + root.path}
                    onClick={() =>
                      void run("正在移除…", "已停止监听文件夹", "移除失败，请重试。", () =>
                        onRemoveWatchRoot(root.id),
                      )
                    }
                  >
                    停止监听
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Privacy({ appLock, onSaveAppLock }: Pick<Dashboard, "appLock" | "onSaveAppLock">) {
  const biometricSupported = appLock.biometricSupported === true;
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const mismatch = again.length >= pin.length && again !== pin;
  const [current, setCurrent] = useState("");
  const { run, busy, status } = useProfileAction();
  async function save(patch: Partial<AppLockConfig>, newPin?: string) {
    const ok = await run(
      "正在保存…",
      newPin ? "解锁密码已保存" : "隐私设置已更新",
      appLock.enabled && (newPin || patch.enabled === false)
        ? "请核对当前解锁密码后重试。"
        : "未能保存设置，请重试。",
      async () => {
        if (appLock.enabled && (newPin || patch.enabled === false)) {
          if (!(await getClientPort().verifyAppLockPin(current))) throw new Error("当前密码不正确");
          setCurrent("");
        }
        return onSaveAppLock(
          {
            ...appLock,
            ...patch,
            biometricEnabled:
              biometricSupported && (patch.biometricEnabled ?? appLock.biometricEnabled),
          },
          newPin,
        );
      },
    );
    if (ok && newPin) {
      setPin("");
      setAgain("");
    }
  }
  return (
    <fieldset className="profile-stack" disabled={busy}>
      {appLock.enabled && (
        <label className="profile-field">
          当前解锁密码（更换密码或关闭应用锁时填写）
          <input
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={32}
            value={current}
            onChange={(e) => setCurrent(e.currentTarget.value.replace(/\D/g, ""))}
          />
        </label>
      )}
      <ProfileSwitch
        label="启用应用锁"
        disabled={!appLock.hasPin}
        hint={appLock.hasPin ? "打开 PowlShaw 时需要解锁" : "请先设置数字密码"}
        checked={appLock.enabled}
        onChange={(enabled) => void save({ enabled })}
      />
      <form
        className="profile-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (again === pin) void save({ enabled: true }, pin);
        }}
      >
        <label className="profile-field">
          {appLock.hasPin ? "新解锁密码" : "解锁密码"}（4 至 8 位数字）
          <input
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            required
            pattern="[0-9]{4,8}"
            maxLength={8}
            value={pin}
            onChange={(event) => setPin(event.target.value)}
          />
        </label>
        <label className="profile-field">
          再输入一次
          <input
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            required
            maxLength={8}
            value={again}
            aria-invalid={mismatch}
            onChange={(event) => setAgain(event.target.value)}
          />
          {mismatch && <span role="alert">两次输入的密码不一致</span>}
        </label>
        <button
          className="profile-button"
          type="submit"
          disabled={!/^[0-9]{4,8}$/.test(pin) || again !== pin}
        >
          {appLock.enabled ? "更新解锁密码" : "保存密码并启用应用锁"}
        </button>
      </form>
      {status}
      {appLock.enabled && (
        <div className="profile-stack">
          <p>闲置后自动锁定</p>
          <Choices
            label="闲置后自动锁定"
            options={[
              ["60", "1 分钟"],
              ["300", "5 分钟"],
              ["900", "15 分钟"],
              ["1800", "30 分钟"],
            ]}
            value={String(appLock.idleLockSeconds)}
            onChange={(v) => void save({ idleLockSeconds: Number(v) })}
          />
        </div>
      )}
      {biometricSupported && (
        <ProfileSwitch
          label="生物识别解锁"
          hint={appLock.enabled ? "使用指纹或面容解锁" : "请先启用应用锁"}
          disabled={!appLock.enabled}
          checked={appLock.enabled && appLock.biometricEnabled}
          onChange={(biometricEnabled) => void save({ biometricEnabled })}
        />
      )}
      <ProfileSwitch
        label="在后台隐藏阅读内容"
        hint="切换应用时，预览中不显示正文"
        checked={appLock.privacyMaskOnBackground}
        onChange={(privacyMaskOnBackground) => void save({ privacyMaskOnBackground })}
      />
      <ProfileSwitch
        label="在快捷方式中隐藏书名"
        checked={appLock.hideTitleInShortcuts}
        onChange={(hideTitleInShortcuts) => void save({ hideTitleInShortcuts })}
      />
    </fieldset>
  );
}

function Inbox({ inbox, onMarkAllInboxRead }: Pick<Dashboard, "inbox" | "onMarkAllInboxRead">) {
  const { run, busy, status } = useProfileAction();
  if (!inbox.length)
    return <EmptyPlate title="暂无消息" description="这里会显示共读回复、点赞和展厅消息。" />;
  return (
    <div className="profile-stack">
      {inbox.some((item) => !item.read) && (
        <button
          className="profile-link self-end"
          disabled={busy}
          onClick={() =>
            void run("正在标记…", "消息已全部标为已读", "操作失败，请重试。", onMarkAllInboxRead)
          }
        >
          全部标为已读
        </button>
      )}
      {status}
      <div className="border-y border-[var(--border-hair)]">
        {inbox.map((item) => (
          <article
            key={item.id}
            className="border-t border-[var(--border-hair)] py-3 first:border-t-0"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="ps-display-title text-[15px]">{item.title}</h3>
              {!item.read && <Stamp tone="vermilion">未读</Stamp>}
            </div>
            <time className="profile-hint" dateTime={item.createdAt}>
              {formatTime(item.createdAt)}
            </time>
            <p className="ps-prose mt-2">{item.preview}</p>
          </article>
        ))}
      </div>
    </div>
  );
}

function Account({
  session,
  onUpdateProfile,
  onChangePassword,
  onRefreshDevices,
  devices,
  onRevokeDevice,
  onLogout,
  onClose,
}: Dashboard & { onClose: () => void }) {
  const [name, setName] = useState(session?.displayName ?? "");
  const [bio, setBio] = useState(session?.bio ?? "");
  const avatarInput = useRef<HTMLInputElement>(null);
  const [avatarDataUrl, setAvatarDataUrl] = useState<string>();
  const [deviceError, setDeviceError] = useState(false);
  const [refresh] = useState(() => onRefreshDevices);
  const { run, busy, status, clear } = useProfileAction();

  function chooseAvatar(file: File) {
    void run(
      "正在处理头像…",
      "头像已预览，保存资料后生效。",
      "这张图片无法用作头像，请换一张较小的图片重试。",
      async () => {
        setAvatarDataUrl(await prepareAvatar(file));
      },
    );
  }

  async function saveProfile() {
    const saved = await run(
      avatarDataUrl ? "正在上传头像并保存资料…" : "正在保存资料…",
      "个人资料已更新。",
      "资料未能完整保存，请检查网络和填写的内容后重试。",
      () =>
        onUpdateProfile({
          displayName: name.trim(),
          bio: bio.trim(),
          ...(avatarDataUrl && { avatarDataUrl }),
        }),
    );
    if (saved) setAvatarDataUrl(undefined);
  }

  useEffect(() => {
    let current = true;
    void refresh().catch(() => {
      if (current) setDeviceError(true);
    });
    return () => {
      current = false;
    };
  }, [refresh]);
  return (
    <fieldset className="profile-stack" disabled={busy}>
      {status}
      <form
        className="profile-stack"
        onChange={clear}
        onSubmit={(event) => {
          event.preventDefault();
          void saveProfile();
        }}
      >
        <div className="flex items-center gap-4">
          <MoonWindowAvatar size={64} name={name} src={avatarDataUrl ?? session?.avatarUrl} />
          <div>
            <input
              hidden
              ref={avatarInput}
              type="file"
              accept="image/*"
              aria-label="选择头像图片"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) chooseAvatar(file);
              }}
            />
            <div className="flex flex-wrap gap-x-4">
              <button
                type="button"
                className="profile-link"
                onClick={() => avatarInput.current?.click()}
              >
                更换头像
              </button>
              {avatarDataUrl && (
                <button
                  type="button"
                  className="profile-link"
                  onClick={() => {
                    setAvatarDataUrl(undefined);
                    clear();
                  }}
                >
                  撤销更换
                </button>
              )}
            </div>
            <p className="profile-hint">自动居中裁剪，保存资料后更新头像。</p>
          </div>
        </div>
        <label className="profile-field">
          昵称
          <input
            required
            autoComplete="nickname"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="profile-field">
          个人简介
          <textarea rows={3} value={bio} onChange={(e) => setBio(e.target.value)} />
        </label>
        <button className="profile-button ps-tap-44 min-h-12" type="submit" disabled={!name.trim()}>
          保存资料
        </button>
      </form>
      <form
        className="profile-stack border-t border-[var(--border-hair)] pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          void run(
            "正在修改密码…",
            "登录密码已修改",
            "修改失败，请核对当前密码和新密码。",
            async () => {
              await onChangePassword({
                currentPassword: String(data.get("current")),
                newPassword: String(data.get("next")),
              });
              form.reset();
            },
          );
        }}
      >
        <h3 className="ps-display-title">修改登录密码</h3>
        <label className="profile-field">
          当前密码
          <input name="current" type="password" autoComplete="current-password" required />
        </label>
        <label className="profile-field">
          新密码
          <input name="next" type="password" autoComplete="new-password" required />
        </label>
        <button type="submit" className="profile-button">
          更新密码
        </button>
      </form>
      <div className="flex items-center justify-between">
        <h3 className="ps-display-title">已登录设备（{devices.length}）</h3>
        <button
          className="profile-link"
          onClick={() =>
            void run("正在刷新…", "设备列表已更新", "刷新失败，请稍后再试。", async () => {
              await onRefreshDevices();
              setDeviceError(false);
            })
          }
        >
          刷新
        </button>
      </div>
      {deviceError && <p role="alert">未能获取最新设备列表，请刷新。</p>}
      {devices.map((d) => (
        <div key={d.id} className="flex items-center justify-between gap-2">
          <div>
            <p>{d.deviceLabel}</p>
            <p className="profile-hint">
              {d.devicePlatform} · v{d.appVersion}
            </p>
          </div>
          {d.isCurrent ? (
            <Stamp>本机</Stamp>
          ) : (
            <button
              className="profile-link"
              aria-label={"退出设备 " + d.deviceLabel}
              onClick={() =>
                void run("正在退出设备…", "该设备已退出登录", "未能退出设备，请重试。", () =>
                  onRevokeDevice(d.id),
                )
              }
            >
              退出
            </button>
          )}
        </div>
      ))}
      <button
        className="profile-button"
        onClick={() =>
          void run("正在退出…", "", "退出失败，请重试。", async () => {
            await onLogout();
            onClose();
          })
        }
      >
        退出破晓账号
      </button>
      <p className="profile-hint">退出后，本机书库和个人笔记仍会保留。</p>
    </fieldset>
  );
}

type FontActions = {
  readonly onImportCustomFontFile?: (file: File) => Promise<CustomReadingFont | void>;
  readonly onCustomFontsChange?: (fonts: readonly CustomReadingFont[]) => void | Promise<void>;
};

function FontManager({
  customFonts,
  onImportCustomFontFile,
  onCustomFontsChange,
  onRemoveCustomFont,
}: Pick<Dashboard, "customFonts" | "onRemoveCustomFont"> & FontActions) {
  const [local, setLocal] = useState<readonly CustomReadingFont[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const { run, busy, status } = useProfileAction();
  const fonts = local ?? customFonts ?? [];
  const loading = !local && !customFonts && !failed;

  useEffect(() => {
    if (customFonts) {
      setLocal(null);
      return;
    }
    let current = true;
    void getClientPort()
      .listCustomFonts()
      .then(
        (list) => {
          if (current) setLocal(list);
        },
        () => {
          if (current) setFailed(true);
        },
      );
    return () => {
      current = false;
    };
  }, [customFonts]);

  async function refreshFonts(imported?: CustomReadingFont | void) {
    // The dashboard can supply summaries, but readers need the complete font records.
    const list =
      imported &&
      !failed &&
      fonts.every((font): font is CustomReadingFont => "url" in font && "fileName" in font)
        ? [...fonts.filter((font) => font.id !== imported.id), imported]
        : await getClientPort().listCustomFonts();
    setLocal(list);
    setFailed(false);
    await onCustomFontsChange?.(list);
  }

  function importFile(input: File) {
    const valid =
      /\.(ttf|otf|woff|woff2|ttc)$/i.test(input.name) &&
      input.size > 0 &&
      input.size <= 96 * 1024 * 1024;
    void run(
      "正在导入字体…",
      "字体已导入",
      valid
        ? "字体导入失败，请检查文件是否完整后重试。"
        : "请选择有效的字体文件，大小不能超过 96 MiB。",
      async () => {
        if (!valid) throw new Error();
        const imported = onImportCustomFontFile
          ? await onImportCustomFontFile(input)
          : await getClientPort().importCustomFontFile(input);
        await refreshFonts(imported);
      },
    );
  }

  async function removeFont(id: string) {
    if (onRemoveCustomFont) await onRemoveCustomFont(id);
    else await getClientPort().removeCustomFont(id);
    setRemove(null);
    await refreshFonts();
  }

  return (
    <div className="profile-stack">
      <p className="profile-hint">
        支持 TTF、OTF、WOFF、WOFF2 和 TTC 字体，每个文件不超过 96 MiB。
      </p>
      <input
        hidden
        type="file"
        ref={file}
        aria-label="选择字体文件"
        accept=".ttf,.otf,.woff,.woff2,.ttc,font/*,application/octet-stream"
        onChange={(e) => {
          const input = e.target.files?.[0];
          e.target.value = "";
          if (input) importFile(input);
        }}
      />
      <button
        className="profile-button ps-tap-44 min-h-12"
        type="button"
        disabled={busy || loading}
        aria-busy={busy}
        onClick={() => file.current?.click()}
      >
        导入本地字体
      </button>
      {status}
      {loading && <p role="status">正在读取字体列表…</p>}
      {failed && <p role="alert">字体列表加载失败，请重新打开字体设置。</p>}
      {!loading && !failed && !fonts.length && <p className="profile-hint">尚未导入字体</p>}
      <div className="border-y border-[var(--border-hair)]">
        {fonts.map((font) => (
          <div className="border-t border-[var(--border-hair)] py-3 first:border-t-0" key={font.id}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="ps-display-title">{font.name}</p>
                <p className="profile-hint">{formatBytes(font.bytes)}</p>
              </div>

              <button
                className="profile-link"
                disabled={busy}
                onClick={() => setRemove(remove === font.id ? null : font.id)}
              >
                {remove === font.id ? "取消" : "移除"}
              </button>
            </div>
            {remove === font.id && (
              <button
                className="profile-button mt-2"
                disabled={busy}
                onClick={() =>
                  void run("正在移除…", "字体已移除", "字体移除失败，请重试。", () =>
                    removeFont(font.id),
                  )
                }
              >
                确认移除字体
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function SettingsSheets({
  page,
  onClose,
  backup,
  ...props
}: Dashboard & FontActions & { page: SettingsPage; onClose: () => void; backup: BackupState }) {
  useBackHandler(true, onClose);
  return (
    <WarmDrawer
      open
      title={page === "about" ? "关于 PowlShaw" : settingsTitles()[page]}
      onClose={onClose}
      maxHeightClass="profile-settings-drawer [--ps-radius-drawer:18px] lg:[--ps-radius-drawer:6px]"
    >
      {page === "about" && <About {...props} />}
      {page === "account" && <Account {...props} onClose={onClose} />}
      {page === "inbox" && <Inbox {...props} />}
      {page === "privacy" && <Privacy {...props} />}
      {page === "storage" && <Storage {...props} />}
      {page === "backup" && <Backup {...props} {...backup} />}
      {page === "restore" && (
        <RestoreBackup
          {...props}
          restoreAction={backup.restoreAction}
          restoreResult={backup.restoreResult}
          setRestoreResult={backup.setRestoreResult}
        />
      )}
      {page === "fonts" && <FontManager {...props} />}
    </WarmDrawer>
  );
}
