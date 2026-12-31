export function locateByCss(selector) {
  const deepQuery = (root) => {
    const matched = new Set(root.querySelectorAll(selector))
    const found = []
    for (const element of root.querySelectorAll("*")) {
      if (matched.has(element)) found.push(element)
      if (element.shadowRoot) found.push(...deepQuery(element.shadowRoot))
    }
    return found
  }
  return [...(this.shadowRoot ? deepQuery(this.shadowRoot) : []), ...deepQuery(this)]
}

export function locateByMeaning(kind, expected, exact) {
  const mostTextMatches = 200
  const normalized = (value) =>
    String(value ?? "")
      .replace(/\s+/g, " ")
      .trim()
  const matches = (value) => {
    const actual = normalized(value)
    if (typeof expected?.regex === "string")
      return new RegExp(expected.regex, expected.flags || "").test(actual)
    if (exact) return actual === expected
    return actual.toLocaleLowerCase().includes(String(expected).toLocaleLowerCase())
  }
  const deepElements = (root) => {
    const found = []
    for (const element of root.querySelectorAll("*")) {
      found.push(element)
      if (element.shadowRoot) found.push(...deepElements(element.shadowRoot))
    }
    return found
  }
  const labelText = (label) => {
    const clone = label.cloneNode(true)
    const controls = "input,textarea,select,button,option,[contenteditable=true]"
    for (const control of clone.querySelectorAll(controls)) control.remove()
    return clone.textContent || ""
  }
  const isLabelled = (element) => {
    const tree = element.getRootNode()
    const labelledBy = (element.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => tree.getElementById?.(id)?.innerText || "")
      .join(" ")
    const labels = element.labels ? [...element.labels].map(labelText) : []
    return [element.getAttribute("aria-label"), labelledBy, ...labels].some(matches)
  }
  const textOf = (element) => {
    if (element.matches("script,style,noscript,template")) return ""
    return element.innerText || element.textContent
  }
  const isInnermost = (element) =>
    ![...element.children, ...(element.shadowRoot?.children ?? [])].some((child) =>
      matches(textOf(child))
    )
  const elements = [
    ...(this.shadowRoot ? deepElements(this.shadowRoot) : []),
    ...deepElements(this)
  ]
  const withAttribute = (name) =>
    elements.filter((element) => element.hasAttribute(name) && matches(element.getAttribute(name)))
  if (kind === "label")
    return elements.filter(
      (element) =>
        element.matches("input,textarea,select,button,[contenteditable=true]") &&
        isLabelled(element)
    )
  if (kind === "placeholder") return withAttribute("placeholder")
  if (kind === "testId") return withAttribute("data-testid")
  if (kind === "altText") return withAttribute("alt")
  if (kind === "title") return withAttribute("title")
  return elements
    .filter((element) => matches(textOf(element)) && isInnermost(element))
    .slice(0, mostTextMatches)
}

export function keepWithinRoots(rootCount, ...nodes) {
  const roots = nodes.slice(0, rootCount)
  const contains = (root, node) => {
    for (let current = node; current; current = current.getRootNode()?.host)
      if (current !== root && root.contains(current)) return true
    return false
  }
  const documentOrder = (left, right) => {
    const order = left.compareDocumentPosition(right)
    if (order & Node.DOCUMENT_POSITION_DISCONNECTED) return 0
    if (order & Node.DOCUMENT_POSITION_PRECEDING) return 1
    return order & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 0
  }
  return nodes
    .slice(rootCount)
    .filter((node) => roots.some((root) => contains(root, node)))
    .sort(documentOrder)
}

export function passesFilters(hasText, hasNotText, visible) {
  const text = String(this.innerText || this.textContent || "")
    .replace(/\s+/g, " ")
    .trim()
  const matches = (expected) => {
    if (typeof expected?.regex === "string")
      return new RegExp(expected.regex, expected.flags || "").test(text)
    return text.toLocaleLowerCase().includes(String(expected).toLocaleLowerCase())
  }
  const isShown = () => {
    const box = this.getBoundingClientRect()
    const style = getComputedStyle(this)
    return (
      this.isConnected &&
      box.width > 0 &&
      box.height > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none"
    )
  }
  return (
    (hasText === null || matches(hasText)) &&
    (hasNotText === null || !matches(hasNotText)) &&
    (visible === null || isShown() === visible)
  )
}

export function namesMatching(names, expected) {
  const pattern = new RegExp(expected.regex, expected.flags || "")
  return names.map((name) => {
    pattern.lastIndex = 0
    return pattern.test(name)
  })
}

export function frameOwner() {
  return (this.ownerDocument || this).defaultView?.frameElement || null
}
