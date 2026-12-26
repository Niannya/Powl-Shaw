import { useEffect, useRef, useState } from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Fleuron,
  Icon,
  LiteraryIllustration,
  MoonWindowAvatar,
  Stamp,
  WarmDrawer,
} from "@/components/primitives";
import { INTERFACE_PAPERS } from "@/lib/v3-tokens";
import { getClientPort, isTauriRuntime, nativePlatform, useBackHandler } from "@/ports/client-port";
import type {
  AppLockConfig,
  CustomReadingFont,
  LocalBackupPreview,
  LocalBackupRequest,
} from "@/ports/types";
import type {
  ProfileDashboardViewProps as Dashboard,
  ProfileUpdateInfo,
} from "./ProfileDashboardView";
import { canSync, connectionStatus } from "./cloudPresets";
import { prepareAvatar } from "./avatar";
import {
  Choices,
  formatBytes,
  formatTime,
  ProfileRow,
  ProfileSwitch,
  ProgressLabel,
  readerCopy,
  SettingsGroup,
  useProfileAction,
} from "./ProfileShared";

export type SettingsPage =
  "fonts" | "backup" | "storage" | "privacy" | "about" | "account" | "inbox";
type Open = (page: SettingsPage | "sync") => void;

function AppearanceCard({
  appearance,
  isDark,
  onUpdateAppearance,
  onOpen,
  customFonts,
}: Pick<Dashboard, "appearance" | "isDark" | "onUpdateAppearance" | "customFonts"> & {
  onOpen: Open;
}) {
  return (
    <SettingsGroup
      eyebrow="01 / APPEARANCE"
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
        label="轻透纸雾效果"
        hint="关闭后底栏与面板使用纯实色纸面"
        checked={appearance.paperMist}
        onChange={(paperMist) => onUpdateAppearance({ paperMist })}
      />
      <ProfileSwitch
        label="大字书架模式"
        hint="放大书架封面，留出更宽的间距"
        checked={appearance.largeText}
        onChange={(largeText) => onUpdateAppearance({ largeText })}
      />
      <ProfileRow
        title="本地阅读字体"
        hint={
          customFonts?.length ? `已导入 ${customFonts.length} 款字体` : "导入或管理这台设备上的字体"
        }
        onClick={() => onOpen("fonts")}
      />
    </SettingsGroup>
  );
}

function version(value: string) {
  return "v" + value.trim().replace(/^v/i, "");
}

function currentVersion(info?: ProfileUpdateInfo | null) {
  return "破晓 · " + version(info?.currentVersion || "3.0.2");
}

function newRelease(info?: ProfileUpdateInfo | null, ignored?: string | null) {
  return info?.hasUpdate && info.latestVersion !== ignored ? info : null;
}

