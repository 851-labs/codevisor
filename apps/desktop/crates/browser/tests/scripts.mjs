import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

import { element, findPage } from "./find.mjs"

const script = (path) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8")

const inspect = ({ links = [], media = [], ...document }) =>
  runInNewContext(`(${script("document.js")})`, {
    location: { href: "https://example.test/watch" },
    matchMedia: (query) => ({ matches: query === "screen" }),
    document: {
      querySelectorAll: (selector) => (selector === "audio,video" ? media : links),
      ...document
    }
  })

const iconLink = (rel, href, type = "", media = "") => ({
  relList: { contains: (v) => v === rel },
  href,
  type,
  media
})

test("page discovery prefers matching raster icons and skips icons during media polls", () => {
  const read = inspect({
    links: [
      iconLink("icon", "vector.svg", "image/svg+xml"),
      iconLink("stylesheet", "site.css"),
      iconLink("icon", "print.ico", "", "print"),
      iconLink("apple-touch-icon", "touch.png", "", "screen"),
      iconLink("icon", "site.ico")
    ]
  })
  assert.deepEqual([...read(true).icons], ["touch.png", "site.ico", "vector.svg"])
  assert.equal(read(false).icons, undefined)
  assert.equal(read(false).page, "https://example.test/watch")
})

test("picture in picture chooses playing video, respects disabled video, and exits the active player", () => {
  const calls = []
  const video = (width, extras) => ({
    tagName: "VIDEO",
    readyState: 2,
    paused: false,
    videoWidth: width,
    videoHeight: 360,
    requestPictureInPicture() {
      calls.push(width)
    },
    ...extras
  })
  const blocked = video(2048, { disablePictureInPicture: true })
  const playing = video(640)
  const media = [video(1280, { paused: true }), video(320), blocked, playing]
  const read = inspect({ media, pictureInPictureEnabled: true })
  assert.deepEqual({ ...read(false).media }, { playing: true, video: true, pip: false })
  assert.deepEqual(calls, [])
  read(false, true)
  inspect({
    media,
    pictureInPictureElement: playing,
    exitPictureInPicture() {
      calls.push("exit")
    }
  })(false, true)
  inspect({ media: [blocked], pictureInPictureEnabled: true })(false, true)
  assert.deepEqual(calls, [640, "exit"])
  assert.equal(inspect({ media: [{ tagName: "AUDIO", paused: false }] })(false).media.playing, true)
  assert.equal(inspect({ media: [video(50, { ended: true })] })(false).media.playing, false)
})

test("the WebKit player toggles back to inline and rejected requests do not break page state", () => {
  const modes = []
  const video = {
    tagName: "VIDEO",
    paused: true,
    readyState: 3,
    videoWidth: 640,
    videoHeight: 480,
    webkitSupportsPresentationMode: () => true,
    webkitSetPresentationMode(mode) {
      modes.push(mode)
    }
  }
  const read = inspect({ media: [video] })
  read(false, true)
  video.webkitPresentationMode = "picture-in-picture"
  assert.equal(read(false, true).media.pip, true)
  assert.deepEqual(modes, ["picture-in-picture", "inline"])
  video.webkitSetPresentationMode = () => {
    throw new Error("disabled")
  }
  assert.equal(read(false, true).media.pip, true)
})

test("the injected page finder is callable and clears an empty search", () => {
  const result = runInNewContext(`(${script("find.js")})("", 0)`, { window: {} })
  assert.deepEqual([...result], [0, 0])
})

const canRefresh = (fields, media = [], pictureInPictureElement = null) => {
  const document = {
    pictureInPictureElement,
    querySelectorAll: (selector) => (selector === "audio,video" ? media : fields)
  }
  return [...runInNewContext(script("activity.js"), { document })(false)]
}

test("refresh checks report just a boolean and protect playing media, PiP, and unsaved form edits", () => {
  assert.deepEqual(canRefresh([{ value: "sample", defaultValue: "sample" }], [{ paused: true }]), [
    true
  ])
  assert.deepEqual(canRefresh([], [{ paused: false, ended: false }]), [false])
  assert.deepEqual(canRefresh([], [], {}), [false])
  for (const field of [
    { value: "changed", defaultValue: "" },
    { type: "checkbox", checked: true, defaultChecked: false },
    { type: "radio", checked: false, defaultChecked: true },
    { tagName: "SELECT", options: [{ selected: false, defaultSelected: true }] },
    { isContentEditable: true, textContent: "new text" }
  ])
    assert.deepEqual(canRefresh([field]), [false])
})

