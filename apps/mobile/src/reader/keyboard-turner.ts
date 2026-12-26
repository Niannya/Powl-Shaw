export interface TurnerOptions {
  writingMode?: "horizontal-tb" | "vertical-rl";
  oneHandMode?: boolean;
}
export type ReaderKeyAction = "next" | "previous" | "bookmark" | "close";
const interactive = 'input,textarea,select,[contenteditable],button,[role="slider"],dialog[open]';
function reserved(target: EventTarget | null) {
  return !!(target as Element | null)?.closest?.(interactive);
}
export function handleReaderKey(
  event: KeyboardEvent,
  options: TurnerOptions = {},
  active: Element | null = typeof document === "undefined" ? null : document.activeElement,
): ReaderKeyAction | undefined {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    reserved(active) ||
    reserved(event.target) ||
    event.composedPath?.().some(reserved)
  )
    return;
  let action: ReaderKeyAction;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowLeft":
      action =
        options.oneHandMode ||
        (event.key === "ArrowLeft") === (options.writingMode === "vertical-rl")
          ? "next"
          : "previous";
      break;
    case " ":
    case "Space":
    case "PageDown":
      action = "next";
      break;
    case "PageUp":
      action = "previous";
      break;
    case "B":
    case "b":
      if (event.repeat) return;
      action = "bookmark";
      break;
    case "Escape":
      if (event.repeat) return;
      action = "close";
      break;
    default:
      return;
  }
  event.preventDefault();
  return action;
}
export function bindKeyboardTurner(
  target: Document,
  options: () => TurnerOptions,
  dispatch: (action: ReaderKeyAction) => void,
) {
  const handler = (event: KeyboardEvent) => {
    const action = handleReaderKey(event, options(), target.activeElement);
    if (action) dispatch(action);
  };
  target.addEventListener("keydown", handler);
  return () => target.removeEventListener("keydown", handler);
}
