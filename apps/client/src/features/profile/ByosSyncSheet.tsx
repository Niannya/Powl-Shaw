import { useMemo, useRef, useState } from "react";
import { ArictiaButton, Icon, WarmDrawer } from "@/components/primitives";
import { useBackHandler } from "@/ports/client-port";
import type { SyncConflictItem } from "@/ports/types";
import type { ProfileDashboardViewProps } from "./ProfileDashboardView";
import {
  formatTime,
  ProfileRow,
  ProfileSwitch,
  ProgressLabel,
  useProfileAction,
} from "./ProfileShared";
import {
  presets,
  currentPreset,
  canSync,
  connectionStatus,
  readConnection,
  readAutoSyncOnLaunch,
  autoSyncKey,
  defaultJianGuoYunUrl,
  type CloudPreset,
  type DirectPreset,
} from "./cloudPresets";
import { conflictPreview } from "./conflictPreview";
import { wordDiff, type TextRun } from "./wordDiff";

type Props = Pick<
  ProfileDashboardViewProps,
  | "byos"
  | "onConfigureByos"
  | "onTestByosConnection"
  | "autoSyncOnLaunch"
  | "onToggleAutoSync"
  | "onTriggerByosSync"
  | "onResolveConflict"
  | "onDisconnectByos"
  | "isDark"
> & {
  onClose: () => void;
  action: ReturnType<typeof useProfileAction>;
  syncing: boolean;
  setSyncing: (value: boolean) => void;
};
type Resolution = Parameters<Props["onResolveConflict"]>[1];
const resultLabels: Record<Resolution, string> = {
  keep_both: "已选择保留两版，请核对本机记录。",
  keep_local: "已选择保留本机版本，请核对本机记录。",
  keep_remote: "已选择采用另一版本，请核对本机记录。",
};

function Version({
  local,
  updatedAt,
  runs,
  isDark,
}: {
  local: boolean;
  updatedAt: string;
  runs: TextRun[];
  isDark: boolean;
}) {
  return (
    <article className="profile-inset">
      <h3 className="ps-display-title text-[16px]">{local ? "本机版本" : "另一版本"}</h3>
      {Number.isFinite(Date.parse(updatedAt)) && (
        <time className="profile-hint" dateTime={new Date(updatedAt).toISOString()}>
          {formatTime(updatedAt)}
        </time>
      )}
      <p className="profile-diff ps-prose mt-3 whitespace-pre-wrap" data-dark={isDark}>
        {runs.length
          ? runs.map((run, i) =>
              !run.changed ? (
                run.text
              ) : local ? (
                <del key={i}>{run.text}</del>
              ) : (
                <ins key={i}>{run.text}</ins>
              ),
            )
          : "（空白）"}
      </p>
    </article>
  );
}

function ConflictDrawer({
  conflict,
  preview,
  isDark,
  action,
  resolve,
  onClose,
}: {
  conflict: SyncConflictItem;
  preview: ReturnType<typeof conflictPreview>;
  isDark: boolean;
  action: ReturnType<typeof useProfileAction>;
  resolve: (resolution: Resolution) => void;
  onClose: () => void;
}) {
  useBackHandler(true, onClose);
  const { title, label, local, remote, copyOnly } = preview;
  const diff = useMemo(() => wordDiff(local, remote), [local, remote]);
  return (
    <WarmDrawer
      open
      title={copyOnly ? "对照两个版本" : "选择要保留的版本"}
      onClose={onClose}
      maxHeightClass="max-h-[92dvh]"
    >
      <div className="profile-stack">
        <div>
          <h3 className="ps-display-title">{title}</h3>
          {title !== label && <p className="profile-hint">{label}</p>}
        </div>
        <Version local updatedAt={conflict.localUpdatedAt} runs={diff.local} isDark={isDark} />
        <Version
          local={false}
          updatedAt={conflict.remoteUpdatedAt}
          runs={diff.remote}
          isDark={isDark}
        />
        <p className="profile-hint">
          {local === remote ? "两版预览相同，其他内容可能有差异。" : "这里只显示部分内容。"}
          {copyOnly
            ? "此类记录暂不支持直接替换。另一版可以另存为笔记，之后请手动核对。"
            : "只选一版可能丢失另一版的笔记内容。"}
        </p>
        {action.status}
        <ArictiaButton disabled={action.busy} onClick={() => resolve("keep_both")}>
          {copyOnly ? "将另一版另存为笔记" : "两版都保留"}
        </ArictiaButton>
        {!copyOnly && (
          <div className="flex justify-around gap-3">
            <button
              className="profile-link"
              disabled={action.busy}
              onClick={() => resolve("keep_local")}
            >
              仅保留本机
            </button>
            <button
              className="profile-link"
              disabled={action.busy}
              onClick={() => resolve("keep_remote")}
            >
              仅保留另一版
            </button>
          </div>
        )}
      </div>
    </WarmDrawer>
  );
}