const discardable = ({ fields = [], media = [], window = {}, page = {} } = {}) => {
  const document = {
    readyState: "complete",
    querySelectorAll: (selector) => (selector === "audio,video" ? media : fields),
    querySelector: () => null,
    getElementsByTagName: () => [],
    ...page
  }
  const environment = {
    document,
    window: {
      frames: { length: 0 },
      history: { length: 1 },
      sessionStorage: { length: 0 },
      ...window
    },
    location: { href: "https://example.test" }
  }
  const probe = runInNewContext(script("activity.js"), environment)
  return [...probe(true)]
}

test("only a quiet page with no browsing context to preserve may be unloaded", () => {
  for (const window of [
    { opener: {} },
    { frames: { length: 1 } },
    { history: { length: 2 } },
    { sessionStorage: { length: 1 } }
  ])
    assert.deepEqual(discardable({ window }), [false])
  for (const page of [
    { readyState: "loading" },
    { pictureInPictureElement: {} },
    { querySelector: () => ({}) }
  ])
    assert.deepEqual(discardable({ page }), [false])
  assert.deepEqual(discardable({ media: [{ paused: false, ended: false }] }), [false])
  assert.deepEqual(discardable({ media: [{ paused: true, srcObject: {} }] }), [false])
  assert.deepEqual(discardable({ media: [{ paused: true, currentTime: 90 }] }), [false])
  assert.deepEqual(discardable({ fields: [{ isContentEditable: true, textContent: "" }] }), [false])
  assert.deepEqual(discardable({ window: { scrollY: 160 } }), [false])
  assert.deepEqual(discardable({ window: { scrollX: 45 } }), [false])
  assert.deepEqual(discardable({ page: { getElementsByTagName: () => [{ shadowRoot: {} }] } }), [
    false
  ])
  assert.deepEqual(discardable({ fields: [{ value: "local", defaultValue: "" }] }), [false])
  assert.deepEqual(discardable(), [true, "https://example.test"])
})

test("unloading never returns input text or a private URL on failure", () => {
  const blocked = discardable({
    fields: [{ isContentEditable: true, textContent: "private text" }]
  })
  assert.deepEqual(blocked, [false])
  const inaccessible = {
    get length() {
      throw new Error("denied")
    }
  }
  assert.deepEqual(discardable({ window: { sessionStorage: inaccessible } }), [false])
})

test("only a top-level plugin with the expected origin receives the native bridge", () => {
  const messages = []
  const window = {
    chrome: { webview: { postMessage: (value) => messages.push(JSON.parse(value)) } }
  }
  const location = { origin: "https://plugin.example", pathname: "/shell", search: "?view=a" }
  const document = { addEventListener() {} }
  const install = runInNewContext(`(${script("plugin/bridge.js")})`, {
    window,
    location,
    document,
    CustomEvent
  })
  const state = {
    context: { themeMode: "light", workspaceId: "ws", cwd: "/work" },
    themeVariables: {}
  }
  const path = "/shell?view=a"
  install(location.origin, "host", state, path)
  assert.equal(window.codevisor, undefined)
  window.top = window
  install("https://other.example", "host", state, path)
  assert.equal(window.codevisor, undefined)
  install(location.origin, "host", state, "/shell?view=b")
  assert.equal(window.codevisor, undefined)
  install(location.origin, "host", state, path)
  window.codevisor.setTitle("Preview")
  assert.deepEqual(messages, [{ type: "setTitle", value: "Preview" }])
  assert.equal(document.title, "Preview")
  assert.equal(window.codevisor.getContext().themeMode, "light")
  assert.equal(window.codevisor.getContext().workspaceId, "ws")
  const changes = []
  window.dispatchEvent = (event) => changes.push([event.type, event.detail.themeMode])
  window.codevisorHost = { setTheme: (mode) => changes.push(["host", mode]) }
  // oxlint-disable-next-line no-underscore-dangle
  window.__codevisorApplyTheme({ context: { themeMode: "dark" }, themeVariables: {} })
  assert.equal(window.codevisor.getContext().cwd, "/work")
  assert.equal(window.codevisor.getContext().themeMode, "dark")
  assert.deepEqual(changes, [
    ["host", "dark"],
    ["codevisor:themechange", "dark"]
  ])
})