export function SettingsCards(props: Dashboard & { onOpen: Open }) {
  const { storage, byos, appLock, onOpen } = props;
  const release = newRelease(props.updateInfo, props.updateIgnoredVersion);
  const used =
    storage.localBooksBytes +
    storage.coReadingCacheBytes +
    storage.ftsIndexBytes +
    storage.coverThumbnailsBytes;
  const syncHint = byos.conflicts.length
    ? `有 ${byos.conflicts.length} 处不同版本待处理`
    : byos.connected
      ? connectionStatus(byos)
      : "使用个人云盘同步阅读进度、划线与笔记";
  return (
    <>
      <AppearanceCard {...props} />
      <SettingsGroup eyebrow="02 / SYNC & STORAGE" title="同步、备份与存储">
        <ProfileRow
          title="跨设备云同步"
          hint={syncHint}
          icon={canSync(byos) ? "cloud" : "cloud-off"}
          onClick={() => onOpen("sync")}
        />
        <ProfileRow
          title="导出本地完整备份"
          hint="保存书架、阅读进度、笔记和统计，可包含原书"
          icon="download"
          onClick={() => onOpen("backup")}
        />
        <RestoreBackup {...props} />
        <ProfileRow
          title={nativePlatform() === "desktop" ? "本机存储与文件夹" : "本机存储"}
          hint={`已用 ${formatBytes(used)} · 管理缓存`}
          onClick={() => onOpen("storage")}
        />
      </SettingsGroup>
      <SettingsGroup eyebrow="03 / PRIVACY & ABOUT" title="隐私、安全与关于">
        <ProfileRow
          title="隐私防窥与应用锁"
          hint={`应用锁${appLock.enabled ? "已开启" : "未开启"} · 后台防窥${appLock.privacyMaskOnBackground ? "已开启" : "未开启"}`}
          icon="shield"
          onClick={() => onOpen("privacy")}
        />
        <ProfileRow
          title="版本与关于"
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
      <ArictiaButton
        className="mt-3 w-full"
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
      </ArictiaButton>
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
    await check.run("正在检查…", "", "暂时无法检查更新，请稍后重试。", async () => {
      const result = await onCheckUpdate(true);
      if (!result) throw new Error();
      setManual(result.latestVersion);
    });
  }
  return (
    <div className="profile-stack">
      <div className="profile-version">
        <LiteraryIllustration variant="library" className="mx-auto w-28" />
        <h3 className="ps-display-title text-[19px]">{currentVersion(updateInfo)}</h3>
        <button
          className="profile-button"
          disabled={!onCheckUpdate || check.busy}
          aria-busy={check.busy}
          onClick={() => void checkNow()}
        >
          {check.busy ? <ProgressLabel>正在检查…</ProgressLabel> : "检查更新"}
        </button>
        {!onCheckUpdate && <p className="profile-hint">当前版本暂不支持手动检查更新。</p>}
      </div>
      {!check.busy && check.status}
      {!check.busy && !check.status && manual && updateInfo && !updateInfo.hasUpdate && (
        <p role="status" className="profile-status" data-state="success">
          已是最新版本
        </p>
      )}
      {release && (
        <ReleaseCard
          key={release.latestVersion}
          info={release}
          onDownloadUpdate={onDownloadUpdate}
          onDismiss={() => {
            setManual(null);
            onIgnoreUpdateVersion?.(release.latestVersion);
          }}
        />
      )}
      <Fleuron className="mx-auto" />
      <p className="ps-prose text-left">
        破晓阅读器，专注于安静阅读、共读批注与个人藏书整理。你的本地书库与笔记始终保存在本机，可自由导出或同步至个人云盘。
      </p>
      <details className="profile-hint text-left">
        <summary className="min-h-11 cursor-pointer py-3">开源许可与字体致谢</summary>
        <p>阅读排版使用 foliate-js，遵循 MIT 许可。</p>
        <p>
          感谢思源宋体、源流明体、朱雀仿宋、霞鹜文楷、Newsreader 和 JetBrains Mono
          的设计者。随附字体遵循 SIL 开放字体许可 1.1。
        </p>
      </details>
    </div>
  );
}

function RestoreBackup({ onImportBackup }: Pick<Dashboard, "onImportBackup">) {
  const [proposal, setProposal] = useState<LocalBackupPreview>();
  const [undo, setUndo] = useState<string>();
  const { run, busy, status } = useProfileAction();
  const pending = useRef<(() => void) | undefined>(undefined);
  const open = useRef(false);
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
          setUndo(undefined);
          return {
            state: "success",
            message: `已撤回 ${result.undone} 条笔记，保留 ${result.kept} 条后来有改动的记录。`,
          };
        }
        setUndo(result.undoTicket);
        if (result.undoTicket)
          return {
            state: "success",
            message: `已导入 ${result.marksRestored} 条仅自己可见的笔记。离开此页前可以撤回。`,
          };
        const counts = `已恢复 ${result.booksRestored} 本书、${result.marksRestored} 条笔记和 ${result.groupsRestored} 个分组。`;
        return result.booksFailed
          ? {
              state: "error",
              message: counts + `另有 ${result.booksFailed} 本书未恢复，请检查原文件。`,
            }
          : { state: "success", message: counts };
      },
      failed,
      () => {
        if (!reading) {
          pending.current = undefined;
          setProposal(undefined);
        }
        if (applying) setUndo(undefined);
        return send(input);
      },
    );
  }
  const plan = proposal?.preview;
  return (
    <>
      <ProfileRow
        title="从本地备份恢复"
        hint={onImportBackup ? "选择文件，预览后再决定恢复范围" : "请在破晓客户端中恢复备份"}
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
            <p role="alert">
              合并书库将按备份中的删除记录移除本机 {plan.removed} 条记录。建议先导出本机备份。
            </p>
          )}
          <p>
            只导入笔记时，按原书和原文位置匹配。可导入 {plan.notes.matched} 条，重复{" "}
            {plan.notes.duplicates} 条，未匹配 {plan.notes.unmatched} 条。阅读进度保持原样。
          </p>
          <div className="flex flex-wrap items-center justify-end gap-4">
            <button
              type="button"
              disabled={busy}
              className="profile-link"
              onClick={() => request({ action: "cancel", ticket: proposal.ticket })}
            >
              取消
            </button>
            {plan.notes.matched > 0 && (
              <button
                type="button"
                className="profile-link"
                disabled={busy}
                onClick={() => request({ action: "notes", ticket: proposal.ticket })}
              >
                只导入匹配的笔记
              </button>
            )}
            <ArictiaButton
              disabled={busy}
              onClick={() => request({ action: "restore", ticket: proposal.ticket })}
            >
              合并书库
            </ArictiaButton>
          </div>
        </div>
      )}
      {status}
      {undo && !proposal && (
        <button
          type="button"
          className="profile-link"
          disabled={busy}
          onClick={() => request({ action: "undo", ticket: undo })}
        >
          撤回上次导入的笔记
        </button>
      )}
    </>
  );
}

