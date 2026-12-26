import {
  isValidElement,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bell,
  BookDashed,
  BookMarked,
  BookOpen,
  Bookmark,
  Calendar,
  Check,
  CheckCircle,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudOff,
  Compass,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Flame,
  FolderOpen,
  FolderPlus,
  Globe,
  Grid,
  Hash,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Info,
  CircleHelp,
  History,
  Inbox,
  Keyboard,
  KeyRound,
  Layers,
  LayoutGrid,
  Library,
  Link2,
  List,
  Lock,
  LogIn,
  LogOut,
  Mail,
  Maximize2,
  MessageCircle,
  MessageSquare,
  Minus,
  Moon,
  MoreHorizontal,
  MoreVertical,
  PanelLeftClose,
  PanelLeftOpen,
  Palette,
  PenLine,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Send,
  ScrollText,
  Settings,
  Share2,
  Shield,
  SlidersHorizontal,
  Smartphone,
  SortAsc,
  Sparkles,
  Square,
  Sun,
  Tag,
  Trash2,
  Type,
  Unlock,
  Upload,
  User,
  Users,
  Volume2,
  Wand2,
  WifiOff,
  X,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";

const ICON_REGISTRY = {
  "alert-circle": AlertCircle,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  bell: Bell,
  "book-marked": BookMarked,
  "book-dashed": BookDashed,
  "book-open": BookOpen,
  bookmark: Bookmark,
  calendar: Calendar,
  check: Check,
  "check-circle": CheckCircle,
  "check-square": CheckSquare,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  cloud: Cloud,
  "cloud-off": CloudOff,
  compass: Compass,
  copy: Copy,
  download: Download,
  edit: Edit3,
  eye: Eye,
  "eye-off": EyeOff,
  "file-text": FileText,
  "file-up": FileUp,
  flame: Flame,
  "folder-open": FolderOpen,
  "folder-plus": FolderPlus,
  globe: Globe,
  grid: Grid,
  hash: Hash,
  "hard-drive": HardDrive,
  heart: Heart,
  image: ImageIcon,
  info: Info,
  "help-circle": CircleHelp,
  history: History,
  inbox: Inbox,
  keyboard: Keyboard,
  "key-round": KeyRound,
  layers: Layers,
  "layout-grid": LayoutGrid,
  library: Library,
  link: Link2,
  list: List,
  lock: Lock,
  "log-in": LogIn,
  "log-out": LogOut,
  mail: Mail,
  maximize: Maximize2,
  "message-circle": MessageCircle,
  "message-square": MessageSquare,
  minus: Minus,
  moon: Moon,
  "more-horizontal": MoreHorizontal,
  "more-vertical": MoreVertical,
  "panel-left-close": PanelLeftClose,
  "panel-left-open": PanelLeftOpen,
  palette: Palette,
  "pen-line": PenLine,
  plus: Plus,
  quote: Quote,
  refresh: RefreshCw,
  "rotate-ccw": RotateCcw,
  "rotate-cw": RotateCw,
  "scroll-text": ScrollText,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shield: Shield,
  sliders: SlidersHorizontal,
  smartphone: Smartphone,
  "sort-asc": SortAsc,
  sparkles: Sparkles,
  square: Square,
  sun: Sun,
  tag: Tag,
  trash: Trash2,
  type: Type,
  unlock: Unlock,
  upload: Upload,
  user: User,
  users: Users,
  "volume-2": Volume2,
  "wand-2": Wand2,
  "wifi-off": WifiOff,
  x: X,
  "zoom-in": ZoomIn,
  "zoom-out": ZoomOut,
} as const satisfies Record<string, LucideIcon>;

export type ClientIconName = keyof typeof ICON_REGISTRY;

export function Icon({
  name,
  size = 18,
  filled = false,
  className = "",
}: Readonly<{
  name: ClientIconName;
  size?: number;
  filled?: boolean;
  className?: string;
}>) {
  const Comp = ICON_REGISTRY[name];
  return (
    <Comp
      size={size}
      aria-hidden="true"
      fill={filled ? "currentColor" : "none"}
      className={`ps-icon-stroke shrink-0 ${className}`}
    />
  );
}

/** PowlShaw signature Moon-Window Bird BrandMark (grounded in public/brand-mark.svg) */
export function BrandMark({
  size = 28,
  className = "",
}: Readonly<{
  size?: number;
  className?: string;
}>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <circle cx="50" cy="50" r="41" stroke="var(--accent-vermilion)" strokeWidth="4.2" />
      <circle
        cx="50"
        cy="50"
        r="34"
        stroke="var(--ink-primary)"
        strokeWidth="1.2"
        strokeOpacity="0.24"
      />
      <path
        d="M27 59 C36 45, 51 39, 73 35 C63 45, 57 52, 54 63 C48 56, 39 55, 27 59 Z"
        fill="var(--ink-primary)"
      />
      <path
        d="M47 45 C52 34, 60 28, 69 27 C64 33, 60 39, 57 46"
        stroke="var(--ink-primary)"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** D80 Privileged Moon-Window Double-Ring Circular Avatar */
export function MoonWindowAvatar({
  src,
  name = "",
  guest,
  size = 44,
  className = "",
}: Readonly<{
  src?: string | null | undefined;
  name?: string;
  /** Explicit session state takes precedence over legacy placeholder names. */
  guest?: boolean;
  size?: number;
  className?: string;
}>) {
  const displayName = name.trim();
  const isGuest = guest ?? /^(?:破|破晓|未登录|游客|访客|guest)$/i.test(displayName);
  const initial = isGuest ? undefined : Array.from(displayName)[0]?.toUpperCase();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full p-[2px] ${className}`}
      style={{
        width: size,
        height: size,
        border: "1px solid color-mix(in oklab, var(--accent-vermilion) 58%, var(--border-hair))",
        backgroundColor: "var(--bg-sheet)",
      }}
    >
      <span
        className="flex h-full w-full items-center justify-center overflow-hidden rounded-full"
        style={{
          border: "1px solid var(--ps-border-card)",
          backgroundColor: "var(--bg-whisper)",
        }}
      >
        {src?.trim() && src !== failedSrc ? (
          <img
            key={src}
            src={src}
            onError={() => setFailedSrc(src)}
            alt={name}
            className="h-full w-full object-cover"
            loading="lazy"
          />
        ) : initial ? (
          <span
            className="ps-display-title select-none text-[var(--ink-primary)]"
            style={{ fontSize: Math.max(12, Math.round(size * 0.38)) }}
          >
            {initial}
          </span>
        ) : (
          <Icon
            name="user"
            size={Math.round(size * 0.48)}
            className="text-[var(--ink-secondary)]"
          />
        )}
      </span>
    </span>
  );
}

/** Signature PowlShaw Cross-Crop Hairline CTA (max 1 per screen) */
export function ArictiaButton({
  children,
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} className={`ps-arictia-btn ${className}`} {...rest}>
      {children}
    </button>
  );
}

const ACTION_BUTTON_CLASS_NAME =
  "ps-action-btn ps-pressable inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-2 rounded-[var(--ps-radius-control)] border border-[var(--border-control)] bg-[var(--bg-sheet)] font-[family-name:var(--font-ui)] text-[var(--ink-primary)] hover:bg-[var(--bg-whisper)] active:bg-[var(--bg-whisper)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-60";

/** Everyday actions and empty states share the same quiet outline. */
export function ActionButton({
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...rest} type={type} className={`${ACTION_BUTTON_CLASS_NAME} ${className}`} />;
}

export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: Readonly<{
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  /** @deprecated Both variants now use the same underline. */
  variant?: "default" | "flat";
}>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const index = options.findIndex((option) => option.value === value);
  if (!options.length) return null;
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      className="relative grid min-h-[44px] min-w-0 auto-cols-fr grid-flow-col"
    >
      {index >= 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-0 flex justify-center motion-safe:transition-transform motion-safe:duration-[180ms] motion-safe:ease-[var(--ease-editorial)]"
          style={{ width: `${100 / options.length}%`, transform: `translateX(${index * 100}%)` }}
        >
          <span className="h-[2px] w-3/5 max-w-12 bg-[var(--accent-vermilion)]" />
        </span>
      )}
      {options.map((option, i) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={i === index}
          tabIndex={i === Math.max(index, 0) ? 0 : -1}
          ref={(button) => {
            buttons.current[i] = button;
          }}
          className="ps-focus-inset min-h-[44px] min-w-[44px] cursor-pointer truncate border-0 bg-transparent px-1 font-[family-name:var(--font-ui)] text-[13px] font-medium leading-tight text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] aria-checked:text-[var(--ink-primary)]"
          onClick={() => {
            if (i !== index) onChange(option.value);
          }}
          onKeyDown={(event) => {
            const count = options.length;
            let next: number;
            switch (event.key) {
              case "ArrowLeft":
              case "ArrowUp":
                next = (i + count - 1) % count;
                break;
              case "ArrowRight":
              case "ArrowDown":
                next = (i + 1) % count;
                break;
              case "Home":
                next = 0;
                break;
              case "End":
                next = count - 1;
                break;
              default:
                return;
            }
            event.preventDefault();
            buttons.current[next]?.focus({ preventScroll: true });
            if (next !== index) onChange(options[next]!.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export { SegmentedTabs as SlidingSegmentedControl };

export function TopProgressThread({ active }: { active: boolean }) {
  return (
    <div className="pointer-events-none sticky top-0 z-10 h-0">
      {active && <div className="ps-progress-thread" role="progressbar" aria-label="正在更新" />}
    </div>
  );
}

export function AsyncActionButton({
  action,
  children,
  pendingLabel = "处理中…",
  doneLabel,
  errorLabel = "操作失败，重试",
  completed = false,
  completedContent,
  className = "",
  disabled,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "type"> & {
  action: () => Promise<void>;
  pendingLabel?: string;
  doneLabel: string;
  errorLabel?: string;
  completed?: boolean;
  completedContent?: ReactNode;
}) {
  const [state, setState] = useState<"idle" | "pending" | "done" | "error">("idle");
  useEffect(() => {
    if (state !== "done") return;
    const timeout = window.setTimeout(() => setState("idle"), 900);
    return () => window.clearTimeout(timeout);
  }, [state]);

  const pending = state === "pending";
  const done = state === "done";
  // Let a parent commit fresh data immediately without interrupting the acknowledgement.
  if (completed && !pending && !done) return <>{completedContent}</>;

  async function run() {
    setState("pending");
    try {
      await action();
      setState("done");
    } catch {
      setState("error");
    }
  }

  return (
    <ActionButton
      {...rest}
      type="button"
      className={`gap-1 ${className}`}
      aria-busy={pending}
      aria-live="polite"
      disabled={disabled || pending || done}
      onClick={run}
    >
      {pending ? (
        pendingLabel
      ) : done ? (
        <>
          <Icon name="check" size={16} />
          {doneLabel}
        </>
      ) : state === "error" ? (
        <span className="text-[var(--accent-vermilion-ink)]">{errorLabel}</span>
      ) : (
        children
      )}
    </ActionButton>
  );
}

export function WarmSwitch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  className = "",
}: Readonly<{
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}>) {
  const labelId = useId();
  const descriptionId = useId();
  return (
    <div className={`flex min-h-[44px] items-center justify-between gap-4 ${className}`}>
      {label || description ? (
        <div className="min-w-0">
          {label ? (
            <div id={labelId} className="ps-ui-label text-[13px] text-[var(--ink-primary)]">
              {label}
            </div>
          ) : null}
          {description ? (
            <div
              id={descriptionId}
              className="ps-ui-label mt-0.5 text-[12px] text-[var(--ink-secondary)]"
            >
              {description}
            </div>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={label ? labelId : undefined}
        aria-label={label ? undefined : "切换"}
        aria-describedby={description ? descriptionId : undefined}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className="inline-flex min-h-[44px] w-[48px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--ps-radius-switch)] border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {/* Keep the track independent of the profile row's legacy button and span styles. */}
        <span
          aria-hidden="true"
          className="pointer-events-none flex h-[26px] w-[44px] shrink-0 items-center rounded-[var(--ps-radius-switch)] p-[2px] motion-safe:transition-colors motion-safe:duration-[180ms]"
          style={{
            border: checked
              ? "1px solid var(--accent-vermilion)"
              : "1px solid var(--border-control)",
            backgroundColor: checked ? "var(--accent-vermilion)" : "var(--bg-whisper)",
          }}
        >
          <span
            className={`size-[20px] shrink-0 rounded-full motion-safe:transition-transform motion-safe:duration-[180ms] motion-safe:ease-[var(--ease-editorial)] ${
              checked
                ? "translate-x-[18px] bg-[var(--bg-sheet)]"
                : "translate-x-0 bg-[var(--border-control)]"
            }`}
          />
        </span>
      </button>
    </div>
  );
}

export function EditorialSectionHeader({
  eyebrow,
  title,
  action,
  className = "",
}: Readonly<{
  eyebrow: string;
  title: string;
  action?: ReactNode;
  className?: string;
}>) {
  return (
    <header className={`flex min-w-0 items-end justify-between gap-4 ${className}`}>
      <div className="min-w-0">
        <p className="ps-latin-eyebrow m-0 text-[var(--accent-vermilion-ink)]">{eyebrow}</p>
        <h2 className="ps-display-title m-0 mt-1 text-[clamp(1.35rem,3vw,1.9rem)] leading-tight text-[var(--ink-primary)]">
          {title}
        </h2>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

export type FleuronVariant = "cjk-rings" | "eclipse-phases";

export function Fleuron({
  variant = "cjk-rings",
  className = "",
}: Readonly<{
  variant?: FleuronVariant;
  className?: string;
}>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 120 28"
      className={`h-7 w-[120px] text-[var(--accent-vermilion-ink)] ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.15"
    >
      {variant === "cjk-rings" ? (
        <>
          <circle cx="52" cy="14" r="7" />
          <circle cx="60" cy="14" r="7" />
          <circle cx="68" cy="14" r="7" />
          <path d="M18 14h24M78 14h24" strokeLinecap="round" opacity=".55" />
          <path d="M13 14h2M105 14h2" strokeLinecap="round" opacity=".55" />
        </>
      ) : (
        <>
          <circle cx="43" cy="14" r="7" opacity=".36" />
          <path
            d="M43 7a7 7 0 0 1 0 14a5 5 0 0 0 0-14Z"
            fill="currentColor"
            stroke="none"
            opacity=".62"
          />
          <circle cx="60" cy="14" r="7" opacity=".68" />
          <circle cx="77" cy="14" r="7" />
          <path d="M15 14h17M88 14h17" strokeLinecap="round" opacity=".55" />
        </>
      )}
    </svg>
  );
}

/** Subtle dashed seal stamp. */
export function Stamp({
  children,
  tone = "vermilion",
  className = "",
}: Readonly<{
  children: ReactNode;
  tone?: "vermilion" | "celadon" | "indigo" | "neutral";
  className?: string;
}>) {
  const styleMap = {
    vermilion: {
      color: "var(--accent-vermilion-ink)",
      borderColor: "color-mix(in oklab, var(--accent-vermilion) 45%, transparent)",
      backgroundColor: "color-mix(in oklab, var(--accent-vermilion) 7%, transparent)",
    },
    celadon: {
      color: "var(--zone-salon-ink)",
      borderColor: "color-mix(in oklab, var(--zone-salon-accent) 45%, transparent)",
      backgroundColor: "color-mix(in oklab, var(--zone-salon-accent) 8%, transparent)",
    },
    indigo: {
      color: "var(--accent-indigo-ink)",
      borderColor: "color-mix(in oklab, var(--accent-indigo) 45%, transparent)",
      backgroundColor: "color-mix(in oklab, var(--accent-indigo) 8%, transparent)",
    },
    neutral: {
      color: "var(--ink-secondary)",
      borderColor: "var(--ps-border-card-strong)",
      backgroundColor: "var(--bg-whisper)",
    },
  }[tone];

  return (
    <span
      className={`ps-ui-label inline-flex items-center gap-1 rounded-[2px] border border-dashed px-1.5 py-0.5 text-[12px] leading-tight ${className}`}
      style={styleMap}
    >
      {children}
    </span>
  );
}

export function PaperCard({
  children,
  className = "",
}: Readonly<{
  children: ReactNode;
  className?: string;
}>) {
  return <section className={`ps-card ${className}`}>{children}</section>;
}

/**
 * Modern Web Guidance compliant modal dialog:
 * - Uses native `<dialog closedby="any">` + `showModal()`
 * - Implements Safari fallback for outside-click light-dismiss
 * - Implements WebKit/Firefox `data-closing` exit transition fallback
 */
let cachedDisplayTransitionSupport: boolean | null = null;
function supportsTopLayerExit(): boolean {
  if (typeof window === "undefined" || !document.body) return false;
  if (!window.CSS?.supports?.("overlay", "auto")) return false;
  if (cachedDisplayTransitionSupport !== null) return cachedDisplayTransitionSupport;
  if (!window.CSS?.supports?.("transition-behavior", "allow-discrete")) {
    cachedDisplayTransitionSupport = false;
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText =
    "transition: display 1s; transition-behavior: allow-discrete; display: block;";
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedDisplayTransitionSupport = getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedDisplayTransitionSupport;
}

const modalSelector = 'dialog[open], [aria-modal="true"]';
const DIALOG_EXIT_MS = 220;

// The reader listens on window in capture phase. Register before it mounts so
// key repeats after a drawer unmounts cannot dismiss the reader underneath.
if (typeof window !== "undefined") {
  const preventReaderEscapeRepeat = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      event.repeat &&
      document.querySelector('dialog[open][data-ps-library-reader="true"]')
    ) {
      event.preventDefault();
    }
  };
  window.addEventListener("keydown", preventReaderEscapeRepeat, true);
  const hot = (import.meta as ImportMeta & { hot?: { dispose(cb: () => void): void } }).hot;
  hot?.dispose(() => window.removeEventListener("keydown", preventReaderEscapeRepeat, true));
}