test("routing leaves other origins alone and maps explicit loopback addresses", () => {
  const context = {
    URL,
    fetch: (url) => url,
    document: { baseURI: "https://preview.example/" },
    XMLHttpRequest: class {
      open(method, url, async) {
        this.request = [method, url, async]
      }
    }
  }
  runInNewContext(script("platform/routing.js"), context)
  assert.equal(context.fetch("https://example.com/foo"), "https://example.com/foo")
  assert.equal(context.fetch("http://localhost:4567/foo"), "http://proxy.localhost:4567/foo")
  assert.equal(context.fetch("/file"), "/file")
  const xhr = new context.XMLHttpRequest()
  xhr.open("GET", "http://localhost:4567/api", true)
  assert.deepEqual(xhr.request, ["GET", "http://proxy.localhost:4567/api", true])
})

test("a frame cannot reuse an enumerated GTK channel to impersonate the injected shell", () => {
  const posts = []
  const native = { postMessage: (message) => posts.push(message) }
  const window = { webkit: { messageHandlers: { channel: native } } }
  const location = { origin: "http://[::1]:5432", pathname: "/mount/shell", search: "" }
  const document = { addEventListener() {} }
  const inject = runInNewContext(`(${script("plugin/bridge.js")})`, { window, location, document })
  const state = { context: {}, themeVariables: {} }
  window.top = window
  inject(location.origin, "channel", state, "/mount/shell", "proof:")
  const message = { type: "requestTeardown" }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  window.webkit.messageHandlers.codevisorApp.postMessage(message)
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  native.postMessage(JSON.stringify(message))
  assert.deepEqual(posts, ["proof:" + JSON.stringify(message), JSON.stringify(message)])
})

test("WebKit offers link commands only for trusted plain links and leaves other menus intact", () => {
  const links = []
  let menu
  let down
  let up
  let collapsed = true
  let cleared = 0
  const window = {
    addEventListener(name, callback) {
      if (name === "contextmenu") menu = callback
      if (name === "mousedown") down = callback
      if (name === "mouseup") up = callback
    },
    getSelection: () => ({
      isCollapsed: collapsed,
      removeAllRanges() {
        cleared++
        collapsed = true
      }
    }),
    webkit: { messageHandlers: { codevisorLink: { postMessage: (url) => links.push(url) } } }
  }
  runInNewContext(script("platform/macos/links.js"), { window, URL })
  const anchor = { tagName: "A", href: "https://docs.example", hasAttribute: () => false }
  const invoke = (event = {}, link = anchor) => {
    let prevented = false
    menu({
      isTrusted: true,
      cancelable: true,
      composedPath: () => [{ tagName: "SPAN" }, link],
      preventDefault: () => {
        prevented = true
      },
      ...event
    })
    return prevented
  }
  assert.equal(invoke(), true)
  for (const event of [
    { isTrusted: false },
    { altKey: true },
    { defaultPrevented: true },
    { cancelable: false },
    { target: { isContentEditable: true } },
    { composedPath: () => [{ tagName: "VIDEO" }, anchor] }
  ])
    assert.equal(invoke(event), false)
  for (const href of ["javascript:x", "file:///x", "https://user@example.org"]) {
    assert.equal(invoke({}, { ...anchor, href }), false)
  }
  assert.equal(invoke({}, { ...anchor, hasAttribute: () => true }), false)
  collapsed = false
  assert.equal(invoke(), false)
  assert.deepEqual(links, ["https://docs.example/"])

  const press = (overrides = {}) =>
    down({ isTrusted: true, button: 2, composedPath: () => [anchor], ...overrides })
  collapsed = true
  press()
  collapsed = false
  assert.equal(invoke(), true)
  assert.equal(collapsed, true)
  press()
  collapsed = false
  assert.equal(invoke(), true)
  assert.equal(cleared, 2)
  collapsed = false
  assert.equal(invoke(), false)
  press()
  assert.equal(invoke(), false)
  collapsed = true
  press()
  up()
  collapsed = false
  assert.equal(invoke(), false)
  for (const event of [
    { isTrusted: false },
    { button: 0 },
    { defaultPrevented: true },
    { composedPath: () => [{ ...anchor }] }
  ]) {
    collapsed = true
    press(event)
    collapsed = false
    assert.equal(invoke(), false)
  }
  collapsed = true
  press({ button: 0, ctrlKey: true })
  collapsed = false
  assert.equal(invoke(), true)
  assert.equal(links.length, 4)
  assert.equal(cleared, 3)
})

