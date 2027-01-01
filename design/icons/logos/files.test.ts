import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { pathText } from "../source/render.ts"
import { fileCatalog, fileTable, readAssociations, readFileSigns } from "./files.ts"
import { boxOf, readPicture } from "./picture.ts"

const BLOOD = join(import.meta.dirname, "../../../packages/blood/file_icons/generated")

test("the Blood package has the signs of today, and every file finds one that is drawn", async () => {
  const [signs, associations] = await Promise.all([readFileSigns(), readAssociations()])
  const [table, catalog] = await Promise.all(
    ["file_icons.c", "catalog.blood"].map((name) => readFile(join(BLOOD, name), "utf8"))
  )
  assert.ok(
    table === fileTable(signs) && catalog === fileCatalog(signs, associations),
    "run build.ts"
  )

  const drawn = new Set(signs.map(({ name }) => name))
  for (const said of [associations.fileNames, associations.fileExtensions])
    for (const sign of Object.values(said)) assert.ok(drawn.has(`file.${sign}`), sign)
})

const svg = (inside: string): string => `<svg viewBox="0 0 32 32">${inside}</svg>`
const pathsOf = (inside: string): string[] =>
  readPicture(svg(inside)).map(({ commands }) => pathText(commands, 1))
const inksOf = (inside: string): unknown[] =>
  readPicture(svg(inside)).map(({ paint, alpha }) => [paint, alpha])

test("a shape lies where its groups move it to", () => {
  const box = '<path d="M1 1h2v2h-2z"/>'
  assert.deepEqual(
    pathsOf(`<g transform="translate(4 2) scale(2)">${box}</g>`),
    pathsOf('<rect x="6" y="4" width="4" height="4"/>')
  )
})

test("a square picture with other units fills the same square", () => {
  const [layer] = readPicture('<svg viewBox="0 0 64 64"><rect width="64" height="64"/></svg>')
  assert.deepEqual(boxOf(layer!.commands), { x: 0, y: 0, width: 32, height: 32 })
})

test("a color comes from the nearest that says one, in every way to write it", () => {
  const styles = "<style>.a{fill:#00ff00}</style>"
  const shape = 'd="M0 0h9v9z"'
  assert.deepEqual(
    inksOf(
      `${styles}<g fill="red"><path ${shape}/><path class="a" ${shape}/>` +
        `<path style="fill:rgb(0,0,255)" fill-opacity=".5" ${shape}/><path fill="none" ${shape}/></g>`
    ),
    [
      [0xff0000, 1],
      [0x00ff00, 1],
      [0x0000ff, 0.5]
    ]
  )
})

test("what a clip cuts away is not drawn", () => {
  const clip = '<clipPath id="c"><rect x="8" y="8" width="8" height="8"/></clipPath>'
  const [layer] = readPicture(svg(`${clip}<rect clip-path="url(#c)" width="32" height="32"/>`))
  assert.deepEqual(boxOf(layer!.commands), { x: 8, y: 8, width: 8, height: 8 })
})

test("a stroke becomes the shape of its line", () => {
  const [layer] = readPicture(
    svg('<path d="M4 8h10" fill="none" stroke="#123456" stroke-width="4"/>')
  )
  assert.equal(layer!.paint, 0x123456)
  assert.deepEqual(boxOf(layer!.commands), { x: 4, y: 6, width: 10, height: 4 })
})

test("a fade keeps its ends in the picture, and one in rings both of its axes", () => {
  const stops = '<stop stop-color="red"/><stop offset="1" stop-color="blue" stop-opacity="0"/>'
  const [line, rings] = readPicture(
    svg(
      `<linearGradient id="l" x1="0" y1="0" x2="1" y2="0">${stops}</linearGradient>` +
        `<radialGradient id="r" gradientUnits="userSpaceOnUse" cx="8" cy="8" r="2" ` +
        `gradientTransform="scale(2 1)">${stops}</radialGradient>` +
        '<rect x="4" width="8" height="8" fill="url(#l)"/><circle cx="16" cy="8" r="4" fill="url(#r)"/>'
    )
  ).map(({ paint }) => paint)
  assert.ok(typeof line === "object" && typeof rings === "object")
  assert.deepEqual([line.from, line.to, line.aside], [{ x: 4, y: 0 }, { x: 12, y: 0 }, undefined])
  assert.deepEqual(line.stops.at(-1), { at: 1, ink: 0x0000ff, alpha: 0 })
  assert.deepEqual(
    [rings.from, rings.to],
    [
      { x: 16, y: 8 },
      { x: 20, y: 8 }
    ]
  )
  assert.deepEqual(rings.aside, { x: 16, y: 10 })
})