// Native top-layer ordering keeps a drawer above the reader, and a later
// dialog above the drawer, even when the layers are siblings in the DOM.
function openModal(dialog: HTMLDialogElement, openerRef: RefObject<Element | null>) {
  // Strict Mode can reopen the same dialog while its control still has focus.
  if (!dialog.contains(document.activeElement)) openerRef.current = document.activeElement;
  const opener = openerRef.current;
  const owner =
    opener?.closest<HTMLElement>(modalSelector) ??
    dialog.parentElement?.closest<HTMLElement>(modalSelector);
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  // A portal's React ancestors can live outside the dialog. Tab follows the DOM.
  dialog.addEventListener("keydown", trapModalTab);

  return () => {
    dialog.removeEventListener("keydown", trapModalTab);
    if (!dialog.open) return;
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");

    // Reader controls can still be inert during unmount. Retry after the
    // commit only if native focus return left no control focused.
    window.requestAnimationFrame(() => {
      if (dialog.open) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== owner) return;
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) {
        opener.focus({ preventScroll: true });
        if (document.activeElement === opener) return;
      }
      const fallback =
        (owner?.isConnected && owner.matches(modalSelector) ? owner : null) ??
        document.querySelector<HTMLElement>(".reader-stage[tabindex]") ??
        document.querySelector<HTMLElement>(".ps-reader-root") ??
        document.querySelector<HTMLElement>("main") ??
        document.getElementById("root");
      if (!fallback) return;
      if (!fallback.matches("dialog, [tabindex]")) fallback.tabIndex = -1;
      fallback.focus({ preventScroll: true });
    });
  };
}

