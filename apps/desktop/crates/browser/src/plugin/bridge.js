Object.freeze((origin, channel, initial) => {
  if (window !== window.top || location.origin !== origin) return
  const native = window.webkit?.messageHandlers?.[channel] || window.chrome?.webview
  if (!native) return
  const postToHost = native.postMessage.bind(native)
  const send = (message) => postToHost(JSON.stringify(message))

  const webkit = window.webkit || (window.webkit = {})
  const handlers = webkit.messageHandlers || (webkit.messageHandlers = {})
  if (!handlers.codevisorApp) {
    Object.defineProperty(handlers, "codevisorApp", { value: { postMessage: send } })
  }

  const stateKey = "__codevisorBridgeState"
  const apply = (state) => {
    window[stateKey] = state
    const root = document.documentElement
    if (!root) return
    root.style.colorScheme = state.context.themeMode
    for (const [key, value] of Object.entries(state.themeVariables)) {
      root.style.setProperty(key, value)
    }
  }
  apply(initial)
  document.addEventListener("DOMContentLoaded", () => apply(window[stateKey]), { once: true })
  const applyThemeKey = "__codevisorApplyTheme"
  window[applyThemeKey] = (state) => {
    apply(state)
    const themeMode = state.context.themeMode
    window.codevisorHost?.setTheme(themeMode)
    window.dispatchEvent(new CustomEvent("codevisor:themechange", { detail: { themeMode } }))
  }
  window.codevisor = Object.freeze({
    getContext: () => ({ workspaceId: null, cwd: null, ...window[stateKey].context }),
    openUrl: (value) => send({ type: "openUrl", value: String(value) }),
    setTitle: (value) => send({ type: "setTitle", value: String(value) })
  })
})
