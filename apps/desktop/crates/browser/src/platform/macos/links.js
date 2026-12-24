window.addEventListener("contextmenu", (event) => {
  if (!event.isTrusted || event.defaultPrevented || event.altKey || !event.cancelable) return
  if (window.getSelection()?.isCollapsed === false || event.target?.isContentEditable) return
  const path = event.composedPath()
  if (
    path.some((element) => ["IMG", "AUDIO", "VIDEO", "INPUT", "TEXTAREA"].includes(element.tagName))
  )
    return
  const link = path.find((element) => element.tagName === "A" || element.tagName === "AREA")
  if (!link || !link.href || typeof link.href !== "string" || link.hasAttribute("download")) return
  let url
  try {
    url = new URL(link.href)
  } catch {
    return
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.length > 16384
  )
    return
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  window.webkit.messageHandlers.codevisorLink.postMessage(url.href)
  event.preventDefault()
})
