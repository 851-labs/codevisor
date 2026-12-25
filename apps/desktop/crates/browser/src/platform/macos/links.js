const linkInPath = (path) => path.find(({ tagName }) => tagName === "A" || tagName === "AREA")
let pressedLink
window.addEventListener(
  "mousedown",
  (event) => {
    pressedLink = undefined
    if (!event.isTrusted || event.defaultPrevented || event.altKey) return
    if (event.button !== 2 && !(event.button === 0 && event.ctrlKey)) return
    if (window.getSelection()?.isCollapsed !== false) pressedLink = linkInPath(event.composedPath())
  },
  true
)
window.addEventListener("mouseup", () => {
  pressedLink = undefined
})
window.addEventListener("contextmenu", (event) => {
  const pressed = pressedLink
  pressedLink = undefined
  if (!event.isTrusted || event.defaultPrevented || event.altKey || !event.cancelable) return
  if (event.target?.isContentEditable) return
  const path = event.composedPath()
  if (
    path.some((element) => ["IMG", "AUDIO", "VIDEO", "INPUT", "TEXTAREA"].includes(element.tagName))
  )
    return
  const link = linkInPath(path)
  if (!link || !link.href || typeof link.href !== "string" || link.hasAttribute("download")) return
  const selection = window.getSelection()
  if (selection?.isCollapsed === false && link !== pressed) return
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
  if (selection?.isCollapsed === false) selection.removeAllRanges()
})
