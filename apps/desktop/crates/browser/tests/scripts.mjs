import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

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
  let collapsed = true
  const window = {
    addEventListener(name, callback) {
      if (name === "contextmenu") menu = callback
    },
    getSelection: () => ({ isCollapsed: collapsed }),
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
})

test("incremental find clears painted ranges before replacing the highlight registry entries", () => {
  const highlights = new Map()
  const parent = {
    matches: () => false,
    getClientRects: () => [{}]
  }
  const data = "next note and notes"
  const text = { data, length: data.length, parentElement: parent }
  const find = runInNewContext(`(${script("find.js")})`, {
    window: { CSS: { highlights }, Highlight: Set },
    Highlight: class extends Set {
      constructor(...ranges) {
        super(ranges)
      }
    },
    document: {
      body: {},
      documentElement: { appendChild() {} },
      createElement: () => ({ remove() {} }),
      createTreeWalker: () => {
        const nodes = [text]
        return { nextNode: () => nodes.pop() }
      },
      createRange: () => ({
        setStart() {},
        setEnd() {},
        getBoundingClientRect: () => ({ top: 80, bottom: 99, left: 10, right: 75 })
      })
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    NodeFilter: { SHOW_TEXT: 4 },
    innerHeight: 500,
    innerWidth: 400,
    getComputedStyle: () => ({ visibility: "visible" })
  })
  assert.deepEqual([...find("n", 0)], [1, 4])
  const all = highlights.get("cv-find")
  const first = highlights.get("cv-current")
  assert.deepEqual([...find("n", 1)], [2, 4])
  assert.equal(first.size, 0)
  const second = highlights.get("cv-current")
  assert.deepEqual([...find("notes", 0)], [1, 1])
  assert.equal(second.size, 0)
  assert.equal(all.size, 0)
  assert.equal(highlights.get("cv-find").size, 1)
  find("", 0)
  assert.equal(highlights.size, 0)
})
