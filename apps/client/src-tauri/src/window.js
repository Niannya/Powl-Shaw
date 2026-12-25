// AppShell currently renders three buttons without handlers. Keep native controls
// available when the responsive header disappears or a reader replaces the shell.
(() => {
  if (window !== window.top) return
  const actions = new Map([["最小化", "minimize"], ["最大化", "toggle_maximize"], ["关闭窗口", "close"]])
  const invoke = (action, extra = {}) =>
    window.__TAURI_INTERNALS__.invoke("plugin:window|" + action, {label:"main", ...extra})
  const selector = 'header[data-tauri-drag-region] button[aria-label]'
  let decorated
  function update() {
    const custom = [...document.querySelectorAll(selector)].some(button =>
      button.getAttribute("aria-label") === "关闭窗口" && button.getClientRects().length > 0)
    if (decorated === !custom) return
    decorated = !custom
    void invoke("set_decorations", {value: decorated})
  }
  document.addEventListener("click", event => {
    const button = event.target.closest?.(selector)
    const action = actions.get(button?.getAttribute("aria-label"))
    if (!action || !event.isTrusted) return
    event.stopPropagation()
    void invoke(action)
  }, true)
  window.addEventListener("DOMContentLoaded", () => {
    new MutationObserver(update).observe(document.body, {childList:true, subtree:true})
    window.addEventListener("resize", update)
    update()
  })
})()