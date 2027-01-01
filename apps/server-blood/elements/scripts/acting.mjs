export function scrollToCenter() {
  this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })
}

export function actionPoint() {
  const box = this.getBoundingClientRect()
  const style = getComputedStyle(this)
  const root = this.getRootNode()
  const tree = typeof root.elementFromPoint === "function" ? root : document
  const hit = tree.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
  return {
    connected: this.isConnected,
    visible:
      box.width > 0 &&
      box.height > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      style.pointerEvents !== "none",
    disabled: !!this.disabled || this.getAttribute("aria-disabled") === "true",
    hit: hit === this || this.contains(hit)
  }
}

export function isShown() {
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

export function startFilling(value, replace) {
  const tag = this.tagName?.toLowerCase()
  const type = tag === "input" ? String(this.type || "text").toLowerCase() : tag
  const setTypes = new Set(["color", "date", "time", "datetime-local", "month", "range", "week"])
  const typedTypes = new Set(["text", "email", "number", "password", "search", "tel", "url"])
  if (tag === "input") {
    if (!typedTypes.has(type) && !setTypes.has(type))
      return { error: `Input type ${type} cannot be filled`, type }
    if (type === "number" && Number.isNaN(Number(String(value).trim())))
      return { error: "Cannot type text into input[type=number]", type }
    if (setTypes.has(type)) {
      const trimmed = String(value).trim()
      const wanted = type === "color" ? trimmed.toLowerCase() : trimmed
      const before = this.value
      this.focus()
      this.value = wanted
      if (this.value !== wanted) {
        this.value = before
        return { error: `Malformed value for input[type=${type}]`, actual: this.value, type }
      }
      this.dispatchEvent(new Event("input", { bubbles: true, composed: true }))
      this.dispatchEvent(new Event("change", { bubbles: true }))
      return { actual: this.value, type }
    }
  } else if (tag !== "textarea" && !this.isContentEditable)
    return { error: "Element is not an <input>, <textarea> or [contenteditable] element", type }
  this.focus()
  if (replace) {
    if (typeof this.select === "function") this.select()
    else {
      const selection = getSelection()
      const range = document.createRange()
      range.selectNodeContents(this)
      selection.removeAllRanges()
      selection.addRange(range)
    }
  }
  return { needsInput: true, type }
}

export function filledValue() {
  const tag = this.tagName?.toLowerCase()
  if (tag === "input" || tag === "textarea") {
    const value = String(this.value)
    const maxLength = this.maxLength
    if (typeof maxLength === "number" && maxLength >= 0) return { value, maxLength }
    return { value }
  }
  if (this.isContentEditable) return { value: String(this.textContent || "") }
  return {}
}

export function checkedState() {
  const tag = this.tagName?.toLowerCase()
  const type = String(this.type || "").toLowerCase()
  if (tag !== "input" || (type !== "checkbox" && type !== "radio"))
    return { error: "Element is not a checkbox or radio button" }
  return { checked: !!this.checked, radio: type === "radio" }
}

export function selectOptions(values) {
  if (this.tagName?.toLowerCase() !== "select")
    return { error: "Element is not a <select> element" }
  const options = [...this.options]
  const selected = []
  const fits = (option, index, wanted) =>
    (wanted.valueOrLabel === undefined ||
      option.value === wanted.valueOrLabel ||
      option.label === wanted.valueOrLabel) &&
    (wanted.value === undefined || option.value === wanted.value) &&
    (wanted.label === undefined || option.label === wanted.label) &&
    (wanted.index === undefined || index === wanted.index)
  for (const requested of values) {
    const wanted = typeof requested === "string" ? { valueOrLabel: requested } : requested || {}
    const option = options.find((candidate, index) => fits(candidate, index, wanted))
    if (!option) return { error: `Option not found: ${JSON.stringify(requested)}` }
    if (option.disabled) return { error: `Option is disabled: ${option.label}` }
    if (!selected.includes(option)) selected.push(option)
  }
  if (!this.multiple && selected.length > 1)
    return { error: "A single-select control cannot select multiple options" }
  for (const option of options) option.selected = selected.includes(option)
  this.dispatchEvent(new Event("input", { bubbles: true, composed: true }))
  this.dispatchEvent(new Event("change", { bubbles: true }))
  return { selected: [...this.selectedOptions].map((option) => option.value) }
}

export function downloadMedia() {
  const url = this.currentSrc || this.src || this.href
  if (!url) return { error: "The target has no media URL" }
  const link = document.createElement("a")
  link.href = url
  link.download = ""
  link.style.display = "none"
  document.body.append(link)
  link.click()
  link.remove()
  return {}
}

export function scrollIntoReach() {
  if (this.scrollIntoViewIfNeeded) this.scrollIntoViewIfNeeded(true)
  else this.scrollIntoView({ block: "center", inline: "center" })
  return true
}

export function scrollContents(x, y) {
  this.scrollBy(x, y)
}

export function clearFiles() {
  this.value = ""
  this.dispatchEvent(new Event("input", { bubbles: true }))
  this.dispatchEvent(new Event("change", { bubbles: true }))
  return true
}

export function sendEvent(type, details) {
  const kinds = [
    [/^(click|dblclick|contextmenu|auxclick|mouse)/, MouseEvent],
    [/^key/, KeyboardEvent],
    [/^(pointer|gotpointer|lostpointer)/, PointerEvent],
    [/^(focus|blur)/, FocusEvent],
    [/^(drag|drop)/, DragEvent],
    [/^(input|beforeinput)$/, InputEvent],
    [/^wheel$/, WheelEvent]
  ]
  const [, Kind] = kinds.find(([pattern]) => pattern.test(type)) ?? [undefined, Event]
  this.dispatchEvent(
    new Kind(type, { bubbles: true, cancelable: true, composed: true, ...details })
  )
  return true
}

export function takeFocus() {
  this.focus()
  return true
}

export function giveUpFocus() {
  this.blur()
  return true
}
