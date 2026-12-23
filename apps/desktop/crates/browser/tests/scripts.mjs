import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

const script = (path) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8")

test("the injected page finder is callable and clears an empty search", () => {
  const result = runInNewContext(`(${script("find.js")})("", 0)`, { window: {} })
  assert.deepEqual([...result], [0, 0])
})

test("only a top-level plugin with the expected origin receives the native bridge", () => {
  const messages = []
  const window = {
    chrome: { webview: { postMessage: (value) => messages.push(JSON.parse(value)) } }
  }
  const location = { origin: "https://plugin.example" }
  const document = { addEventListener() {} }
  const install = runInNewContext(`(${script("plugin/bridge.js")})`, { window, location, document })
  const state = { context: { themeMode: "light" }, themeVariables: {} }
  install(location.origin, "host", state)
  assert.equal(window.codevisor, undefined)
  window.top = window
  install("https://other.example", "host", state)
  assert.equal(window.codevisor, undefined)
  install(location.origin, "host", state)
  window.codevisor.setTitle("Preview")
  assert.deepEqual(messages, [{ type: "setTitle", value: "Preview" }])
  assert.equal(window.codevisor.getContext().themeMode, "light")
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
