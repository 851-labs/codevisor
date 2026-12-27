import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { test } from "node:test"

import { frameVariants } from "../dev-variants.mjs"

function baseFrame(t) {
  const dir = mkdtempSync(join(tmpdir(), "frame-variants-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { width: 1280, height: 820, scale: 1, dark: false, output: join(dir, "foo.png") }
}

test("omitting --variant leaves the existing single-frame output rules alone", (t) => {
  const base = baseFrame(t)
  writeFileSync(base.output, "existing")
  assert.deepEqual(frameVariants(undefined, base), [])
})

test("variants inherit from the base independently and name only additional PNGs in order", (t) => {
  const frame = baseFrame(t)
  const dir = dirname(frame.output)
  const base = Object.freeze({
    ...frame,
    dark: true,
    output: relative(process.cwd(), join(dir, "chat.view.png")),
    sidebar: true,
    timings: true
  })
  const values = Object.freeze(["1280x820@2x:light", "420x320", "960x638:dark", "1280x820@2x"])
  assert.deepEqual(frameVariants(values, base), [
    {
      width: 1280,
      height: 820,
      scale: 2,
      dark: false,
      output: join(dir, "chat.view-1280x820-2x-light.png")
    },
    {
      width: 420,
      height: 320,
      scale: 1,
      dark: true,
      output: join(dir, "chat.view-420x320-1x-dark.png")
    },
    {
      width: 960,
      height: 638,
      scale: 1,
      dark: true,
      output: join(dir, "chat.view-960x638-1x-dark.png")
    },
    {
      width: 1280,
      height: 820,
      scale: 2,
      dark: true,
      output: join(dir, "chat.view-1280x820-2x-dark.png")
    }
  ])
  assert.deepEqual(readdirSync(dir), [])
})

test("an explicit request requires one to seven variant strings", (t) => {
  const base = baseFrame(t)
  const seven = Array.from({ length: 7 }, (_, index) => `${420 + index}x320`)
  assert.equal(frameVariants(seven, base).length, 7)
  for (const invalid of [[], "420x320", null, [...seven, "427x320"]])
    assert.throws(() => frameVariants(invalid, base), /--variant/)
})

test("variant syntax rejects noncanonical dimensions, invalid suffixes and output paths", (t) => {
  const base = baseFrame(t)
  for (const value of [
    ["420x320"],
    "",
    " 420x320",
    "420x320\n",
    "0420x320",
    "420x0320",
    "420X320",
    "420.0x320",
    "420x320@2",
    "420x320@3x",
    "420x320:Dark",
    "420x320:dark@2x",
    "420x320@1x:dark:light",
    "420x320@2x:light=other.png"
  ])
    assert.throws(() => frameVariants([value], base), /--variant/, JSON.stringify(value))
})

test("both the base and variants must fit the logical frame bounds", (t) => {
  const base = baseFrame(t)
  assert.equal(frameVariants(["420x320", "2560x1600@2x"], base).length, 2)
  for (const size of ["419x320", "420x319", "2561x1600", "2560x1601"])
    assert.throws(() => frameVariants([size], base), /420x320.*2560x1600/)

  const request = (change) => frameVariants(["420x320"], { ...base, ...change })
  assert.throws(() => request({ width: 2561 }), /420x320.*2560x1600/)
  assert.throws(() => request({ height: 640.5 }), /420x320.*2560x1600/)
  assert.throws(() => request({ scale: 3 }), /--scale/)
})

test("duplicate detection includes the base and resolves omitted scale and theme", (t) => {
  const base = { ...baseFrame(t), scale: 2, dark: true }
  assert.throws(() => frameVariants(["1280x820"], base), /Duplicate --variant/)
  assert.throws(() => frameVariants(["960x638:dark", "960x638@2x"], base), /Duplicate --variant/)
})

test("the base and variants may use up to 67,108,864 physical pixels in total", (t) => {
  const base = { ...baseFrame(t), width: 2560, height: 1600, scale: 2 }
  const large = ["2560x1600:dark", "2560x1536", "2560x1536:dark"]
  assert.equal(frameVariants([...large, "2048x1408@1x"], base).length, 4)
  assert.throws(() => frameVariants([...large, "2048x1409@1x"], base), /physical pixels/)
})

test("the sidebar drawer requires every logical width to be below 720", (t) => {
  const base = { ...baseFrame(t), width: 420, scale: 2, sidebarDrawer: true }
  assert.equal(frameVariants(["719x320"], base)[0].scale, 2)
  assert.throws(() => frameVariants(["719x320", "720x320"], base), /--sidebar-drawer.*720/)
  const wide = { ...base, width: 720 }
  assert.throws(() => frameVariants(["719x320"], wide), /--sidebar-drawer.*720/)
})

test("existing files and broken symlinks block both the base and later siblings", (t) => {
  const base = baseFrame(t)
  const request = () => frameVariants(["960x638", "420x320"], base)
  for (const path of [base.output, join(dirname(base.output), "foo-420x320-1x-light.png")]) {
    writeFileSync(path, "existing")
    assert.throws(request, /already exists/)
    rmSync(path)
    symlinkSync("missing", path)
    assert.throws(request, /already exists/)
    rmSync(path)
  }
})

test("the base PNG needs an existing directory as its direct parent", (t) => {
  const base = baseFrame(t)
  const dir = dirname(base.output)
  const request = (path) => frameVariants(["420x320"], { ...base, output: join(dir, path) })
  mkdirSync(join(dir, "real"))
  symlinkSync("real", join(dir, "link"), "dir")
  writeFileSync(join(dir, "file"), "existing")
  for (const parent of ["missing", "link", "file"])
    assert.throws(() => request(`${parent}/out.png`), /output directory/)
  assert.throws(() => request("out.jpg"), /--output PNG/)
})