type BackupState = {
  action: ReturnType<typeof useProfileAction>;
  originals: boolean;
  setOriginals: (value: boolean) => void;
};

function Backup({
  onExportBackup,
  originals,
  setOriginals,
  action,
}: Pick<Dashboard, "onExportBackup"> & BackupState) {
  const { run, status, busy } = action;
  return (
    <div className="profile-stack">
      <p>包含书架记录、阅读进度、笔记和阅读统计。</p>
      <ProfileSwitch
        label="包含原书文件"
        hint="备份会占用更多空间"
        checked={originals}
        onChange={setOriginals}
        disabled={busy}
      />
      {status}
      <ArictiaButton
        disabled={busy}
        onClick={() =>
          void run("正在导出备份…", "备份已导出", "导出失败，请检查存储空间后重试。", () =>
            onExportBackup(originals),
          )
        }
      >
        导出备份
      </ArictiaButton>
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
      <dl className="profile-inset">
        {(
          [
            ["本地电子书", storage.localBooksBytes],
            ["共读离线正文", storage.coReadingCacheBytes],
            ["封面缩略图", storage.coverThumbnailsBytes],
            ["全文索引缓存", storage.ftsIndexBytes],
          ] as const
        ).map(([label, bytes]) => (
          <div className="flex justify-between gap-2 py-1.5" key={label}>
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
              className="profile-link"
              disabled={busy}
              onClick={() =>
                void run("正在选择文件夹…", "", "无法添加文件夹，请检查访问权限。", onAddWatchRoot)
              }
            >
              添加文件夹
            </button>
          </div>
          {!watchRoots.length && (
            <p className="profile-hint">在电脑上添加书库文件夹后，破晓会自动发现新书。</p>
          )}
          {watchRoots.map((root) => (
            <div key={root.id} className="profile-inset">
              <p>{root.path}</p>
              <div className="flex items-center justify-between gap-2">
                <span className="profile-hint">
                  {root.bookCount} 本{root.lastScannedAt && " · " + formatTime(root.lastScannedAt)}
                </span>
                <button
                  className="profile-link"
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
        hint={appLock.hasPin ? "打开破晓时验证身份" : "先设置数字密码即可开启"}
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
      <ProfileSwitch
        label="生物识别解锁"
        hint={
          biometricSupported
            ? "使用设备支持的指纹或面容解锁"
            : "当前版本暂未接入系统生物识别，请使用应用锁 PIN 码"
        }
        disabled={!biometricSupported || !appLock.enabled}
        checked={biometricSupported && appLock.enabled && appLock.biometricEnabled}
        onChange={(biometricEnabled) => void save({ biometricEnabled })}
      />
      <ProfileSwitch
        label="后台防窥遮罩"
        hint="切换应用时遮住正在阅读的内容"
        checked={appLock.privacyMaskOnBackground}
        onChange={(privacyMaskOnBackground) => void save({ privacyMaskOnBackground })}
      />
      <ProfileSwitch
        label="快捷方式隐藏书名"
        checked={appLock.hideTitleInShortcuts}
        onChange={(hideTitleInShortcuts) => void save({ hideTitleInShortcuts })}
      />
    </fieldset>
  );
}

function Inbox({ inbox, onMarkAllInboxRead }: Pick<Dashboard, "inbox" | "onMarkAllInboxRead">) {
  const { run, busy, status } = useProfileAction();
  if (!inbox.length)
    return (
      <EmptyPlate
        icon="bell"
        title="还没有消息"
        description="共读回复、点赞和展厅消息会出现在这里。"
      />
    );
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
      {inbox.map((item) => (
        <article key={item.id} className="profile-inset">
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
          显示昵称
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
        <ArictiaButton type="submit" disabled={!name.trim()}>
          保存资料
        </ArictiaButton>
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

function readFont(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

function FontManager({
  customFonts,
  onImportCustomFont,
  onRemoveCustomFont,
}: Pick<Dashboard, "customFonts" | "onImportCustomFont" | "onRemoveCustomFont">) {
  const [local, setLocal] = useState<readonly CustomReadingFont[]>([]);
  const [failed, setFailed] = useState(false);
  const [remove, setRemove] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const { run, busy, status } = useProfileAction();
  const native = customFonts === undefined && isTauriRuntime();
  const fonts = customFonts ?? local;
  useEffect(() => {
    if (!native) return;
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
  }, [native]);

  async function importFile(input: File) {
    if (input.size > 32 * 1024 * 1024) throw new Error();
    const font = await getClientPort().importCustomFont(input.name, await readFont(input));
    setLocal((list) => [...list, font]);
  }
  async function removeFont(id: string) {
    if (onRemoveCustomFont) await onRemoveCustomFont(id);
    else if (native) await getClientPort().removeCustomFont(id);
    setLocal((list) => list.filter((font) => font.id !== id));
    setRemove(null);
  }
  return (
    <div className="profile-stack">
      <p className="profile-hint">支持 TTF、OTF 和 WOFF2 字体，每个文件不超过 32 MB。</p>
      {native && !onImportCustomFont && (
        <label className="sr-only">
          选择字体文件
          <input
            type="file"
            ref={file}
            accept=".ttf,.otf,.woff2"
            onChange={(e) => {
              const input = e.target.files?.[0];
              e.target.value = "";
              if (input)
                void run("正在导入…", "字体已导入", "无法导入，请检查字体格式和文件大小。", () =>
                  importFile(input),
                );
            }}
          />
        </label>
      )}
      {native || onImportCustomFont ? (
        <ArictiaButton
          disabled={busy}
          onClick={() => {
            if (onImportCustomFont)
              void run("正在导入…", "", "字体导入失败，请重试。", onImportCustomFont);
            else file.current?.click();
          }}
        >
          导入本地字体
        </ArictiaButton>
      ) : (
        <p>请在破晓客户端中导入本地字体。</p>
      )}
      {status}
      {failed && <p role="alert">字体列表加载失败，请重新打开面板。</p>}
      {!failed && !fonts.length && <p className="profile-hint">还没有导入字体</p>}
      {fonts.map((font) => (
        <div className="profile-inset" key={font.id}>
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="ps-display-title">{font.name}</p>
              <p className="profile-hint">{formatBytes(font.bytes)}</p>
            </div>
            {(onRemoveCustomFont || native) && (
              <button
                className="profile-link"
                disabled={busy}
                onClick={() => setRemove(remove === font.id ? null : font.id)}
              >
                {remove === font.id ? "取消" : "移除"}
              </button>
            )}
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
              确认移除这款字体
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

const titles: Record<SettingsPage, string> = {
  fonts: "本地阅读字体",
  backup: "导出本地完整备份",
  storage: "本机存储与文件夹",
  privacy: "隐私防窥与应用锁",
  about: "版本与关于",
  account: "账号与资料",
  inbox: "站内消息",
};
export function SettingsSheets({
  page,
  onClose,
  backup,
  ...props
}: Dashboard & { page: SettingsPage; onClose: () => void; backup: BackupState }) {
  useBackHandler(true, onClose);
  return (
    <WarmDrawer open title={titles[page]} onClose={onClose} maxHeightClass="max-h-[90dvh]">
      {page === "about" && <About {...props} />}
      {page === "account" && <Account {...props} onClose={onClose} />}
      {page === "inbox" && <Inbox {...props} />}
      {page === "privacy" && <Privacy {...props} />}
      {page === "storage" && <Storage {...props} />}
      {page === "backup" && <Backup {...props} {...backup} />}
      {page === "fonts" && <FontManager {...props} />}
    </WarmDrawer>
  );
}
