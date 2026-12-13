"use client";

import { useSiteCopy } from "@/lib/ui/site-copy-context";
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
import { P2_UI_COPY } from "@/config/site-copy";
import { formatRetryAfterMessage, parseRetryAfterSeconds } from "@/lib/ui/rate-limit-notice";

const USERNAME_RE = /^[a-z0-9_-]{2,32}$/;
const AUTHOR_SLUG_RE = /^[a-z0-9-]{2,48}$/;

function toSuggestedAuthorSlug(username: string): string {
  return username
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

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
  maxLength = 256,
}: Readonly<PasswordFieldProps>) {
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
          aria-label={visible ? P2_UI_COPY.auth.hidePasswordAria : P2_UI_COPY.auth.showPasswordAria}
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
      nextFieldErrors.username = P2_UI_COPY.auth.usernameHint;
    }
    if (password.length < 8 || password.length > 256) {
      nextFieldErrors.password = P2_UI_COPY.auth.passwordHint;
    }
    if (nextFieldErrors.username || nextFieldErrors.password) {
      setFieldErrors(nextFieldErrors);
      setFormError(P2_UI_COPY.auth.errorInvalidInput);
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
        error?: string;
        retryAfterSeconds?: number;
      } | null;

      if (response.ok && payload?.ok) {
        setFormSuccess(P2_UI_COPY.auth.loginSuccessNotice);
        window.dispatchEvent(new Event("ps-auth-change"));
        router.push(resolveTargetNext());
        router.refresh();
        return;
      }

      const code = payload?.error;
      if (response.status === 429 || code === "rate_limited") {
        setFormError(resolveRateLimitMessage(response, payload));
      } else if (code === "invalid_credentials") {
        setFormError(P2_UI_COPY.auth.errorInvalidCredentials);
      } else if (code === "account_suspended" || code === "account_inactive") {
        setFormError(P2_UI_COPY.auth.errorAccountSuspended);
      } else if (code === "account_deactivated") {
        setFormError(P2_UI_COPY.auth.errorAccountDeactivated);
      } else if (code === "invalid_input" || code === "invalid_json") {
        setFormError(P2_UI_COPY.auth.errorInvalidInput);
      } else {
        setFormError(P2_UI_COPY.auth.errorNetwork);
      }
    } catch {
      setFormError(P2_UI_COPY.auth.errorNetwork);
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
          hint={P2_UI_COPY.auth.usernameHint}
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
          hint={P2_UI_COPY.auth.passwordHint}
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

  const router = useRouter();
  const authCopy = catalog.pages.auth;

  const [inviteCode, setInviteCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [initialDisplayName, setInitialDisplayName] = useState("");
  const [initialAuthorSlug, setInitialAuthorSlug] = useState("");
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    inviteCode?: string;
    username?: string;
    password?: string;
    initialDisplayName?: string;
    initialAuthorSlug?: string;
  }>({});

  const handleUsernameChange = (nextValue: string) => {
    setUsername(nextValue);
    if (!slugManuallyEdited) {
      setInitialAuthorSlug(toSuggestedAuthorSlug(nextValue));
    }
  };

  const handleAuthorSlugChange = (nextValue: string) => {
    setSlugManuallyEdited(true);
    setInitialAuthorSlug(nextValue);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setFormSuccess(null);

    const trimmedInvite = inviteCode.trim();
    const normalizedUsername = username.trim().toLowerCase();
    const trimmedDisplayName = initialDisplayName.trim();
    const normalizedSlug = initialAuthorSlug.trim().toLowerCase();

    const nextErrors: typeof fieldErrors = {};
    if (trimmedInvite.length < 4 || trimmedInvite.length > 64) {
      nextErrors.inviteCode = P2_UI_COPY.auth.inviteCodeHint;
    }
    if (!USERNAME_RE.test(normalizedUsername)) {
      nextErrors.username = P2_UI_COPY.auth.usernameHint;
    }
    if (password.length < 8 || password.length > 256) {
      nextErrors.password = P2_UI_COPY.auth.passwordHint;
    }
    if (trimmedDisplayName.length < 1 || trimmedDisplayName.length > 48) {
      nextErrors.initialDisplayName = P2_UI_COPY.auth.errorInvalidInput;
    }
    if (!AUTHOR_SLUG_RE.test(normalizedSlug)) {
      nextErrors.initialAuthorSlug = P2_UI_COPY.auth.authorSlugHint;
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError(P2_UI_COPY.auth.errorInvalidInput);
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
          initialAuthorSlug: normalizedSlug,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        retryAfterSeconds?: number;
      } | null;

      if (response.ok && payload?.ok) {
        setFormSuccess(P2_UI_COPY.auth.registerSuccessNotice);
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
        setFieldErrors({ username: P2_UI_COPY.auth.errorUsernameTaken });
        setFormError(P2_UI_COPY.auth.errorUsernameTaken);
      } else if (code === "author_slug_taken") {
        setFieldErrors({ initialAuthorSlug: P2_UI_COPY.auth.errorAuthorSlugTaken });
        setFormError(P2_UI_COPY.auth.errorAuthorSlugTaken);
      } else if (code === "invalid_input" || code === "invalid_json") {
        setFormError(P2_UI_COPY.auth.errorInvalidInput);
      } else {
        setFormError(P2_UI_COPY.auth.errorNetwork);
      }
    } catch {
      setFormError(P2_UI_COPY.auth.errorNetwork);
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
          hint={P2_UI_COPY.auth.inviteCodeHint}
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
          hint={P2_UI_COPY.auth.usernameHint}
          name="username"
          value={username}
          onChange={(e) => handleUsernameChange(e.target.value)}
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
          hint={P2_UI_COPY.auth.passwordHint}
          value={password}
          onChange={setPassword}
          error={fieldErrors.password ?? null}
          disabled={submitting}
          autoComplete="new-password"
        />

        <HairlineInput
          label={authCopy.initialPenNameLabel}
          name="initialDisplayName"
          value={initialDisplayName}
          onChange={(e) => setInitialDisplayName(e.target.value)}
          error={fieldErrors.initialDisplayName ?? null}
          disabled={submitting}
          required
          minLength={1}
          maxLength={48}
          autoComplete="nickname"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />

        <HairlineInput
          label={P2_UI_COPY.auth.authorSlugLabel}
          hint={P2_UI_COPY.auth.authorSlugHint}
          name="initialAuthorSlug"
          value={initialAuthorSlug}
          onChange={(e) => handleAuthorSlugChange(e.target.value)}
          error={fieldErrors.initialAuthorSlug ?? null}
          disabled={submitting}
          required
          minLength={2}
          maxLength={48}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className="font-[family-name:var(--font-mono)] text-[0.9rem]"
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
            {P2_UI_COPY.auth.backToLoginLink}
          </Link>
        </div>
      </form>
    </AuthCardShell>
  );
}