function modalTabStops(dialog: HTMLElement) {
  const controls = dialog.querySelectorAll<HTMLElement>(
    'button, [href], input, select, textarea, details > summary:first-of-type, [contenteditable="true"], [tabindex]',
  );
  return Array.from(controls).filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.closest(modalSelector) === dialog &&
      !element.matches(":disabled") &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      element.getAttribute("aria-disabled") !== "true" &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility === "visible",
  );
}

function handleModalEscape(event: ReactKeyboardEvent<HTMLDialogElement>, onClose: () => void) {
  // A nested modal's keyboard events can bubble through the reader or another drawer.
  if (
    event.key !== "Escape" ||
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    !(event.target instanceof Element) ||
    event.target.closest(modalSelector) !== event.currentTarget
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat && !event.currentTarget.hasAttribute("data-closing")) onClose();
}

function trapModalTab(event: KeyboardEvent) {
  const dialog = event.currentTarget;
  if (
    event.key !== "Tab" ||
    event.defaultPrevented ||
    event.isComposing ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    !(dialog instanceof HTMLElement) ||
    !(event.target instanceof Element) ||
    event.target.closest(modalSelector) !== dialog
  )
    return;
  const stops = modalTabStops(dialog);
  const first = stops[0];
  const last = stops.at(-1);
  const active = document.activeElement;
  if (
    !(active instanceof HTMLElement) ||
    !stops.includes(active) ||
    active === (event.shiftKey ? first : last)
  ) {
    event.preventDefault();
    ((event.shiftKey ? last : first) ?? dialog).focus();
  }
}

