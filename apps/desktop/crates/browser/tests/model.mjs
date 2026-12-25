import assert from "node:assert/strict"
import test from "node:test"

import { resolveAsset } from "../src/model/resources.mjs"

const primary = "/asset/model.obj"
const source = "blob:null/primary"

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
