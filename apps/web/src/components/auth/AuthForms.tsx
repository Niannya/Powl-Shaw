"use client";

import { useExtraCopy, useSiteCopy } from "@/lib/ui/site-copy-context";
import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { normalizeSafeNextPath } from "@powlshaw/contracts";
import {
  ArictiaButton,
  FieldError,
  HairlineInput,
  Icon,
  StatusNotice,
} from "@/components/primitives";
import { clearClientAccountScope, syncClientAccountScope } from "@/lib/ui/auth-cookie";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

const USERNAME_RE = /^[a-z0-9_-]{2,32}$/;
function resolveRateLimitMessage(response: Response, payload: unknown): string {
  return formatRetryAfterMessage(parseRetryAfterSeconds(response, payload));
}

interface AuthCardShellProps {
  eyebrow: string;
  title: string;
  lead: string;
  children: React.ReactNode;
}

function AuthCardShell({ eyebrow, title, lead, children }: Readonly<AuthCardShellProps>) {
  return (
    <section
      aria-labelledby="auth-card-heading"
      className="mx-auto max-w-[460px] border border-[var(--border-hair)] border-t-2 border-t-[var(--accent-vermilion)] bg-[var(--bg-sheet)] px-6 py-8 sm:px-8"
    >
      <p className="m-0 font-[family-name:var(--font-ui)] text-[12px] font-medium tracking-[0.14em] text-[var(--ink-muted)]">
        {eyebrow}
      </p>
      <h1
        id="auth-card-heading"
        tabIndex={-1}
        className="mt-2 mb-0 font-[family-name:var(--font-display-serif)] text-[1.6rem] font-normal tracking-[0.02em] text-[var(--ink-primary)]"
      >
        {title}
      </h1>
      <p className="mt-2.5 mb-6 font-[family-name:var(--font-body-serif)] text-[0.95rem] leading-[1.75] text-[var(--ink-secondary)]">
        {lead}
      </p>
      {children}
    </section>
  );
}

interface PasswordFieldProps {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  error?: string | null | undefined;
  disabled?: boolean | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
}

function PasswordField({
  label,
  hint,
  value,
  onChange,
  autoComplete,
  error,
  disabled = false,
  minLength = 8,
  maxLength = 200,
}: Readonly<PasswordFieldProps>) {
  const p2Copy = useExtraCopy("p2");
  const [visible, setVisible] = useState(false);
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const describedBy = [hintId, error ? errorId : null].filter(Boolean).join(" ");

  return (
    <div className="flex flex-col">
      <label
        htmlFor={inputId}
        className="mb-1 font-[family-name:var(--font-ui)] text-[0.82rem] font-medium tracking-[0.02em] text-[var(--ink-primary)]"
      >
        {label}
      </label>
      <span
        id={hintId}
        className="mb-1.5 font-[family-name:var(--font-ui)] text-[12px] font-medium leading-[1.5] text-[var(--ink-muted)]"
      >
        {hint}
      </span>
      <div className="relative flex items-center">
        <input
          id={inputId}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          required
          minLength={minLength}
          maxLength={maxLength}
          autoComplete={autoComplete}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={error ? "true" : "false"}
          aria-describedby={describedBy}
          className={`ps-hairline-field min-h-[42px] w-full bg-transparent py-1.5 pr-12 pl-0 font-[family-name:var(--font-body-serif)] text-[0.98rem] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ${
            disabled
              ? "cursor-not-allowed border-0 border-b border-dashed border-[var(--border-control)] text-[var(--ink-muted)]"
              : error
                ? "border-0 border-b-2 border-[var(--accent-vermilion-ink)]"
                : "border-0 border-b border-[var(--border-control)] focus:border-b-2 focus:border-[var(--ink-primary)]"
          }`}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          disabled={disabled}
          aria-pressed={visible}
          aria-label={visible ? p2Copy.auth.hidePasswordAria : p2Copy.auth.showPasswordAria}
          className="absolute right-0 inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:text-[var(--ink-muted)]"
        >
          <Icon name={visible ? "eye-off" : "eye"} size={16} />
        </button>
      </div>
      <FieldError id={errorId} message={error} />
    </div>
  );
}

export interface LoginFormProps {
  nextPath?: string | null | undefined;
}

