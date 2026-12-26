import { useLayoutEffect, useRef, useState } from "react";
import { ArictiaButton, BrandMark, Fleuron, Icon, WarmDialog } from "@/components/primitives";
import { CommandPalette, type CommandPaletteProps } from "./CommandPalette";

const fieldClass =
  "min-h-[44px] w-full rounded-[10px] border border-[var(--border-control)] bg-[var(--bg-page)] px-3 py-2.5 text-[14px] text-[var(--ink-primary)] placeholder:text-[var(--ink-secondary)] placeholder:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ink-primary)]";
const labelClass = "ps-ui-label text-[12px] text-[var(--ink-secondary)] opacity-100";

type AuthMode = "login" | "register" | "reset";

export function formatClientAuthError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && "message" in err
          ? String((err as { message: unknown }).message)
          : "";
  const code = raw.trim();
  const map: Record<string, string> = {
    invalid_credentials: "用户名或密码不正确，请核对后重试",
    invalid_input: "输入格式不正确（用户名 2–64 位，密码不少于 8 位）",
    rate_limited: "尝试过于频繁，请稍等片刻后再试",
    account_inactive: "该账号暂不可用，请联系站务管理员",
    invite_invalid: "邀请码无效或已失效",
    invite_exhausted: "该邀请码已被使用",
    username_taken: "该用户名已被占用，请更换后再试",
    invalid_reset_token: "重置口令无效或已过期",
    reset_token_invalid: "重置口令无效或已过期",
    unauthorized: "登录状态已失效，请重新登录",
    session_revoked: "当前设备会话已被注销，请重新登录",
    session_expired: "登录已过期，请重新登录",
    unavailable: "破晓服务暂时不可用，请稍后再试",
    http_503: "破晓服务暂时不可用，请稍后再试",
    http_502: "破晓服务连接异常，请稍后再试",
    http_429: "请求过于频繁，请稍后再试",
    timeout: "连接超时，请检查网络后重试",
    network_error: "网络连接失败，请检查网络或代理设置后重试",
    vault_error: "本机安全存储写入失败，请检查系统锁屏或权限设置",
    request_failed: "服务请求失败，请稍后重试",
    auth_login_failed: "登录未能完成，请检查网络连接与用户名密码后重试",
    auth_register_failed: "注册未能完成，请核对邀请码与用户名格式后重试",
    auth_reset_password_failed: "密码重置失败，请核对用户名与重置口令",
  };
  if (code in map) return map[code]!;
  if (code.startsWith("rate_limited:")) {
    const sec = Number(code.slice("rate_limited:".length));
    if (Number.isFinite(sec) && sec > 0) {
      const mins = Math.max(1, Math.ceil(sec / 60));
      return `尝试过于频繁，请约 ${mins} 分钟后再试`;
    }
    return map.rate_limited!;
  }
  if (code.startsWith("http_")) return `服务器返回异常（${code.slice(5)}），请稍后再试`;
  if (code && /[\u4e00-\u9fff]/.test(code)) return code;
  return "操作未能完成，请检查网络后重试";
}

