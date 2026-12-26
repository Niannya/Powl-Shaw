import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { BrandMark, Icon, WarmDialog } from "@/components/primitives";
import type { ApiConnectionProbeResult } from "@/ports/types";
import { CommandPalette, type CommandPaletteProps } from "./CommandPalette";

const fieldClass =
  "min-h-[44px] w-full rounded-[5px] border-[1.5px] border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 py-2.5 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] placeholder:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ink-primary)]";
const labelClass = "ps-ui-label text-[12px] text-[var(--ink-secondary)] opacity-100";

type AuthMode = "login" | "register" | "reset";

const authMessages = {
  invalid_credentials: "用户名或密码不正确，请核对后重试。",
  invalid_input: "输入格式不正确（用户名 2–64 位，密码不少于 8 位）",
  account_inactive: "该账号暂不可用，请联系站务管理员",
  invite_invalid: "邀请码无效或已失效",
  invite_exhausted: "该邀请码已被使用",
  username_taken: "该用户名已被占用，请更换后再试",
  invalid_reset_token: "重置口令无效或已过期",
  reset_token_invalid: "重置口令无效或已过期",
  unauthorized: "登录状态已失效，请重新登录",
  session_revoked: "当前设备会话已被注销，请重新登录",
  session_expired: "登录已过期，请重新登录",
  unavailable: "破晓服务器正在维护或暂时不可用，请稍后重试。",
  operation_conflict: "请求冲突，请重试",
  http_404: "接口暂不可用（404），请升级客户端后重试",
  http_403: "请求被拒绝（403），请检查账号状态后重试",
  offline: "当前设备未联网，请连接网络后重试。",
  timeout: "连接超时，请检查网络后重试。",
  tls: "无法建立安全连接，请检查设备日期和时间，或切换网络后重试。",
  dns: "无法找到破晓服务器，请检查网络或切换网络后重试。",
  network_error: "无法连接破晓主站，请检查网络或代理设置后重试。",
  vault_error: "本机安全存储写入失败，请检查系统锁屏或权限设置",
  request_failed: "服务请求失败，请稍后重试",
  auth_login_failed: "登录未能完成，请稍后重试。",
  auth_register_failed: "注册未能完成，请核对邀请码与用户名格式后重试",
  auth_reset_password_failed: "密码重置失败，请核对用户名与重置口令",
  "账号切换中，请稍后重试": "账号切换中，请稍后重试",
};

function rateLimitMessage(seconds: number) {
  return `尝试次数过多，请在 ${seconds} 秒后重试。`;
}

type AuthFailure = { message: string; retryAfterSec?: number };

function normalizeAuthFailure(err: unknown): AuthFailure {
  const data = err && typeof err === "object" ? err : {};
  const message = typeof err === "string" ? err : "message" in data ? data.message : "";
  const code = "code" in data ? data.code : "";
  const status = "status" in data ? data.status : "";
  const parts = [status, code, message]
    .filter((part) => typeof part === "string" || typeof part === "number")
    .map((part) => String(part).trim().toLowerCase());
  const detail = parts.join(" ");
  const http = parts
    .map((part) => /(?:^|http|status(?: code)?)[\s_:=-]*([45]\d\d)\b/.exec(part)?.[1])
    .find(Boolean);
  // A gateway response takes precedence over a generic login failure.
  if (http?.startsWith("5")) return { message: authMessages.unavailable };
  if (http === "429" || /rate_limited|too_many_requests/.test(detail)) {
    const delay =
      "retryAfterSec" in data
        ? data.retryAfterSec
        : /(?:rate_limited|too_many_requests|429):\s*(\d+)\b/.exec(detail)?.[1];
    const seconds = typeof delay === "number" || typeof delay === "string" ? Number(delay) : 0;
    const retryAfterSec = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 30;
    return { message: rateLimitMessage(retryAfterSec), retryAfterSec };
  }
  if (
    /\bmaintenance\b|server[ _-]maintenance|维护|\bunavailable\b|internal_error|service[ _]unavailable|bad[ _]gateway|gateway[ _]timeout/.test(
      detail,
    )
  )
    return { message: authMessages.unavailable };
  if (/offline|internet_disconnected/.test(detail)) return { message: authMessages.offline };
  if (/network is unreachable|enetunreach|ehostunreach|network unreachable/.test(detail))
    return { message: authMessages.network_error };
  if (http === "408" || /timeout|timed[ _-]?out/.test(detail))
    return { message: authMessages.timeout };
  if (/tls|ssl|certificate|cert_/.test(detail)) return { message: authMessages.tls };
  if (/dns|enotfound|eai_again|name_not_resolved|name resolution|unknown host/.test(detail))
    return { message: authMessages.dns };
  if (/network|failed to fetch|econn/.test(detail))
    return {
      message:
        globalThis.navigator?.onLine === false ? authMessages.offline : authMessages.network_error,
    };
  if (
    /invalid_credentials|invalid username|wrong password|incorrect password|bad credentials|用户名.*密码|密码.*错误/.test(
      detail,
    )
  )
    return { message: authMessages.invalid_credentials };
  if (http === "401") return { message: authMessages.invalid_credentials };
  if (http === "403") return { message: authMessages.http_403 };
  if (http === "404") return { message: authMessages.http_404 };
  for (const part of parts) {
    if (Object.hasOwn(authMessages, part))
      return { message: authMessages[part as keyof typeof authMessages] };
  }
  return { message: "操作未能完成，请稍后重试。" };
}