export function LoginForm({ nextPath }: Readonly<LoginFormProps>) {
  const catalog = useSiteCopy();
  const p2Copy = useExtraCopy("p2");

  const router = useRouter();
  const resolveTargetNext = (): string => {
    if (nextPath) return normalizeSafeNextPath(nextPath, "/home");
    if (typeof window !== "undefined") {
      const fromQuery = new URLSearchParams(window.location.search).get("next");
      return normalizeSafeNextPath(fromQuery, "/home");
    }
    return "/home";
  };

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    username?: string;
    password?: string;
  }>({});

  const authCopy = catalog.pages.auth;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setFormSuccess(null);

    const normalizedUsername = username.trim();
    const nextFieldErrors: { username?: string; password?: string } = {};
    if (normalizedUsername.length < 2 || normalizedUsername.length > 64) {
      nextFieldErrors.username = p2Copy.auth.usernameHint;
    }
    if (password.length < 8 || password.length > 200) {
      nextFieldErrors.password = p2Copy.auth.passwordHint;
    }
    if (nextFieldErrors.username || nextFieldErrors.password) {
      setFieldErrors(nextFieldErrors);
      setFormError(p2Copy.auth.errorInvalidInput);
      return;
    }
    setFieldErrors({});
    setSubmitting(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: normalizedUsername,
          password,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        accountScope?: string;
        error?: string;
        retryAfterSeconds?: number;
      } | null;

      if (response.ok && payload?.ok) {
        clearClientAccountScope();
        syncClientAccountScope(payload.accountScope);
        setFormSuccess(p2Copy.auth.loginSuccessNotice);
        window.dispatchEvent(new Event("ps-auth-change"));
        router.push(resolveTargetNext());
        router.refresh();
        return;
      }

      const code = payload?.error;
      if (response.status === 429 || code === "rate_limited") {
        setFormError(resolveRateLimitMessage(response, payload));
      } else if (code === "invalid_credentials") {
        setFormError(p2Copy.auth.errorInvalidCredentials);
      } else if (code === "account_suspended" || code === "account_inactive") {
        setFormError(p2Copy.auth.errorAccountSuspended);
      } else if (code === "account_deactivated") {
        setFormError(p2Copy.auth.errorAccountDeactivated);
      } else if (code === "invalid_input" || code === "invalid_json") {
        setFormError(p2Copy.auth.errorInvalidInput);
      } else {
        setFormError(p2Copy.auth.errorNetwork);
      }
    } catch {
      setFormError(p2Copy.auth.errorNetwork);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCardShell
      eyebrow={authCopy.loginEyebrow}
      title={authCopy.loginTitle}
      lead={authCopy.loginLead}
    >
      <form noValidate onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-5">
        {formError ? <StatusNotice variant="error">{formError}</StatusNotice> : null}
        {formSuccess ? <StatusNotice variant="success">{formSuccess}</StatusNotice> : null}

        <HairlineInput
          label={authCopy.usernameLabel}
          hint={p2Copy.auth.usernameHint + "，注册后作为公开主页地址，无法更改。"}
          name="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={fieldErrors.username ?? null}
          disabled={submitting}
          required
          minLength={2}
          maxLength={64}
          autoComplete="username"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />

        <PasswordField
          label={authCopy.passwordLabel}
          hint={p2Copy.auth.passwordHint}
          value={password}
          onChange={setPassword}
          error={fieldErrors.password ?? null}
          disabled={submitting}
          autoComplete="current-password"
        />

        <div className="pt-2">
          <ArictiaButton type="submit" disabled={submitting} className="w-full">
            {submitting ? catalog.chrome.status.loadingDelayed : authCopy.loginSubmit}
          </ArictiaButton>
        </div>

        <div className="flex flex-col gap-1 border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
          <Link
            href="/register"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
          >
            {authCopy.goRegisterLink}
          </Link>
          <Link
            href="/reset-password"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
          >
            {authCopy.goResetPasswordLink}
          </Link>
        </div>
      </form>
    </AuthCardShell>
  );
}

