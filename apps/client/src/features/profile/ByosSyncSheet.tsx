import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArictiaButton, Icon, WarmDrawer } from "@/components/primitives";
import { getClientPort, isTauriRuntime, useBackHandler } from "@/ports/client-port";
import type { ByosStatus, SyncConflictItem } from "@/ports/types";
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
  connectionName,
  connectionStatus,
  readConnection,
  readAutoSyncOnLaunch,
  autoSyncKey,
  defaultJianGuoYunUrl,
  type CloudPreset,
  type DirectPreset,
} from "./cloudPresets";
import { conflictPreview, normalizeSyncTime } from "./conflictPreview";
import { wordDiff, type TextRun } from "./wordDiff";

type Props = Pick<
  ProfileDashboardViewProps,
  | "byos"
  | "onConfigureByos"
  | "onTestByosConnection"
  | "onStartGoogleDriveAuth"
  | "onCancelGoogleDriveAuth"
  | "onFinishGoogleDriveAuth"
  | "onTakePendingOAuthUrl"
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
  const timestamp = normalizeSyncTime(updatedAt);
  return (
    <article className="profile-inset">
      <h3 className="ps-display-title text-[16px]">{local ? "本机版本" : "另一版本"}</h3>
      {timestamp && (
        <time className="profile-hint" dateTime={timestamp}>
          {formatTime(timestamp)}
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
            ? "此类记录暂不支持直接替换。你可以将另一版摘要另存为笔记，之后请手动核对。"
            : "只选一版可能丢失另一版的笔记内容。"}
        </p>
        {action.status}
        <ArictiaButton disabled={action.busy} onClick={() => resolve("keep_both")}>
          {copyOnly ? "保留本机并另存另一版摘要" : "两版都保留"}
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

type GoogleDriveOAuthDetail = {
  readonly url?: unknown;
  readonly code?: unknown;
  readonly nonce?: unknown;
  readonly error?: unknown;
};

const nativeRequired = "请在破晓客户端中连接 Google Drive。";
const expired = "授权已过期，请重新授权。";
const initialSyncFailed = "已连接，但同步失败。请重试。";
const testingGuidance =
  "如果 Google 提示 403 或应用正在测试，请换用已获邀请的测试账号，或联系破晓管理员将你的 Google 账号加入测试名单。";

function googleDriveErrorMessage(error: unknown) {
  const detail = error as { code?: unknown; message?: unknown; status?: unknown } | null;
  const value =
    typeof error === "object"
      ? [detail?.code, detail?.message, detail?.status].join(" ").toLowerCase()
      : String(error).toLowerCase();
  if (value.includes("native_required")) return nativeRequired;
  if (value.includes("gdrive_not_configured")) return "Google Drive 授权暂未开放，请稍后再试。";
  if (value.includes("gdrive_invalid_state") || value.includes("expired")) return expired;
  if (value.includes("access_denied"))
    return "Google 未授予访问权限。你可以重新授权。" + testingGuidance;
  if (value.includes("403")) return testingGuidance;
  return "Google 授权未完成，请重新授权。";
}

function callbackFields(detail: GoogleDriveOAuthDetail | string | null) {
  const url = typeof detail === "string" ? detail : detail?.url;
  if (typeof url !== "string") return typeof detail === "object" ? detail : null;
  try {
    const params = new URL(url).searchParams;
    if (params.getAll("nonce").length !== 1) return null;
    return { nonce: params.get("nonce"), code: params.get("code"), error: params.get("error") };
  } catch {
    return null;
  }
}

function startDriveAttempt() {
  const port: ReturnType<typeof getClientPort> & {
    byosGdriveStartAuth?: Props["onStartGoogleDriveAuth"];
  } = getClientPort();
  return port.byosGdriveStartAuth ? port.byosGdriveStartAuth() : port.startGoogleDriveAuth();
}

function cancelDriveAttempt(nonce: string) {
  const port = getClientPort();
  return port.byosGdriveCancelAuth(nonce);
}

type DrivePhase = "starting" | "waiting" | "finishing";
type DriveAttempt = {
  phase: DrivePhase;
  nonce?: string;
  cleanup?: () => void;
  cancel: (nonce: string) => void;
};

function useGoogleDriveAuth(props: Props, onConnected: (needsSync: boolean) => void) {
  const {
    onStartGoogleDriveAuth = startDriveAttempt,
    onCancelGoogleDriveAuth = cancelDriveAttempt,
    onFinishGoogleDriveAuth,
    onTakePendingOAuthUrl,
  } = props;
  const native = isTauriRuntime();
  const attemptId = useRef(0);
  const activeAttempt = useRef<DriveAttempt | null>(null);
  const [phase, setPhase] = useState<DrivePhase | null>(null);
  const [error, setError] = useState("");
  const [initialSyncFinished, setInitialSyncFinished] = useState(false);

  // Invalidate synchronously, including when start has not returned a nonce yet.
  const retire = useCallback((cancel: boolean) => {
    attemptId.current++;
    const attempt = activeAttempt.current;
    activeAttempt.current = null;
    attempt?.cleanup?.();
    if (cancel && attempt?.nonce) attempt.cancel(attempt.nonce);
  }, []);
  useEffect(() => () => retire(true), [retire]);

  function cancel() {
    retire(true);
    setPhase(null);
    setError("");
  }

  async function startAuth(syncBookFiles: boolean, autoSyncOnLaunch: boolean) {
    if (!native || !onFinishGoogleDriveAuth || props.action.busy) return;
    if (activeAttempt.current && activeAttempt.current.phase !== "waiting") return;
    cancel();
    setInitialSyncFinished(false);
    props.action.clear();
    const id = attemptId.current;
    const attempt: DriveAttempt = {
      phase: "starting",
      cancel: (nonce) => void onCancelGoogleDriveAuth(nonce).catch(() => {}),
    };
    activeAttempt.current = attempt;
    setPhase("starting");
    function fail(message: string) {
      if (id !== attemptId.current) return;
      retire(true);
      setPhase(null);
      setError(message);
    }

    try {
      // The native start command launches the browser exactly once.
      const { started, nonce, expiresAtMs } = await onStartGoogleDriveAuth();
      if (id !== attemptId.current) {
        if (nonce) attempt.cancel(nonce);
        return;
      }
      if (nonce) attempt.nonce = nonce;
      if (!started || !nonce || !Number.isFinite(expiresAtMs)) {
        fail("未能开始 Google 授权，请重试。");
        return;
      }
      function hasExpired() {
        if (Date.now() < expiresAtMs) return false;
        fail(expired);
        return true;
      }
      if (hasExpired()) return;
      attempt.phase = "waiting";
      setPhase("waiting");
      const consume = async (detail: GoogleDriveOAuthDetail | string | null) => {
        if (id !== attemptId.current || attempt.phase !== "waiting" || hasExpired()) return;
        const fields = callbackFields(detail);
        if (fields?.nonce !== nonce) return;
        if (fields.error) {
          fail(googleDriveErrorMessage(fields.error));
          return;
        }
        if (typeof fields.code !== "string" || !fields.code) return;
        // The live event and the pending callback may contain the same result.
        attempt.phase = "finishing";
        // The client checks expiry again before committing the connection.
        // Its initial sync may legitimately finish after the callback deadline.
        attempt.cleanup?.();
        setPhase("finishing");
        let connection: void | ByosStatus;
        try {
          connection = await onFinishGoogleDriveAuth({
            code: fields.code,
            nonce,
            syncBookFiles,
            autoSyncOnLaunch,
          });
        } catch (reason) {
          fail(googleDriveErrorMessage(reason));
          return;
        }
        if (id !== attemptId.current) return;
        retire(false);
        setPhase(null);
        // App awaits its own sync and publishes lastSyncAt on success. A bare
        // connection result still needs the sheet to trigger the first sync.
        setInitialSyncFinished(!connection);
        onConnected(
          !!connection?.connected && !connection.lastSyncAt && !connection.conflicts.length,
        );
      };
      let polling = false;
      const takePending = async () => {
        if (id !== attemptId.current || attempt.phase !== "waiting" || hasExpired()) return;
        if (polling || !onTakePendingOAuthUrl) return;
        polling = true;
        try {
          await consume(await onTakePendingOAuthUrl());
        } catch (reason) {
          if (attempt.phase === "waiting") fail(googleDriveErrorMessage(reason));
        } finally {
          polling = false;
        }
      };
      const onCallback = (event: Event) => {
        void consume((event as CustomEvent<GoogleDriveOAuthDetail | string>).detail);
      };
      const onVisible = () => {
        if (document.visibilityState === "visible") void takePending();
      };
      const timeout = window.setTimeout(() => {
        if (attempt.phase === "waiting") fail(expired);
      }, expiresAtMs - Date.now());
      window.addEventListener("ps-oauth-callback", onCallback);
      window.addEventListener("focus", takePending);
      document.addEventListener("visibilitychange", onVisible);
      attempt.cleanup = () => {
        window.clearTimeout(timeout);
        window.removeEventListener("ps-oauth-callback", onCallback);
        window.removeEventListener("focus", takePending);
        document.removeEventListener("visibilitychange", onVisible);
      };
      void takePending();
    } catch (reason) {
      fail(googleDriveErrorMessage(reason));
    }
  }

  return {
    phase,
    error,
    initialSyncFinished,
    startAuth,
    cancel,
    native,
    enabled: native && !!onFinishGoogleDriveAuth,
  };
}

function GoogleDriveConnectPanel({
  byos,
  auto,
  actionBusy,
  auth,
  onCancel,
}: Pick<Props, "byos"> & {
  auto: ReturnType<typeof useAutoSync>;
  actionBusy: boolean;
  auth: ReturnType<typeof useGoogleDriveAuth>;
  onCancel: () => void;
}) {
  const [syncBooks, setSyncBooks] = useState(byos.syncBookFiles);
  const busy = actionBusy || auto.pending || !!auth.phase;
  const waiting = auth.phase === "waiting";
  return (
    <section className="profile-inset rounded-[2px]">
      <p>连接后会立即同步进度、划线和笔记。破晓只能访问它在 Google Drive 中创建的文件。</p>
      <div className="profile-stack mt-3">
        <ProfileSwitch
          label="同步原书文件"
          checked={syncBooks}
          disabled={busy}
          onChange={setSyncBooks}
        />
        <ProfileSwitch
          label="打开应用自动同步"
          checked={auto.checked}
          disabled={busy}
          onChange={(next) => void auto.toggle(next)}
        />
        {auto.error && (
          <p role="alert" className="profile-status" data-state="error">
            未能保存自动同步设置，请重试。
          </p>
        )}
        {!auth.native && <p className="profile-hint">{nativeRequired}</p>}
        {auth.error && (
          <p role="alert" className="profile-status" data-state="error">
            {auth.error}
          </p>
        )}
        {waiting && (
          <>
            <p role="status">请在浏览器中选择 Google 账号并确认授权，然后返回破晓。</p>
            <p className="profile-hint">{testingGuidance}</p>
          </>
        )}
        <ArictiaButton
          className="w-full rounded-[2px]"
          disabled={!auth.enabled || (busy && !waiting)}
          onClick={() => void auth.startAuth(syncBooks, auto.checked)}
        >
          {auth.phase === "starting" ? (
            <ProgressLabel>正在打开浏览器…</ProgressLabel>
          ) : auth.phase === "finishing" ? (
            <ProgressLabel>正在连接并同步…</ProgressLabel>
          ) : waiting || auth.error || byos.provider === "gdrive" ? (
            "重新授权"
          ) : (
            "一键连接 Google Drive"
          )}
        </ArictiaButton>
        {auth.phase && (
          <button type="button" className="profile-link" onClick={onCancel}>
            取消授权
          </button>
        )}
      </div>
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
  const lastSyncAt = normalizeSyncTime(byos.lastSyncAt);
  const auth = useGoogleDriveAuth(props, (needsSync) => {
    setConfiguring(false);
    if (needsSync) void sync(true);
  });
  const showForm = (!byos.connected || configuring || !!auth.phase) && !hasConflicts;
  const targetName = presets.find(([key]) => key === preset)?.[1];

  function guardedClose(next?: () => void) {
    auth.cancel();
    next?.();
  }
  useBackHandler(!conflict, () => guardedClose(onClose));

  async function sync(initial = false) {
    if ((!initial && !available) || hasConflicts || action.busy) return;
    await action.run(
      initial ? "已连接，正在首次同步…" : "正在同步…",
      "已与云盘同步。请检查是否还有待处理的版本。",
      initial ? initialSyncFailed : "同步失败，请检查网络和云盘配置后重试。",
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
      preview.copyOnly ? "已保留本机版本，请在笔记中核对另一版摘要。" : resultLabels[resolution],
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
    <WarmDrawer
      open
      title="跨设备云同步"
      onClose={() => guardedClose(onClose)}
      maxHeightClass="max-h-[92dvh]"
    >
      <div className="profile-stack">
        <section className="profile-cloud-status">
          {available ? (
            <>
              <span className="profile-pill" data-tone="success">
                <Icon name="check" size={14} />
                {connectionStatus(byos)}
              </span>
              <p className="profile-hint">
                {lastSyncAt ? "上次同步 " + formatTime(lastSyncAt) : "还没有同步记录"}
              </p>
              <p className="profile-hint">
                待同步 {byos.pendingOps} 条 · {byos.syncBookFiles ? "包含原书文件" : "不含原书文件"}
              </p>
              {!showForm && !disconnect && (
                <ArictiaButton
                  className="mt-2 w-full rounded-[2px]"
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
              <p className="profile-hint">
                如需同步，请更改配置，选择 Google Drive、坚果云、WebDAV 或 R2 / S3。
              </p>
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
          {!showForm &&
            auth.initialSyncFinished &&
            !hasConflicts &&
            byos.connected &&
            byos.provider === "gdrive" &&
            !lastSyncAt &&
            !action.status && (
              <p role="alert" className="profile-status" data-state="error">
                {initialSyncFailed}
              </p>
            )}
          {((!showForm && !syncing) || (showForm && preset === "gdrive")) && action.status}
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
                更改云盘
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
                    setPreset("gdrive");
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
            {(byos.connected || auth.phase) && (
              <p className="profile-hint" role="status">
                当前使用：{byos.connected ? connectionName(byos) : "未连接"} / 正在连接：
                {targetName}
              </p>
            )}
            <div className="profile-presets" role="group" aria-label="选择个人云盘">
              {presets.map(([key, label, hint]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={preset === key}
                  disabled={action.busy}
                  onClick={() => {
                    if (key === preset) return;
                    guardedClose();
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
            {preset === "gdrive" ? (
              <GoogleDriveConnectPanel
                byos={byos}
                auto={auto}
                actionBusy={action.busy}
                auth={auth}
                onCancel={() => guardedClose()}
              />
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
                  guardedClose();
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