test("incremental find clears painted ranges before replacing highlight registry entries", () => {
  const { highlights, search } = findPage("next note and notes")
  assert.deepEqual(search("n"), [1, 4])
  const all = highlights.get("cv-find")
  const first = highlights.get("cv-current")
  assert.deepEqual(search("n", 1), [2, 4])
  assert.equal(first.size, 0)
  const second = highlights.get("cv-current")
  assert.deepEqual(search("notes"), [1, 1])
  assert.equal(second.size, 0)
  assert.equal(all.size, 0)
  assert.equal(highlights.get("cv-find").size, 1)
  search("")
  assert.equal(highlights.size, 0)
})

test("find follows rendered phrases across styles and maps UTF-16 offsets back to the page", () => {
  const start = element("b", "🍇 sweet")
  const end = element("em", " pea seeds")
  const { search, current } = findPage(
    element("p", start, "\n    ", end),
    element("p", "Pick a sweet   pea today."),
    element("p", "SWEET ", element("i", "PEA"))
  )
  assert.deepEqual(search("sweet pea"), [1, 3])
  assert.equal(current().startContainer, start.firstChild)
  assert.equal(current().startOffset, 3)
  assert.equal(current().endContainer, end.firstChild)
  assert.equal(current().endOffset, 4)
  assert.deepEqual(search("sweet pea", 1), [2, 3])
  assert.equal(current().endOffset, 18)
  assert.deepEqual(search("seeds"), [1, 1])
  assert.equal(current().startOffset, 5)
})

test("only visible inline runs match, with literal punctuation and preformatted spaces", () => {
  const hidden = element("p", "rainwater")
  hidden.style.display = "none"
  const { search } = findPage(
    element("p", element("b", "rain"), "water [a.b]"),
    element("p", "rain", element("br"), "water [axb]"),
    element("p", "rain"),
    element("p", "water"),
    element("script", "rainwater"),
    element("pre", "rain    water"),
    hidden
  )
  assert.deepEqual(search("rainwater"), [1, 1])
  assert.deepEqual(search("[a.b]"), [1, 1])
  assert.deepEqual(search("rain water"), [0, 0])
  assert.deepEqual(search("rain    water"), [1, 1])
})

test("live updates preserve the current occurrence through insertions and wrap in either direction", () => {
  const first = element("p", "clock")
  const second = element("p", "orchard")
  const last = element("p", "orchard")
  const { search, current, change } = findPage(first, second, last)
  assert.deepEqual(search("orchard"), [1, 2])
  change()
  assert.deepEqual(search("orchard", 1), [2, 2])
  first.firstChild.data = "orchard"
  change()
  assert.deepEqual(search("orchard", -1), [2, 3])
  assert.equal(current().startContainer, second.firstChild)
  change()
  assert.deepEqual(search("orchard", 1), [3, 3])
  assert.deepEqual(search("orchard", 1), [1, 3])
  assert.deepEqual(search("orchard", -1), [3, 3])
})

test("find can recheck a miss and skips hidden content in a collapsed disclosure", () => {
  const body = element("p", "seeds")
  const visible = element("p", "planting")
  const details = element("details", element("summary", "Options"), body)
  const { search, change } = findPage(details, visible)
  assert.deepEqual(search("seeds"), [0, 0])
  visible.firstChild.data = "plant the seeds"
  change()
  assert.deepEqual(search("seeds", 1), [1, 1])
  details.open = true
  change()
  assert.deepEqual(search("seeds", -1), [1, 2])
})

test("find reveals the actual match near the end of a long scrolling paragraph", () => {
  const line = element("p", "deep")
  const parent = element("div", line)
  const offsets = []
  let y = 325
  const height = 100
  parent.clientHeight = height
  parent.scrollHeight = 400
  parent.style.overflowY = "auto"
  parent.getBoundingClientRect = () => ({ top: 100, bottom: 200, left: 0, right: 400 })
  parent.scrollBy = ({ top }) => {
    offsets.push(top)
    y -= top
    line.firstChild.rect.top = y
    line.firstChild.rect.bottom = y + 17
  }
  line.firstChild.rect = { top: y, bottom: y + 17, left: 20, right: 60 }
  const { search } = findPage(parent)
  assert.deepEqual(search("deep"), [1, 1])
  assert.ok(y >= 100 && y + 17 <= 200)
  search("deep", 1)
  assert.equal(offsets.length, 1)
})

test("a frequent match can wrap to the very last occurrence without painting every hit", () => {
  const { search, current, highlights } = findPage("a".repeat(50000))
  assert.deepEqual(search("a"), [1, 50000])
  assert.ok(highlights.get("cv-find").size < 2000)
  assert.deepEqual(search("a", -1), [50000, 50000])
  assert.equal(current().startOffset, 49999)
  assert.equal(current().endOffset, 50000)
})
