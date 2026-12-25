import assert from "node:assert/strict"
import test from "node:test"

import { frameSize, markupBounds } from "../src/model/markup.mjs"
import { resolveAsset } from "../src/model/resources.mjs"

const primary = "/asset/model.obj"
const source = "blob:null/primary"

test("the live model and ink fit the same frozen canvas through a window resize", () => {
  assert.deepEqual(markupBounds(1600, 1000), {
    width: "min(100vw, 160vh)",
    height: "min(100vh, 62.5vw)"
  })
  assert.deepEqual(markupBounds(300, 1200), {
    width: "min(100vw, 25vh)",
    height: "min(100vh, 400vw)"
  })
  for (const bad of [0, -1, 1.5, 2049, Infinity, "100", null]) {
    assert.equal(markupBounds(bad, 100), null)
    assert.equal(markupBounds(100, bad), null)
  }
})

test("recapturing an orbit keeps the original ink coordinates at a new pixel ratio", () => {
  assert.deepEqual(frameSize(3840, 2160), { width: 2048, height: 1152 })
  assert.deepEqual(frameSize(256, 140), { width: 256, height: 140 })
  const original = frameSize(1440, 920)
  assert.deepEqual(frameSize(890, 568, original), original)
  assert.deepEqual(frameSize(3900, 2492, original), original)
  assert.deepEqual(frameSize(1, 5120), { width: 1, height: 2048 })
})

test("the selected model and its embedded geometry and textures stay in memory", () => {
  const allowed = new Set(["blob:null/from-this-view"])
  const resolve = (url) => resolveAsset(url, primary, source, assert.fail, allowed)
  assert.equal(resolve(primary), source)
  for (const uri of [
    "blob:null/from-this-view",
    "data:image/png;base64,YWJj",
    "data:application/octet-stream;base64,YWJj",
    "data:application/gltf-buffer;base64,YWJj"
  ]) {
    assert.equal(resolve(uri), uri)
  }
})

test("missing textures warn without exposing sibling, remote or other viewer resources", () => {
  for (const uri of [
    "blob:null/from-another-view",
    "https://host.invalid/image",
    "http://127.0.0.1:8080",
    "data:text/html;base64,YWJj",
    "file:///tmp/texture.png",
    "javascript:alert(1)",
    "/asset/model.obj?other",
    "/asset/%2e%2e/secret.bin",
    "../asset/model.obj",
    String.raw`C:\files\image.png`
  ]) {
    let warned = false
    const resolved = resolveAsset(
      uri,
      primary,
      source,
      () => {
        warned = true
      },
      new Set()
    )
    assert.equal(warned, true, uri)
    assert.equal(resolved, "data:application/octet-stream;base64,")
  }
})

test("a missing OBJ material library takes the loader’s default color path", () => {
  let warned = false
  assert.throws(() =>
    resolveAsset(
      "/asset/part.mtl",
      primary,
      source,
      () => {
        warned = true
      },
      new Set()
    )
  )
  assert.equal(warned, true)
})