function useAutoSync({ byos, autoSyncOnLaunch, onToggleAutoSync }: Props) {
  const preference = autoSyncOnLaunch ?? byos.autoSyncOnLaunch;
  const [local, setLocal] = useState(() => readAutoSyncOnLaunch(preference));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const checked = onToggleAutoSync ? (preference ?? local) : local;
  async function toggle(next: boolean) {
    setPending(true);
    setError(false);
    try {
      if (onToggleAutoSync) await onToggleAutoSync(next);
      if (!onToggleAutoSync || preference === undefined)
        localStorage.setItem(autoSyncKey, String(next));
      setLocal(next);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return { checked, pending, error, toggle };
}

function AutoSyncSetting({ auto }: { auto: ReturnType<typeof useAutoSync> }) {
  return (
    <>
      <ProfileSwitch
        label="打开应用自动同步"
        checked={auto.checked}
        disabled={auto.pending}
        onChange={(next) => void auto.toggle(next)}
      />
      {auto.error && (
        <p role="alert" className="profile-status" data-state="error">
          未能保存自动同步设置，请重试。
        </p>
      )}
    </>
  );
}

type TestFeedback = { ok: boolean; message: string };

function CloudForm({
  preset,
  byos,
  onConfigureByos,
  onTestByosConnection,
  auto,
  action,
}: Pick<Props, "byos" | "onConfigureByos" | "onTestByosConnection"> & {
  preset: DirectPreset;
  auto: ReturnType<typeof useAutoSync>;
  action: ReturnType<typeof useProfileAction>;
}) {
  const [syncBooks, setSyncBooks] = useState(byos.syncBookFiles);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestFeedback | null>(null);
  const inFlight = useRef(false);
  const nut = preset === "jianguoyun";
  const s3 = preset === "s3";
  const busy = testing || action.busy;
  const fallback = "连接失败，请检查网络、服务地址和账号信息后重试。";

  async function run(form: HTMLFormElement, mode: "save" | "test") {
    if (inFlight.current || !form.reportValidity()) return;
    action.clear();
    setResult(null);
    const input = readConnection(preset, new FormData(form));
    if (typeof input === "string") {
      setResult({ ok: false, message: input });
      return;
    }
    inFlight.current = true;
    try {
      if (mode === "test") {
        if (!onTestByosConnection) return;
        setTesting(true);
        const { ok, latencyMs } = await onTestByosConnection(input);
        const timing =
          typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs >= 0
            ? `（${Math.round(latencyMs)} ms）`
            : "";
        setResult({ ok, message: ok ? "连接成功" + timing : fallback });
      } else {
        const saved = await action.run(
          "正在保存配置…",
          "云盘配置已保存",
          "保存失败，请核对连接信息后重试。",
          () =>
            onConfigureByos({
              ...input,
              syncBookFiles: syncBooks,
              ...(byos.autoSyncOnLaunch !== undefined && { autoSyncOnLaunch: auto.checked }),
            }),
        );
        if (saved) form.reset();
      }
    } catch {
      setResult({ ok: false, message: fallback });
    } finally {
      inFlight.current = false;
      setTesting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void run(event.currentTarget, "save");
      }}
      onInput={() => {
        setResult(null);
        action.clear();
      }}
    >
      <fieldset className="profile-stack" disabled={busy}>
        {!nut && (
          <label className="profile-field">
            {s3 ? "服务地址" : "服务器地址"}
            <input
              type="url"
              name="endpoint"
              required
              placeholder={s3 ? "https://" : "OpenList、Nextcloud 或群晖地址"}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
            />
          </label>
        )}
        {s3 && (
          <label className="profile-field">
            存储桶名称
            <input name="bucket" required autoCapitalize="none" spellCheck={false} />
          </label>
        )}
        <label className="profile-field">
          {nut ? "坚果云邮箱" : s3 ? "Access Key ID" : "用户名"}
          <input
            name="account"
            type={nut ? "email" : "text"}
            required
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="none"
          />
        </label>
        <label className="profile-field">
          {nut ? "应用密码" : s3 ? "Secret Key" : "密码"}
          <input
            name="secret"
            type="password"
            required
            autoComplete="off"
            aria-describedby={nut ? "profile-password-help" : undefined}
          />
        </label>
        {nut && (
          <p id="profile-password-help" className="profile-hint -mt-2">
            在坚果云网页版「账户信息 → 安全选项」生成应用密码
          </p>
        )}
        <details className="profile-disclosure">
          <summary>高级设置</summary>
          <div className="profile-stack">
            {nut && (
              <label className="profile-field">
                坚果云文件夹路径
                <input
                  name="path"
                  defaultValue={new URL(defaultJianGuoYunUrl).pathname}
                  spellCheck={false}
                  autoCapitalize="none"
                />
              </label>
            )}
            {s3 && (
              <label className="profile-field">
                存储区域
                <input name="region" defaultValue="auto" spellCheck={false} autoCapitalize="none" />
              </label>
            )}
            <ProfileSwitch
              label="同步原书文件"
              hint="关闭后仍会同步阅读进度、笔记和书架分组"
              checked={syncBooks}
              onChange={setSyncBooks}
            />
            {(!byos.connected || canSync(byos)) && <AutoSyncSetting auto={auto} />}
          </div>
        </details>
        {!onTestByosConnection && (
          <p className="profile-hint">当前版本暂不支持单独测试连接，可直接保存配置。</p>
        )}
        {result && (
          <p
            role={result.ok ? "status" : "alert"}
            className="profile-pill"
            data-tone={result.ok ? "success" : "error"}
          >
            {result.ok && <Icon name="check" size={14} />}
            {result.message}
          </p>
        )}
        {action.status}
        <div className="profile-form-actions">
          <button
            type="button"
            className="profile-button"
            disabled={!onTestByosConnection || busy}
            onClick={(event) => {
              const form = event.currentTarget.form;
              if (form) void run(form, "test");
            }}
          >
            {testing ? <ProgressLabel>正在测试…</ProgressLabel> : "测试连接"}
          </button>
          <ArictiaButton type="submit" disabled={busy || auto.pending}>
            {action.busy ? "正在保存…" : "保存配置"}
          </ArictiaButton>
        </div>
      </fieldset>
    </form>
  );
}

function LinkedDrives({ byos }: Pick<Props, "byos">) {
  return (
    <section className="profile-inset">
      {(["gdrive", "onedrive"] as const).map((key) => (
        <p key={key} className="flex justify-between py-1">
          {key === "gdrive" ? "Google Drive" : "OneDrive"}
          <span className="profile-hint">当前版本不支持连接</span>
        </p>
      ))}
      <p className="profile-hint mt-2">
        目前可用坚果云、WebDAV 或 R2 / S3 同步。Google Drive 和 OneDrive 暂不支持同步。
      </p>
      {byos.connected && (byos.provider === "gdrive" || byos.provider === "onedrive") && (
        <p className="profile-status" data-state="error">
          已检测到不可用的旧云盘配置，请改用受支持的云盘。
        </p>
      )}
    </section>
  );
}

export function ByosSyncSheet(props: Props) {
  const {
    byos,
    onConfigureByos,
    onTriggerByosSync,
    onDisconnectByos,
    onResolveConflict,
    onClose,
    isDark,
  } = props;
  const [preset, setPreset] = useState<CloudPreset>(() => currentPreset(byos));
  const [selected, setSelected] = useState<string | null>(null);
  const [configuring, setConfiguring] = useState(false);
  const [disconnect, setDisconnect] = useState(false);
  const { action, syncing, setSyncing } = props;
  const auto = useAutoSync(props);
  const conflicts = (Array.isArray(byos.conflicts) ? byos.conflicts : []).filter(
    (item): item is SyncConflictItem => Boolean(item && typeof item === "object"),
  );
  const conflict = conflicts.find((item) => item.id === selected);
  const preview = conflict && conflictPreview(conflict);
  const hasConflicts = conflicts.length > 0;
  const available = canSync(byos);
  const showForm = (!byos.connected || configuring) && !hasConflicts;
  useBackHandler(!conflict, onClose);

  async function sync() {
    if (!available || hasConflicts || action.busy) return;
    await action.run(
      "正在同步…",
      "已与云盘同步。请检查是否还有待处理的版本。",
      "同步失败，请检查网络和云盘配置后重试。",
      async () => {
        setSyncing(true);
        try {
          await onTriggerByosSync();
        } finally {
          setSyncing(false);
        }
      },
    );
  }

  async function resolve(resolution: Resolution) {
    if (!conflict || !preview || (preview.copyOnly && resolution !== "keep_both")) return;
    const ok = await action.run(
      "正在处理两个版本…",
      preview.copyOnly ? "已提交另存请求，请在笔记中核对内容。" : resultLabels[resolution],
      "未能确认处理结果，请核对两个版本后重试。",
      () => onResolveConflict(conflict.id, resolution),
    );
    if (ok) setSelected(null);
  }
  if (conflict && preview)
    return (
      <ConflictDrawer
        conflict={conflict}
        preview={preview}
        isDark={isDark}
        resolve={(resolution) => void resolve(resolution)}
        action={action}
        onClose={() => {
          setSelected(null);
          action.clear();
        }}
      />
    );

  return (
    <WarmDrawer open title="跨设备云同步" onClose={onClose} maxHeightClass="max-h-[92dvh]">
      <div className="profile-stack">
        <section className="profile-cloud-status">
          {available ? (
            <>
              <span className="profile-pill" data-tone="success">
                <Icon name="check" size={14} />
                {connectionStatus(byos)}
              </span>
              <p className="profile-hint">
                {byos.lastSyncAt && Number.isFinite(Date.parse(byos.lastSyncAt))
                  ? "上次同步 " + formatTime(byos.lastSyncAt)
                  : "还没有同步记录"}
              </p>
              <p className="profile-hint">
                待同步 {byos.pendingOps} 条 · {byos.syncBookFiles ? "包含原书文件" : "不含原书文件"}
              </p>
              {!showForm && !disconnect && (
                <ArictiaButton
                  className="mt-2 w-full"
                  disabled={action.busy || hasConflicts}
                  aria-busy={syncing}
                  onClick={() => void sync()}
                >
                  {syncing ? <ProgressLabel>正在同步…</ProgressLabel> : "一键同步"}
                </ArictiaButton>
              )}
            </>
          ) : byos.connected ? (
            <div>
              <p>{connectionStatus(byos)}</p>
              <p className="profile-hint">如需同步，请更改配置，选择坚果云、WebDAV 或 R2 / S3。</p>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <Icon
                name="cloud"
                size={24}
                className="shrink-0 text-[var(--accent-vermilion-ink)]"
              />
              <p>选择你的个人云盘，在多台设备间同步进度、划线与笔记</p>
            </div>
          )}
          {(!showForm || preset === "linked") && !syncing && action.status}
        </section>
        {hasConflicts && (
          <section>
            <h3 className="ps-display-title">待处理的版本（{conflicts.length}）</h3>
            <p className="profile-hint my-2">请逐项对照两个版本，再选择要保留的内容。</p>
            {conflicts.map((item) => {
              const { title, label, local, remote } = conflictPreview(item);
              const summary =
                local === remote ? local : `${local.slice(0, 28)} · ${remote.slice(0, 28)}`;
              return (
                <ProfileRow
                  key={item.id}
                  title={title}
                  hint={[title !== label && label, summary.slice(0, 60)]
                    .filter(Boolean)
                    .join(" · ")}
                  disabled={action.busy}
                  onClick={() => {
                    action.clear();
                    setSelected(item.id);
                  }}
                />
              );
            })}
          </section>
        )}
        {byos.connected && !showForm && !disconnect && !hasConflicts && (
          <>
            {available && (
              <details className="profile-disclosure">
                <summary>高级设置</summary>
                <AutoSyncSetting auto={auto} />
              </details>
            )}
            <div className="flex justify-between">
              <button
                className="profile-link"
                disabled={action.busy}
                onClick={() => {
                  action.clear();
                  setPreset(currentPreset(byos));
                  setConfiguring(true);
                }}
              >
                更改配置
              </button>
              <button
                className="profile-link"
                disabled={action.busy}
                onClick={() => {
                  action.clear();
                  setDisconnect(true);
                }}
              >
                断开连接
              </button>
            </div>
          </>
        )}
        {disconnect && byos.connected && !hasConflicts && (
          <>
            <p>
              {available ? "断开连接后，这台设备将停止同步。" : "要解除这台设备与云盘的关联吗？"}
            </p>
            <div className="flex justify-between">
              <button
                className="profile-button"
                disabled={action.busy}
                onClick={() => setDisconnect(false)}
              >
                取消
              </button>
              <button
                className="profile-link"
                disabled={action.busy}
                onClick={() =>
                  void action.run("正在断开…", "已断开云盘连接", "断开失败，请重试。", async () => {
                    await onDisconnectByos();
                    setDisconnect(false);
                    setPreset("jianguoyun");
                  })
                }
              >
                确认断开
              </button>
            </div>
          </>
        )}
        {showForm && (
          <>
            <div className="profile-presets" role="group" aria-label="选择个人云盘">
              {presets.map(([key, label, hint]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={preset === key}
                  disabled={action.busy}
                  onClick={() => {
                    action.clear();
                    setPreset(key);
                  }}
                >
                  <span>{label}</span>
                  <span className="profile-hint">
                    {hint}
                    {preset === key && <Icon name="check" size={14} />}
                  </span>
                </button>
              ))}
            </div>
            {preset === "linked" ? (
              <LinkedDrives byos={byos} />
            ) : (
              <CloudForm
                key={preset}
                {...props}
                preset={preset}
                action={action}
                auto={auto}
                onConfigureByos={async (input) => {
                  await onConfigureByos(input);
                  setConfiguring(false);
                }}
              />
            )}
            {byos.connected && (
              <button
                disabled={action.busy}
                className="profile-link"
                onClick={() => {
                  action.clear();
                  setConfiguring(false);
                }}
              >
                取消更改
              </button>
            )}
          </>
        )}
      </div>
    </WarmDrawer>
  );
}