export function NativeAuthModal({
  open,
  onClose,
  onLogin,
  onRegister,
  onResetPassword,
}: Readonly<{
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
  const submitting = useRef(false);

  const setAuthMode = (next: AuthMode) => {
    if (submitting.current || next === mode) return;
    setMode(next);
    setError(null);
    setPassword("");
    setNewPassword("");
    setPasswordVisible(false);
  };

  const title = mode === "login" ? "登录破晓" : mode === "register" ? "邀请码注册" : "重置密码";
  const busyLabel =
    mode === "login" ? "正在登录" : mode === "register" ? "正在注册" : "正在重置密码";

  return (
    <WarmDialog
      open={open}
      onClose={() => {
        if (!submitting.current) onClose();
      }}
      title={title}
      subtitle="同步共读进度、书友圈与展厅动态"
    >
      <div
        className={`mb-4 grid gap-1 rounded-[10px] bg-[var(--bg-whisper)] p-1 ${
          onResetPassword ? "grid-cols-3" : "grid-cols-2"
        }`}
        role="tablist"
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
            role="tab"
            disabled={busy}
            aria-selected={mode === key}
            onClick={() => setAuthMode(key as AuthMode)}
            className={`ps-touch-btn ps-ui-label rounded-[8px] border-0 px-1 py-1.5 text-[13px] cursor-pointer ${
              mode === key
                ? "bg-[var(--bg-sheet)] text-[var(--ink-primary)] shadow-xs"
                : "bg-transparent text-[var(--ink-muted)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <div
          className="ps-ui-label mb-3 rounded-[10px] border border-[color-mix(in_oklab,var(--accent-vermilion)_38%,transparent)] bg-[var(--surface-diff-del)] px-3 py-2 text-[12.5px] text-[var(--accent-vermilion-ink)]"
          role="alert"
        >
          {error}
        </div>
      ) : null}

      <form
        className="flex flex-col gap-3"
        aria-busy={busy}
        onSubmit={async (e) => {
          e.preventDefault();
          if (submitting.current) return;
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
          submitting.current = true;
          setBusy(true);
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
            setPassword("");
            setNewPassword("");
            onClose();
          } catch (err) {
            setError(formatClientAuthError(err));
          } finally {
            submitting.current = false;
            setBusy(false);
          }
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
              className="ps-touch-btn absolute right-0 top-1/2 flex -translate-y-1/2 items-center justify-center border-0 bg-transparent text-[var(--ink-muted)] cursor-pointer"
            >
              <Icon name={passwordVisible ? "eye-off" : "eye"} size={18} />
            </button>
          </span>
        </label>

        <ArictiaButton type="submit" disabled={busy} className="mt-2 w-full">
          {busy
            ? busyLabel
            : mode === "login"
              ? "登录破晓"
              : mode === "register"
                ? "完成注册"
                : "确认重置"}
        </ArictiaButton>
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
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricMessage, setBiometricMessage] = useState("");

  const curtain = useRef<HTMLDialogElement>(null);
  const visible = locked || privacyMaskOnly;
  useLayoutEffect(() => {
    if (!visible) return;
    const dialog = curtain.current!;
    dialog.showModal();
    return () => dialog.close();
  }, [visible]);
  if (!visible) return null;

  return (
    <dialog
      ref={curtain}
      aria-label="应用锁"
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => event.stopPropagation()}
      className="fixed inset-0 m-0 flex h-dvh max-h-none w-full max-w-none flex-col items-center justify-center border-0 bg-[var(--bg-page)] px-6 text-center text-[var(--ink-primary)]"
    >
      <BrandMark size={48} className="mb-3" />
      <Fleuron variant="eclipse-phases" className="mb-1" />
      <h1 className="ps-display-title m-0 text-[22px]">应用锁</h1>
      {locked ? (
        <form
          className={`mt-6 flex w-full max-w-[280px] flex-col gap-3 ${error ? "motion-safe:animate-[ps-shake_320ms_ease-in-out]" : ""}`}
          onSubmit={async (e) => {
            e.preventDefault();
            setBiometricMessage("");
            const ok = await onVerifyPin(pin).catch(() => false);
            if (ok) {
              setPin("");
              setError(false);
              onUnlocked();
            } else {
              setError(true);
              window.setTimeout(() => setError(false), 700);
            }
          }}
        >
          <label
            className="ps-ui-label text-left text-[12px] text-[var(--ink-secondary)]"
            htmlFor="privacy-pin"
          >
            输入应用锁 PIN
          </label>
          <div className="relative">
            <div
              className="pointer-events-none flex h-[50px] items-center justify-center gap-3 rounded-[12px] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)]"
              aria-hidden="true"
            >
              {Array.from({ length: 6 }, (_, index) => (
                <span
                  key={index}
                  className={`h-2.5 w-2.5 rounded-full border border-[var(--ink-muted)] ${
                    index < pin.length ? "bg-[var(--ink-primary)]" : "bg-transparent"
                  }`}
                />
              ))}
            </div>
            <input
              id="privacy-pin"
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => {
                setPin(e.target.value.replace(/\D/g, ""));
                setError(false);
                setBiometricMessage("");
              }}
              aria-label="输入应用锁 PIN"
              className="absolute inset-0 h-full w-full cursor-text opacity-0"
              autoFocus
            />
          </div>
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
            className="ps-touch-btn ps-ui-label inline-flex items-center justify-center gap-1.5 rounded-[12px] border border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[14px] text-[var(--bg-sheet)] cursor-pointer"
          >
            <Icon name="unlock" size={16} />
            解锁应用
          </button>
          {biometricEnabled && onBiometricUnlock ? (
            <button
              type="button"
              disabled={biometricBusy}
              onClick={async () => {
                setBiometricBusy(true);
                setBiometricMessage("");
                const failure = "生物识别未通过，请重试或输入 PIN 解锁。";
                try {
                  if (await onBiometricUnlock()) onUnlocked();
                  else setBiometricMessage(failure);
                } catch (reason) {
                  setBiometricMessage(
                    biometricCancelled(reason)
                      ? "已取消生物识别，可重试或输入 PIN 解锁。"
                      : failure,
                  );
                } finally {
                  setBiometricBusy(false);
                }
              }}
              className="ps-touch-btn ps-ui-label inline-flex items-center justify-center gap-1.5 rounded-[12px] border border-[var(--ps-border-card-strong)] bg-transparent text-[var(--ink-secondary)] cursor-pointer disabled:opacity-50"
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
        <p className="ps-ui-label mt-2 text-[13px] text-[var(--ink-muted)]">
          返回应用后自动恢复阅读画面
        </p>
      )}
    </dialog>
  );
}