export function ResetPasswordForm() {
  const catalog = useSiteCopy();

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
      nextErrors.username = P2_UI_COPY.auth.usernameHint;
    }
    if (trimmedToken.length < 8 || trimmedToken.length > 64) {
      nextErrors.resetToken = P2_UI_COPY.auth.resetTokenHint;
    }
    if (newPassword.length < 8 || newPassword.length > 256) {
      nextErrors.newPassword = P2_UI_COPY.auth.passwordHint;
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError(P2_UI_COPY.auth.errorInvalidInput);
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
        setFormError(P2_UI_COPY.auth.errorAccountSuspended);
      } else if (code === "account_deactivated") {
        setFormError(P2_UI_COPY.auth.errorAccountDeactivated);
      } else if (code === "invalid_input" || code === "invalid_json") {
        setFormError(P2_UI_COPY.auth.errorInvalidInput);
      } else {
        setFormError(P2_UI_COPY.auth.errorNetwork);
      }
    } catch {
      setFormError(P2_UI_COPY.auth.errorNetwork);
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
              <span>{P2_UI_COPY.auth.resetSuccessNotice}</span>
              <Link
                href="/login"
                className="inline-flex min-h-[44px] items-center font-medium text-[var(--ink-primary)] underline underline-offset-[0.2em]"
              >
                {P2_UI_COPY.auth.backToLoginLink}
              </Link>
            </div>
          </StatusNotice>
        ) : null}

        <HairlineInput
          label={authCopy.usernameLabel}
          hint={P2_UI_COPY.auth.usernameHint}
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
          hint={P2_UI_COPY.auth.resetTokenHint}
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
          hint={P2_UI_COPY.auth.passwordHint}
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
            {P2_UI_COPY.auth.backToLoginLink}
          </Link>
          <Link
            href="/home"
            className="inline-flex min-h-[44px] items-center text-[var(--ink-secondary)] no-underline underline-offset-[0.2em] hover:text-[var(--ink-primary)] hover:underline"
          >
            {P2_UI_COPY.auth.backToHomeLink}
          </Link>
        </div>
      </form>
    </AuthCardShell>
  );
}
