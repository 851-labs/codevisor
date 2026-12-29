import assert from "node:assert/strict"
import { findPackageJSON } from "node:module"
import { dirname } from "node:path"
import { test } from "node:test"

import { filePalette } from "../artwork.mjs"
import { buildArtwork } from "./artwork-build.mjs"
import { installedPalette } from "./palette.mjs"

const repo = dirname(findPackageJSON(import.meta.url))
const file = (title) => ({ kind: "file", title })

test("the JSON bundle supplies Blood's harness masks, crew and file appearances", async () => {
  const json = JSON.stringify(await buildArtwork(repo))
  assert.ok(Buffer.byteLength(json) < 8 * 1024 * 1024)
  const bundle = JSON.parse(json)
  const codex = bundle.artwork[bundle.harnesses.indexOf("codex")]
  assert.equal(codex.length, 32 * 32)
  assert.ok(codex.some((alpha) => alpha > 0))
  assert.equal(typeof bundle.crew, "string")
  assert.equal(Buffer.from(bundle.crew, "base64").length, 608 * 304 * 4)

  const tabs = ["PACKAGE.JSON", "lib.D.TS", "ui.ts", "main.js", "Logo.JPG", "Note.md"].map(file)
  const development = await filePalette(repo, [{ tabs: structuredClone(tabs) }])
  const palette = installedPalette(bundle, [{ tabs }])
  assert.deepEqual(
    tabs.map((tab) => tab.art),
    [1, 2, 3, 4, 5, 6]
  )
  assert.equal(palette.mapping.npm, 1)
  assert.equal(palette.mapping.typescriptdef, 2)
  assert.equal(palette.imageArt, 5)

  assert.equal(palette.files[5].length, 1024)
  assert.deepEqual(palette.darkFiles[5], [])
  assert.equal(palette.files[3].length, 4096)
  assert.equal(palette.darkFiles[3].length, 4096)
  assert.notDeepEqual(palette.files[3], palette.darkFiles[3])
  assert.ok(development.files.length > 16)
  assert.equal(palette.files.length, 16)
  assert.deepEqual(palette.files, development.files.slice(0, 16))
  assert.deepEqual(palette.darkFiles, development.darkFiles.slice(0, 16))

  const entries = ["other.cjs", "photo.png", "copy.d.ts", "settings.json"].map(file)
  palette.decorate(entries)
  assert.deepEqual(
    entries.slice(0, 3).map((tab) => tab.art),
    [4, 5, 2]
  )
  assert.ok(entries[3].art > tabs.length)
  assert.equal(entries[3].art, palette.mapping.json)
})

test("only the first 16 distinct file types across workspaces are decoded", () => {
  const aliases = { fileNames: {}, fileExtensions: { md: "overflow" } }
  const icons = { overflow: ["!", "!"] }
  const tabs = []
  for (let index = 1; index <= 16; index++) {
    const type = "ext" + index
    aliases.fileExtensions[type] = type
    icons[type] = [Buffer.alloc(1024, index).toString("base64")]
    tabs.push(file("tab." + type))
  }

  const duplicate = file("repeat.EXT1")
  const extra = file("overflow.md")
  const palette = installedPalette({ aliases, icons }, [
    { tabs: [tabs[0], duplicate] },
    { tabs: [...tabs.slice(1), extra] }
  ])
  assert.equal(duplicate.art, 1)
  assert.equal(tabs[15].art, 16)
  assert.equal(extra.art, undefined)
  assert.equal(palette.files.length, 16)
  assert.equal(palette.files[15][0], 16)
  assert.equal(palette.mapping.overflow, undefined)
})

test("each inspector reuses its own slots and clears stale file artwork only", () => {
  const aliases = { fileNames: {}, fileExtensions: { js: "js", png: "image", obj: "model" } }
  const icons = { js: ["AP+A"], image: ["AQID"], model: ["!"] }
  const bundle = { aliases, icons }
  const model = { ...file("Shape.OBJ"), art: 9 }
  const page = { kind: "browser", title: "logo.png", art: 7 }
  const first = installedPalette(bundle, [{ tabs: [model, page, file("main.js")] }])
  const second = installedPalette(bundle, [{ tabs: [file("other.png")] }])
  assert.equal(model.model_file, true)
  assert.equal(model.art, undefined)
  assert.equal(page.art, 7)
  assert.equal(first.imageArt, 2)
  assert.equal(second.imageArt, 1)

  const folder = { kind: "folder", title: "folder.js" }
  const entries = [file("part.obj.js"), file("new.obj"), file("unknown"), folder]
  for (const entry of entries) entry.art = 9
  first.decorate(entries)
  assert.deepEqual(
    entries.map((tab) => tab.art),
    [1, undefined, undefined, 9]
  )
  assert.deepEqual(
    entries.map((tab) => tab.model_file),
    [false, true, false, undefined]
  )
  assert.deepEqual(first.files[0], [0, 255, 128])
})
