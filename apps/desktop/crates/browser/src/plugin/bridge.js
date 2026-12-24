Object.freeze((origin, channel, initial, path, proof = "") => {
  if (
    window !== window.top ||
    location.origin !== origin ||
    location.pathname + location.search !== path
  )
    return
  const native = window.webkit?.messageHandlers?.[channel] || window.chrome?.webview
  if (!native) return
  const postToHost = native.postMessage.bind(native)
  const send = (message) => postToHost(proof + JSON.stringify(message))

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
    state.context = { ...initial.context, ...state.context }
    apply(state)
    const themeMode = state.context.themeMode
    window.codevisorHost?.setTheme(themeMode)
    window.dispatchEvent(new CustomEvent("codevisor:themechange", { detail: { themeMode } }))
  }
  window.codevisor = Object.freeze({
    getContext: () => ({ workspaceId: null, cwd: null, ...window[stateKey].context }),
    openUrl: (value) => send({ type: "openUrl", value: String(value) }),
    setTitle: (value) => {
      document.title = String(value)
      send({ type: "setTitle", value: document.title })
    }
  })
})
