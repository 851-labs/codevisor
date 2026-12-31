export function inputValue() {
  if (!/^(INPUT|TEXTAREA|SELECT)$/.test(this.tagName))
    throw new Error("inputValue needs an <input>, <textarea> or <select>")
  return this.value
}

export function isChecked() {
  if (this.matches("input[type=checkbox],input[type=radio]")) return this.checked
  const state = this.getAttribute("aria-checked")
  if (state === null) throw new Error("isChecked needs a checkbox or radio button")
  return state === "true"
}

export function isEditable() {
  const isDisabled = this.disabled === true || this.getAttribute("aria-disabled") === "true"
  const isReadOnly = this.readOnly === true || this.getAttribute("aria-readonly") === "true"
  return !isDisabled && !isReadOnly
}

export function isEnabled() {
  return !this.disabled && this.getAttribute("aria-disabled") !== "true"
}

export function innerMarkup() {
  return this.innerHTML
}

export function attributeOf(name) {
  return this.getAttribute(name)
}

export function innerWords() {
  return String(this.innerText || "")
}

export function wholeText() {
  return this.textContent
}

export function wholeTextOrNothing() {
  return String(this.textContent ?? "")
}

export function frameWords() {
  return {
    title: document.title,
    url: location.href,
    text: document.body ? document.body.innerText : ""
  }
}

export function pageWords() {
  return `# ${document.title}\n\nSource: ${location.href}\n\n${document.body.innerText}`
}

export async function pdfDocument(mostBytes) {
  const fallbackTitle = location.pathname.split("/").pop() || "PDF"
  const about = { url: location.href, title: document.title || fallbackTitle }
  const response = await fetch(location.href, { credentials: "include" }).catch(() => undefined)
  if (response === undefined || !response.ok) return { ...about, status: response?.status ?? 0 }
  const blob = await response.blob()
  if (blob.size > mostBytes) return { ...about, size: blob.size }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return { ...about, base64: dataUrl.slice(dataUrl.indexOf(",") + 1) }
}

export function pageAssets() {
  const kinds = {
    img: "image",
    css: "stylesheet",
    link: "stylesheet",
    video: "video",
    media: "video",
    audio: "video",
    source: "video",
    script: "script",
    font: "font"
  }
  const found = new Map()
  const add = (address, kind) => {
    if (!URL.canParse(address, location.href)) return
    const url = new URL(address, location.href).href
    if (!found.has(url)) found.set(url, { url, kind: kinds[kind] ?? "other" })
  }
  for (const entry of performance.getEntriesByType("resource"))
    add(entry.name, entry.initiatorType || "other")
  const loaders = "img[src],video[src],audio[src],source[src],script[src],link[href]"
  for (const element of document.querySelectorAll(loaders))
    add(element.src || element.href, element.tagName.toLowerCase())
  return {
    pageUrl: location.href,
    assets: [...found.values()],
    inlineSvgs: [...document.querySelectorAll("svg")].map((svg) => ({ markup: svg.outerHTML }))
  }
}

export async function fetchAsset(address) {
  const chunkLength = 0x8000
  try {
    const response = await fetch(address)
    if (!response.ok) return { error: String(response.status) }
    const bytes = new Uint8Array(await response.arrayBuffer())
    let binary = ""
    for (let index = 0; index < bytes.length; index += chunkLength)
      binary += String.fromCharCode(...bytes.subarray(index, index + chunkLength))
    return {
      base64: btoa(binary),
      mimeType: response.headers.get("content-type") || undefined
    }
  } catch (error) {
    return { error: String(error) }
  }
}

export async function readClipboard() {
  const chunkLength = 0x8000
  const encoded = async (item, type) => {
    const bytes = new Uint8Array(await (await item.getType(type)).arrayBuffer())
    let binary = ""
    for (let index = 0; index < bytes.length; index += chunkLength)
      binary += String.fromCharCode(...bytes.subarray(index, index + chunkLength))
    return [type, btoa(binary)]
  }
  const described = async (item) => ({
    types: [...item.types],
    data: Object.fromEntries(await Promise.all(item.types.map((type) => encoded(item, type))))
  })
  return Promise.all((await navigator.clipboard.read()).map(described))
}

export async function writeClipboard(items) {
  const blobOf = (entry) => {
    if (typeof entry.text === "string") return new Blob([entry.text], { type: entry.mimeType })
    const bytes = Uint8Array.from(atob(entry.base64 ?? ""), (character) => character.charCodeAt(0))
    return new Blob([bytes], { type: entry.mimeType })
  }
  const clipboardItem = (item) => {
    const blobs = (item.entries ?? []).map((entry) => [entry.mimeType, blobOf(entry)])
    return new ClipboardItem(Object.fromEntries(blobs), {
      presentationStyle: item.presentationStyle
    })
  }
  await navigator.clipboard.write(items.map(clipboardItem))
}