export function WarmDialog({
  open,
  onClose,
  title,
  subtitle,
  widthClass = "w-[min(460px,calc(100vw-24px))]",
  children,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  widthClass?: string;
  children: ReactNode;
}>) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const openerRef = useRef<Element | null>(null);
  const closeRef = useRef<(() => void) | null>(null);

  // Conditional mounts bypass the animated close path.
  useLayoutEffect(() => () => closeRef.current?.(), []);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      el.removeAttribute("data-closing");
      if (!el.open) closeRef.current = openModal(el, openerRef);
      return;
    }
    const close = () => {
      closeRef.current?.();
      closeRef.current = null;
      el.removeAttribute("data-closing");
    };
    // A native close can precede the controlled prop update. Still detach the
    // DOM key listener and discard the stale close handler.
    if (!el.open) {
      close();
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!reduced.matches && !supportsTopLayerExit()) {
      el.setAttribute("data-closing", "");
      const complete = () => {
        cleanup();
        close();
      };
      const timer = window.setTimeout(complete, DIALOG_EXIT_MS);
      const finish = (event: TransitionEvent) => {
        if (
          event.target === el &&
          event.propertyName === "opacity" &&
          !event.pseudoElement &&
          getComputedStyle(el).opacity === "0"
        ) {
          complete();
        }
      };
      const onMotionChange = () => {
        if (reduced.matches) complete();
      };
      const cleanup = () => {
        window.clearTimeout(timer);
        el.removeEventListener("transitionend", finish);
        reduced.removeEventListener("change", onMotionChange);
      };
      el.addEventListener("transitionend", finish);
      reduced.addEventListener("change", onMotionChange);
      return cleanup;
    }
    close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: "any" } as Record<string, string>)}
      aria-label={title}
      className="ps-dialog overscroll-contain"
      onKeyDown={(event) => handleModalEscape(event, onClose)}
      onCancel={(e) => {
        e.stopPropagation();
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (open) onClose();
      }}
      onClose={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget && !e.currentTarget.open && open) onClose();
      }}
      onClick={(e) => {
        const el = dialogRef.current;
        if (!open || !el || e.target !== el) return;
        const rect = el.getBoundingClientRect();
        const inside =
          rect.top <= e.clientY &&
          e.clientY <= rect.top + rect.height &&
          rect.left <= e.clientX &&
          e.clientX <= rect.left + rect.width;
        if (!inside) onClose();
      }}
    >
      <div
        className={`ps-dialog-panel flex max-h-[calc(100dvh-var(--ps-safe-top)-var(--ps-safe-bottom)-32px)] flex-col overflow-hidden rounded-[var(--ps-radius-modal)] border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] shadow-[var(--ps-shadow-float)] ${widthClass}`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hair)] px-5 py-3">
          <div className="min-w-0">
            <h2 className="ps-display-title m-0 text-[20px] leading-snug text-[var(--ink-primary)]">
              {title}
            </h2>
            {subtitle ? (
              <p className="mt-1 mb-0 font-[family-name:var(--font-ui)] text-[13px] font-medium leading-relaxed text-[var(--ink-secondary)]">
                {subtitle}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label={`关闭${title}`}
            onClick={onClose}
            className="ps-touch-btn -mr-2 flex shrink-0 cursor-pointer items-center justify-center rounded-[var(--ps-radius-control)] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)]"
          >
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="ps-drawer-scroll px-5 py-4">{children}</div>
      </div>
    </dialog>
  );
}