export function RegisterForm() {
  const catalog = useSiteCopy();
  const p2Copy = useExtraCopy("p2");

  const router = useRouter();
  const authCopy = catalog.pages.auth;

  const [inviteCode, setInviteCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [initialDisplayName, setInitialDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    inviteCode?: string;
    username?: string;
    password?: string;
    initialDisplayName?: string;
  }>({});

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setFormSuccess(null);

    const trimmedInvite = inviteCode.trim();
    const normalizedUsername = username.trim().toLowerCase();
    const trimmedDisplayName = initialDisplayName.trim();

    const nextErrors: typeof fieldErrors = {};
    if (trimmedInvite.length < 4 || trimmedInvite.length > 64) {
      nextErrors.inviteCode = p2Copy.auth.inviteCodeHint;
    }
    if (!USERNAME_RE.test(normalizedUsername)) {
      nextErrors.username = p2Copy.auth.usernameHint;
    }
    if (password.length < 8 || password.length > 200) {
      nextErrors.password = p2Copy.auth.passwordHint;
    }
    const displayNameLen = Array.from(trimmedDisplayName).length;
    if (
      displayNameLen < 1 ||
      displayNameLen > 24 ||
      /[\u0000-\u001f\u007f]/u.test(trimmedDisplayName)
    ) {
      nextErrors.initialDisplayName = p2Copy.auth.errorDisplayNameRange;
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError(p2Copy.auth.errorInvalidInput);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inviteCode: trimmedInvite,
          username: normalizedUsername,
          password,
          initialDisplayName: trimmedDisplayName,
          initialAuthorSlug: normalizedUsername.includes("_")
            ? typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `pen-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
            : normalizedUsername,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        accountScope?: string;
        error?: string;
        retryAfterSeconds?: number;
      } | null;

      if (response.ok && payload?.ok) {
        clearClientAccountScope();
        syncClientAccountScope(payload.accountScope);
        setFormSuccess(p2Copy.auth.registerSuccessNotice);
        window.dispatchEvent(new Event("ps-auth-change"));
        router.push("/desk");
        router.refresh();
        return;
      }

      const code = payload?.error;
      if (response.status === 429 || code === "rate_limited") {
        setFormError(resolveRateLimitMessage(response, payload));
      } else if (
        code === "invite_invalid" ||
        code === "invite_exhausted" ||
        code === "invite_expired"
      ) {
        setFieldErrors({ inviteCode: catalog.errors.inviteCodeInvalid });
        setFormError(catalog.errors.inviteCodeInvalid);
      } else if (code === "username_taken") {
        setFieldErrors({ username: p2Copy.auth.errorUsernameTaken });
        setFormError(p2Copy.auth.errorUsernameTaken);
      } else if (code === "author_slug_taken") {
        const msg = p2Copy.auth.errorAuthorSlugTakenAuto;
        setFieldErrors({ username: msg });
        setFormError(msg);
      } else if (code === "invalid_input" || code === "invalid_json") {
        setFormError(p2Copy.auth.errorInvalidInput);
      } else {
        setFormError(p2Copy.auth.errorNetwork);
      }
    } catch {
      setFormError(p2Copy.auth.errorNetwork);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCardShell
      eyebrow={authCopy.registerEyebrow}
      title={authCopy.registerTitle}
      lead={authCopy.registerLead}
    >
      <form noValidate onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-5">
        {formError ? <StatusNotice variant="error">{formError}</StatusNotice> : null}
        {formSuccess ? <StatusNotice variant="success">{formSuccess}</StatusNotice> : null}

        <HairlineInput
          label={authCopy.inviteCodeLabel}
          hint={p2Copy.auth.inviteCodeHint}
          name="inviteCode"
          value={inviteCode}
          onChange={(e) => setInviteCode(e.target.value)}
          error={fieldErrors.inviteCode ?? null}
          disabled={submitting}
          required
          minLength={4}
          maxLength={64}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />

        <HairlineInput
          label={authCopy.usernameLabel}
          hint={p2Copy.auth.usernameHint + "，注册后作为公开主页地址，无法更改。"}
          name="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={fieldErrors.username ?? null}
          disabled={submitting}
          required
          minLength={2}
          maxLength={32}
          autoComplete="username"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />

        <PasswordField
          label={authCopy.passwordLabel}
          hint={p2Copy.auth.passwordHint}
          value={password}
          onChange={setPassword}
          error={fieldErrors.password ?? null}
          disabled={submitting}
          autoComplete="new-password"
        />

        <HairlineInput
          label={authCopy.initialPenNameLabel}
          hint={p2Copy.auth.initialDisplayNameHint}
          name="initialDisplayName"
          value={initialDisplayName}
          onChange={(e) => setInitialDisplayName(e.target.value)}
          error={fieldErrors.initialDisplayName ?? null}
          disabled={submitting}
          required
          minLength={1}
          maxLength={24}
          autoComplete="nickname"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />

        <div className="pt-2">
          <ArictiaButton type="submit" disabled={submitting} className="w-full">
            {submitting ? catalog.chrome.status.loadingDelayed : authCopy.registerSubmit}
          </ArictiaButton>
        </div>

        <div className="border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
          <Link
            href="/login"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
          >
            {p2Copy.auth.backToLoginLink}
          </Link>
        </div>
      </form>
    </AuthCardShell>
  );
}

export function ResetPasswordForm() {
  const catalog = useSiteCopy();
  const p2Copy = useExtraCopy("p2");

  const authCopy = catalog.pages.auth;

  const [username, setUsername] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [resetCompleted, setResetCompleted] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    username?: string;
    resetToken?: string;
    newPassword?: string;
  }>({});

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setResetCompleted(false);

    const normalizedUsername = username.trim();
    const trimmedToken = resetToken.trim();

    const nextErrors: typeof fieldErrors = {};
    if (normalizedUsername.length < 2 || normalizedUsername.length > 64) {
      nextErrors.username = p2Copy.auth.usernameHint;
    }
    if (trimmedToken.length < 8 || trimmedToken.length > 64) {
      nextErrors.resetToken = p2Copy.auth.resetTokenHint;
    }
    if (newPassword.length < 8 || newPassword.length > 200) {
      nextErrors.newPassword = p2Copy.auth.passwordHint;
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError(p2Copy.auth.errorInvalidInput);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: normalizedUsername,
          resetToken: trimmedToken,
          newPassword,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        retryAfterSeconds?: number;
      } | null;

      if (response.ok && payload?.ok) {
        setResetCompleted(true);
        setResetToken("");
        setNewPassword("");
        window.dispatchEvent(new Event("ps-auth-change"));
        return;
      }

      const code = payload?.error;
      if (response.status === 429 || code === "rate_limited") {
        setFormError(resolveRateLimitMessage(response, payload));
      } else if (code === "reset_token_invalid" || code === "reset_token_expired") {
        setFieldErrors({ resetToken: catalog.errors.resetTokenExpired });
        setFormError(catalog.errors.resetTokenExpired);
      } else if (code === "account_suspended" || code === "account_inactive") {
        setFormError(p2Copy.auth.errorAccountSuspended);
      } else if (code === "account_deactivated") {
        setFormError(p2Copy.auth.errorAccountDeactivated);
      } else if (code === "invalid_input" || code === "invalid_json") {
        setFormError(p2Copy.auth.errorInvalidInput);
      } else {
        setFormError(p2Copy.auth.errorNetwork);
      }
    } catch {
      setFormError(p2Copy.auth.errorNetwork);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCardShell
      eyebrow={authCopy.resetEyebrow}
      title={authCopy.resetTitle}
      lead={authCopy.resetLead}
    >
      <form noValidate onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-5">
        {formError ? <StatusNotice variant="error">{formError}</StatusNotice> : null}
        {resetCompleted ? (
          <StatusNotice variant="success">
            <div className="flex flex-col gap-2">
              <span>{p2Copy.auth.resetSuccessNotice}</span>
              <Link
                href="/login"
                className="inline-flex min-h-[44px] items-center font-medium text-[var(--ink-primary)] underline underline-offset-[0.2em]"
              >
                {p2Copy.auth.backToLoginLink}
              </Link>
            </div>
          </StatusNotice>
        ) : null}

        <HairlineInput
          label={authCopy.usernameLabel}
          hint={p2Copy.auth.usernameHint + "，注册后作为公开主页地址，无法更改。"}
          name="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          error={fieldErrors.username ?? null}
          disabled={submitting}
          required
          minLength={2}
          maxLength={64}
          autoComplete="username"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />

        <HairlineInput
          label={authCopy.resetTokenLabel}
          hint={p2Copy.auth.resetTokenHint}
          name="resetToken"
          value={resetToken}
          onChange={(e) => setResetToken(e.target.value)}
          error={fieldErrors.resetToken ?? null}
          disabled={submitting}
          required
          minLength={8}
          maxLength={64}
          autoComplete="one-time-code"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className="font-[family-name:var(--font-mono)] text-[0.9rem]"
        />

        <PasswordField
          label={authCopy.newPasswordLabel}
          hint={p2Copy.auth.passwordHint}
          value={newPassword}
          onChange={setNewPassword}
          error={fieldErrors.newPassword ?? null}
          disabled={submitting}
          autoComplete="new-password"
        />

        <div className="pt-2">
          <ArictiaButton type="submit" disabled={submitting} className="w-full">
            {submitting ? catalog.chrome.status.loadingDelayed : authCopy.resetSubmit}
          </ArictiaButton>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hair)] pt-4 font-[family-name:var(--font-ui)] text-[12.5px] font-medium">
          <Link
            href="/login"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
          >
            {p2Copy.auth.backToLoginLink}
          </Link>
          <Link
            href="/home"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
          >
            {p2Copy.auth.backToHomeLink}
          </Link>
        </div>
      </form>
    </AuthCardShell>
  );
}