export function formatClientAuthError(err: unknown): string {
  return normalizeAuthFailure(err).message;
}

function formatConnectionProbeFailure(result: ApiConnectionProbeResult) {
  const classified = formatClientAuthError({
    code: result.errorCode ?? "",
    message: result.message ?? "",
  });
  return classified === "操作未能完成，请稍后重试。"
    ? "无法连接破晓主站，请检查网络或稍后重试。"
    : classified;
}

// Only the active deadline survives dismissal or the privacy curtain, never the timer.
let retryUntilMs = 0;

function remainingRetrySeconds() {
  return Math.max(0, Math.ceil((retryUntilMs - Date.now()) / 1000));
}

export interface NativeAuthModalHandle {
  requestClose: () => void;
}

export function NativeAuthModal({
  ref,
  open,
  onClose,
  onLogin,
  onRegister,
  onResetPassword,
  onProbeConnection,
}: Readonly<{
  ref?: Ref<NativeAuthModalHandle>;
  open: boolean;
  onClose: () => void;
  onLogin: (input: { identifier: string; password: string }) => Promise<void>;
  onRegister: (input: {
    inviteCode: string;
    username: string;
    password: string;
    displayName: string;
  }) => Promise<void>;
  onResetPassword?: (input: {
    identifier: string;
    code: string;
    newPassword: string;
  }) => Promise<void>;
  onProbeConnection?: () => Promise<ApiConnectionProbeResult>;
}>) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeResult, setProbeResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [retrySeconds, setRetrySeconds] = useState(remainingRetrySeconds);
  const coolingDown = retrySeconds > 0;
  const submitting = useRef(false);
  const openToken = useRef(0);

  useLayoutEffect(() => {
    if (!open) return;
    setBusy(false);
    setError(null);
    setProbeBusy(false);
    setProbeResult(null);
    setRetrySeconds(remainingRetrySeconds());
    return () => {
      openToken.current++;
      submitting.current = false;
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !coolingDown) return;
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const seconds = remainingRetrySeconds();
      setRetrySeconds(seconds);
      if (seconds === 0) {
        retryUntilMs = 0;
        return;
      }
      const nextTick = retryUntilMs - (seconds - 1) * 1000;
      timer = window.setTimeout(refresh, Math.max(0, nextTick - Date.now()));
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [open, coolingDown]);

  function requestClose() {
    if (open && !submitting.current) onClose();
  }

  useImperativeHandle(ref, () => ({ requestClose }));

  const setAuthMode = (next: AuthMode) => {
    if (submitting.current || next === mode) return;
    setMode(next);
    setError(null);
    setProbeResult(null);
    setPassword("");
    setNewPassword("");
    setPasswordVisible(false);
  };

  const title = mode === "login" ? "登录破晓" : mode === "register" ? "邀请码注册" : "重置密码";
  const busyLabel =
    mode === "login" ? "正在登录" : mode === "register" ? "正在注册" : "正在重置密码";

  async function handleProbeConnection() {
    if (busy || probeBusy) return;
    setProbeResult(null);
    if (!onProbeConnection) {
      setProbeResult({ ok: false, text: "当前客户端未配置主站连接检测。" });
      return;
    }
    const token = openToken.current;
    setProbeBusy(true);
    try {
      const result = await onProbeConnection();
      if (token !== openToken.current) return;
      if (result.ok) {
        const latency = Number.isFinite(result.latencyMs)
          ? Math.max(0, Math.round(result.latencyMs))
          : 0;
        setProbeResult({ ok: true, text: `连接正常 · ${latency}ms` });
      } else {
        setProbeResult({ ok: false, text: formatConnectionProbeFailure(result) });
      }
    } catch (err) {
      if (token === openToken.current)
        setProbeResult({ ok: false, text: formatClientAuthError(err) });
    } finally {
      if (token === openToken.current) setProbeBusy(false);
    }
  }

  return (
    <WarmDialog
      open={open}
      onClose={requestClose}
      title={title}
      subtitle="同步共读、书友圈和展厅"
      widthClass="w-[min(460px,calc(100vw-24px))] rounded-[6px]! bg-[var(--bg-sheet)]!"
    >
      <div
        className={`mb-4 grid gap-1 ${onResetPassword ? "grid-cols-3" : "grid-cols-2"}`}
        role="group"
        aria-label="账号验证方式"
      >
        {(
          [
            ["login", "登录"],
            ["register", "注册"],
            ...(onResetPassword ? [["reset", "重置密码"]] : []),
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            disabled={busy}
            aria-pressed={mode === key}
            onClick={() => setAuthMode(key as AuthMode)}
            className={`ps-touch-btn ps-ui-label cursor-pointer rounded-[5px] border-0 border-b-2 bg-transparent px-1 py-1.5 text-[13px] ${
              mode === key
                ? "border-[var(--accent-vermilion)] text-[var(--ink-primary)]"
                : "border-transparent text-[var(--ink-secondary)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {coolingDown || error ? (
        <div className="ps-ui-label mb-3 rounded-[2px] border border-[color-mix(in_oklab,var(--accent-vermilion)_38%,transparent)] bg-[var(--surface-diff-del)] px-3 py-2 text-[12.5px] text-[var(--accent-vermilion-ink)]">
          {coolingDown ? (
            <>
              <span role="alert" className="sr-only">
                尝试次数过多，请稍后重试。
              </span>
              <span role="timer">{rateLimitMessage(retrySeconds)}</span>
            </>
          ) : (
            <span role="alert">{error}</span>
          )}
        </div>
      ) : null}

      <form
        className="flex flex-col gap-3"
        aria-busy={busy}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!open || submitting.current || remainingRetrySeconds() > 0) return;
          setError(null);
          const cleanUsername = identifier.trim();
          const activePwd = mode === "reset" ? newPassword : password;
          if (cleanUsername.length < 2) {
            setError("用户名至少需要 2 个字符");
            return;
          }
          if (activePwd.length < 8) {
            setError("密码至少需要 8 位字符");
            return;
          }
          if (mode === "register" && !/^[a-z0-9_-]+$/i.test(cleanUsername)) {
            setError("用户名仅支持英文字母、数字、下划线或连字符");
            return;
          }
          const token = openToken.current;
          submitting.current = true;
          setBusy(true);
          let failure: AuthFailure | undefined;
          try {
            if (mode === "login") {
              await onLogin({ identifier: cleanUsername, password });
            } else if (mode === "register") {
              await onRegister({
                inviteCode: inviteCode.trim(),
                username: cleanUsername.toLowerCase(),
                password,
                displayName: displayName.trim() || cleanUsername,
              });
            } else if (onResetPassword) {
              await onResetPassword({
                identifier: cleanUsername,
                code: resetCode.trim(),
                newPassword,
              });
            }
          } catch (err) {
            failure = normalizeAuthFailure(err);
          }
          if (token !== openToken.current) return;
          submitting.current = false;
          setBusy(false);
          if (failure) {
            if (failure.retryAfterSec) {
              retryUntilMs = Date.now() + failure.retryAfterSec * 1000;
              setRetrySeconds(failure.retryAfterSec);
            } else {
              setError(failure.message);
            }
            return;
          }
          retryUntilMs = 0;
          setRetrySeconds(0);
          setPassword("");
          setNewPassword("");
          requestClose();
        }}
      >
        {mode === "register" ? (
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>邀请码</span>
            <input
              type="text"
              required
              value={inviteCode}
              readOnly={busy}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="请输入破晓邀请码"
              className={fieldClass}
            />
          </label>
        ) : null}

        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>用户名</span>
          <input
            type="text"
            required
            autoComplete="username"
            value={identifier}
            readOnly={busy}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder={
              mode === "register" ? "设置用户名（英文、数字、_ 或 -）" : "请输入破晓账号用户名"
            }
            className={fieldClass}
          />
        </label>

        {mode === "register" ? (
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>显示昵称（选填）</span>
            <input
              type="text"
              value={displayName}
              readOnly={busy}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="默认与用户名一致，可随时修改"
              className={fieldClass}
            />
          </label>
        ) : null}

        {mode === "reset" ? (
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>重置口令</span>
            <input
              type="text"
              required
              value={resetCode}
              readOnly={busy}
              onChange={(e) => setResetCode(e.target.value)}
              placeholder="请输入管理员发放的重置口令"
              className={fieldClass}
            />
          </label>
        ) : null}

        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>{mode === "reset" ? "新密码" : "密码"}</span>
          <span className="relative block">
            <input
              type={passwordVisible ? "text" : "password"}
              required
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={mode === "reset" ? newPassword : password}
              readOnly={busy}
              onChange={(e) =>
                mode === "reset" ? setNewPassword(e.target.value) : setPassword(e.target.value)
              }
              placeholder={mode === "reset" ? "设置至少 8 位新密码" : "请输入密码（不少于 8 位）"}
              className={`${fieldClass} pr-12`}
            />
            <button
              type="button"
              aria-label={passwordVisible ? "隐藏密码" : "显示密码"}
              disabled={busy}
              onClick={() => setPasswordVisible((visible) => !visible)}
              className="ps-touch-btn absolute right-0 top-1/2 flex -translate-y-1/2 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent text-[var(--ink-muted)]"
            >
              <Icon name={passwordVisible ? "eye-off" : "eye"} size={18} />
            </button>
          </span>
        </label>

        {mode === "login" ? (
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <button
              type="button"
              disabled={busy || probeBusy}
              onClick={handleProbeConnection}
              className="ps-touch-btn inline-flex min-h-11 cursor-pointer items-center rounded-[5px] border-0 bg-transparent px-1 text-[12px] text-[var(--ink-secondary)] underline-offset-4 hover:text-[var(--ink-primary)] hover:underline disabled:cursor-wait disabled:opacity-60"
            >
              {probeBusy ? "正在检测…" : "检测主站连接"}
            </button>
            {probeResult ? (
              <span
                role={probeResult.ok ? "status" : "alert"}
                aria-live="polite"
                className={`ps-ui-label text-[12px] ${probeResult.ok ? "text-[var(--ink-secondary)]" : "text-[var(--accent-vermilion-ink)]"}`}
              >
                {probeResult.text}
              </span>
            ) : null}
          </div>
        ) : null}

        <button
          type="submit"
          data-tone="accent"
          disabled={busy || coolingDown}
          aria-live="off"
          className="ps-action-btn mt-2 min-h-[48px]! w-full rounded-[5px]!"
        >
          {busy
            ? busyLabel
            : coolingDown
              ? `${retrySeconds} 秒后可重试`
              : mode === "login"
                ? "登录破晓"
                : mode === "register"
                  ? "完成注册"
                  : "确认重置"}
        </button>
      </form>
    </WarmDialog>
  );
}

export type GlobalSearchDialogProps = CommandPaletteProps;

export function GlobalSearchDialog(props: GlobalSearchDialogProps) {
  return <CommandPalette {...props} />;
}

function biometricCancelled(reason: unknown) {
  const signals =
    reason && typeof reason === "object"
      ? [
          "name" in reason && reason.name,
          "code" in reason && reason.code,
          "message" in reason && reason.message,
        ]
      : [reason];
  return signals.some(
    (value) =>
      typeof value === "string" &&
      /^(?:AbortError|(?:user[ _-]?)?cancel(?:led|ed|error)?|(?:用户)?(?:已)?取消)$/i.test(
        value.trim(),
      ),
  );
}

export function PrivacyLockCurtain({
  locked,
  privacyMaskOnly,
  onVerifyPin,
  onUnlocked,
  biometricEnabled = false,
  onBiometricUnlock,
}: Readonly<{
  locked: boolean;
  privacyMaskOnly: boolean;
  onVerifyPin: (pin: string) => Promise<boolean>;
  onUnlocked: () => void;
  biometricEnabled?: boolean;
  onBiometricUnlock?: () => Promise<boolean>;
}>) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState(false);
  const attempt = useRef(0);
  const submitting = useRef(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricMessage, setBiometricMessage] = useState("");

  const curtain = useRef<HTMLDialogElement>(null);
  const visible = locked || privacyMaskOnly;
  useLayoutEffect(() => {
    if (!visible) return;
    const dialog = curtain.current!;
    dialog.showModal();
    return () => {
      ++attempt.current;
      submitting.current = false;
      dialog.close();
    };
  }, [visible]);
  if (!visible) return null;

  return (
    <dialog
      ref={curtain}
      aria-label="应用锁"
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => event.stopPropagation()}
      className="fixed inset-0 m-0 flex h-dvh max-h-none w-full max-w-none flex-col items-center justify-center-safe overflow-y-auto overscroll-contain border-0 bg-[var(--bg-page)] px-6 text-center text-[var(--ink-primary)]"
      style={{
        paddingTop: "calc(var(--ps-safe-top) + 24px)",
        paddingBottom: "calc(max(var(--ps-safe-bottom), var(--ps-ime-bottom)) + 24px)",
      }}
    >
      <BrandMark size={48} className="mb-3 shrink-0" />
      <h1 className="ps-display-title m-0 text-[22px]">应用锁</h1>
      {locked ? (
        <form
          className={`mt-6 flex w-full max-w-[280px] shrink-0 flex-col gap-3 ${error ? "motion-safe:animate-[ps-shake_320ms_ease-in-out]" : ""}`}
          onSubmit={async (e) => {
            e.preventDefault();
            if (submitting.current || !pin || document.visibilityState !== "visible") return;
            const id = ++attempt.current;
            submitting.current = true;
            setPinBusy(true);
            setBiometricMessage("");
            setError(false);
            try {
              const ok = await onVerifyPin(pin);
              if (id !== attempt.current || document.visibilityState !== "visible") return;
              if (ok) {
                setPin("");
                onUnlocked();
              } else setError(true);
            } catch {
              if (id === attempt.current) setError(true);
            } finally {
              if (id === attempt.current) {
                submitting.current = false;
                setPinBusy(false);
              }
            }
          }}
        >
          <label
            className="ps-ui-label text-left text-[12px] text-[var(--ink-secondary)]"
            htmlFor="privacy-pin"
          >
            输入应用锁 PIN
          </label>
          <input
            id="privacy-pin"
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={32}
            value={pin}
            disabled={pinBusy || biometricBusy}
            onChange={(e) => {
              setPin(e.target.value.replace(/\D/g, ""));
              setError(false);
              setBiometricMessage("");
            }}
            className="h-[50px] w-full rounded-[var(--ps-radius-control)] border border-[var(--border-control)] bg-[var(--bg-sheet)] px-3 text-center text-lg tracking-[.32em]"
            autoFocus
          />
          {error ? (
            <span
              className="ps-ui-label text-[12px] text-[var(--accent-vermilion-ink)]"
              role="alert"
            >
              PIN 不正确，请重试
            </span>
          ) : null}
          <button
            type="submit"
            disabled={pinBusy || biometricBusy || !pin}
            className="ps-action-btn min-h-[48px]! border-[var(--ink-primary)]!"
          >
            <Icon name="unlock" size={16} />
            {pinBusy ? "验证中…" : "解锁应用"}
          </button>
          {biometricEnabled && onBiometricUnlock ? (
            <button
              type="button"
              disabled={pinBusy || biometricBusy}
              onClick={async () => {
                if (submitting.current) return;
                const id = ++attempt.current;
                submitting.current = true;
                setBiometricBusy(true);
                setBiometricMessage("");
                const failure = "生物识别失败，请输入 PIN";
                try {
                  const ok = await onBiometricUnlock();
                  if (id !== attempt.current || document.visibilityState !== "visible") return;
                  if (ok) onUnlocked();
                  else setBiometricMessage(failure);
                } catch (reason) {
                  if (id === attempt.current)
                    setBiometricMessage(
                      biometricCancelled(reason) ? "已取消，请输入 PIN" : failure,
                    );
                } finally {
                  if (id === attempt.current) {
                    submitting.current = false;
                    setBiometricBusy(false);
                  }
                }
              }}
              className="ps-action-btn disabled:opacity-50"
            >
              <Icon name="smartphone" size={16} />
              {biometricBusy ? "验证中…" : "生物识别解锁"}
            </button>
          ) : null}
          <span
            role="status"
            className="ps-ui-label text-[13px] text-[var(--ink-secondary)] empty:hidden"
          >
            {biometricMessage}
          </span>
        </form>
      ) : (
        <p className="ps-ui-label mt-2 text-[13px] text-[var(--ink-muted)]">返回应用后恢复阅读</p>
      )}
    </dialog>
  );
}
