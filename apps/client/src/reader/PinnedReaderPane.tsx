import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon, WarmDrawer } from "@/components/primitives";

export function useCanPinReaderPane(surface: RefObject<HTMLElement | null>) {
  const [allowed, setAllowed] = useState(false);
  useLayoutEffect(() => {
    const root = surface.current;
    if (!root) return;
    const measure = () => {
      const width = window.innerWidth;
      const pane = Math.min(384, Math.max(300, width * 0.3));
      setAllowed(width >= 1024 && root.clientWidth - pane >= 600);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [surface]);
  return allowed;
}

export interface ReaderPaneMode {
  pinned: boolean;
  canPin: boolean;
  blocked: boolean;
  togglePin: () => void;
}

export function PinnedReaderPane({
  title,
  close,
  children,
  mode,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  mode: ReaderPaneMode;
}) {
  const { pinned, canPin, togglePin, blocked } = mode;
  const pane = useRef<HTMLElement>(null);
  // Keep the same subtree (including filters, selections and unsent replies)
  // when a resize moves the content between the drawer and the aside.
  const [host] = useState(() => document.createElement("div"));
  const mount = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) node.appendChild(host);
    },
    [host],
  );
  useEffect(() => {
    if (!pinned || blocked) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.matches(".ps-reader-root"))
        pane.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [pinned, blocked]);

  const toggle = canPin && (
    <button type="button" className="reader-action" onClick={togglePin}>
      {pinned ? "取消固定" : "固定在右侧"}
    </button>
  );
  return (
    <div
      className="contents"
      onKeyDown={(event) => {
        if (!pinned || blocked || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      {pinned ? (
        <aside
          ref={pane}
          className="reader-pinned-pane"
          aria-label={title}
          tabIndex={-1}
          data-reader-interactive="true"
          inert={blocked}
        >
          <header>
            <h2 className="ps-display-title">{title}</h2>
            {toggle}
            <button
              className="reader-reaction"
              type="button"
              aria-label={`关闭${title}`}
              onClick={close}
            >
              <Icon name="x" size={18} />
            </button>
          </header>
          <div ref={mount} className="reader-pane-scroll" />
        </aside>
      ) : !blocked ? (
        <WarmDrawer
          open
          title={title}
          onClose={close}
          headerRight={toggle}
          maxHeightClass="reader-drawer max-h-[78dvh]"
        >
          <div ref={mount} />
        </WarmDrawer>
      ) : null}
      {createPortal(children, host)}
    </div>
  );
}
