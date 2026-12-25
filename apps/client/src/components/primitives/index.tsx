import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bell,
  BookMarked,
  BookOpen,
  Bookmark,
  Calendar,
  Check,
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
  FolderOpen,
  FolderPlus,
  Globe,
  Grid,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Info,
  KeyRound,
  Layers,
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
  PenLine,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings,
  Share2,
  Shield,
  SlidersHorizontal,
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
  "book-open": BookOpen,
  bookmark: Bookmark,
  calendar: Calendar,
  check: Check,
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
  "folder-open": FolderOpen,
  "folder-plus": FolderPlus,
  globe: Globe,
  grid: Grid,
  "hard-drive": HardDrive,
  heart: Heart,
  image: ImageIcon,
  info: Info,
  "key-round": KeyRound,
  layers: Layers,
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
  "pen-line": PenLine,
  plus: Plus,
  quote: Quote,
  refresh: RefreshCw,
  "rotate-ccw": RotateCcw,
  search: Search,
  send: Send,
  settings: Settings,
  share: Share2,
  shield: Shield,
  sliders: SlidersHorizontal,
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
        {src ? (
          <img src={src} alt={name} className="h-full w-full object-cover" loading="lazy" />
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
        className={`ps-surface-mist flex max-h-[calc(100dvh-var(--ps-safe-top)-var(--ps-safe-bottom)-32px)] flex-col overflow-hidden rounded-[var(--ps-radius-modal)] border border-[var(--ps-border-card-strong)] shadow-[var(--ps-shadow-float)] ${widthClass}`}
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
            aria-label="关闭"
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
  children,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  title: string;
  headerLeft?: ReactNode;
  headerRight?: ReactNode;
  maxHeightClass?: string;
  scrimLight?: boolean;
  children: ReactNode;
}>) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLButtonElement | null>(null);
  const dragRef = useRef<{ startY: number; startTime: number; active: boolean; lastDy: number }>({
    startY: 0,
    startTime: 0,
    active: false,
    lastDy: 0,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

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
      aria-label={title}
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
          backgroundColor: scrimLight ? "var(--ps-reader-scrim)" : "var(--bg-backdrop)",
        }}
      />

      {/* Drawer body with 1:1 pointer swipe-to-dismiss on mobile sheet header */}
      <div
        ref={panelRef}
        className={`ps-surface-mist ps-sheet-panel relative z-10 flex w-full flex-col overflow-hidden rounded-t-[var(--ps-radius-drawer)] border-t border-[var(--ps-border-card-strong)] shadow-[var(--ps-shadow-float)] sm:h-full sm:max-h-none sm:w-[388px] sm:rounded-t-none sm:rounded-l-[var(--ps-radius-drawer)] sm:border-t-0 sm:border-l ${maxHeightClass}`}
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
              <h2 className="ps-display-title m-0 truncate text-[16px] text-[var(--ink-primary)]">
                {title}
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {headerRight}
              <button
                type="button"
                aria-label="关闭"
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

/** Tasteful minimalist line-art empty state — strictly ZERO demo data */
export function EmptyPlate({
  icon = "book-open",
  title,
  description,
  primaryAction,
  secondaryActions,
}: Readonly<{
  icon?: ClientIconName;
  title: string;
  description: string;
  primaryAction?: ReactNode;
  secondaryActions?: ReactNode;
}>) {
  return (
    <div className="mx-auto flex max-w-[400px] flex-col items-center justify-center px-6 py-12 text-center">
      <div
        className="mb-5 flex h-16 w-16 items-center justify-center rounded-[16px] border border-[var(--ps-border-card)] bg-[var(--bg-sheet)] text-[var(--ink-secondary)]"
        style={{
          boxShadow:
            "inset 0 1px 0 color-mix(in oklab, var(--bg-sheet) 70%, transparent), var(--ps-shadow-card)",
        }}
      >
        <Icon name={icon} size={26} />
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
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[calc(var(--ps-safe-top)+62px)] z-[60] flex flex-col items-center gap-2 px-4"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="ps-surface-mist pointer-events-auto flex max-w-[420px] items-center gap-3 rounded-full border border-[var(--ps-border-card-strong)] px-4 py-2.5 text-[13px] text-[var(--ink-primary)] shadow-[var(--ps-shadow-float)]"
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
        </div>
      ))}
    </div>
  );
}