/**
 * Adaptive Sheet / Side Drawer that NEVER hides underlying reader content (`display:none` = 0).
 * - `< 640px`: bottom sheet with 6px top corners.
 * - `>= 640px`: flush right drawer or a floating panel with 2px corners.
 */
export function WarmDrawer({
  open,
  onClose,
  title,
  headerLeft,
  headerRight,
  maxHeightClass = "max-h-[78dvh]",
  scrimLight = false,
  desktopFloating = false,
  autoHeightDesktop = false,
  children,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  title: string;
  headerLeft?: ReactNode;
  headerRight?: ReactNode;
  maxHeightClass?: string;
  scrimLight?: boolean;
  desktopFloating?: boolean;
  autoHeightDesktop?: boolean;
  children: ReactNode;
}>) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLButtonElement | null>(null);
  const headingId = `ps-drawer-heading-${useId().replace(/:/g, "")}`;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const openerRef = useRef<Element | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startTime: number;
    lastDy: number;
  } | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const close = openModal(dialog, openerRef);
    return () => {
      dragRef.current = null;
      close();
    };
  }, [open]);

  // Switching pages (for example, Typography to Fonts) removes the trigger.
  // Keep focus in the drawer without reopening it or replacing its opener.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog?.open) return;
    const active = document.activeElement;
    if (active !== document.body && active !== dialog && active !== scrimRef.current) return;
    const first = modalTabStops(dialog)[0];
    (first ?? dialog.querySelector<HTMLElement>(`#${headingId}`))?.focus({ preventScroll: true });
  }, [headingId, open, title]);

  if (!open) return null;

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const panel = panelRef.current;
    const scrim = scrimRef.current;
    if (panel) {
      panel.removeAttribute("data-dragging");
      panel.style.transform = "";
    }
    if (scrim) {
      scrim.style.opacity = "";
    }
    return drag;
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className="ps-drawer fixed inset-0 mt-auto mb-0 h-full w-full max-w-none flex-col justify-end overflow-visible overscroll-contain border-0 bg-transparent p-0 text-inherit open:flex sm:my-auto sm:items-end sm:justify-center"
      onKeyDown={(event) => handleModalEscape(event, onClose)}
      onCancel={(event) => {
        event.stopPropagation();
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      {/* Translucent scrim keeping reader paper live & visible */}
      <button
        ref={scrimRef}
        type="button"
        tabIndex={-1}
        aria-label="收起面板"
        onClick={onClose}
        className="ps-sheet-scrim fixed inset-0 border-0 p-0 cursor-default"
        style={{
          backgroundColor: scrimLight ? "var(--ps-reader-scrim)" : "var(--ps-dialog-backdrop)",
        }}
      />

      {/* Drawer body with 1:1 pointer swipe-to-dismiss on mobile sheet header */}
      <div
        ref={panelRef}
        className={`bg-[var(--bg-sheet)] ps-sheet-panel relative z-10 flex w-full flex-col overflow-hidden rounded-t-[var(--ps-radius-drawer)] border-t border-[var(--border-hair)] shadow-[var(--ps-shadow-float)] sm:w-[388px] sm:max-h-none ${
          desktopFloating
            ? "ps-drawer-floating sm:rounded-[var(--ps-radius-modal)]"
            : "sm:h-full sm:rounded-l-[var(--ps-radius-modal)] sm:rounded-r-none sm:border-t-0 sm:border-l"
        } ${autoHeightDesktop ? "ps-drawer-compact" : ""} ${maxHeightClass}`}
        style={{
          paddingBottom: "var(--ps-safe-bottom)",
          paddingLeft: "var(--ps-safe-left)",
          paddingRight: "var(--ps-safe-right)",
        }}
      >
        {/* Subtle handle + draggable top region for mobile bottom sheet */}
        <div
          className="flex touch-pan-x flex-col"
          onPointerDown={(e) => {
            if (dragRef.current || window.innerWidth >= 640 || e.button !== 0) return;
            if ((e.target as HTMLElement).closest("button, a, input, select, textarea, summary"))
              return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = {
              pointerId: e.pointerId,
              startY: e.clientY,
              startTime: performance.now(),
              lastDy: 0,
            };
            panelRef.current?.setAttribute("data-dragging", "true");
          }}
          onPointerMove={(e) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            const rawDy = e.clientY - drag.startY;
            const dy = rawDy >= 0 ? rawDy : rawDy * 0.18;
            drag.lastDy = dy;
            const panel = panelRef.current;
            const scrim = scrimRef.current;
            if (panel) {
              panel.style.transform = `translate3d(0, ${Math.round(dy)}px, 0)`;
            }
            if (scrim && panel) {
              const h = Math.max(180, panel.offsetHeight);
              const progress = Math.max(0, Math.min(1, 1 - Math.max(0, dy) / h));
              scrim.style.opacity = String(progress);
            }
          }}
          onPointerUp={(e) => {
            // Pointer capture releases automatically after pointerup / pointercancel.
            const drag = finishDrag(e);
            if (!drag) return;
            const dy = drag.lastDy;
            const dt = Math.max(16, performance.now() - drag.startTime);
            const velocity = dy / dt;
            const panelH = panelRef.current?.offsetHeight ?? 320;
            if (dy > Math.min(120, panelH * 0.34) || (dy > 28 && velocity > 0.45)) {
              onClose();
            }
          }}
          onPointerCancel={finishDrag}
          onLostPointerCapture={finishDrag}
        >
          <div className="flex justify-center pt-2.5 pb-1 sm:hidden" aria-hidden="true">
            <span className="h-1 w-9 rounded-full bg-[var(--border-control)]" />
          </div>

          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hair)] px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              {headerLeft}
              <h2
                id={headingId}
                tabIndex={-1}
                className="ps-display-title m-0 truncate text-[16px] text-[var(--ink-primary)]"
              >
                {title}
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {headerRight}
              <button
                type="button"
                aria-label={`关闭${title}`}
                onClick={onClose}
                className="ps-touch-btn ps-pressable -mr-1.5 flex cursor-pointer items-center justify-center rounded-[var(--ps-radius-control)] border-0 bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="x" size={18} />
              </button>
            </div>
          </div>
        </div>

        <div className="ps-drawer-scroll flex-1 px-4 py-3.5">{children}</div>
      </div>
    </dialog>
  );
}

