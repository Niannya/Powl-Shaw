// Injected by the desktop-only plugin. React owns the window buttons.
(() => {
  if (window !== window.top || window.__PS_DESKTOP_CHROME__) return;
  Object.defineProperty(window, "__PS_DESKTOP_CHROME__", { value: true });

  let applied;
  let pending = false;
  const wide = window.matchMedia("(min-width: 1024px)");
  function needsDecorations() {
    // Both readers overlay the still-mounted navigation shell.
    return (
      !wide.matches ||
      !!document.querySelector(".ps-reader-root") ||
      !document.querySelector("[data-ps-window-controls]")?.getClientRects().length
    );
  }
  async function update() {
    if (pending) return;
    const value = needsDecorations();
    if (value === applied) return;
    pending = true;
    try {
      await window.__TAURI_INTERNALS__.invoke("plugin:window|set_decorations", {
        label: "main",
        value,
      });
      applied = value;
    } catch {
      // Retry on the next transition, without looping on a rejected native call.
      applied = undefined;
    } finally {
      pending = false;
    }
    // A resize or reader open/close may have happened while IPC was in flight.
    if (needsDecorations() !== value) void update();
  }
  function start() {
    new MutationObserver(update).observe(document.body, { childList: true, subtree: true });
    wide.addEventListener("change", update);
    window.addEventListener("resize", update);
    window.addEventListener("pageshow", update);
    void update();
  }
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", start, { once: true });
  } else start();
})();
