const startOfWord = (it) => (it.type === "email" && it.multiple ? it.value.lastIndexOf(",") + 1 : 0)
const swallow = (event) => {
  event.preventDefault()
  event.stopImmediatePropagation()
}
const isPlain = ({ altKey, ctrlKey, metaKey, shiftKey }) => !(altKey || ctrlKey || metaKey || shiftKey)
const listen = (kind, hear) => window.addEventListener(kind, hear, { capture: true, passive: kind !== "keydown" })

const KINDS = new Set(["text", "search", "url", "tel", "email", "number"])
const MOST_ROWS = 100
const { stringify } = JSON
const written = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
const isInside = window !== window.top
let field = null
let rows = []
let marked = -1
let isOff = false
let chosen = null
let pointer = [0, 0, 0, 0]

const suits = (it) =>
  !isOff && it instanceof HTMLInputElement && KINDS.has(it.type) && it.list !== null && !it.readOnly && !it.disabled
const fitting = (it) => {
  const typed = it.value.slice(startOfWord(it)).trim().toLowerCase()
  return [...it.list.options]
    .filter(({ disabled, value }) => !disabled && value !== "")
    .filter(({ value, label }) => value.toLowerCase().includes(typed) || label.toLowerCase().includes(typed))
    .slice(0, MOST_ROWS)
    .map(({ value, label }) => ({ value, label: label === value ? "" : label }))
}
const show = () => {
  const at = field.getBoundingClientRect()
  const { offsetLeft, offsetTop, scale } = window.visualViewport
  const place = [(at.left - offsetLeft) * scale, (at.top - offsetTop) * scale, at.width * scale, at.height * scale]
  tell(stringify({ rows, marked }), take, ...place, ...(isInside ? pointer : []))
}
const close = () => {
  if (field === null) return
  field = null
  rows = []
  marked = -1
  tell("")
}
const open = (it) => {
  const found = fitting(it)
  if (found.length === 0) return close()
  field = it
  rows = found
  marked = -1
  show()
}
const choose = ({ value }) => {
  const it = field
  const start = startOfWord(it)
  close()
  written.set.call(it, start === 0 ? value : `${it.value.slice(0, start)} ${value}`)
  chosen = { it, value: it.value }
  it.dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data: value })
  )
  it.dispatchEvent(new Event("change", { bubbles: true }))
}
const take = (value) => {
  if (value === undefined) {
    isOff = true
    return close()
  }
  const row = rows.find((one) => one.value === value)
  if (row !== undefined) choose(row)
}
const mark = (by) => {
  marked = marked < 0 && by < 0 ? rows.length - 1 : (marked + by + rows.length) % rows.length
  show()
}
const pressWhileOpen = (event) => {
  const { key } = event
  if (key === "ArrowDown" || key === "ArrowUp") {
    swallow(event)
    mark(key === "ArrowDown" ? 1 : -1)
  } else if (key === "Escape") {
    swallow(event)
    close()
  } else if (key === "Enter" && marked >= 0) {
    swallow(event)
    choose(rows[marked])
  } else if (key === "Tab" && marked >= 0) choose(rows[marked])
}
const press = (event) => {
  if (!event.isTrusted || event.isComposing || !isPlain(event)) return
  if (field !== null) return pressWhileOpen(event)
  const [it] = event.composedPath()
  const isArrow = event.key === "ArrowDown" || event.key === "ArrowUp"
  if (!isArrow || !suits(it) || it.type === "number") return
  open(it)
  if (field !== null) swallow(event)
}
const openAt = (event) => {
  const [it] = event.composedPath()
  if (event.isTrusted && suits(it)) open(it)
}
const hearChangeOnce = (event) => {
  const isKnown = chosen !== null && event.composedPath()[0] === chosen.it && chosen.it.value === chosen.value
  if (!event.isTrusted || !isKnown) return
  chosen = null
  event.stopImmediatePropagation()
}
const pressPointer = (event) => {
  const { clientX, clientY, screenX, screenY } = event
  pointer = [clientX, clientY, screenX, screenY]
  if (event.composedPath()[0] !== field) close()
}
const follow = ({ target }) => {
  if (field !== null && target.contains(field)) close()
}

listen("mousedown", pressPointer)
listen("click", openAt)
listen("input", openAt)
listen("keydown", press)
listen("change", hearChangeOnce)
listen("focusout", close)
listen("scroll", follow)
listen("resize", close)
listen("pagehide", close)
