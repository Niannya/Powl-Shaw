import { useEffect, useRef, useState } from "react";
import {
  ArictiaButton,
  EmptyPlate,
  Icon,
  MoonWindowAvatar,
  Stamp,
  WarmDrawer,
} from "@/components/primitives";
import { getClientPort, isTauriRuntime, useBackHandler } from "@/ports/client-port";
import type { AppLockConfig, CustomReadingFont } from "@/ports/types";
import type {
  ProfileDashboardViewProps as Dashboard,
  ProfileUpdateInfo,
} from "./ProfileDashboardView";
import { currentVersion, newRelease, version } from "./ProfileDashboardView";
import { prepareAvatar } from "./avatar";
import {
  formatBytes,
  formatTime,
  ProfileSwitch,
  ProgressLabel,
  readerCopy,
  useProfileAction,
} from "./ProfileShared";

export type SettingsPage =
  "fonts" | "backup" | "restore" | "storage" | "privacy" | "about" | "account" | "inbox";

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
      <p>书库和笔记保存在本机。你可以导出备份，也可以用个人云盘同步阅读进度和笔记。</p>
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
}: Pick<Dashboard, "onImportBackup"> & Pick<BackupState, "restoreAction">) {
  const { run, busy, status } = restoreAction;
  const failed = "恢复未完成，部分内容可能已合并。请先核对本机书架和笔记，再检查备份文件并重试。";

  function restore() {
    if (!onImportBackup) return;
    void run(
      "正在读取并合并备份…",
      ({
        restored,
        cancelled,
        partial,
        booksFailed = 0,
        booksRestored,
        marksRestored,
        groupsRestored,
      }) => {
        if (cancelled) return { state: "neutral", message: "已取消恢复。" };
        if (partial || booksFailed > 0) {
          return {
            state: "error",
            message:
              booksFailed > 0 && booksRestored != null
                ? `已恢复 ${booksRestored} 本书，另有 ${booksFailed} 本恢复失败，请检查备份后重试。`
                : "部分书籍恢复失败，请核对书架，检查备份后重试。",
          };
        }
        if (!restored) return { state: "error", message: failed };
        const counts = [
          booksRestored != null && `${booksRestored} 本书`,
          marksRestored != null && `${marksRestored} 条笔记`,
          groupsRestored != null && `${groupsRestored} 个分组`,
        ].filter(Boolean);
        return {
          state: "neutral",
          message:
            (counts.length ? `已处理 ${counts.join("、")}。` : "已读取备份。") +
            "请核对书架和笔记，内容不同的记录可能仍保留原来的版本。",
        };
      },
      failed,
      onImportBackup,
    );
  }

  return (
    <div className="profile-stack">
      <p>请选择破晓导出的 .psv3 文件或 ZIP 备份包，无需解压。普通 ZIP 书籍请从书架导入。</p>
      <p className="profile-hint">
        恢复会将书籍、笔记和分组合并到本机。若两边都有修改，可能只保留一版。建议先导出本机备份。
      </p>
      {status}
      <ArictiaButton disabled={!onImportBackup || busy} onClick={restore}>
        选择备份并恢复
      </ArictiaButton>
    </div>
  );
}

type BackupState = {
  action: ReturnType<typeof useProfileAction>;
  restoreAction: ReturnType<typeof useProfileAction>;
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
      <p>
        导出的 .psv3
        备份包含书架记录、阅读进度、笔记和阅读统计。换设备后，请在「从本地备份恢复」中选择这个文件。
      </p>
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
      <div className="flex items-center justify-between gap-3">
        <h3 className="ps-display-title">书库文件夹</h3>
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
        <p className="profile-hint">还没有添加文件夹。在电脑上添加后，破晓会自动扫描新书。</p>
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
              aria-label={"停止自动扫描 " + root.path}
              onClick={() =>
                void run("正在停止扫描…", "已停止自动扫描", "停止扫描失败，请重试。", () =>
                  onRemoveWatchRoot(root.id),
                )
              }
            >
              停止自动扫描
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Privacy({ appLock, onSaveAppLock }: Pick<Dashboard, "appLock" | "onSaveAppLock">) {
  const biometricSupported = appLock.biometricSupported === true;
  const [pin, setPin] = useState("");
  const { run, busy, status } = useProfileAction();
  async function save(patch: Partial<AppLockConfig>, newPin?: string) {
    const ok = await run(
      "正在保存…",
      newPin ? "解锁密码已保存" : "隐私设置已更新",
      "未能保存设置，请重试。",
      () =>
        onSaveAppLock(
          {
            ...appLock,
            ...patch,
            biometricEnabled:
              biometricSupported && (patch.biometricEnabled ?? appLock.biometricEnabled),
          },
          newPin,
        ),
    );
    if (ok && newPin) setPin("");
  }
  return (
    <fieldset className="profile-stack" disabled={busy}>
      <ProfileSwitch
        label="启用应用锁"
        disabled={!appLock.hasPin}
        hint={appLock.hasPin ? "打开破晓时需要解锁" : "请先设置数字密码"}
        checked={appLock.enabled}
        onChange={(enabled) => void save({ enabled })}
      />
      <form
        className="profile-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void save({ enabled: true }, pin);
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
        <button className="profile-button" type="submit" disabled={!/^[0-9]{4,8}$/.test(pin)}>
          {appLock.enabled ? "更新解锁密码" : "保存密码并启用应用锁"}
        </button>
      </form>
      {status}
      <ProfileSwitch
        label="生物识别解锁"
        hint={
          !biometricSupported
            ? "暂不支持生物识别，请使用数字密码"
            : appLock.enabled
              ? "使用指纹或面容解锁"
              : "请先启用应用锁"
        }
        disabled={!biometricSupported || !appLock.enabled}
        checked={biometricSupported && appLock.enabled && appLock.biometricEnabled}
        onChange={(biometricEnabled) => void save({ biometricEnabled })}
      />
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
        <input
          hidden
          type="file"
          ref={file}
          aria-label="选择字体文件"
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
      {failed && <p role="alert">字体列表加载失败，请重新打开字体设置。</p>}
      {!failed && !fonts.length && <p className="profile-hint">尚未导入字体</p>}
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
              确认移除字体
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

const titles: Record<SettingsPage, string> = {
  fonts: "本地阅读字体",
  backup: "导出本地备份",
  restore: "从本地备份恢复",
  storage: "本机存储与文件夹",
  privacy: "应用锁与隐私",
  about: "关于破晓",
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
    <WarmDrawer
      open
      title={titles[page]}
      onClose={onClose}
      maxHeightClass="profile-settings-drawer [--ps-radius-drawer:2px]"
    >
      {page === "about" && <About {...props} />}
      {page === "account" && <Account {...props} onClose={onClose} />}
      {page === "inbox" && <Inbox {...props} />}
      {page === "privacy" && <Privacy {...props} />}
      {page === "storage" && <Storage {...props} />}
      {page === "backup" && <Backup {...props} {...backup} />}
      {page === "restore" && <RestoreBackup {...props} restoreAction={backup.restoreAction} />}
      {page === "fonts" && <FontManager {...props} />}
    </WarmDrawer>
  );
}
