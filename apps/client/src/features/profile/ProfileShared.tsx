import { useRef, useState, type ReactNode } from "react";
import {
  EditorialSectionHeader,
  Icon,
  WarmSwitch,
  type ClientIconName,
} from "@/components/primitives";

export function SectionHeading({
  eyebrow,
  title,
  action,
}: {
  eyebrow: string;
  title: string;
  action?: ReactNode;
}) {
  return (
    <EditorialSectionHeader
      className="profile-heading"
      eyebrow={eyebrow}
      title={title}
      action={action}
    />
  );
}

export function SettingsGroup({
  eyebrow,
  title,
  action,
  children,
}: {
  eyebrow: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="profile-section profile-settings-group">
      <SectionHeading eyebrow={eyebrow} title={title} action={action} />
      {children}
    </section>
  );
}

export function ProfileSwitch({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <WarmSwitch
      className="profile-switch"
      label={label}
      description={hint && <span className="profile-hint">{hint}</span>}
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
    />
  );
}

export function ProfileRow({
  title,
  hint,
  icon = "chevron-right",
  onClick,
  disabled = false,
  expanded,
}: {
  title: string;
  hint: ReactNode;
  icon?: ClientIconName;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      className="profile-row"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
    >
      <span className="min-w-0 flex-1">
        <span className="block">{title}</span>
        <span className="profile-hint mt-1 block truncate">{hint}</span>
      </span>
      <Icon name={icon} size={17} className="shrink-0 text-[var(--ink-secondary)]" />
    </button>
  );
}

export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (key: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="profile-choices" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button
          type="button"
          key={key}
          aria-pressed={key === value}
          disabled={disabled}
          onClick={() => onChange(key)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

type Feedback = { state: "pending" | "success" | "error" | "neutral"; message: string };

// Only show reader-facing copy supplied by external services.
export function readerCopy(text: string) {
  return !/BYOS|PKCE|Tauri|Rust\b|SQLite|FTS5|WebView|OAuth|密钥链|SQLCipher|\bReact\b|https?:\/\/|Bearer\s/i.test(
    text,
  );
}

export function ProgressLabel({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2" role="status">
      <span className="profile-spinner" aria-hidden="true" />
      {children}
    </span>
  );
}

// A shared lock also covers two taps before the next render.
export function useProfileAction() {
  const lock = useRef(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  async function run<T>(
    pending: string,
    success: string | ((result: T) => Feedback),
    failed: string,
    action: () => Promise<T>,
  ) {
    if (lock.current) return false;
    lock.current = true;
    setFeedback({ state: "pending", message: pending });
    try {
      const result = await action();
      const outcome: Feedback =
        typeof success === "function" ? success(result) : { state: "success", message: success };
      setFeedback(outcome);
      return outcome.state === "success";
    } catch {
      setFeedback({ state: "error", message: failed });
      return false;
    } finally {
      lock.current = false;
    }
  }
  return {
    run,
    busy: feedback?.state === "pending",
    clear: () => {
      if (!lock.current) setFeedback(null);
    },
    status: feedback?.message ? (
      <p
        role={feedback.state === "error" ? "alert" : "status"}
        className="profile-status"
        data-state={feedback.state}
      >
        {feedback.message}
      </p>
    ) : null,
  };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function formatTime(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.valueOf())
    ? iso
    : date.toLocaleString("zh-CN", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const exp = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** exp).toFixed(1)} ${["B", "KB", "MB", "GB"][exp]}`;
}
