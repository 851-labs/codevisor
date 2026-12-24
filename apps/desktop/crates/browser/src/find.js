Object.freeze((query, step) => {
  const key = Symbol.for("codevisor.browser.find")
  const previous = window[key]
  const highlights = window.CSS?.highlights
  const remove = (name) => {
    highlights?.get(name)?.clear()
    highlights?.delete(name)
  }
  const clear = () => {
    previous?.observer?.disconnect()
    remove("cv-find")
    remove("cv-current")
    previous?.style?.remove()
    if (previous?.selection) getSelection()?.removeAllRanges()
    delete window[key]
  }
  if (!query || !document.body) {
    clear()
    return [0, 0]
  }

  if (previous?.query !== query || previous.dirty || !step) {
    clear()
    const ranges = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu")
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || parent.matches("script,style,noscript,template") || !node.length) continue
      let visible
      for (const match of node.data.matchAll(pattern)) {
        visible ??=
          getComputedStyle(parent).visibility === "visible" && parent.getClientRects().length > 0
        if (!visible) break
        const range = document.createRange()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        ranges.push(range)
      }
    }
    const state = { query, ranges, index: 0, dirty: false }
    window[key] = state
    if (highlights && window.Highlight) {
      state.style = document.createElement("style")
      state.style.textContent =
        "::highlight(cv-find){background:#ffe95e;color:#111}::highlight(cv-current){background:#ff9632;color:#111}"
      document.documentElement.appendChild(state.style)
      const all = new Highlight()
      for (const range of ranges) all.add(range)
      highlights.set("cv-find", all)
    }
    state.observer = new MutationObserver(() => {
      state.dirty = true
    })
    state.observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  } else if (previous.ranges.length) {
    previous.index = (previous.index + step + previous.ranges.length) % previous.ranges.length
  }
  const state = window[key]
  if (!state.ranges.length) return [0, 0]
  const match = state.ranges[state.index]
  if (highlights && window.Highlight) {
    remove("cv-current")
    highlights.set("cv-current", new Highlight(match))
  } else {
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(match)
    state.selection = true
  }
  const rect = match.getBoundingClientRect()
  if (rect.top < 60 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth) {
    match.startContainer.parentElement.scrollIntoView({ block: "center", inline: "nearest" })
  }
  return [state.index + 1, state.ranges.length]
})