export function EmptyPlate({
  title,
  description,
  primaryAction,
  secondaryActions,
}: Readonly<{
  title: string;
  description?: string;
  primaryAction?: ReactNode;
  secondaryActions?: ReactNode;
  /** @deprecated Empty states use the same rule regardless of category. */
  icon?: ClientIconName;
  /** @deprecated Retained for existing callers. */
  illustration?: "shelf" | "coreading" | "circle" | "salon" | "library" | "notes";
}>) {
  // Existing lobby and feed callers pass their action as an ArictiaButton.
  const action =
    isValidElement<ButtonHTMLAttributes<HTMLButtonElement>>(primaryAction) &&
    primaryAction.type === ArictiaButton ? (
      <ActionButton {...primaryAction.props} />
    ) : (
      primaryAction
    );
  return (
    <div className="mx-auto flex w-full max-w-[420px] flex-1 flex-col items-center justify-center px-6 py-12 text-center sm:py-16">
      <span
        aria-hidden="true"
        className="mb-5 h-[5px] w-16 border-y border-[var(--ps-border-card-strong)]"
      />
      <h2 className="ps-display-title m-0 text-[21px] leading-snug text-[var(--ink-primary)] sm:text-[23px]">
        {title}
      </h2>
      {description ? (
        <p className="m-0 mt-2.5 max-w-[22em] font-[family-name:var(--font-ui)] text-[14px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-6">{action}</div> : null}
      {secondaryActions ? (
        <div className="mt-3 flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
          {secondaryActions}
        </div>
      ) : null}
    </div>
  );
}

export function OfflineBanner({
  pendingCount = 0,
}: Readonly<{
  pendingCount?: number;
}>) {
  return (
    <div
      role="status"
      className="ps-ui-label flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-hair)] border-l-2 border-l-[var(--accent-vermilion)] bg-[var(--bg-whisper)] px-3.5 py-2 text-[12px] text-[var(--ink-secondary)]"
    >
      <span className="flex items-center gap-2">
        <Icon name="wifi-off" size={14} />
        <span>当前离线，仅显示已缓存内容</span>
      </span>
      {pendingCount > 0 ? (
        <span className="ps-tabular shrink-0 text-[var(--accent-vermilion-ink)]">
          {pendingCount} 条待发送
        </span>
      ) : null}
    </div>
  );
}

export interface ToastItem {
  readonly id: string;
  readonly message: string;
  readonly tone?: "neutral" | "success" | "error";
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

// Both the lazy lock and its Suspense curtain are native modal dialogs. Never
// portal into either of them, even if another dialog is also open underneath.
const privacyCurtain =
  'dialog:not(.ps-dialog, [data-ps-library-reader]):is([aria-label="应用锁"], [aria-label="隐私保护"])';

function useToastHost() {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // Modal order follows showModal(), which can differ from DOM order. Include
    // the library reader, note editor and lightbox opened outside these primitives.
    let layers: HTMLElement[] = [];
    const sync = () => {
      const open = Array.from(document.querySelectorAll<HTMLElement>(modalSelector));
      layers = layers.filter((layer) => open.includes(layer));
      for (const layer of open) {
        if (!layers.includes(layer)) layers.push(layer);
      }
      const focused = document.activeElement?.closest<HTMLElement>(modalSelector);
      const top = focused && open.includes(focused) ? focused : (layers.at(-1) ?? document.body);
      const blocked =
        document.hidden ||
        layers.some((layer) => layer.matches(privacyCurtain)) ||
        top.closest('[hidden], [inert], [aria-hidden="true"], [data-closing]');
      setHost(blocked ? null : top);
    };
    const observer = new MutationObserver((records) => {
      if (
        layers.some((layer) => !layer.isConnected) ||
        records.some(({ type, target, attributeName, addedNodes }) => {
          if (type === "childList") {
            return Array.from(addedNodes).some(
              (node) =>
                node instanceof Element &&
                (node.matches(modalSelector) ||
                  (node.childElementCount > 0 && node.querySelector(modalSelector))),
            );
          }
          if (attributeName === "open") return target.nodeName === "DIALOG";
          if (attributeName === "aria-modal") return true;
          // Ignore visibility changes to unrelated controls in the reader.
          return target === document.body || layers.some((layer) => target.contains(layer));
        })
      ) {
        sync();
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributeFilter: ["open", "aria-modal", "data-closing", "hidden", "inert", "aria-hidden"],
    });
    document.addEventListener("focusin", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return host;
}

function useToastTimers(
  toasts: readonly ToastItem[],
  paused: boolean,
  onDismiss: (id: string) => void,
) {
  const dismiss = useEffectEvent(onDismiss);
  const remaining = useRef(new Map<ToastItem, number>());
  useLayoutEffect(() => {
    // Retry messages can replace a previous attempt with the same id. Object
    // identity gives the new attempt a full interval and drops removed items.
    const times = new Map<ToastItem, number>();
    for (const toast of toasts) {
      times.set(toast, remaining.current.get(toast) ?? (toast.onAction ? 12000 : 3200));
    }
    remaining.current = times;
    if (paused) return;
    const start = performance.now();
    const timers = toasts.map((toast) =>
      window.setTimeout(() => dismiss(toast.id), times.get(toast)),
    );
    return () => {
      const elapsed = performance.now() - start;
      for (const timer of timers) window.clearTimeout(timer);
      for (const [toast, time] of times) times.set(toast, Math.max(0, time - elapsed));
    };
  }, [toasts, paused]);
}

export function ToastViewport({
  toasts,
  onDismiss,
}: Readonly<{
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
}>) {
  const host = useToastHost();
  useToastTimers(toasts, !host, onDismiss);
  if (!host) return null;
  return createPortal(
    <div
      role="region"
      aria-label="通知提示"
      data-toast-viewport=""
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--ps-bottom-nav-h)+var(--ps-safe-bottom)+14px)] z-[60] flex flex-col items-center gap-2 px-4 sm:right-6 sm:bottom-6 sm:left-auto sm:items-end sm:px-0"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`pointer-events-auto flex max-w-[min(100%,420px)] items-center gap-3 rounded-[2px] border border-[var(--border-control)] border-l-2 bg-[var(--bg-sheet)] py-1 pr-1 pl-4 text-[13px] text-[var(--ink-primary)] shadow-[var(--ps-shadow-float)] ${
            toast.tone === "error"
              ? "border-l-[var(--accent-vermilion)]"
              : toast.tone === "success"
                ? "border-l-[var(--zone-salon-accent)]"
                : "border-l-[var(--ink-primary)]"
          }`}
        >
          <span className="ps-ui-label min-w-0 text-[13px] [overflow-wrap:anywhere]">
            {toast.message}
          </span>
          {toast.actionLabel && toast.onAction ? (
            <button
              type="button"
              onClick={() => {
                toast.onAction?.();
                onDismiss(toast.id);
              }}
              className="ps-touch-btn ps-ui-label rounded-[2px] border-0 bg-transparent p-0 text-[var(--accent-vermilion-ink)] underline underline-offset-2 cursor-pointer"
            >
              {toast.actionLabel}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={`关闭通知${toast.message}`}
            onClick={() => onDismiss(toast.id)}
            className="ps-touch-btn flex shrink-0 items-center justify-center rounded-[2px] border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      ))}
    </div>,
    host,
  );
}
