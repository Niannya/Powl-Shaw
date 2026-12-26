import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from "react";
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
  name,
  size = 44,
  className = "",
}: Readonly<{
  src?: string | null | undefined;
  name: string;
  size?: number;
  className?: string;
}>) {
  const initial = (name.trim().charAt(0) || "破").toUpperCase();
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
        {src && src !== failedSrc ? (
          <img
            key={src}
            src={src}
            onError={() => setFailedSrc(src)}
            alt={name}
            className="h-full w-full object-cover"
            loading="lazy"
          />
        ) : (
          <span
            className="ps-display-title select-none text-[var(--ink-primary)]"
            style={{ fontSize: Math.max(12, Math.round(size * 0.38)) }}
          >
            {initial}
          </span>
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

export function SlidingSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: Readonly<{
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const index = options.findIndex((option) => option.value === value);
  if (!options.length) return null;
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      className="min-w-0 rounded-full border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] p-[3px]"
    >
      <div
        className="relative grid rounded-full"
        style={{
          gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
        }}
      >
        {index >= 0 && (
          <span
            aria-hidden="true"
            className="ps-segment-thumb"
            style={{ "--ps-segment-index": index } as CSSProperties}
          />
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
            className="ps-touch-btn ps-ui-label relative cursor-pointer truncate rounded-full border-0 bg-transparent px-1 text-[13px] text-[var(--ink-secondary)] aria-checked:text-[var(--ink-primary)]"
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
    </div>
  );
}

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
    <button
      {...rest}
      type="button"
      className={`ps-touch-btn ps-pressable inline-flex items-center justify-center gap-1 ${className}`}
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
    </button>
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
  return (
    <div className={`flex min-h-[44px] items-center justify-between gap-4 ${className}`}>
      {label || description ? (
        <div className="min-w-0">
          {label ? (
            <div className="ps-ui-label text-[13px] text-[var(--ink-primary)]">{label}</div>
          ) : null}
          {description ? (
            <div className="ps-ui-label mt-0.5 text-[11px] text-[var(--ink-muted)]">
              {description}
            </div>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={typeof label === "string" ? label : "切换"}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={`relative inline-flex min-h-[44px] min-w-[48px] shrink-0 items-center border-0 bg-transparent px-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink-primary)] before:pointer-events-none before:absolute before:inset-x-[1px] before:top-1/2 before:h-[26px] before:-translate-y-1/2 before:rounded-full before:border before:content-[''] motion-safe:before:transition-[background-color,border-color] motion-safe:before:duration-200 ${
          checked
            ? "before:border-[var(--accent-vermilion)] before:bg-[var(--accent-vermilion)]"
            : "before:border-[var(--border-control)] before:bg-[var(--bg-whisper)]"
        } ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
      >
        <span
          aria-hidden="true"
          className={`relative z-10 h-[20px] w-[20px] rounded-full bg-[var(--bg-sheet)] shadow-sm motion-safe:transition-transform motion-safe:duration-200 ${
            checked
              ? "translate-x-[20px] border-0"
              : "translate-x-0 border border-[var(--border-control)]"
          }`}
        />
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

export type LiteraryIllustrationVariant =
  "shelf" | "coreading" | "circle" | "salon" | "library" | "notes";

export function LiteraryIllustration({
  variant,
  className = "",
}: Readonly<{
  variant: LiteraryIllustrationVariant;
  className?: string;
}>) {
  const stroke = "currentColor";
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 112 84"
      fill="none"
      stroke={stroke}
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-[84px] w-[112px] text-[var(--ink-secondary)] ${className}`}
    >
      {variant === "shelf" ? (
        <>
          <path d="M12 66h88M18 61V28l12-8l12 8v33M54 61V28l12-8l12 8v33" />
          <path d="M18 36h24M54 36h24M23 31v25M35 31v25M59 31v25M71 31v25" opacity=".6" />
          <path d="M13 70h86" opacity=".55" />
        </>
      ) : null}
      {variant === "coreading" ? (
        <>
          <path d="M18 61c8-6 17-6 28 0c7-6 16-6 28 0c-11 5-22 5-28 0c-8 5-17 5-28 0Z" />
          <path d="M32 55c-2-12 2-19 9-22M75 55c2-12-2-19-9-22" />
          <path d="M24 57h13M68 57h13M53 20v18M47 24h12" opacity=".65" />
          <circle cx="53" cy="18" r="3" />
        </>
      ) : null}
      {variant === "circle" ? (
        <>
          <circle cx="56" cy="38" r="24" />
          <path d="M37 51c7-9 14-13 23-13c7 0 12-4 16-11" />
          <path d="M48 60c2-10 3-18 0-27M62 61c-1-8 0-16 5-23" opacity=".65" />
          <path d="M19 68h74" />
        </>
      ) : null}
      {variant === "salon" ? (
        <>
          <path d="M18 66h76M24 66V39c0-15 14-25 32-25s32 10 32 25v27" />
          <path d="M33 66V42c0-10 10-18 23-18s23 8 23 18v24" />
          <path d="M42 31c-6 5-6 11 0 16l6 5l-6 5c-6 5-6 9 0 13M70 31c6 5 6 11 0 16l-6 5l6 5c6 5 6 9 0 13" />
          <path d="M46 38h20M46 45h20M50 59h12" opacity=".65" />
          <path d="M13 70h86" opacity=".55" />
        </>
      ) : null}
      {variant === "library" ? (
        <>
          <path d="M15 66h82M22 61V24M38 61V19M55 61V24M72 61V19M89 61V24" />
          <path d="M18 19h77M27 28h6M43 28h6M60 28h6M77 28h6" />
          <path d="M16 70h80" opacity=".55" />
        </>
      ) : null}
      {variant === "notes" ? (
        <>
          <path d="M26 16h48v48H26z" />
          <path d="M38 16v48M44 28h20M44 38h20M44 48h14" />
          <path d="M79 24v35M79 59l-6 8l-6-8" />
          <circle cx="34" cy="28" r="2" />
        </>
      ) : null}
    </svg>
  );
}

/** Subtle 4px dashed seal stamp */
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
      className={`ps-ui-label inline-flex items-center gap-1 rounded-[4px] border border-dashed px-1.5 py-0.5 text-[11px] leading-tight ${className}`}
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
  probe.style.cssText = "transition: display 1s allow-discrete; display: block;";
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedDisplayTransitionSupport = getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedDisplayTransitionSupport;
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

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      el.removeAttribute("data-closing");
      if (!el.open) {
        if (typeof el.showModal === "function") {
          el.showModal();
        } else {
          el.setAttribute("open", "");
        }
      }
      return;
    }
    if (el.open) {
      if (supportsTopLayerExit()) {
        el.close();
      } else {
        el.setAttribute("data-closing", "");
        const timer = window.setTimeout(() => {
          el.removeAttribute("data-closing");
          if (el.open) el.close();
        }, 160);
        return () => window.clearTimeout(timer);
      }
    }
    return undefined;
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: "any" } as Record<string, string>)}
      aria-label={title}
      className="ps-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      onClick={(e) => {
        const el = dialogRef.current;
        if (!el || e.target !== el) return;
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
        className={`bg-[var(--bg-sheet)] flex max-h-[calc(100dvh-var(--ps-safe-top)-var(--ps-safe-bottom)-32px)] flex-col overflow-hidden rounded-[var(--ps-radius-modal)] border border-[var(--ps-border-card-strong)] shadow-[var(--ps-shadow-float)] ${widthClass}`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hair)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="ps-display-title m-0 text-[18px] leading-snug text-[var(--ink-primary)]">
              {title}
            </h2>
            {subtitle ? (
              <p className="ps-ui-label mt-1 mb-0 text-[var(--ink-muted)]">{subtitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label={`关闭${title}`}
            onClick={onClose}
            className="ps-touch-btn -mr-2 -mt-1.5 flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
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
 * - `< 640px`: bottom sheet with 20px top radius & gentle 12% scrim so live paper stays visible.
 * - `>= 640px`: right-aligned 380px floating side panel.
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
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const dragRef = useRef<{
    startY: number;
    startTime: number;
    active: boolean;
    lastDy: number;
  }>({
    startY: 0,
    startTime: 0,
    active: false,
    lastDy: 0,
  });
  onCloseRef.current = onClose;

  useEffect(() => {
    const restoreFocus = () => {
      if (!wasOpenRef.current) return;
      wasOpenRef.current = false;
      const opener = openerRef.current;
      openerRef.current = null;
      const applyRestore = () => {
        if (document.querySelector("dialog[open]")) return;
        if (
          opener &&
          opener !== document.body &&
          opener !== document.documentElement &&
          opener.isConnected
        ) {
          opener.focus({ preventScroll: true });
          if (document.activeElement === opener) return;
        }
        const fallback =
          document.querySelector<HTMLElement>(".reader-stage[tabindex]") ??
          document.querySelector<HTMLElement>(".ps-reader-root") ??
          document.querySelector<HTMLElement>("main") ??
          document.getElementById("root");
        if (!fallback) return;
        if (!fallback.hasAttribute("tabindex")) fallback.tabIndex = -1;
        fallback.focus({ preventScroll: true });
      };
      applyRestore();
      window.requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          applyRestore();
        }
      });
    };

    if (!open) {
      restoreFocus();
      return;
    }

    wasOpenRef.current = true;
    const active = document.activeElement;
    openerRef.current =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement
        ? active
        : null;
    const panel = panelRef.current;
    const focusableSelector =
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusables = () =>
      panel
        ? Array.from(panel.querySelectorAll<HTMLElement>(focusableSelector)).filter(
            (element) =>
              element.tabIndex >= 0 &&
              !element.matches(":disabled") &&
              !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
              element.getClientRects().length > 0 &&
              getComputedStyle(element).visibility === "visible" &&
              element.getAttribute("aria-disabled") !== "true",
          )
        : [];
    const focusFirst = () => {
      if (document.querySelector("dialog[open]")) return;
      const first = focusables()[0];
      const heading = panel?.querySelector<HTMLElement>(`#${headingId}`);
      (first ?? heading)?.focus();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      const elements = focusables();
      if (!elements.length) {
        e.preventDefault();
        panel.querySelector<HTMLElement>(`#${headingId}`)?.focus();
        return;
      }
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (!first || !last) return;
      if (!panel.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    const focusFrame = window.requestAnimationFrame(focusFirst);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener("keydown", onKeyDown);
      restoreFocus();
    };
  }, [headingId, open]);

  if (!open) return null;

  const resetDragStyles = () => {
    const panel = panelRef.current;
    const scrim = scrimRef.current;
    if (panel) {
      panel.removeAttribute("data-dragging");
      panel.style.transform = "";
    }
    if (scrim) {
      scrim.style.opacity = "";
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={headingId}
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-stretch sm:justify-end"
    >
      {/* Translucent scrim keeping reader paper live & visible */}
      <button
        ref={scrimRef}
        type="button"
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
        className={`bg-[var(--bg-sheet)] ps-sheet-panel relative z-10 flex w-full flex-col overflow-hidden rounded-t-[var(--ps-radius-drawer)] border-t border-[var(--ps-border-card-strong)] shadow-[var(--ps-shadow-float)] sm:w-[388px] sm:max-h-none sm:rounded-t-none sm:border-t-0 sm:border-l ${
          desktopFloating
            ? "ps-drawer-floating sm:rounded-[var(--ps-radius-drawer)] sm:border"
            : "sm:h-full sm:rounded-l-[var(--ps-radius-drawer)]"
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
            if (window.innerWidth >= 640 || e.button !== 0) return;
            if ((e.target as HTMLElement).closest("button")) return;
            dragRef.current = {
              startY: e.clientY,
              startTime: performance.now(),
              active: true,
              lastDy: 0,
            };
            panelRef.current?.setAttribute("data-dragging", "true");
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!dragRef.current.active) return;
            const rawDy = e.clientY - dragRef.current.startY;
            const dy = rawDy >= 0 ? rawDy : rawDy * 0.18;
            dragRef.current.lastDy = dy;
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
            if (!dragRef.current.active) return;
            dragRef.current.active = false;
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              // ignore if capture already released
            }
            const dy = dragRef.current.lastDy;
            const dt = Math.max(16, performance.now() - dragRef.current.startTime);
            const velocity = dy / dt;
            const panelH = panelRef.current?.offsetHeight ?? 320;
            resetDragStyles();
            if (dy > Math.min(120, panelH * 0.34) || (dy > 28 && velocity > 0.45)) {
              onClose();
            }
          }}
          onPointerCancel={() => {
            if (!dragRef.current.active) return;
            dragRef.current.active = false;
            resetDragStyles();
          }}
        >
          <div className="flex justify-center pt-2.5 pb-1 sm:hidden" aria-hidden="true">
            <span className="h-1 w-10 rounded-full bg-[var(--border-control)] opacity-45" />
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
                className="ps-touch-btn ps-pressable -mr-1.5 flex items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)]"
              >
                <Icon name="x" size={18} />
              </button>
            </div>
          </div>
        </div>

        <div className="ps-drawer-scroll flex-1 px-4 py-3.5">{children}</div>
      </div>
    </div>
  );
}

/** Minimalist line-art empty state. */
export function EmptyPlate({
  icon = "book-open",
  title,
  description,
  primaryAction,
  secondaryActions,
  illustration,
}: Readonly<{
  icon?: ClientIconName;
  title: string;
  description: string;
  primaryAction?: ReactNode;
  secondaryActions?: ReactNode;
  illustration?: LiteraryIllustrationVariant;
}>) {
  const automaticIllustration: LiteraryIllustrationVariant =
    illustration ??
    (icon === "users"
      ? "coreading"
      : icon === "book-open"
        ? "shelf"
        : icon === "message-circle"
          ? "salon"
          : icon === "library"
            ? "library"
            : icon === "bookmark"
              ? "notes"
              : "shelf");
  return (
    <div className="mx-auto flex max-w-[400px] flex-col items-center justify-center px-6 py-6 pb-20 text-center sm:py-12 sm:pb-12">
      <div className="relative mb-7 flex h-[128px] w-[192px] items-center justify-center text-[var(--ink-secondary)]">
        <LiteraryIllustration variant={automaticIllustration} />
        <span
          aria-hidden="true"
          className="absolute bottom-1 left-1/2 h-px w-16 -translate-x-1/2 bg-[var(--accent-vermilion)] opacity-55"
        />
      </div>
      <h2 className="ps-display-title m-0 text-[20px] leading-snug text-[var(--ink-primary)]">
        {title}
      </h2>
      <p className="ps-prose mt-2.5 mb-0 max-w-[32ch] text-[14px] leading-[1.7] text-[var(--ink-secondary)]">
        {description}
      </p>
      {primaryAction ? <div className="mt-6">{primaryAction}</div> : null}
      {secondaryActions ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2.5">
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
      className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--ps-border-card)] bg-[var(--bg-whisper)] px-3.5 py-2 text-[12px] text-[var(--ink-secondary)]"
    >
      <span className="flex items-center gap-2">
        <Icon name="wifi-off" size={14} />
        <span>当前离线 · 仅显示已缓存内容，本地书与已离线共读书照常阅读</span>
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

export function ToastViewport({
  toasts,
  onDismiss,
}: Readonly<{
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
}>) {
  if (toasts.length === 0) return null;
  return (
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
          className="pointer-events-auto flex max-w-[420px] items-center gap-3 rounded-full border border-[var(--ps-border-card-strong)] bg-[var(--bg-sheet)] px-4 py-2.5 text-[13px] text-[var(--ink-primary)] shadow-[var(--ps-shadow-float)]"
        >
          {toast.tone === "error" ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent-vermilion)]" />
          ) : toast.tone === "success" ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--zone-salon-accent)]" />
          ) : null}
          <span className="ps-ui-label text-[13px]">{toast.message}</span>
          {toast.actionLabel && toast.onAction ? (
            <button
              type="button"
              onClick={() => {
                toast.onAction?.();
                onDismiss(toast.id);
              }}
              className="ps-ui-label border-0 bg-transparent p-0 text-[var(--accent-vermilion-ink)] underline underline-offset-2 cursor-pointer"
            >
              {toast.actionLabel}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={`关闭通知${toast.message}`}
            onClick={() => onDismiss(toast.id)}
            className="ps-touch-btn flex shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] cursor-pointer hover:bg-[var(--bg-whisper)] hover:text-[var(--ink-primary)]"
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
